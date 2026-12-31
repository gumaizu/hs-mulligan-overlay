"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { resolveDefaultDir } = require("./badCaseCapture");
const { SEVERITY } = require("./blunderDetector");
const TIP = { missed_lethal: "错斩：算满斩杀线", missed_defense: "漏防：先保命", major_throw: "优先最优解" };
const BAD = /^(空过未打|空过|无|直伤|场攻全走脸|解牌|嘲讽|贪铺场|铺场|错序|最优解|场攻|打脸|解场|保命|走脸)$/;
const DIRTY_CARD_RE = /[（()）[\]【】「」：:;；。！？!?]|(?:本回合|回合末|对手|我方|仍有|可斩|场攻|斩杀|血量|\d+\s*[血费攻])/;
const arr = (v) => (Array.isArray(v) ? v : []);
const clean = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s+/g, " ").trim();
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const hash16 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 16);
const stamp = (d) => { const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

function normalizeMode(...values) {
  // 只有未提供的字段才向下查找，显式 null 保留未知归属。
  const mode = values.find(v => v !== undefined);
  return typeof mode === "boolean" ? mode : null;
}
function dedupeKeys({ isArena, gameKey, turn, type, signature }) {
  return [
    gameKey && turn > 0 ? `${isArena}|${gameKey}|${turn}|${type}` : "",
    signature ? `${isArena}|${signature}|${type}` : "",
  ];
}
function cardNames(list) {
  return arr(list)
    .map((c) => clean(c && typeof c === "object" ? c.name || c.cardName : c))
    .filter((s) => s && s.length <= 14 && !BAD.test(s) && !DIRTY_CARD_RE.test(s));
}
function normalize(raw, ctx) {
  if (!raw || typeof raw !== "object") return null;
  const type = clean(raw.blunderType || raw.kind || raw.type);
  if (!type) return null;
  const sv = raw.severity != null ? Number(raw.severity) : SEVERITY[type];
  const turn = Math.max(0, Math.floor(num(raw.turn != null ? raw.turn : raw.displayTurn)));
  const parts = clean(raw.detail || "").split(/\s*[；;]\s*/), head = parts[0] || "";
  // 实际/最优之间用带空格的 " → "，多张牌内部用无空格 "→"，优先按前者拆，避免实际出牌混进最优线
  const ab = /\s(?:→|->)\s/.test(head) ? head.split(/\s+(?:→|->)\s+/) : head.split(/\s*(?:→|->)\s*/);
  const actualPlay = clean(raw.actualPlay ?? ab[0]);
  const bestPlay = clean(raw.bestPlay ?? (head === actualPlay ? "" : ab.slice(1).join("→")));
  const tip = clean(raw.tip || raw.note || parts.slice(1).join("；")) || TIP[type] || "高危失误";
  const gameKey = clean(raw.gameKey || raw.matchKey || raw.key || raw.fingerprint || ctx.gameKey);
  const sigIn = clean(raw.signature || raw.dedupeKey), hasKey = Boolean(gameKey && turn > 0);
  if (!hasKey && !sigIn) return null;
  const mn = raw.mana && typeof raw.mana === "object" ? raw.mana : null;
  const mana = mn && (Number.isFinite(Number(mn.avail)) || Number.isFinite(Number(mn.max))) ? { avail: num(mn.avail), max: num(mn.max) } : null;
  return {
    type, severity: Number.isFinite(sv) ? sv : 0, turn, gameKey, actualPlay, bestPlay, tip, mana,
    isArena: normalizeMode(ctx.isArena, raw.isArena, raw.stateSnapshot?.isArena),
    signature: sigIn || hash16(`${gameKey}|${turn}|${type}`),
    oppCls: clean(raw.oppCls || raw.classZh || raw.oppClassZh || ctx.oppCls),
    hand: cardNames(raw.stateSnapshot?.me?.hand ?? raw.hand),
    steps: cardNames(bestPlay.split(/\s*(?:→|->|、|,|，|\+)\s*/)).slice(0, 6),
  };
}
function extract(r) {
  try {
    if (!r) return [];
    if (Array.isArray(r)) return r.map((item) => normalize(item, {})).filter(Boolean);
    if (typeof r !== "object") return [];
    const ctx = { gameKey: clean(r.gameKey || r.matchKey || r.key || r.gameId || (r.game && (r.game.key || r.game.gameKey))), oppCls: clean(r.oppClassZh || (r.game && r.game.oppClassZh)) };
    ctx.isArena = r.isArena === undefined ? r.game?.isArena : r.isArena;
    const list = [...arr(r.blunders), ...arr(r.localIssues), ...arr(r.review && r.review.blunders), ...arr(r.game && (r.game.blunders || r.game.localIssues))];
    if (!list.length && (r.kind || r.type || r.blunderType)) list.push(r);
    const out = [];
    for (const raw of list) { const n = normalize(raw, ctx); if (n) out.push(n); }
    return out;
  } catch (_) { return []; }
}
function loadIdx(dir) {
  const keys = new Set(), sigs = new Set();
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /\.json$/i.test(n)).slice(0, 300); } catch (_) { return { keys, sigs }; }
  for (const name of names) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (!rec || typeof rec !== "object") continue;
      const bl = rec.blunder || {}, type = clean(rec.blunderType || bl.kind);
      if (!type) continue;
      const gk = clean(rec.gameKey || rec.matchKey), sn = rec.stateSnapshot || {};
      const turn = Math.floor(num(rec.turn != null ? rec.turn : sn.displayTurn != null ? sn.displayTurn : sn.turn));
      const [k1, k2] = dedupeKeys({
        isArena: normalizeMode(sn.isArena), gameKey: gk, turn, type, signature: clean(rec.signature),
      });
      if (k1) keys.add(k1);
      if (k2) sigs.add(k2);
    } catch (_) {}
  }
  return { keys, sigs };
}
function toRecord(b, now) {
  return {
    timestamp: now.toISOString(), source: "auto_blunder", blunderType: b.type, severity: b.severity,
    signature: b.signature, gameKey: b.gameKey, turn: b.turn,
    stateSnapshot: {
      isArena: b.isArena,
      displayTurn: b.turn, turn: b.turn, me: { hand: b.hand.map((name) => ({ name })), ...(b.mana ? { mana: b.mana } : {}) }, opp: { classZh: b.oppCls },
    },
    coachPlan: { status: "auto_blunder", steps: b.steps.map((name) => ({ kind: "play", name, text: "打出 " + name })) },
    guardAudit: { severity: "warn", warnings: [b.steps.length ? `${b.tip}：${b.steps[0]}` : b.tip] },
    note: b.tip,
    blunder: { kind: b.type, severity: b.severity, turn: b.turn, actualPlay: b.actualPlay, bestPlay: b.bestPlay, tip: b.tip },
  };
}
function autoCapturePostGameBlunders(input, options = {}) {
  const res = { captured: 0, skippedDuplicate: 0, skippedLowSeverity: 0, files: [] };
  try {
    const o = options || {};
    const maxPerGame = Math.max(1, Math.floor(Number(o.maxPerGame)) || 3);
    const minSeverity = Number.isFinite(Number(o.minSeverity)) ? Number(o.minSeverity) : 2;
    const hot = [];
    for (const b of extract(input)) { if (b.severity < minSeverity) res.skippedLowSeverity++; else hot.push(b); }
    hot.sort((a, b) => b.severity - a.severity || b.turn - a.turn);
    const dir = o.dir ? path.resolve(String(o.dir)) : resolveDefaultDir(), idx = loadIdx(dir), now = new Date();
    let seq = 0;
    for (const b of hot.slice(0, maxPerGame)) {
      try {
        const [k1, k2] = dedupeKeys(b);
        if ((k1 && idx.keys.has(k1)) || (k2 && idx.sigs.has(k2))) { res.skippedDuplicate++; continue; }
        fs.mkdirSync(dir, { recursive: true });
        const base = `${stamp(now)}-auto-${b.type}-${b.signature || "x"}`;
        let file = path.join(dir, `${base}.json`);
        while (fs.existsSync(file)) file = path.join(dir, `${base}-${++seq}.json`);
        fs.writeFileSync(file, JSON.stringify(toRecord(b, now), null, 2), { encoding: "utf8", flag: "wx" });
        if (k1) idx.keys.add(k1);
        idx.sigs.add(k2);
        res.files.push(file);
        res.captured++;
      } catch (_) {}
    }
    return res;
  } catch (_) { return res; }
}
module.exports = { autoCapturePostGameBlunders };
