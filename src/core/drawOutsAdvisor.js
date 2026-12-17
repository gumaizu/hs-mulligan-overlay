"use strict";
// 分类别抽牌 Outs + 疲劳倒计时：命中率复用 computeDrawOdds。
const { computeDrawOdds } = require("./myDeckTracker");
const openCardDb = require("./openCardDb");

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const CATS = ["burn", "spellPower", "aoe", "defense"];
const LABEL = { burn: "直伤", spellPower: "法强", aoe: "AOE", defense: "保命" };
const PRIORITY = { burn: 4, defense: 3, aoe: 2, spellPower: 1 };
const BURN_RE = /造成\d+点伤害|对敌方英雄造成|造成相等的伤害/;
const SP_RE = /法术伤害\+\d|法术伤害增加|法术伤害|法强/;
const AOE_RE = /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成/;
const DEF_RE = /嘲讽|恢复|治疗|护甲|冻结|吸血|消灭|圣盾/;
const DRAW_RE = /抽(?:取)?(?:一|两|三|\d+|张)?张牌|过牌|发现一张/;

const emptyCats = () => {
  const out = {};
  for (const c of CATS) out[c] = { count: 0, nextDrawPct: 0, draw2Pct: 0 };
  return out;
};

function cardText(card, db, idx) {
  let t = String((card && card.text) || "");
  if (!t && card && card.cardId != null) {
    const id = String(card.cardId);
    let meta = null;
    try { meta = db && typeof db.getCardMeta === "function" ? db.getCardMeta(id) : openCardDb.getCardMeta(id); } catch (_) {}
    if (meta && meta.text) t = String(meta.text);
    if (!t && idx && typeof idx.get === "function") {
      try {
        const row = idx.get(id) || idx.get(id.replace(/^CORE_/, ""));
        if (row) t = String(Array.isArray(row) ? row[2] || "" : row.text || "");
      } catch (_) {}
    }
  }
  return t.replace(/<[^>]*>/g, "").replace(/\$/g, "").replace(/[\r\n]+/g, " ");
}

function classify(text) {
  const t = String(text || "");
  const out = [];
  if (BURN_RE.test(t)) out.push("burn");
  if (SP_RE.test(t)) out.push("spellPower");
  if (AOE_RE.test(t)) out.push("aoe");
  if (DEF_RE.test(t)) out.push("defense");
  return out;
}

function fatigueWarning(me, db, idx, myRem, myKnown, myFat, oppRem, oppKnown, oppFat) {
  try {
    const parts = [];
    if ((myKnown && myRem <= 3) || myFat > 0) {
      const seg = myFat > 0 ? `我方已疲劳${myFat}层` : `我方牌库剩${myRem}张进疲劳`;
      parts.push(`${seg}·下次疲劳伤${myFat + 1}`);
    }
    if ((oppKnown && oppRem <= 3) || oppFat > 0) {
      const seg = oppFat > 0 ? `敌方已疲劳${oppFat}层` : `敌方牌库剩${oppRem}张进疲劳`;
      parts.push(`${seg}·下次疲劳伤${oppFat + 1}`);
    }
    if (myKnown && myRem <= 3 && myFat === 0) {
      const hand = Array.isArray(me.hand) ? me.hand : [];
      const count = Math.max(hand.length, Math.floor(num(me.handCount, hand.length)));
      let hasDraw = false;
      for (const c of hand) {
        if (DRAW_RE.test(cardText(c, db, idx))) { hasDraw = true; break; }
      }
      if (count >= 9 || hasDraw) parts.push("手牌近满/有过牌·勿过度过牌防爆牌");
    }
    return parts.length ? parts.join("；") : "";
  } catch (_) { return ""; }
}

function analyzeDrawOutsAndFatigue(state, options) {
  try {
    const s = state && typeof state === "object" ? state : {};
    const o = options && typeof options === "object" ? options : {};
    const db = o.db || openCardDb;
    const idx = o.cardTextIndex || s.cardTextIndex || null;
    const myDeck = o.myDeck && typeof o.myDeck === "object" ? o.myDeck : null;
    const me = s.me || s.self || {}, opp = s.opp || s.enemy || {}, player = s.player || {};

    let myRem = 0, myKnown = false, oppRem = 0, oppKnown = false;
    if (myDeck && myDeck.remainingTotal != null) { myRem = Math.max(0, Math.floor(num(myDeck.remainingTotal))); myKnown = true; }
    else if (player.deckCount != null) { myRem = Math.max(0, Math.floor(num(player.deckCount))); myKnown = true; }
    else if (me.deckCount != null) { myRem = Math.max(0, Math.floor(num(me.deckCount))); myKnown = true; }
    if (opp.deckCount != null) { oppRem = Math.max(0, Math.floor(num(opp.deckCount))); oppKnown = true; }
    else if (s.oppDeckCount != null) { oppRem = Math.max(0, Math.floor(num(s.oppDeckCount))); oppKnown = true; }
    const myFat = Math.max(0, Math.floor(num(me.fatigueCount != null ? me.fatigueCount : me.fatigue)));
    const oppFat = Math.max(0, Math.floor(num(opp.fatigueCount != null ? opp.fatigueCount : opp.fatigue)));

    const categories = emptyCats();
    const cards = myDeck && Array.isArray(myDeck.cards) ? myDeck.cards : [];
    if (myRem > 0 && cards.length) {
      const counts = { burn: 0, spellPower: 0, aoe: 0, defense: 0 };
      for (const card of cards) {
        const copies = Math.max(0, Math.floor(num(card && card.remainCopies != null ? card.remainCopies : card && card.count)));
        if (copies <= 0) continue;
        for (const c of classify(cardText(card, db, idx))) counts[c] += copies;
      }
      for (const c of CATS) {
        const odds = computeDrawOdds(myRem, counts[c]);
        categories[c] = { count: counts[c], nextDrawPct: odds.nextDrawPct, draw2Pct: odds.draw2Pct };
      }
    }

    let outs = "";
    if (myRem > 0) {
      const active = CATS.filter((c) => categories[c].count > 0)
        .sort((a, b) => PRIORITY[b] - PRIORITY[a] || categories[b].count - categories[a].count).slice(0, 3);
      if (active.length) {
        const items = active.map((c) => `${LABEL[c]}${categories[c].count}张(${categories[c].nextDrawPct}%/${categories[c].draw2Pct}%)`);
        outs = `抽牌Outs(剩${myRem}张)：${items.join("、")}`;
      }
    }
    const warn = fatigueWarning(me, db, idx, myRem, myKnown, myFat, oppRem, oppKnown, oppFat);
    const summary = [outs, warn].filter(Boolean).join("｜");
    return { deckRemaining: myRem, oppDeckRemaining: oppRem, categories, fatigueWarning: warn, summary };
  } catch (_) {
    return { deckRemaining: 0, oppDeckRemaining: 0, categories: emptyCats(), fatigueWarning: "", summary: "" };
  }
}

module.exports = { analyzeDrawOutsAndFatigue };
