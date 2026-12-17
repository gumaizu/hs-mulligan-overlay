"use strict";
// Decision intel bridge: cloud coach intel snippet + safe local pruning/guard wrappers.
const { pruneCandidateActions } = require("./actionPruner");
const { evaluateLocationAction, evaluateWeaponAction } = require("./locationWeaponGuards");

const MAX_SNIPPET_CHARS = 120;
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
          const m = /^\[明:([^·\]]+)/.exec(badge);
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
    if (!parts.length) return "";
    return clip(clean("【对手情报】" + parts.join("；")), MAX_SNIPPET_CHARS);
  } catch (_) {
    return "";
  }
}

function pruneTurnCandidates(actions, state, opts) {
  try {
    if (!Array.isArray(actions) || !state || typeof state !== "object") return actions;
    const res = pruneCandidateActions(actions, state, opts && typeof opts === "object" ? opts : {});
    return Array.isArray(res) ? res : actions;
  } catch (_) {
    return actions;
  }
}

function scoreLocationWeaponDelta(action, state, opts) {
  try {
    if (!action || typeof action !== "object" || !state || typeof state !== "object") {
      return { delta: 0, penaltyReasons: [] };
    }
    const o = opts && typeof opts === "object" ? opts : {};
    const loc = evaluateLocationAction(action, state, o) || {};
    const wpn = evaluateWeaponAction(action, state, o) || {};
    const delta = num(loc.delta) + num(wpn.delta);
    const penaltyReasons = [];
    for (const list of [loc.penaltyReasons, wpn.penaltyReasons]) {
      for (const r of arr(list)) {
        const s = clean(r);
        if (s && !penaltyReasons.includes(s)) penaltyReasons.push(s);
      }
    }
    return { delta, penaltyReasons };
  } catch (_) {
    return { delta: 0, penaltyReasons: [] };
  }
}

module.exports = { formatCoachIntelSnippet, pruneTurnCandidates, scoreLocationWeaponDelta };
