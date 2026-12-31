"use strict";
// 错题本避坑：读 bad-cases/ 召回教训；永不抛错。
const fs = require("fs");
const path = require("path");
const { resolveDefaultDir } = require("./badCaseCapture");
const arr = (v) => (Array.isArray(v) ? v : []);
const clean = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s+/g, " ").trim();
const clip = (s, max) => {
  if (!Number.isFinite(max) || max <= 0) return "";
  const str = String(s == null ? "" : s);
  return str.length <= max ? str : max === 1 ? "…" : str.slice(0, max - 1) + "…";
};
const snapOf = (s) => (s && typeof s === "object" ? (s.boardSnapshot && typeof s.boardSnapshot === "object" ? s.boardSnapshot : s) : {});
function handOf(state) {
  const snap = snapOf(state);
  const me = snap.me && typeof snap.me === "object" ? snap.me : {};
  const out = [];
  for (const c of arr(me.hand).concat(arr(snap.hand))) {
    const n = clean(c && typeof c === "object" ? c.name || c.cardName || c.cardId : c);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
function metaOf(state) {
  const snap = snapOf(state);
  const opp = snap.opp && typeof snap.opp === "object" ? snap.opp : {};
  return {
    isArena: state?.isArena ?? snap.isArena,
    turn: Math.max(0, Math.floor(Number(snap.displayTurn || snap.turn) || 0)),
    cls: clean(opp.classZh || opp.heroClass || snap.opponentClassZh || snap.oppClass),
  };
}
function stepCard(st) {
  if (!st) return null;
  if (typeof st === "string") {
    const s = clean(st).replace(/^\d+\s*[.、)]\s*/, "");
    const m = /^(?:打出|使用|施放|play|use)\s*(.+)$/i.exec(s);
    const ref = m ? m[1].split(/\s*(?:→|->|：|:)\s*/)[0].trim() : "";
    return ref ? { name: ref, label: s } : null;
  }
  if (typeof st !== "object") return null;
  const kind = clean(st.kind || st.type).toLowerCase();
  if (kind && !/^(play|use|forge|trade)$/.test(kind)) return null;
  const name = clean(st.name || st.cardName || st.entityName || st.card || st.ref || st.cardId);
  return name ? { name, label: clean(st.text) || "打出 " + name } : null;
}
const CASE_CACHE = new Map();
const MAX_CACHE = 120;
const TAG_LABEL = {
  poisonous: "剧毒",
  taunt: "嘲讽",
  shield: "圣盾",
  secret: "奥秘",
  lethal: "错斩",
  defense: "漏防",
  overflow: "爆牌",
};
function sceneTagsOf(state, extraText = "") {
  const tags = new Set();
  const snap = snapOf(state);
  const me = snap.me && typeof snap.me === "object" ? snap.me : {};
  const opp = snap.opp && typeof snap.opp === "object" ? snap.opp : {};
  for (const m of arr(opp.minions)) {
    if (!m || typeof m !== "object") continue;
    if (m.poisonous) tags.add("poisonous");
    if (m.taunt && !m.stealth && !m.dormant) tags.add("taunt");
    if (m.shield || m.divineShield) tags.add("shield");
  }
  if (arr(opp.secrets).length > 0) tags.add("secret");
  const myEffHp = (Number(me.hp) || 30) - (Number(me.damage) || 0) + (Number(me.armor) || 0);
  if (myEffHp > 0 && myEffHp <= 12) tags.add("defense");
  if (arr(me.hand).length >= 9) tags.add("overflow");
  const t = clean(extraText);
  if (t) {
    if (/剧毒|poisonous/i.test(t)) tags.add("poisonous");
    if (/嘲讽|taunt/i.test(t)) tags.add("taunt");
    if (/圣盾|shield/i.test(t)) tags.add("shield");
    if (/奥秘|secret/i.test(t)) tags.add("secret");
    if (/错斩|可斩杀|missed_lethal|lethal/i.test(t)) tags.add("lethal");
    if (/漏防|防斩杀|保命|missed_defense/i.test(t)) tags.add("defense");
    if (/爆牌|满手|overflow/i.test(t)) tags.add("overflow");
  }
  return tags;
}
function parseCase(rec) {
  if (!rec || typeof rec !== "object") return null;
  const isAuto = rec.source === "auto_blunder";
  const plan = rec.coachPlan && typeof rec.coachPlan === "object" ? rec.coachPlan : {};
  const steps = arr(plan.steps).length ? plan.steps : arr(plan.actions);
  const cards = [];
  for (const st of steps) {
    const c = stepCard(st);
    if (c && !cards.some((x) => x.name === c.name)) cards.push(c);
  }
  const bl = rec.blunder && typeof rec.blunder === "object" ? rec.blunder : {};
  if (isAuto) {
    for (const src of [bl.bestPlay, bl.actualPlay, rec.bestPlay, rec.actualPlay]) {
      for (const tok of clean(src).split(/\s*(?:→|->|、|,|，|\+)\s*/)) {
        const n = clean(tok);
        if (!n || n.length > 14 || /^(空过未打|空过|无|直伤|场攻全走脸|解牌|嘲讽)$/.test(n)) continue;
        if (!cards.some((x) => x.name === n)) cards.push({ name: n, label: "打出 " + n });
      }
    }
  }
  if (!cards.length) return null;
  const guard = rec.guardAudit && typeof rec.guardAudit === "object" ? rec.guardAudit : {};
  const warns = arr(guard.warnings).map(clean).filter(Boolean);
  const tip = clean(rec.note || bl.tip);
  if (isAuto && !warns.length && tip) warns.push(`${tip}：${cards[0].name}`);
  const hit = warns.length ? cards.filter((c) => warns.some((w) => w.includes(c.name))) : [];
  const { turn, cls, isArena } = metaOf(rec.stateSnapshot);
  const type = clean(rec.blunderType || bl.kind || (isAuto ? "blunder" : ""));
  const sig = clean(rec.signature || bl.signature);
  const tags = Array.from(sceneTagsOf(rec.stateSnapshot, `${type} ${tip} ${warns.join(" ")}`));
  return { isAuto, isArena, bestPlay: clean(bl.bestPlay || rec.bestPlay), actualPlay: clean(bl.actualPlay || rec.actualPlay), cards: hit.length ? hit : cards, warns, turn, cls, type, sig, tags };
}
const handHas = (hand, name) => hand.some((h) => h === name || h.includes(name) || name.includes(h));
function scoreCase(c, hand, cur, curTags) {
  let hits = 0;
  for (const card of c.cards) if (handHas(hand, card.name)) hits++;
  const matchedTags = [];
  if (curTags && c.tags && c.tags.length && (c.warns.length > 0)) {
    for (const tag of c.tags) if (curTags.has(tag)) matchedTags.push(tag);
  }
  if (!hits && !matchedTags.length) return { score: 0, cardHit: false, matchedTags: [] };
  let s = hits * 10 + matchedTags.length * 4;
  if (c.turn > 0 && c.turn <= 3 && cur.turn > 0 && cur.turn <= 3) s += 2;
  if (c.cls && cur.cls && c.cls === cur.cls) s += 3;
  return { score: s, cardHit: hits > 0, matchedTags };
}
function listFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e || e.isDirectory() || !/\.json$/i.test(e.name || "")) continue;
    const full = path.join(dir, e.name);
    try {
      const st = fs.statSync(full);
      out.push({ full, name: e.name, mtime: st.mtimeMs || 0, size: st.size || 0 });
    } catch (_) {}
  }
  out.sort((a, b) => b.mtime - a.mtime || String(b.name).localeCompare(String(a.name)));
  return out.slice(0, 30);
}
function readParsedCase(f) {
  const cached = CASE_CACHE.get(f.full);
  if (cached && cached.mtime === f.mtime && cached.size === f.size) return cached.parsed;
  let parsed = null;
  try { parsed = parseCase(JSON.parse(fs.readFileSync(f.full, "utf8"))); } catch (_) { parsed = null; }
  if (CASE_CACHE.size >= MAX_CACHE) CASE_CACHE.delete(CASE_CACHE.keys().next().value);
  CASE_CACHE.set(f.full, { mtime: f.mtime, size: f.size, parsed });
  return parsed;
}
function formatBadCaseLessonsSnippet(state, opts = {}) {
  try {
    const o = opts && typeof opts === "object" ? opts : {};
    const mi = Math.floor(Number(o.maxItems));
    const lim = Number.isFinite(mi) && mi > 0 ? Math.min(5, mi) : 2;
    const mc = Number(o.maxChars);
    const cap = Number.isFinite(mc) && mc > 0 ? Math.floor(mc) : 200;
    const pre = "历史错题避坑: ";
    if (cap <= pre.length) return "";
    const hand = handOf(state);
    if (!hand.length) return "";
    const cur = metaOf(state);
    if (typeof cur.isArena !== "boolean") return "";
    const curTags = sceneTagsOf(state);
    const dir = o.dir ? path.resolve(String(o.dir)) : resolveDefaultDir();
    let files;
    try { files = listFiles(dir); } catch (_) { return ""; }
    const sc = [];
    for (const f of files) {
      const c = readParsedCase(f);
      if (!c || c.isArena !== cur.isArena) continue;
      const res = scoreCase(c, hand, cur, curTags);
      if (res.score > 0) sc.push({ ...res, c });
    }
    if (!sc.length) return "";
    sc.sort((a, b) => b.score - a.score);
    const its = [], seen = new Set();
    for (const { c, cardHit, matchedTags } of sc) {
      if (its.length >= lim) break;
      const dk = c.type ? `${c.type}|${c.sig || c.cards.map((x) => x.name).join(",")}` : "";
      if (dk) { if (seen.has(dk)) continue; seen.add(dk); }
      const who = (c.turn > 0 ? "T" + c.turn : "") + (c.cls ? "对" + c.cls : "");
      if (cardHit) {
        const m = c.cards.find((x) => handHas(hand, x.name)) || c.cards[0];
        const w = c.warns.find((x) => x.includes(m.name)) || c.warns[0] || "";
        let reason = w;
        const cut = w.lastIndexOf("：");
        if (cut > 0 && w.slice(cut + 1).includes(m.name)) reason = w.slice(0, cut);
        const tail = reason ? "(" + clip(reason, 40) + ")" : "";
        if (c.isAuto) {
          its.push(c.bestPlay
            ? `${who}曾漏打最优解「${clip(c.bestPlay, 28)}」${tail}，同类局面优先考虑。`
            : `${who}曾有高危失误涉及「${clip(m.label || "打出 " + m.name, 24)}」${tail}，同类局面先核对再操作。`);
        } else {
          its.push(`${who}曾误荐「${clip(m.label || "打出 " + m.name, 24)}」${tail}，已被否定，同类局面严禁重犯，无合适牌可空过。`);
        }
      } else {
        const tagText = matchedTags.slice(0, 2).map((t) => TAG_LABEL[t] || t).join("/");
        const reason = c.warns[0] || "";
        its.push(`${who}曾犯[${tagText}]失误(${clip(reason, 40)})，同类局面先核对再操作。`);
      }
    }
    return clip(pre + its.join("；"), cap);
  } catch (_) { return ""; }
}
module.exports = { formatBadCaseLessonsSnippet, sceneTagsOf };
