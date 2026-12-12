"use strict";

// 三类卡牌行的构建：我方牌库行、对手已出牌行、对手手牌槽位。
//
// 从 `trackerEngine.js` 拆出（2026-12-10 纯结构重构，行为零变化）。纯函数，不持有状态；
// 「哪些牌算关键牌」由调用方以 `isKeyCard` 回调注入，规矩仍留在 trackerEngine 一处。

const { isCoinCardId } = require("./constants");
const { lookupCardMeta, compareCardsByCost, formatProbPct } = require("./cardMeta");
const { retentionOf } = require("./handRetention");

/**
 * 我方牌库行。
 *
 * 两种模式共用同一套关键牌/概率标记：有 Decks.log 时按初始构筑扣减，没有时按「见过几张」降级。
 * 非关键牌不给概率文本——渲染层少一个分支，数据也少一份噪音（D12/D13）。
 */
function buildPlayerCards({
  hasInitialDeck,
  initialDeckCounts,
  playerDeckCount,
  outOfDeckOriginal,
  createdInDeck,
  seenLocalCards,
  cardIdIndex,
  origin,
  isKeyCard,
}) {
  const playerCards = [];
  if (hasInitialDeck) {
    for (const [cardId, initCount] of initialDeckCounts.entries()) {
      const used = outOfDeckOriginal.get(cardId) || 0;
      const remaining = Math.max(0, initCount - used);
      const meta = lookupCardMeta(cardId, cardIdIndex);
      playerCards.push({
        cardId,
        name: meta.name,
        cost: meta.cost,
        numericCost: meta.numericCost,
        remaining,
        initial: initCount,
        isCreated: false,
        drawProb:
          playerDeckCount > 0 && remaining > 0
            ? Number((Math.min(1, remaining / playerDeckCount) * 100).toFixed(1))
            : 0,
        artUrl: `${origin}/card-art/${encodeURIComponent(cardId)}.jpg`,
      });
    }

    for (const [cardId, cnt] of createdInDeck.entries()) {
      const meta = lookupCardMeta(cardId, cardIdIndex);
      playerCards.push({
        cardId,
        name: meta.name,
        cost: meta.cost,
        numericCost: meta.numericCost,
        remaining: cnt,
        initial: 0,
        isCreated: true,
        drawProb:
          playerDeckCount > 0 && cnt > 0
            ? Number((Math.min(1, cnt / playerDeckCount) * 100).toFixed(1))
            : 0,
        artUrl: `${origin}/card-art/${encodeURIComponent(cardId)}.jpg`,
      });
    }
  } else {
    for (const item of seenLocalCards.values()) {
      const meta = lookupCardMeta(item.cardId, cardIdIndex, item.fallbackName);
      playerCards.push({
        cardId: item.cardId,
        name: meta.name,
        cost: meta.cost,
        numericCost: meta.numericCost,
        remaining: item.inDeck > 0 ? item.inDeck : item.totalSeen,
        initial: item.totalSeen,
        seenModeCount: item.totalSeen,
        inDeckCount: item.inDeck,
        isCreated: item.isCreated,
        drawProb:
          playerDeckCount > 0 && item.inDeck > 0
            ? Number((Math.min(1, item.inDeck / playerDeckCount) * 100).toFixed(1))
            : 0,
        artUrl: `${origin}/card-art/${encodeURIComponent(item.cardId)}.jpg`,
      });
    }
  }
  // 关键牌标记与概率文本（D12/D13）：只在这一处算，三种模式（完整牌库/洗入/已见牌）共用。
  for (const card of playerCards) {
    card.isKey = isKeyCard({ cardId: card.cardId, name: card.name });
    card.probPct = card.isKey ? formatProbPct(card.drawProb) : "";
  }
  playerCards.sort(compareCardsByCost);
  return playerCards;
}

/**
 * 对手已露面牌的两个口径，一次遍历同时产出：
 *   · playedCards   「已出」（底部列表 + 折叠条计数）：明牌在手不计入，只取 count - inHand；
 *   · revealedCards 「全部已露面」（含明牌在手）：只作原型匹配证据，不能拿来当已出。
 */
function buildOpponentPlayedCards({ oppRevealedMap, cardIdIndex, origin }) {
  const playedCards = [];
  const revealedCards = [];
  for (const item of oppRevealedMap.values()) {
    const meta = lookupCardMeta(item.cardId, cardIdIndex, item.fallbackName);
    revealedCards.push({
      cardId: item.cardId,
      count: item.count,
      isCreated: item.isCreated,
    });
    const shown = item.count - item.inHand;
    if (shown <= 0) continue;
    playedCards.push({
      cardId: item.cardId,
      name: meta.name,
      cost: meta.cost,
      numericCost: meta.numericCost,
      count: shown,
      isCreated: item.isCreated,
      artUrl: `${origin}/card-art/${encodeURIComponent(item.cardId)}.jpg`,
    });
  }
  playedCards.sort(compareCardsByCost);
  return { playedCards, revealedCards };
}

/** 对手当前手牌，从左到右；起手留下的牌标「起手」，之后按抽到的回合标 T{n}。
 *  D76：同时带出留存元数据（进入回合 / 留存回合 / 起手 / 衍生），渲染层忽略即可。 */
function buildOpponentHand({
  oppHandEntities,
  cardIdIndex,
  currentTurn = 0,
  retention = null,
}) {
  const sorted = [...oppHandEntities].sort(
    (a, b) => (a.zonePos || 0) - (b.zonePos || 0) || a.id - b.id
  );
  return sorted.map((e, idx) => {
    const isCoin = Boolean(e.isCoinCard || isCoinCardId(e.cardId));
    const info = retentionOf(retention, e.id, e, currentTurn);
    const isCreated = !isCoin && info.isCreated;
    const turnNum = e.drawnTurn || 0;
    const turnLabel = e.drawnInMulligan || turnNum <= 0 ? "起手" : `T${turnNum}`;
    const knownMeta =
      e.cardId && !isCoin ? lookupCardMeta(e.cardId, cardIdIndex, e.entityName) : null;

    return {
      slot: idx + 1,
      entityId: e.id,
      zonePos: e.zonePos || idx + 1,
      turnNum,
      turnLabel,
      badge: isCoin ? "币" : turnLabel,
      isCoin,
      isCreated,
      cardId: isCoin ? e.cardId || "GAME_005" : e.cardId || "",
      name: isCoin ? "幸运币" : knownMeta ? knownMeta.name : "",
      // D76 读牌要用费用判「下回合到费」，未知费用给 null（lookupCardMeta 的 999 是排序用的哨兵）。
      cost: knownMeta && knownMeta.numericCost < 999 ? knownMeta.numericCost : null,
      // D76 留存元数据：读牌预警与教练 Prompt 用，现有 UI 不读这些字段。
      enteredTurn: info.enteredTurn,
      turnsInHand: info.turnsInHand,
      fromMulligan: info.fromMulligan,
      createdBy: info.createdBy,
    };
  });
}

module.exports = {
  buildPlayerCards,
  buildOpponentPlayedCards,
  buildOpponentHand,
};
