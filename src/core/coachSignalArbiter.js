"use strict";

// 决策信号仲裁：硬优先级排序、去重空白行、按字符预算裁剪（S0>S1>S2>S3）。
const RANK = { survival: 0, probe: 1, oppThreats: 1, draw: 2, extra: 3 };
const ALIAS = { s0: "survival", life: "survival", secret: "probe", secrets: "probe", oppthreats: "oppThreats", oppthreat: "oppThreats", threat: "oppThreats", threats: "oppThreats", outs: "draw", fatigue: "draw", s2: "draw", s3: "extra", other: "extra" };
const KEY = /保命|救命|抽牌|过牌|outs|发现|找牌|回血|奶|墙|解场|清场|斩杀|直伤|疲劳|倒计时/i;

function typeOf(s) {
  const r = String(s.type || s.kind || s.category || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return RANK[r] !== undefined ? r : ALIAS[r] || "extra";
}
function clean(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") v = v.text !== undefined ? v.text : v.summary !== undefined ? v.summary : v.line !== undefined ? v.line : v.message || "";
  return String(v).split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join("\n");
}
const clip = (s, m) => (m <= 0 ? "" : s.length <= m ? s : m <= 1 ? s.slice(0, m) : s.slice(0, m - 1) + "…");
const view = (x, t) => ({ type: x.type, priority: x.priority, text: t === undefined ? x.text : t });

function normalize(signals) {
  const out = [], dups = [], seen = new Set();
  if (!Array.isArray(signals)) return { items: out, dups };
  signals.forEach((s, i) => {
    if (!s || typeof s !== "object") return;
    const type = typeOf(s), text = clean(s.text !== undefined ? s.text : s);
    if (!text) return;
    const key = typeof s.key === "boolean" ? s.key : typeof s.core === "boolean" ? s.core : type === "survival" || type === "probe" || type === "oppThreats" || (type === "draw" && KEY.test(text));
    const item = { type, priority: RANK[type], text, key, idx: i };
    if (seen.has(item.text)) dups.push(item); else { seen.add(item.text); out.push(item); }
  });
  out.sort((a, b) => a.priority - b.priority || a.idx - b.idx);
  return { items: out, dups };
}

/**
 * 仲裁教练信号，返回 { text, kept, dropped }。
 * @param {Array|object} signals [{type,text,key?}] 或 {type:text}
 * @param {{maxChars?:number, isThreatened?:boolean}} opts
 */
function arbitrateCoachSignals(signals, opts = {}) {
  try {
    const o = opts && typeof opts === "object" ? opts : {};
    const n = Number(o.maxChars), limit = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 220;
    const threat = o.isThreatened === true;
    const { items, dups } = normalize(signals);
    const dropped = dups.map((x) => view(x));
    if (!items.length) return { text: "", kept: [], dropped };
    if (limit <= 0) return { text: "", kept: [], dropped: dropped.concat(items.map((x) => view(x))) };
    const total = items.reduce((a, x, i) => a + x.text.length + (i ? 1 : 0), 0);
    if (total <= limit) return { text: items.map((x) => x.text).join("\n"), kept: items.map((x) => view(x)), dropped };

    const sr = (x) => !threat ? x.priority : x.type === "survival" ? 0 : x.type === "draw" ? (x.key ? 1 : 3) : x.type === "probe" || x.type === "oppThreats" ? 2 : 4;
    const order = items.slice().sort((a, b) => sr(a) - sr(b) || a.idx - b.idx);
    const kept = [];
    let used = 0;
    for (const x of order) {
      const sep = kept.length ? 1 : 0;
      if (used + sep + x.text.length <= limit) { kept.push(x); used += sep + x.text.length; continue; }
      const rem = limit - used - sep, can = x.type === "survival" || (threat && x.key);
      if (can && rem >= (x.type === "survival" ? 1 : 6)) {
        const t = clip(x.text, rem);
        if (t) { kept.push({ ...x, text: t }); used += sep + t.length; continue; }
      }
      dropped.push(view(x));
    }
    kept.sort((a, b) => a.priority - b.priority || a.idx - b.idx);
    const text = kept.map((x) => x.text).join("\n");
    return { text: text.length <= limit ? text : clip(text, limit), kept: kept.map((x) => view(x)), dropped: dropped.sort((a, b) => a.priority - b.priority) };
  } catch (_) {
    return { text: "", kept: [], dropped: [] };
  }
}

module.exports = { arbitrateCoachSignals };
