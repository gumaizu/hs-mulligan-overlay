"use strict";

const { SITE_ORIGIN, isCoinCardId } = require("./constants");
const { decodeDeckstring } = require("./deckDetector");
const { buildWaitingPrediction, predictOpponent } = require("./opponentPredictor");

const NON_CARD_TYPES = new Set(["GAME", "PLAYER", "HERO_POWER", "ENCHANTMENT"]);

function lookupCardMeta(cardId, cardIdIndex, fallbackName = "") {
  const id = String(cardId || "");
  const meta =
    id && cardIdIndex && typeof cardIdIndex.get === "function"
      ? cardIdIndex.get(id) || null
      : null;

  const rawCost = meta && meta.cost != null ? meta.cost : "-";
  const numericCost = rawCost === "-" ? 999 : Number(rawCost);

  return {
    cardId: id,
    name: (meta && meta.name) || fallbackName || id || "未知卡牌",
    cost: rawCost,
    numericCost: Number.isFinite(numericCost) ? numericCost : 999,
  };
}

function compareCardsByCost(a, b) {
  if (a.numericCost !== b.numericCost) return a.numericCost - b.numericCost;
  if (Boolean(a.isCreated) !== Boolean(b.isCreated)) return a.isCreated ? 1 : -1;
  return String(a.name || "").localeCompare(String(b.name || ""), "zh-Hans-CN");
}

class TrackerEngine {
  constructor(options = {}) {
    this.origin = (options.origin || SITE_ORIGIN).replace(/\/+$/, "");
    this.initialDeckCode = "";
    this.initialDeckName = "";
    this.initialDeckCounts = new Map(); // cardId -> initial count
    this.hasInitialDeck = false;
    // 原型锁定：防止 best 在 T3-T5 之间反复跳，见 docs/decisions-tracker.md D10。
    this.lockedArchetype = null; // { archetype, deckCode, hits }
  }

  clearInitialDeck() {
    this.initialDeckCode = "";
    this.initialDeckName = "";
    this.initialDeckCounts = new Map();
    this.hasInitialDeck = false;
  }

  /**
   * Populate starting decklist from a Decks.log deckstring + dbfIdIndex.
   */
  setInitialDeckFromCode(deckCode, { dbfIdIndex = null, deckName = "" } = {}) {
    const decoded = decodeDeckstring(deckCode);
    if (!decoded || !dbfIdIndex || typeof dbfIdIndex.get !== "function" || dbfIdIndex.size === 0) {
      return false;
    }

    const nextCounts = new Map();
    let mappedTotal = 0;
    for (const [dbfId, count] of decoded.cards.entries()) {
      const meta = dbfIdIndex.get(dbfId);
      if (!meta || !meta.cardId) continue;
      nextCounts.set(meta.cardId, (nextCounts.get(meta.cardId) || 0) + count);
      mappedTotal += count;
    }

    if (nextCounts.size === 0 || mappedTotal === 0) {
      return false;
    }

    this.initialDeckCode = String(deckCode || "").trim();
    this.initialDeckName = String(deckName || "").trim();
    this.initialDeckCounts = nextCounts;
    this.hasInitialDeck = true;
    return true;
  }

  _inferLocalPlayerId(parserState) {
    if (parserState.localPlayerId != null) return parserState.localPlayerId;
    for (const e of parserState.entities.values()) {
      if (e.zone === "HAND" && e.cardId && !e.isCoinCard && e.controller) {
        return e.controller;
      }
    }
    return 1;
  }

  buildSnapshot({ parserState, cardIdIndex = null, dbfIdIndex = null, decks = null, deckMeta = null } = {}) {
    // 不在对局中（选牌前 / 已结束）就丢掉原型锁定，下一局重新开始判断。
    if (!parserState || parserState.phase !== "IN_GAME") {
      this.lockedArchetype = null;
    }
    if (!parserState || parserState.phase === "IDLE" || parserState.ignoredMode) {
      return {
        active: false,
        phase: parserState ? parserState.phase : "IDLE",
        turn: 0,
        displayTurn: 0,
        friendlyClassZh: null,
        opponentClassZh: null,
        player: {
          mode: this.hasInitialDeck ? "deck" : "seen",
          deckName: this.initialDeckName || (deckMeta && deckMeta.archetype) || "",
          deckCount: 0,
          handCount: 0,
          draw1Prob: 0,
          draw2Prob: 0,
          cards: [],
        },
        opponent: {
          classZh: null,
          deckCount: 0,
          handCount: 0,
          hand: [],
          playedCards: [],
          prediction: buildWaitingPrediction(),
          discardCount: 0,
          knownHandCount: 0,
          unknownHandCount: 0,
          unseenPool: { total: 0, hand: 0, deck: 0 },
        },
      };
    }

    const localId = this._inferLocalPlayerId(parserState);
    const oppId = localId === 1 ? 2 : 1;

    const localPlayer = parserState.players.get(localId);
    const oppPlayer = parserState.players.get(oppId);
    const localHeroId = localPlayer ? localPlayer.heroEntityId : null;
    const oppHeroId = oppPlayer ? oppPlayer.heroEntityId : null;

    let playerDeckCount = 0;
    let playerHandCount = 0;
    let oppDeckCount = 0;

    const outOfDeckOriginal = new Map(); // cardId -> count left DECK
    const createdInDeck = new Map(); // cardId -> count currently in DECK
    const seenLocalCards = new Map(); // degraded mode: cardId -> { totalSeen, inDeck, isCreated }
    const oppRevealedMap = new Map(); // key -> { cardId, count, isCreated, fallbackName }
    const oppHandEntities = [];
    // 「已消耗」= 离开牌库且不在手牌（打出 / 死亡 / 弃掉）；「明牌在手」= 身份已知的手牌。
    // 两者都算匹配证据，但显示时必须分开：明牌在手不是「已出」，扣错会让那行直接消失。
    const oppConsumedMap = new Map(); // cardId -> count（非衍生）
    const oppKnownHandMap = new Map(); // cardId -> count（非衍生）

    for (const e of parserState.entities.values()) {
      if (!e || NON_CARD_TYPES.has(e.cardType)) continue;
      if (e.id === localHeroId || e.id === oppHeroId) continue;

      const isCoin = Boolean(e.isCoinCard || isCoinCardId(e.cardId));

      // Current zone counts by current controller
      if (e.controller === localId) {
        if (e.zone === "DECK") playerDeckCount += 1;
        else if (e.zone === "HAND") playerHandCount += 1;
      } else if (e.controller === oppId) {
        if (e.zone === "DECK") oppDeckCount += 1;
        else if (e.zone === "HAND") oppHandEntities.push(e);
      }

      // Friendly deck tracking
      const ownerLocal = e.initialController === localId || (e.initialController === null && e.controller === localId);
      if (ownerLocal && !isCoin && e.cardId) {
        if (this.hasInitialDeck) {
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

    // Build player card rows
    const playerCards = [];
    if (this.hasInitialDeck) {
      for (const [cardId, initCount] of this.initialDeckCounts.entries()) {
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
          artUrl: `${this.origin}/card-art/${encodeURIComponent(cardId)}.jpg`,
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
          artUrl: `${this.origin}/card-art/${encodeURIComponent(cardId)}.jpg`,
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
          artUrl: `${this.origin}/card-art/${encodeURIComponent(item.cardId)}.jpg`,
        });
      }
    }
    playerCards.sort(compareCardsByCost);

    // Build opponent revealed cards
    const oppPlayedCards = []; // 已出（底部列表 + 折叠条计数）：明牌在手不计入
    const oppRevealedCards = []; // 全部已露面（含明牌在手）：只作原型匹配证据
    for (const item of oppRevealedMap.values()) {
      const meta = lookupCardMeta(item.cardId, cardIdIndex, item.fallbackName);
      oppRevealedCards.push({
        cardId: item.cardId,
        count: item.count,
        isCreated: item.isCreated,
      });
      const shown = item.count - item.inHand;
      if (shown <= 0) continue;
      oppPlayedCards.push({
        cardId: item.cardId,
        name: meta.name,
        cost: meta.cost,
        numericCost: meta.numericCost,
        count: shown,
        isCreated: item.isCreated,
        artUrl: `${this.origin}/card-art/${encodeURIComponent(item.cardId)}.jpg`,
      });
    }
    oppPlayedCards.sort(compareCardsByCost);

    // Build opponent current hand left-to-right
    oppHandEntities.sort((a, b) => (a.zonePos || 0) - (b.zonePos || 0) || a.id - b.id);
    const oppHand = oppHandEntities.map((e, idx) => {
      const isCoin = Boolean(e.isCoinCard || isCoinCardId(e.cardId));
      const isCreated = !isCoin && Boolean(e.isCreated);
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
      };
    });

    const draw1Prob =
      playerDeckCount > 0 ? Number(((1 / playerDeckCount) * 100).toFixed(1)) : 0;
    const draw2Prob =
      playerDeckCount > 0 ? Number((Math.min(1, 2 / playerDeckCount) * 100).toFixed(1)) : 0;

    const prediction = predictOpponent({
      oppClassZh: parserState.opponentClassZh,
      oppPlayedCards: oppRevealedCards,
      decks,
      cardIdIndex,
      dbfIdIndex,
      origin: this.origin,
      oppConsumedMap,
      oppKnownHandMap,
      discardCount: Number(parserState.oppDiscardCount || 0),
      locked: this.lockedArchetype,
    });
    // 锁定状态由预测器判定（换不换原型是同一处规矩），这里只负责持久化。
    this.lockedArchetype = prediction.lockNext || null;

    // 未露面池 = 身份未知的手牌 + 牌库。它含所有牌（不只威胁牌），所以会大于威胁区行数之和。
    let unknownHandCount = 0;
    for (const e of oppHandEntities) {
      if (!e.cardId && !e.isCoinCard) unknownHandCount += 1;
    }
    const knownHandCount = oppKnownHandMap.size
      ? Array.from(oppKnownHandMap.values()).reduce((a, b) => a + b, 0)
      : 0;

    return {
      active: true,
      phase: parserState.phase,
      turn: parserState.turn,
      displayTurn: parserState.displayTurn,
      friendlyClassZh: parserState.friendlyClassZh,
      opponentClassZh: parserState.opponentClassZh,
      player: {
        mode: this.hasInitialDeck ? "deck" : "seen",
        deckName: this.initialDeckName || (deckMeta && deckMeta.archetype) || "",
        deckCount: playerDeckCount,
        handCount: playerHandCount,
        draw1Prob,
        draw2Prob,
        cards: playerCards,
      },
      opponent: {
        classZh: parserState.opponentClassZh,
        deckCount: oppDeckCount,
        handCount: oppHand.length,
        hand: oppHand,
        playedCards: oppPlayedCards,
        prediction,
        discardCount: Number(parserState.oppDiscardCount || 0),
        knownHandCount,
        unknownHandCount,
        unseenPool: {
          total: unknownHandCount + oppDeckCount,
          hand: unknownHandCount,
          deck: oppDeckCount,
        },
      },
    };
  }
}

module.exports = {
  TrackerEngine,
};
