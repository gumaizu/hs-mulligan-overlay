"use strict";
// 云端离线评测：--dry-run 仅拼 Prompt；密钥仅进内存并过 redactSecret。
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const { loadEnvFile } = require("../src/core/envLocal");
const { isUsableKey, redactSecret } = require("../src/core/coachProvider");
const { GeminiClient } = require("../src/main/geminiClient");
const { buildDiscoverPrompt } = require("../src/core/discoverCoach");
const { buildFreePlanPrompt } = require("../src/core/freePlan");
const { buildJudgePrompt, parseJudgeResponse, JUDGE_JSON_SCHEMA } = require("../src/core/judgeMode");
const { buildComboGuardLine } = require("../src/core/comboGuard");
const { analyzeOppPerspective } = require("../src/core/oppPerspective");
const { buildOppLethalWatchLine } = require("../src/core/reviewDigest");

const DRY = process.argv.includes("--dry-run");
const ONLY = (() => {
  const a = process.argv.find((x) => x.startsWith("--only="));
  return a ? a.slice("--only=".length).trim().toLowerCase() : "";
})();
const GREY_RE = /保血线|探奥秘|防[^，。；]{0,12}(?:斩杀|直伤|奥秘|符文|AOE|爆牌)|防破坏|防守|防斩杀|防直伤|防反制|防爆牌|防AOE|保命|护脸|回血|解场|清场|留解|嘲讽|止损|Plan\s*B|切\s*Plan|先.{0,2}试探|反制|缺核心/i;
let apiKey = "";
const safe = (s) => redactSecret(String(s == null ? "" : s), apiKey);
const bytes = (p) => Buffer.byteLength(p, "utf8");

function intelOf(rec, ss) {
  const out = [];
  const warns = (rec.guardAudit && rec.guardAudit.warnings) || [];
  if (warns.length) out.push(warns.join("；"));
  const lc = rec.lethalCase;
  if (lc) {
    const wl = buildOppLethalWatchLine(lc.reviewEntries || [], { oppArchetype: lc.oppArchetype || "", oppClassZh: lc.oppClassZh || "" });
    if (wl) out.push(wl);
  }
  const gc = rec.greyCase;
  if (gc) {
    if (Array.isArray(gc.keyCards) && gc.keyCards.length) {
      const cl = buildComboGuardLine(ss, {
        myDeck: gc.myDeck || null,
        keyCards: gc.keyCards,
        deckProfile: gc.deckProfile || null,
        playedCards: Array.isArray(gc.playedCards) ? gc.playedCards : [],
      });
      if (cl) out.push(cl);
    }
    if (gc.oppInference) {
      const oa = analyzeOppPerspective(ss, { oppInference: gc.oppInference, oppNextMana: gc.oppNextMana, oppThreat: gc.oppThreat });
      if (oa && oa.lethalLine) out.push(oa.lethalLine);
    }
  }
  return out.join("；");
}

function jobsOf(file, rec) {
  const ss = rec.stateSnapshot || {};
  const jobs = [];
  const dc = rec.discoverCase;
  if (dc) {
    const cands = Array.isArray(dc.candidates) ? dc.candidates : [];
    jobs.push({
      file, kind: "discover", ss, cands,
      prompt: buildDiscoverPrompt({
        boardSnapshot: ss, candidates: cands, source: dc.source || null,
        deckName: dc.deckName || "我方", oppInference: dc.oppInference || null, anchorLines: dc.anchorLines || "",
      }),
    });
  }
  for (const key of ["lethalCase", "greyCase"]) {
    const c = rec[key];
    if (!c) continue;
    const grey = key === "greyCase";
    const gc = rec.greyCase || {};
    const intel = intelOf(rec, ss);
    jobs.push({
      file, kind: grey ? "grey-freePlan" : "lethal-freePlan", grey, parser: "freePlan",
      prompt: buildFreePlanPrompt({
        boardSnapshot: ss, deckName: c.deckName || "", oppArchetype: c.oppArchetype || "",
        reviewEntries: c.reviewEntries || null, ledgerLines: intel,
        extraContext: grey ? { myDeck: gc.myDeck || null, myPlayed: gc.playedCards || null, oppDeckInference: gc.oppInference || null } : null,
      }),
    });
    const steps = rec.coachPlan && Array.isArray(rec.coachPlan.steps) ? rec.coachPlan.steps : [];
    const plan = steps.map((s) => s && s.name).filter(Boolean).join("→");
    const alt = (rec.guardAudit && rec.guardAudit.warnings && rec.guardAudit.warnings[0]) || "稳一手先解场/保命";
    jobs.push({
      file, kind: grey ? "grey-judge" : "lethal-judge", grey, parser: "judge",
      prompt: buildJudgePrompt({
        boardSnapshot: ss, intelSnippet: intel,
        lineCompare: { promptBlock: `【备选对比】A=${plan || "按推荐线"}；B=${alt}。` },
      }),
    });
  }
  return jobs;
}

function loadJobs() {
  const dir = path.join(ROOT, "bad-cases");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  const jobs = [];
  for (const f of files) {
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); }
    catch (e) { throw new Error(`${f}: JSON 读取失败 (${e.message})`); }
    jobs.push(...jobsOf(f, rec));
  }
  return jobs;
}

function runJob(client, j) {
  if (j.kind === "discover") {
    return client.generateDiscoverAdvice(j.prompt, { candidateCount: j.cands.length, candidates: j.cands, boardSnapshot: j.ss });
  }
  if (j.parser === "freePlan") return client.generateFreePlan(j.prompt);
  return client.generateCoachAdvice(j.prompt, null, { parseFn: (raw) => parseJudgeResponse(raw), format: JUDGE_JSON_SCHEMA });
}

async function main() {
  loadEnvFile(path.join(ROOT, ".env.local"));
  apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  const model = String(process.env.GEMINI_MODEL || process.env.COACH_MODEL || "").trim();
  const url = String(process.env.GEMINI_BASE_URL || process.env.COACH_BASE_URL || "").trim();
  let jobs = loadJobs();
  if (!jobs.length) {
    console.error("[eval:cloud] bad-cases/ 下没有可评测样本");
    process.exitCode = 1;
    return;
  }
  if (ONLY) {
    jobs = jobs.filter((j) => String(j.file || "").toLowerCase().includes(ONLY) || String(j.kind || "").toLowerCase().includes(ONLY));
    if (!jobs.length) {
      console.error(`[eval:cloud] --only=${ONLY} 未匹配到任何评测样本`);
      process.exitCode = 1;
      return;
    }
  }
  if (DRY) {
    for (const j of jobs) console.log(`[dry-run] ${j.file} ${j.kind} bytes=${bytes(j.prompt)}`);
    console.log(`[eval:cloud] total=0 ok=0 invalid_json=0 watch_out_hit=0 avg_latency_ms=0 total_tokens=0 prompts=${jobs.length}`);
    return;
  }
  if (!isUsableKey(apiKey)) {
    console.log("[eval:cloud] 未检测到可用的 GEMINI_API_KEY（请配置项目根目录 .env.local），跳过实调。");
    return;
  }
  const client = new GeminiClient({ apiKey, model, url });
  let total = 0, ok = 0, invalidJson = 0, watchHit = 0, latSum = 0, tokens = 0;
  const grey = new Map();
  for (const j of jobs) {
    const res = await runJob(client, j);
    total++;
    const advice = res && res.advice ? res.advice : null;
    const good = Boolean(res && res.ok && advice);
    const invalid = Boolean(res && (res.status === "invalid_format" || (res.ok && !advice)));
    if (good) ok++;
    if (invalid) invalidJson++;
    const lat = Number(res && res.latencyMs) || 0;
    latSum += lat;
    const u = (res && res.usage) || {};
    const used = (Number(u.inTok) || 0) + (Number(u.outTok) || 0);
    tokens += used;
    const watch = Boolean(advice && String(advice.watchOut || "").trim());
    if (watch) watchHit++;
    let gf = "", jobHit = false;
    if (j.grey) {
      const e = grey.get(j.file) || { hit: false };
      if (good && advice) {
        const txt = [advice.reason, advice.watchOut, advice.tradeoff].map((v) => String(v || "")).join(" ");
        jobHit = GREY_RE.test(txt);
        if (jobHit) e.hit = true;
      }
      grey.set(j.file, e);
      gf = good ? (jobHit ? " hit" : " miss") : "";
    }
    const err = res && res.error ? ` error=${safe(res.error)}` : "";
    const wl = j.kind === "discover" ? "n/a" : watch ? "hit" : "miss";
    console.log(`[eval:cloud] ${j.file} ${j.kind} ok=${good} status=${(res && res.status) || "unknown"} bytes=${bytes(j.prompt)} latency_ms=${lat} tokens=${used} watch_out=${wl}${gf}${err}`);
    if (good && advice && ((j.kind !== "discover" && !watch) || (j.grey && !jobHit))) {
      const cl = (v, n) => safe(String(v == null ? "" : v).replace(/\s+/g, " ").trim()).slice(0, n);
      console.log(`[eval:cloud]   detail reason=${cl(advice.reason, 60)} watchOut=${cl(advice.watchOut, 40)} tradeoff=${cl(advice.tradeoff, 40)}`);
    }
  }
  const avg = total ? Math.round(latSum / total) : 0;
  const greyHit = [...grey.values()].filter((v) => v.hit).length;
  console.log(`[eval:cloud] total=${total} ok=${ok} invalid_json=${invalidJson} watch_out_hit=${watchHit} avg_latency_ms=${avg} total_tokens=${tokens}`);
  if (grey.size) console.log(`[eval:cloud] grey_semantic_hit=${greyHit}/${grey.size}`);
  if (invalidJson || total !== ok) console.error(`[eval:cloud] 异常：ok=${ok}/${total} invalid_json=${invalidJson}`);
  process.exitCode = invalidJson > 0 || total !== ok || greyHit < grey.size ? 1 : 0;
}

main().catch((e) => {
  console.error(`[eval:cloud] 失败：${safe((e && e.message) || e)}`);
  process.exitCode = 1;
});
