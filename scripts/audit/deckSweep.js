"use strict";

/**
 * 73 套主流构筑 × 11 职业全量扫雷（留牌解码/自匹配/?费/0费误判/原文截断/多职业胜率切换）。
 */
const { CLASS_ENUM_TO_ZH, normalizeCardId } = require("../../src/core/constants");
const { getCardEffectText } = require("../../src/core/cardTextIndex");
const { getCardCost } = require("../../src/core/boardSnapshot");
const { decodeDeckstring, matchDeckByCode } = require("../../src/core/deckDetector");
const { evaluateMulligan } = require("../../src/core/matcher");

function addDeckCardRef(map, cardId, name, staticCost) {
  const id = String(cardId || "").trim();
  if (!id || map.has(id)) return;
  map.set(id, {
    cardId: id,
    name: name || id,
    staticCost: Number.isFinite(Number(staticCost)) ? Number(staticCost) : null,
  });
}

function collectDeckCards(deck, dbfIdToCardId, cardIdIndex) {
  const refs = new Map();
  const cp = (deck && deck["先后手留牌"]) || {};
  for (const side of ["先手", "后手"]) {
    for (const c of (cp[side] && cp[side]["卡牌列表"]) || []) {
      addDeckCardRef(refs, c["卡牌ID"], c["卡牌名称"], c["费用"]);
    }
  }
  const oppMap = (deck && deck["对手留牌"]) || {};
  for (const oppObj of Object.values(oppMap)) {
    for (const dir of ["留", "换"]) {
      for (const row of (oppObj && oppObj[dir]) || []) {
        if (Array.isArray(row) && row[0]) addDeckCardRef(refs, row[0], row[1], null);
      }
    }
  }
  const discList = deck && deck["发现牌胜率"];
  if (Array.isArray(discList)) {
    for (const r of discList) {
      if (r && (r["卡牌ID"] || r.cardId)) {
        addDeckCardRef(refs, r["卡牌ID"] || r.cardId, r["卡牌名称"] || r.name, r["费用"]);
      }
    }
  } else if (discList && typeof discList === "object") {
    for (const [k, r] of Object.entries(discList)) {
      addDeckCardRef(refs, (r && r["卡牌ID"]) || k, r && r["卡牌名称"], r && r["费用"]);
    }
  }
  const decoded = deck && deck["卡组代码"] ? decodeDeckstring(deck["卡组代码"]) : null;
  if (decoded && decoded.cards) {
    for (const dbfId of decoded.cards.keys()) {
      const cid = dbfIdToCardId.get(dbfId);
      const meta = cid ? cardIdIndex.get(cid) || cardIdIndex.get(normalizeCardId(cid)) : null;
      if (cid) addDeckCardRef(refs, cid, meta && meta.name, meta && meta.cost);
    }
  }
  return { decoded, refs };
}

function auditDecksSweep({ decks, cardIdIndex, cardTextIndex, rawTextById, dbfIdToCardId }) {
  const classes = Object.values(CLASS_ENUM_TO_ZH);
  const allUniqueCards = new Map();
  const clipSamples = [];
  const res = {
    deckCount: decks.length,
    decodedOk: 0,
    selfMatchOk: 0,
    selfMatchFails: [],
    uniqueCardCount: 0,
    questionCostCount: 0,
    questionCostSamples: [],
    zeroCostMismatchCount: 0,
    dynamicZeroFallbackCount: 0,
    missingTextCount: 0,
    shortTruncatedCount: 0,
    over100ClippedCount: 0,
    clipSamples,
    mulliganChecks: 0,
    mulliganUnknownCards: 0,
    mulliganCostDash: 0,
    winrateMismatchCount: 0,
    staticWinrateDecks: [],
  };

  for (const deck of decks) {
    const deckName = `${deck["职业"] || ""}-${deck["卡组原型"] || ""}`;
    const { decoded, refs } = collectDeckCards(deck, dbfIdToCardId, cardIdIndex);
    if (decoded && decoded.totalCards > 0) res.decodedOk += 1;
    const matched = deck["卡组代码"] ? matchDeckByCode(deck["卡组代码"], decks) : null;
    if (
      matched &&
      matched.deck &&
      matched.deck["卡组原型"] === deck["卡组原型"] &&
      matched.overlap === decoded.totalCards
    ) {
      res.selfMatchOk += 1;
    } else {
      res.selfMatchFails.push(
        `${deckName}(overlap=${matched ? matched.overlap : 0}/${decoded ? decoded.totalCards : 0})`
      );
    }
    for (const [id, info] of refs) {
      if (!allUniqueCards.has(id)) allUniqueCards.set(id, info);
    }

    const dist = Array.isArray(deck["对阵分布"]) ? deck["对阵分布"] : [];
    const distByCls = new Map(dist.map((m) => [m["对手职业"], m]));
    const observedWinrates = new Set();

    for (const cls of classes) {
      for (const isCoin of [false, true]) {
        const sideLabel = isCoin ? "后手" : "先手";
        const sideCards = (((deck["先后手留牌"] || {})[sideLabel] || {})["卡牌列表"]) || [];
        const handCards = sideCards.slice(0, isCoin ? 4 : 3).map((c, idx) => ({
          entityId: 100 + idx,
          zonePos: idx + 1,
          cardId: c["卡牌ID"],
          entityName: c["卡牌名称"],
        }));
        const evalRes = evaluateMulligan({ deck, opponentClassZh: cls, isCoin, handCards, cardIdIndex });
        res.mulliganChecks += 1;
        for (const c of evalRes.cards || []) {
          if (!c.verdict || c.verdict.code === "unknown") res.mulliganUnknownCards += 1;
          if (c.cost === "-" || c.cost == null) res.mulliganCostDash += 1;
        }
        const m = distByCls.get(cls);
        if (m) {
          const expectedWr = m["胜率(%)"] != null ? Number(m["胜率(%)"]) : null;
          const gotWr = evalRes.matchupSummary ? evalRes.matchupSummary.winrate : null;
          if (expectedWr !== gotWr) res.winrateMismatchCount += 1;
          if (!isCoin && gotWr != null) observedWinrates.add(gotWr);
        }
      }
    }
    const distinctDistWr = new Set(dist.map((m) => m["胜率(%)"]).filter((x) => x != null)).size;
    if (distinctDistWr > 1 && observedWinrates.size <= 1) res.staticWinrateDecks.push(deckName);
  }

  res.uniqueCardCount = allUniqueCards.size;
  for (const [id, info] of allUniqueCards) {
    const resolvedCost = getCardCost({ cardId: id }, null, cardIdIndex);
    if (
      (resolvedCost == null || resolvedCost === "-" || !Number.isFinite(Number(resolvedCost))) &&
      info.staticCost != null
    ) {
      res.questionCostCount += 1;
      if (res.questionCostSamples.length < 10) {
        res.questionCostSamples.push(`${info.name}(${id},rowCost=${info.staticCost})`);
      }
    }
    if (info.staticCost === 0 && resolvedCost !== 0) res.zeroCostMismatchCount += 1;
    if (getCardCost({ cardId: id, cost: 0 }, null, cardIdIndex) !== 0) res.dynamicZeroFallbackCount += 1;

    const indexedText = getCardEffectText(id, cardTextIndex);
    const fullRaw = rawTextById.get(normalizeCardId(id)) || "";
    if (fullRaw && !indexedText) {
      res.missingTextCount += 1;
    } else if (indexedText && indexedText.endsWith("…")) {
      if (indexedText.length < 95) res.shortTruncatedCount += 1;
      else if (fullRaw.length > 100) {
        res.over100ClippedCount += 1;
        if (clipSamples.length < 8) {
          clipSamples.push({ id, name: info.name, rawLen: fullRaw.length, indexedLen: indexedText.length });
        }
      }
    }
  }
  return res;
}

module.exports = { auditDecksSweep };
