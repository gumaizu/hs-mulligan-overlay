"use strict";

const { pruneCandidateActions } = require("./actionPruner");
const { evaluateLocationAction, evaluateWeaponAction } = require("./locationWeaponGuards");
const { formatBadCaseLessonsSnippet } = require("./badCaseMemory");
const { assessSurvivalThreat } = require("./survivalGuard");
const { analyzeDrawOutsAndFatigue } = require("./drawOutsAdvisor");
const { buildSecretProbeAdvice } = require("./secretProbeAdvisor");
const { analyzeOpponentThreats } = require("./oppThreatProfile");
const { nextMana } = require("./tacticalPosture");
const { arbitrateCoachSignals } = require("./coachSignalArbiter");
const { analyzeDrawChainOuts } = require("./drawChainAdvisor");
const {
  arr,
  num,
  clean,
  COACH_SYNERGY_GUARD_RULE,
  formatCoachIntelSnippet,
  formatHandEffectsSnippet,
} = require("./decisionIntelFormat");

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
      ? analyzeDrawChainOuts(state || {}, {
          handCards,
          myDeck,
          cardTextIndex: idx,
          db,
          availableMana: state && state.mana && state.mana.avail,
        })
      : null;
    let th = "";
    if (inf) {
      const r = analyzeOpponentThreats(inf, {
        nextMana: state ? nextMana(state, "opp") : null,
        cardTextIndex: idx,
        db,
      });
      th = (r && r.summary) || "";
    }
    const ot = o.oppThreats != null ? o.oppThreats : oi.oppThreats;
    if (!th && ot) th = clean(typeof ot === "string" ? ot : ot.summary);
    const rb = o.signalMaxChars != null ? o.signalMaxChars : o.maxChars;
    const sig = arbitrateCoachSignals(
      [
        sv && sv.isThreatened && sv.summary && { type: "survival", text: sv.summary },
        pr && pr.summary && { type: "probe", text: pr.summary },
        th && { type: "oppThreats", text: th },
        dO && dO.summary && { type: "draw", text: dO.summary },
        ch && ch.summary && { type: "draw", text: ch.summary },
      ].filter(Boolean),
      {
        maxChars: Number(rb) > 0 ? Math.floor(Number(rb)) : 220,
        isThreatened: !!(sv && sv.isThreatened),
      }
    );
    return [
      formatCoachIntelSnippet(overlayIntel),
      sig.text,
      formatHandEffectsSnippet(handCards, o),
      state ? formatBadCaseLessonsSnippet(state, o.lessonOpts || {}) : "",
      COACH_SYNERGY_GUARD_RULE,
    ]
      .filter(Boolean)
      .join("\n");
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
