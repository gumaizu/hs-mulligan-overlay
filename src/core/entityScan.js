"use strict";

// 实体单遍扫描：把 parserState.entities 归类成记牌器要用的计数与索引表。
//
// 从 `trackerEngine.js` 拆出（2026-12-10 纯结构重构，行为零变化）。纯函数，不持有状态。
//
// 三个「看起来像、算起来不一样」的口径只在这里区分：
//   · oppRevealedMap  全部已露面（含明牌在手），只作原型匹配证据；
//   · oppConsumedMap  离开牌库且不在手（打出 / 死亡 / 弃掉），用于威胁区扣减；
//   · oppKnownHandMap 明牌在手，是证据不是「已出」，混进上一条会让那行直接消失。
// 对手奥秘不进 revealedMap：挂着的身份未知，触发过的多是生成牌，混进去会白扣牌库（D19）。

const { isCoinCardId } = require("./constants");

const NON_CARD_TYPES = new Set(["GAME", "PLAYER", "HERO_POWER", "ENCHANTMENT"]);

/**
 * @param {object} args
 * @param {Map} args.entities        parserState.entities
 * @param {number} args.localId      我方 playerId
 * @param {number} args.oppId        对手 playerId
 * @param {number|null} args.localHeroId
 * @param {number|null} args.oppHeroId
 * @param {boolean} args.hasInitialDeck  是否拿到了完整牌库（Decks.log）
 */
function scanEntities({
  entities,
  localId,
  oppId,
  localHeroId,
  oppHeroId,
  hasInitialDeck,
}) {
  let playerDeckCount = 0;
  let playerHandCount = 0;
  let oppDeckCount = 0;

  const outOfDeckOriginal = new Map(); // cardId -> count left DECK
  const createdInDeck = new Map(); // cardId -> count currently in DECK
  const seenLocalCards = new Map(); // degraded mode: cardId -> { totalSeen, inDeck, isCreated }
  const oppRevealedMap = new Map(); // key -> { cardId, count, inHand, isCreated, fallbackName }
  const oppHandEntities = [];
  const oppConsumedMap = new Map(); // cardId -> count（非衍生）
  const oppKnownHandMap = new Map(); // cardId -> count（非衍生）
  const oppActiveSecrets = [];
  const oppTriggeredSecrets = [];

  for (const e of entities.values()) {
    if (!e || NON_CARD_TYPES.has(e.cardType)) continue;
    if (e.id === localHeroId || e.id === oppHeroId) continue;

    const isCoin = Boolean(e.isCoinCard || isCoinCardId(e.cardId));

    // 对手的奥秘：任务/支线也占 SECRET 区，所以只能靠 isSecret 判别（D20）。
    // 挂着的和触发过的都不进 revealedMap：前者身份未知，后者多是生成牌。
    if (e.controller === oppId && e.isSecret) {
      if (e.secretRevealed) oppTriggeredSecrets.push(e);
      else if (e.zone === "SECRET" && e.isSecret) oppActiveSecrets.push(e);
      continue;
    }

    // Current zone counts by current controller
    if (e.controller === localId) {
      if (e.zone === "DECK") playerDeckCount += 1;
      else if (e.zone === "HAND") playerHandCount += 1;
    } else if (e.controller === oppId) {
      if (e.zone === "DECK") oppDeckCount += 1;
      else if (e.zone === "HAND") oppHandEntities.push(e);
    }

    // Friendly deck tracking
    const ownerLocal =
      e.initialController === localId || (e.initialController === null && e.controller === localId);
    if (ownerLocal && !isCoin && e.cardId) {
      if (hasInitialDeck) {
        if (!e.isCreated && e.zone !== "DECK") {
          outOfDeckOriginal.set(e.cardId, (outOfDeckOriginal.get(e.cardId) || 0) + 1);
        } else if (e.isCreated && e.zone === "DECK" && e.controller === localId) {
          createdInDeck.set(e.cardId, (createdInDeck.get(e.cardId) || 0) + 1);
        }
      } else {
        // Degraded mode without Decks.log: track seen cards
        const cur = seenLocalCards.get(e.cardId) || {
          cardId: e.cardId,
          totalSeen: 0,
          inDeck: 0,
          isCreated: true,
          fallbackName: e.entityName || "",
        };
        cur.totalSeen += 1;
        if (e.zone === "DECK") cur.inDeck += 1;
        if (!e.isCreated) cur.isCreated = false;
        if (!cur.fallbackName && e.entityName) cur.fallbackName = e.entityName;
        seenLocalCards.set(e.cardId, cur);
      }
    }

    // Opponent revealed cards (exclude DECK, COIN, starting hero, enchantments, hidden cards)
    const ownerOpp = e.initialController === oppId || (e.controller === oppId && e.isCreated);
    if (ownerOpp && !isCoin && e.cardId && e.zone !== "DECK") {
      const key = `${e.cardId}::${e.isCreated ? "1" : "0"}`;
      const cur = oppRevealedMap.get(key) || {
        cardId: e.cardId,
        count: 0,
        inHand: 0,
        isCreated: Boolean(e.isCreated),
        fallbackName: e.entityName || "",
      };
      cur.count += 1;
      // 明牌在手只算「证据」，不算「已出」——否则底部列表会把还没打的牌列成打过的。
      if (e.zone === "HAND") cur.inHand += 1;
      if (!cur.fallbackName && e.entityName) cur.fallbackName = e.entityName;
      oppRevealedMap.set(key, cur);

      if (!e.isCreated) {
        const zoneMap = e.zone === "HAND" ? oppKnownHandMap : oppConsumedMap;
        zoneMap.set(e.cardId, (zoneMap.get(e.cardId) || 0) + 1);
      }
    }
  }

  return {
    playerDeckCount,
    playerHandCount,
    oppDeckCount,
    outOfDeckOriginal,
    createdInDeck,
    seenLocalCards,
    oppRevealedMap,
    oppHandEntities,
    oppConsumedMap,
    oppKnownHandMap,
    oppActiveSecrets,
    oppTriggeredSecrets,
  };
}

module.exports = { scanEntities, NON_CARD_TYPES };
