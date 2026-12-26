"use strict";

// 纯 Node 收藏缺尘推荐器（零 Electron 依赖）：
// 对比账号实际卡牌收藏 + 奥术之尘与当前天梯主流卡组，排出「零尘可组 / 现有尘可合 / 缺尘最少」榜单。
const { decodeDeckstring } = require("./deckDetector");
const { getCardByDbfId } = require("./openCardDb");

const RARITY_CRAFT_COST = {
  COMMON: 40,
  RARE: 100,
  EPIC: 400,
  LEGENDARY: 1600,
  FREE: 0,
};

function getCraftCostForCard(meta) {
  if (!meta) return 40;
  const setCode = String(meta.set || "").toUpperCase();
  if (setCode === "CORE" || setCode === "LEGACY" || setCode === "EVENT") return 0;
  const rarity = String(meta.rarity || "COMMON").toUpperCase();
  return RARITY_CRAFT_COST[rarity] != null ? RARITY_CRAFT_COST[rarity] : 40;
}

function evaluateDeckAgainstCollection(deck, ownedCards = {}, arcaneDust = -1, resolveByDbf = getCardByDbfId) {
  if (!deck || !deck["卡组代码"]) return null;
  const decoded = decodeDeckstring(deck["卡组代码"]);
  if (!decoded || decoded.totalCards <= 0) return null;

  let ownedCount = 0;
  let dustNeeded = 0;
  const missingCards = [];

  for (const [dbfId, needCnt] of decoded.cards.entries()) {
    const meta = resolveByDbf(dbfId);
    const cardId = (meta && meta.id) || String(dbfId);
    const haveRaw = Number(ownedCards[cardId] || ownedCards[String(dbfId)] || 0);
    const unitCost = getCraftCostForCard(meta);
    // 核心/免费牌默认视为全员可用（不计缺尘）
    const have = unitCost === 0 ? needCnt : Math.min(needCnt, Math.max(0, haveRaw));
    ownedCount += have;
    const miss = needCnt - have;
    if (miss > 0) {
      const cardDust = miss * unitCost;
      dustNeeded += cardDust;
      missingCards.push({
        cardId,
        dbfId,
        name: (meta && (meta.nameZh || meta.name)) || cardId,
        rarity: (meta && meta.rarity) || "COMMON",
        missingCount: miss,
        dustCost: cardDust,
      });
    }
  }

  missingCards.sort((a, b) => b.dustCost - a.dustCost || a.name.localeCompare(b.name, "zh-CN"));
  const winrate = Number(deck["胜率(%)"] || deck["总胜率(%)"] || 0);
  const games = Number(deck["总场次"] || deck["场次"] || 0);
  return {
    archetype: deck["卡组原型"] || deck["卡组名称"] || "",
    classZh: deck["职业"] || "",
    deckCode: deck["卡组代码"],
    winrate: Number.isFinite(winrate) ? winrate : 0,
    games: Number.isFinite(games) ? games : 0,
    ownedCount,
    totalCount: decoded.totalCards,
    dustNeeded,
    zeroDust: dustNeeded === 0,
    canCraftNow: arcaneDust >= 0 ? dustNeeded <= arcaneDust : dustNeeded === 0,
    missingCards,
  };
}

/**
 * 基于账号卡牌收藏和奥术之尘推荐天梯主流卡组。
 * @param {object} params
 * @param {Record<string, number>} params.ownedCards cardId -> 拥有张数
 * @param {number} [params.arcaneDust=-1] 现有奥术之尘（-1 表示未读到）
 * @param {Array<object>} params.decks 天梯主流卡组列表（来自 dataClient.decks）
 * @param {number} [params.limit=10] 每个榜单最多返回条数
 * @param {Function} [params.resolveByDbf] 可选单测注入
 */
function recommendMetaDecksByCollection({
  ownedCards = {},
  arcaneDust = -1,
  decks = [],
  limit = 10,
  resolveByDbf = getCardByDbfId,
} = {}) {
  const evaluated = [];
  for (const deck of Array.isArray(decks) ? decks : []) {
    const item = evaluateDeckAgainstCollection(deck, ownedCards, arcaneDust, resolveByDbf);
    if (item) evaluated.push(item);
  }

  const byDustThenWr = (a, b) => a.dustNeeded - b.dustNeeded || b.winrate - a.winrate || b.games - a.games;
  const byWrDesc = (a, b) => b.winrate - a.winrate || b.games - a.games;

  const zeroDustDecks = evaluated.filter((d) => d.zeroDust).sort(byWrDesc).slice(0, limit);
  const craftableDecks = evaluated.filter((d) => !d.zeroDust && d.canCraftNow).sort(byDustThenWr).slice(0, limit);
  const cheapestDecks = evaluated.slice().sort(byDustThenWr).slice(0, limit);

  return {
    arcaneDust: Number.isFinite(Number(arcaneDust)) ? Number(arcaneDust) : -1,
    totalDecksEvaluated: evaluated.length,
    zeroDustDecks,
    craftableDecks,
    cheapestDecks,
  };
}

module.exports = {
  RARITY_CRAFT_COST,
  getCraftCostForCard,
  evaluateDeckAgainstCollection,
  recommendMetaDecksByCollection,
};
