"use strict";

// 决策情报桥的纯文案清洗 / 对手情报 / 手牌效果格式化 helper（从 `decisionIntelBridge` 拆出，零 Electron 依赖）。
const openCardDb = require("./openCardDb");

const MAX_SNIPPET_CHARS = 120;
const HAND_EFFECT_MAX_CHARS = 26;
const COACH_SYNERGY_GUARD_RULE =
  "规则: 保留法强/受伤触发/斩杀/核心联动组件，除非面对快攻必须解场保命，否则禁止前期为填费或蹭血裸卖。若仅剩组件可出，宁可空过结束回合。";
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const clean = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s+/g, " ").trim();
const clip = (s, max) => (s.length <= max ? s : s.slice(0, max - 1) + "…");

function formatCoachIntelSnippet(overlayIntel) {
  try {
    const o = overlayIntel && typeof overlayIntel === "object" ? overlayIntel : null;
    if (!o) return "";
    const parts = [];
    const secrets = arr(o.oppSecrets).filter((s) => s && typeof s === "object");
    for (const s of secrets.slice(0, 2)) {
      const cands = arr(s.candidates).filter((c) => c && typeof c === "object");
      const count = Math.max(0, Math.floor(num(s.candidateCount) || cands.length));
      if (!count && !cands.length) continue;
      const names = [];
      for (const c of cands) {
        const name = clean(c.name || c.cardId);
        if (name && !names.includes(name)) names.push(name);
        if (names.length >= 3) break;
      }
      const more = count > names.length && names.length ? "+" + (count - names.length) : "";
      parts.push("敌奥秘候选" + count + (names.length ? "(" + names.join("/") + more + ")" : ""));
    }
    const hand = o.oppHand && typeof o.oppHand === "object" ? o.oppHand : null;
    if (hand) {
      const summary = clean(hand.summaryText);
      const stale = Math.max(0, Math.floor(num(hand.staleHoldCount)));
      const coin = hand.hasCoin === true;
      const known = [];
      for (const k of arr(hand.knownCards)) {
        const name = clean(k && (k.name || k.cardId));
        if (name && !known.includes(name)) known.push(name);
      }
      if (!known.length) {
        for (const slot of arr(hand.slots)) {
          const badge = clean(slot && (slot.badge || slot));
          const m = /^\[(?:明|回):([^·\]]+)/.exec(badge);
          if (m && !known.includes(m[1])) known.push(m[1]);
        }
      }
      if (!known.length && summary) {
        const m = /明:([^|；]+)/.exec(summary);
        if (m) {
          for (const n of m[1].split("/")) {
            const x = clean(n);
            if (x && !known.includes(x)) known.push(x);
          }
        }
      }
      const bits = [];
      const count = Math.max(0, Math.floor(num(hand.handCount)));
      const base = summary || (count ? `敌手牌${count}张` : "");
      if (base) bits.push(base);
      if (stale > 0 && !base.includes("滞留")) bits.push(`滞留${stale}`);
      if (coin && !base.includes("币")) bits.push("有币");
      if (known.length && !base.includes("明:")) bits.push("明:" + known.slice(0, 3).join("/"));
      if (bits.length) parts.push(bits.join(" | "));
    }
    const gyOpp = o.graveyard && o.graveyard.opp && typeof o.graveyard.opp === "object" ? o.graveyard.opp : null;
    const pool = gyOpp ? arr(gyOpp.resurrectPool).filter((x) => x && typeof x === "object") : [];
    if (pool.length) {
      const items = [];
      for (const p of pool.slice(0, 3)) {
        const name = clean(p.name || p.cardId);
        if (!name) continue;
        const cnt = Math.max(1, Math.floor(num(p.count) || 1));
        items.push(cnt > 1 ? `${name}x${cnt}` : name);
      }
      if (items.length) parts.push("敌复活池:" + items.join("/"));
    }
    if (!parts.length) return "";
    return clip(clean("【对手情报】" + parts.join("；")), MAX_SNIPPET_CHARS);
  } catch (_) {
    return "";
  }
}

function stripEffectText(raw) {
  const s = String(raw == null ? "" : raw)
    .replace(/<[^>]*>/g, "")
    .replace(/\$/g, "")
    .replace(/[\r\n]+/g, " ");
  return clean(s);
}

function formatHandEffectsSnippet(handCards, opts) {
  try {
    if (!Array.isArray(handCards) || !handCards.length) return "";
    const o = opts && typeof opts === "object" ? opts : {};
    const db = o.db && typeof o.db.getCardMeta === "function" ? o.db : openCardDb;
    const rawMax = Number(o.maxChars);
    const maxChars = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 260;
    const prefix = "手牌效果: ";
    if (maxChars <= prefix.length) return "";
    const seen = new Set();
    const entries = [];
    for (const card of handCards) {
      if (!card || typeof card !== "object") continue;
      const id = clean(card.cardId != null ? card.cardId : card.id);
      if (!id) continue;
      const key = id.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let meta = null;
      try {
        meta = db.getCardMeta(id);
      } catch (_) {
        meta = null;
      }
      if (!meta || typeof meta !== "object") continue;
      const text = stripEffectText(meta.text);
      if (!text) continue;
      const name = clean(meta.name || card.name || id);
      const costNum = Number(meta.cost != null ? meta.cost : card.cost);
      const costTxt = Number.isFinite(costNum) ? String(costNum) : "?";
      const entry = `${name}(${costTxt}费):${clip(text, HAND_EFFECT_MAX_CHARS)}`;
      const next = prefix + entries.concat(entry).join("; ");
      if (next.length <= maxChars) {
        entries.push(entry);
      } else if (!entries.length) {
        entries.push(clip(entry, maxChars - prefix.length));
        break;
      } else {
        break;
      }
    }
    if (!entries.length) return "";
    return clip(prefix + entries.join("; "), maxChars);
  } catch (_) {
    return "";
  }
}

module.exports = {
  COACH_SYNERGY_GUARD_RULE,
  arr,
  num,
  clean,
  formatCoachIntelSnippet,
  formatHandEffectsSnippet,
};
