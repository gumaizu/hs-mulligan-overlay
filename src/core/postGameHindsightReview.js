"use strict";
const { sanitizePromptText } = require("./promptContextPacker");
const { resolveCardNameZh } = require("./cardNameResolver");
const { clip, resultZh, buildCard, toPostGameReviewView } = require("./postGameReviewView");
const { autoCapturePostGameBlunders } = require("./autoBlunderCapture");
const { boardSnapshotToFeatures, buildWinRateCurve, mergeSoftCrashTurningPoints } = require("./winRateCurveReview");
const MAX_TURNING_POINTS = 3, MIN_SWING = 4, HINDSIGHT_TIMEOUT_MS = 9000;
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const rawLabel = (c) => (c == null ? "" : typeof c === "string" ? c.trim() : String(c.name || c.cardId || c.entityName || "").trim());
const idLike = (s) => /^[A-Za-z0-9]+_[A-Za-z0-9_]+$/.test(s);
const label = (c) => {
  try {
    if (c == null) return "";
    if (typeof c === "string") {
      const s = c.trim();
      return idLike(s) ? resolveCardNameZh(s) || s : s;
    }
    const id = c.cardId != null ? String(c.cardId).trim() : "";
    const name = c.name != null ? String(c.name).trim() : "";
    if (name && !idLike(name)) return name;
    const key = id || name;
    if (key) {
      const resolved = resolveCardNameZh(key);
      if (resolved && resolved !== key) return resolved;
    }
    return String(name || c.entityName || id || "").trim();
  } catch (_) {
    return rawLabel(c);
  }
};
const names = (arr) => (Array.isArray(arr) ? arr : []).map(label).filter(Boolean);
const stripPlayVerb = (arr) => (Array.isArray(arr) ? arr : []).map((s) => String(s || "").replace(/^\s*打出\s*/, ""));
const recPlaysOf = (t) => {
  if (!t) return [];
  if (Array.isArray(t.aiPlays)) return names(t.aiPlays);
  const ps = t.playSuggestion || t.aiRecommendation;
  if (!ps || typeof ps !== "object") return [];
  const plan = ps.plan && Array.isArray(ps.plan.plays) ? ps.plan.plays : Array.isArray(ps.plays) ? ps.plays : null;
  if (plan) return names(plan);
  return names(stripPlayVerb(ps.steps));
};
const recSummaryOf = (t) => {
  if (!t) return "";
  if (t.aiSummary) return String(t.aiSummary);
  const ps = t.playSuggestion || t.aiRecommendation;
  return ps && typeof ps === "object" && ps.summary ? String(ps.summary) : "";
};
const isDivergentTurn = (t) => {
  const ai = recPlaysOf(t);
  if (!ai.length) return false;
  return ai.join("|") !== names(t.myPlays).join("|");
};
const sumAtk = (ms) => (Array.isArray(ms) ? ms : []).reduce((s, m) => (m && (m.hp != null ? num(m.hp, 1) : m.health != null ? num(m.health) - num(m.damage) : 1) > 0 ? s + Math.max(0, num(m.atk)) : s), 0);

function createHindsightCollector() {
  const turnMap = new Map();
  let turnFeatures = new Map(), oppSeen = new Map(), oppArch = "";
  const ensure = (turn) => {
    let r = turnMap.get(turn);
    if (!r) { r = { turn, myHp: 30, oppHp: 30, myAtk: 0, oppAtk: 0, myHand: [], myPlays: [], oppPlays: [], aiPlays: [], aiSummary: "" }; turnMap.set(turn, r); }
    return r;
  };
  const recordPlay = (play) => { const n = label(play); if (n) ensure(Math.max(1, Number(play.turn) || 1)).myPlays.push(n); };
  const recordSnapshot = (snap, tactical = null) => {
    if (!snap || !snap.active || snap.phase !== "IN_GAME") return;
    const bs = snap.boardSnapshot;
    if (!bs || !bs.active) return;
    const turnNo = Math.max(1, Number(bs.displayTurn || snap.displayTurn || bs.turn) || 1), r = ensure(turnNo);
    if (!turnFeatures.has(turnNo)) turnFeatures.set(turnNo, boardSnapshotToFeatures(bs));
    const ps = tactical && tactical.playSuggestion;
    if (ps && typeof ps === "object") {
      const ai = recPlaysOf({ playSuggestion: ps });
      if (!r.aiPlays.length && ai.length) {
        r.aiPlays = ai;
        r.aiSummary = ps.summary ? String(ps.summary) : "";
      }
    }
    const me = bs.me || {}, opp = bs.opp || {}, o = snap.opponent || {};
    r.myHp = Math.max(0, num(me.hp, 30)) + num(me.armor);
    r.oppHp = Math.max(0, num(opp.hp, 30)) + num(opp.armor);
    r.myAtk = sumAtk(me.minions); r.oppAtk = sumAtk(opp.minions);
    if (Array.isArray(me.hand) && me.hand.length) r.myHand = names(me.hand.slice(0, 10));
    for (const c of Array.isArray(o.playedCards) ? o.playedCards : []) {
      const n = label(c), k = String((c && c.cardId) || n);
      if (k && !oppSeen.has(k)) { oppSeen.set(k, { cardId: String((c && c.cardId) || ""), name: n }); r.oppPlays.push(n); }
    }
    if (snap.isArena) { oppArch = ""; return; }
    const pred = o.prediction?.best?.archetype, inf = snap.oppDeckInference;
    if (pred) oppArch = String(pred);
    if (inf?.topArchetype?.name && num(inf.confidence) >= 0.4) oppArch = String(inf.topArchetype.name);
  };
  const buildGame = (payload, extra = {}) => {
    const turns = Array.from(turnMap.values()).sort((a, b) => a.turn - b.turn).map((t) => ({ ...t, myHand: t.myHand.slice(), myPlays: t.myPlays.slice(), oppPlays: t.oppPlays.slice(), aiPlays: (t.aiPlays || []).slice() }));
    const result = payload && payload.result ? String(payload.result) : "unknown", last = turns.length ? turns[turns.length - 1].turn : 0;
    const oppLethalTrace = [];
    for (let i = 1; i < turns.length; i++) {
      const prev = turns[i - 1], cur = turns[i], before = num(prev.myHp, 30), after = num(cur.myHp, before);
      if (after < before) oppLethalTrace.push({ turn: cur.turn, myHpBefore: before, myHpAfter: after, oppVisibleAtk: num(prev.oppAtk), oppPlays: (cur.oppPlays || []).slice(0, 5) });
    }
    if (!oppLethalTrace.length && turns.length) {
      const t0 = turns[0], hp = num(t0.myHp, 30);
      if (hp < 30) oppLethalTrace.push({ turn: t0.turn, myHpBefore: 30, myHpAfter: hp, oppVisibleAtk: 0, oppPlays: (t0.oppPlays || []).slice(0, 5) });
    }
    const key = String((payload && payload.fingerprint) || `game:${last}:${result}`);
    const winRateCurve = buildWinRateCurve(turns.map((t) => ({ turn: t.turn, features: turnFeatures.get(t.turn) })), { gameKey: `hindsight:${key}` });
    return { key, result, winRateCurve, isArena: extra.isArena,
      finalTurn: Math.max(0, num(payload && payload.turns, last) || last),
      myClassZh: String((payload && payload.friendlyClassZh) || extra.myClassZh || ""),
      oppClassZh: String((payload && payload.oppClassZh) || extra.oppClassZh || ""),
      myDeckName: String(extra.myDeckName || ""), oppArchetype: extra.isArena ? "" : String(extra.oppArchetype ?? oppArch),
      oppRevealed: Array.from(oppSeen.values()),
      localIssues: Array.isArray(extra.localIssues) ? extra.localIssues.slice(0, 6) : [], turns, oppLethalTrace,
    };
  };
  return { recordPlay, recordSnapshot, buildGame, reset: () => { turnMap.clear(); turnFeatures = new Map(); oppSeen = new Map(); oppArch = ""; } };
}

function nextDrawOf(turns, idx) {
  const cur = turns[idx], next = turns[idx + 1];
  if (!cur || !next) return [];
  if (Array.isArray(next.drawn) && next.drawn.length) return names(next.drawn).slice(0, 4);
  const old = new Set(names(cur.myHand)), played = new Set(names(cur.myPlays)), out = [];
  for (const n of names(next.myHand)) if (n && !old.has(n) && !played.has(n) && !out.includes(n)) out.push(n);
  return out.slice(0, 4);
}

function oppKeysOf(turns, idx, game) {
  const out = [];
  const push = (c) => { const n = label(c); if (n && !out.includes(n) && out.length < 6) out.push(n); };
  for (let k = idx; k <= idx + 2 && k < turns.length; k++) for (const c of turns[k].oppPlays || []) push(c);
  for (const c of Array.isArray(game && game.oppRevealed) ? game.oppRevealed : []) push(c);
  return out;
}

function extractTurningPoints(game) {
  const byTurn = new Map();
  for (const t of Array.isArray(game && game.turns) ? game.turns : []) {
    if (t) { const turn = Math.max(1, num(t.turn, byTurn.size + 1)); byTurn.set(turn, { ...t, turn }); }
  }
  const turns = Array.from(byTurn.values()).sort((a, b) => a.turn - b.turn);
  if (!turns.length) return [];
  const recMode = turns.some((t) => recPlaysOf(t).length > 0);
  const cands = [];
  let prevScore = 0, prevMy = 30, prevOpp = 30;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i], myHp = num(t.myHp, 30), oppHp = num(t.oppHp, 30), myAtk = num(t.myAtk), oppAtk = num(t.oppAtk);
    const score = oppHp - myHp + (myAtk - oppAtk) * 2;
    const swing = Math.round(Math.abs(score - prevScore) + (Math.abs(oppHp - prevOpp) + Math.abs(myHp - prevMy)) * 0.5);
    prevScore = score; prevMy = myHp; prevOpp = oppHp;
    const aiPlays = recPlaysOf(t), divergent = isDivergentTurn(t);
    if (recMode && !divergent) continue;
    cands.push({ index: i, turn: t.turn, swing, myHp, oppHp, myAtk, oppAtk, myPlays: names(t.myPlays), oppPlays: names(t.oppPlays), aiPlays, aiSummary: recSummaryOf(t), divergent });
  }
  if (!cands.length) return [];
  const ranked = cands.slice().sort((a, b) => b.swing - a.swing || b.turn - a.turn).slice(0, MAX_TURNING_POINTS);
  const picked = (recMode ? ranked : ranked.filter((c, i) => c.swing >= MIN_SWING || i === 0)).sort((a, b) => a.turn - b.turn);
  const finalTurn = num(game && game.finalTurn, turns[turns.length - 1].turn);
  const withMeta = (c, index) => ({ ...c, nextDraw: nextDrawOf(turns, index), oppKeyCards: oppKeysOf(turns, index, game || {}),
    oppArchetype: String((game && game.oppArchetype) || ""), result: String((game && game.result) || "unknown"), finalTurn });
  const out = picked.map((c) => withMeta(c, c.index));
  return mergeSoftCrashTurningPoints(out, game || {}, (turn) => {
    const index = turns.findIndex((t) => t.turn === turn), t = turns[index] || {};
    return index < 0 ? null : withMeta(cands.find((x) => x.turn === turn) || { index, turn, swing: 0, myHp: num(t.myHp, 30), oppHp: num(t.oppHp, 30), myAtk: num(t.myAtk), oppAtk: num(t.oppAtk), myPlays: names(t.myPlays), oppPlays: names(t.oppPlays), aiPlays: recPlaysOf(t), aiSummary: recSummaryOf(t), divergent: isDivergentTurn(t) }, index);
  });
}

function buildHindsightPrompt(game, points) {
  const g = game || {}, pts = Array.isArray(points) && points.length ? points : extractTurningPoints(g);
  const turns = Array.isArray(g.turns) ? g.turns : [], last = turns.length ? turns[turns.length - 1] : null;
  const finalTurn = num(g.finalTurn, last ? last.turn : 0), rz = resultZh(g.result), arch = String(g.oppArchetype || "");
  const lines = [
    "赛后复盘：整局上帝视角时间线。",
    `【概况】${rz} T${finalTurn}｜我${g.myClassZh || "?"}/${g.myDeckName || "?"}｜敌${g.oppClassZh || "?"}/${arch || "未识别"}｜终局我${num(last && last.myHp, 30)}/敌${num(last && last.oppHp, 30)}`,
    "【转折点】",
  ];
  pts.forEach((p, i) => {
    const ai = Array.isArray(p.aiPlays) && p.aiPlays.length
      ? `AI推荐:${p.aiPlays.join("、")}${p.aiSummary ? `（${p.aiSummary}）` : ""}；`
      : "";
    const soft = p.softCrash && Number.isFinite(Number(p.winRateDrop)) ? `【软崩盘】胜率${Math.round(num(p.winRateBefore) * 100)}%→${Math.round(num(p.winRateAfter) * 100)}%(-${Math.round(num(p.winRateDrop) * 100)}pt)；` : "";
    lines.push(
      `${i + 1}. T${p.turn} 我${p.myHp}血/攻${p.myAtk}，敌${p.oppHp}血/攻${p.oppAtk}；${ai}实际出:${(p.myPlays || []).join("、") || "无"}；敌出:${(p.oppPlays || []).join("、") || "无"}。` +
      soft + `【事后】下回合抽:${(p.nextDraw || []).join("、") || "无"}；敌关键牌:${(p.oppKeyCards || []).join("、") || "无"}；敌最终形态:${arch || "未识别"}；结果:${rz}(T${finalTurn})。`
    );
  });
  if (pts.some((p) => p && p.softCrash)) lines.push("【软崩盘约束】标注回合胜率跌≥15%，一致回合也请复盘。");
  lines.push(
    "【纠错约束】玩家通常信任并采纳AI建议；一旦玩家放弃AI推荐改打其他打法，大概率是AI建议存在缺陷。",
    "请仅聚焦上述分歧回合进行自我反思，排查是否漏看牌面机制、错判斩杀/解场或误卖核心组件，并提炼简短可复用的纠错教训；一致回合勿写逐回合“合理”评语。",
    "【要求】事后视角点评：区分「当时合理决策」与「真正导致输/险输的关键伏笔」，勿用事后信息苛责。只输出纯JSON：",
    '{"summary":"总评","points":[{"turn":1,"verdict":"合理/失误/关键伏笔","reason":"原因","lesson":"教训"}]}'
  );
  return sanitizePromptText(lines.join("\n"));
}

function normalizeReview(obj) {
  if (!obj || typeof obj !== "object") return null;
  const summary = clip(obj.summary || "", 160);
  const points = (Array.isArray(obj.points) ? obj.points : []).filter((p) => p && typeof p === "object").slice(0, MAX_TURNING_POINTS)
    .map((p) => ({ turn: num(p.turn), verdict: clip(p.verdict || "", 24), reason: clip(p.reason || "", 180), lesson: clip(p.lesson || "", 120) }))
    .filter((p) => p.reason || p.verdict || p.lesson);
  return summary || points.length ? { summary, points } : null;
}

function parseHindsightResponse(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return normalizeReview(raw);
  const s = String(raw == null ? "" : raw).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i), body = fence ? fence[1] : s;
  const a = body.indexOf("{"), b = body.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return normalizeReview(JSON.parse(body.slice(a, b + 1))); } catch { return null; }
}

async function runPostGameHindsightReview({ game = null, cloudClient = null, seenKeys = null, timeoutMs = HINDSIGHT_TIMEOUT_MS, autoCapture = true, badCasesDir = null } = {}) {
  const g = game && typeof game === "object" ? game : {}, key = String(g.key || "");
  if (seenKeys && key) {
    if (seenKeys.has(key)) return { ok: false, source: "local", status: "already_reviewed", gameKey: key, result: String(g.result || "unknown"), finalTurn: num(g.finalTurn), turningPoints: [], review: null, card: "" };
    seenKeys.add(key);
  }
  const points = extractTurningPoints(g), prompt = buildHindsightPrompt(g, points);
  const base = { gameKey: key, isArena: g.isArena, result: String(g.result || "unknown"), finalTurn: num(g.finalTurn), myClassZh: String(g.myClassZh || ""), oppClassZh: String(g.oppClassZh || ""), myDeckName: String(g.myDeckName || ""), oppArchetype: String(g.oppArchetype || ""), turningPoints: points, prompt, localIssues: Array.isArray(g.localIssues) ? g.localIssues : [], oppLethalTrace: Array.isArray(g.oppLethalTrace) ? g.oppLethalTrace.slice(0, 20) : [] };
  const finish = (patch) => {
    const out = { ...base, ...patch };
    out.card = buildCard(out);
    try {
      if (autoCapture) autoCapturePostGameBlunders(out, badCasesDir ? { dir: badCasesDir } : {});
    } catch (_) {}
    return out;
  };
  const hasRec = (Array.isArray(g.turns) ? g.turns : []).some((t) => recPlaysOf(t).length > 0);
  if (!points.length && hasRec) return finish({ ok: false, source: "local", status: "no_divergence", review: null });
  const canCloud = cloudClient && typeof cloudClient.generatePostGameReview === "function" && Boolean(cloudClient.configured);
  if (!canCloud) return finish({ ok: false, source: "local", status: "not_configured", review: null });
  let res = null;
  try { res = await cloudClient.generatePostGameReview(prompt, { timeoutMs }); }
  catch (err) { res = { ok: false, status: "error", error: String((err && err.message) || err || "request failed") }; }
  if (res && res.ok && res.advice) {
    const review = parseHindsightResponse(res.advice);
    if (review) return finish({ ok: true, source: "gemini", status: "ready", review });
    return finish({ ok: false, source: "local", status: "invalid_format", error: "invalid hindsight review", review: null });
  }
  const failStatus = res && res.ok ? "invalid_format" : String((res && res.status) || "error");
  return finish({ ok: false, source: "local", status: failStatus, error: String((res && res.error) || ""), review: null });
}

module.exports = { HINDSIGHT_TIMEOUT_MS, createHindsightCollector, extractTurningPoints, buildHindsightPrompt, parseHindsightResponse, runPostGameHindsightReview, toPostGameReviewView };
