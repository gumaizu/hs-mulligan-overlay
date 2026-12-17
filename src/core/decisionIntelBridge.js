"use strict";
const { pruneCandidateActions } = require("./actionPruner");
const { evaluateLocationAction, evaluateWeaponAction } = require("./locationWeaponGuards");
const openCardDb = require("./openCardDb");
const { formatBadCaseLessonsSnippet } = require("./badCaseMemory");
const { assessSurvivalThreat } = require("./survivalGuard");
const { analyzeDrawOutsAndFatigue } = require("./drawOutsAdvisor");
const { buildSecretProbeAdvice } = require("./secretProbeAdvisor");
const { analyzeOpponentThreats } = require("./oppThreatProfile");
const { nextMana } = require("./tacticalPosture");
const { arbitrateCoachSignals } = require("./coachSignalArbiter");
const { analyzeDrawChainOuts } = require("./drawChainAdvisor");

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

function formatCoachContextSnippet(overlayIntel, handCards, opts) {
  try {
    const o = opts && typeof opts === "object" ? opts : {};
    const oi = overlayIntel && typeof overlayIntel === "object" ? overlayIntel : {};
    const state = o.state != null ? o.state : oi.state;
    const myDeck = o.myDeck != null ? o.myDeck : oi.myDeck;
    const db = o.db != null ? o.db : oi.db;
    const idx = o.cardTextIndex != null ? o.cardTextIndex : oi.cardTextIndex;
    const sec = o.oppSecrets != null ? o.oppSecrets : oi.oppSecrets;
    const inf = o.oppDeckInference || o.oppInference || oi.oppDeckInference || oi.oppInference || null;
    const pr = buildSecretProbeAdvice(state || {}, { oppSecrets: sec, cardTextIndex: idx, db });
    const sv = state ? assessSurvivalThreat(state, { db }) : null;
    const dO = state ? analyzeDrawOutsAndFatigue(state, { myDeck, db, cardTextIndex: idx }) : null;
    const ch = myDeck && Array.isArray(handCards) && handCards.length
      ? analyzeDrawChainOuts(state || {}, { handCards, myDeck, cardTextIndex: idx, db, availableMana: state && state.mana && state.mana.avail })
      : null;
    let th = "";
    if (inf) {
      const r = analyzeOpponentThreats(inf, { nextMana: state ? nextMana(state, "opp") : null, cardTextIndex: idx, db });
      th = (r && r.summary) || "";
    }
    const ot = o.oppThreats != null ? o.oppThreats : oi.oppThreats;
    if (!th && ot) th = clean(typeof ot === "string" ? ot : ot.summary);
    const rb = o.signalMaxChars != null ? o.signalMaxChars : o.maxChars;
    const sig = arbitrateCoachSignals([
      sv && sv.isThreatened && sv.summary && { type: "survival", text: sv.summary },
      pr && pr.summary && { type: "probe", text: pr.summary },
      th && { type: "oppThreats", text: th },
      dO && dO.summary && { type: "draw", text: dO.summary },
      ch && ch.summary && { type: "draw", text: ch.summary },
    ].filter(Boolean), { maxChars: Number(rb) > 0 ? Math.floor(Number(rb)) : 220, isThreatened: !!(sv && sv.isThreatened) });
    return [
      formatCoachIntelSnippet(overlayIntel), sig.text, formatHandEffectsSnippet(handCards, o),
      state ? formatBadCaseLessonsSnippet(state, o.lessonOpts || {}) : "", COACH_SYNERGY_GUARD_RULE,
    ].filter(Boolean).join("\n");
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

module.exports = {
  formatCoachIntelSnippet,
  formatHandEffectsSnippet,
  formatCoachContextSnippet,
  COACH_SYNERGY_GUARD_RULE,
  pruneTurnCandidates,
  scoreLocationWeaponDelta,
};
