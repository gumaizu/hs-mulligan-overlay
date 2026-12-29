"use strict";

// 记牌器核心：把 parser 的输入整理成左右两侧窗口要的快照。
//
// 2026-12-10 纯结构重构（行为零变化），按职责拆出三块：
//   · entityScan.js      实体单遍扫描归类（三个计数 + 四张索引表 + 奥秘两组）
//   · cardRowBuilder.js  三类卡牌行（我方牌库 / 对手已出 / 对手手牌槽位）
//   · cardMeta.js        卡牌元信息查询与排序（formatProbPct 也在这里，本文件再导出）
// 本文件只留：牌组码解码、玩家 ID 推断、手牌趋势采样、预测/奥秘接线与快照组装。

const { SITE_ORIGIN } = require("./constants");
const { decodeDeckstring } = require("./deckDetector");
const { buildWaitingPrediction, predictOpponent, isKeyThreatCard } = require("./opponentPredictor");
const { collectSecrets, applySecretCandidates } = require("./secretAdvisor");
const { scanEntities } = require("./entityScan");
const {
  buildPlayerCards,
  buildOpponentPlayedCards,
  buildOpponentHand,
} = require("./cardRowBuilder");
const { formatProbPct, lookupCardMeta, compareCardsByCost } = require("./cardMeta");
const { buildBoardSnapshot } = require("./boardSnapshot");
const { syncHandRetention, summarizeHandRetention } = require("./handRetention");
const { createCardLedger, buildLedgerLines, emptyLedgerLines } = require("./cardLedger");

/** 手牌趋势只保留最近几个回合，再多会把 256px 那一行撑换行。 */
const HAND_SERIES_LIMIT = 5;

class TrackerEngine {
  constructor(options = {}) {
    this.origin = (options.origin || SITE_ORIGIN).replace(/\/+$/, "");
    this.initialDeckCode = "";
    this.initialDeckName = "";
    this.initialDeckCounts = new Map(); // cardId -> initial count
    this.hasInitialDeck = false;
    // 原型锁定：防止 best 在 T3-T5 之间反复跳，见 docs/decisions-tracker.md D10。
    this.lockedArchetype = null; // { archetype, deckCode, hits }
    // 个人关注牌名（config.json 的 focusCards）：命中即当我方关键牌，见 D12。
    this.focusCards = new Set();
    // 对手手牌趋势：只在对手回合结束时采样一次，见 D14。
    this._handSeries = [];
    this._lastCurrentPlayer = null;
    this._lastOppHand = 0;
    this._lastSeriesTurn = 0;
    // 对手手牌留存表（D76）：entityId -> 留存元信息，每帧按当前 HAND 重建。
    this._oppHandRetention = new Map();
    // 对局台账（D85）：我方已打出的牌走增量状态机；牌库剩余量仍由 buildPlayerCards 定。
    this._cardLedger = createCardLedger();
  }

  setFocusCards(names) {
    const list = Array.isArray(names) ? names : [];
    this.focusCards = new Set(
      list.map((n) => String(n || "").trim()).filter(Boolean)
    );
  }

  /** 一张我方牌算不算关键牌：个人名单优先，其次复用现成两张表。 */
  _isFocusCard(meta) {
    if (!meta) return false;
    if (this.focusCards.size > 0 && this.focusCards.has(meta.name)) return true;
    return isKeyThreatCard(meta);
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

  buildSnapshot({
    parserState,
    isArena = false,
    boardState = null,
    cardIdIndex = null,
    dbfIdIndex = null,
    decks = null,
    deckMeta = null,
    cardTextIndex = null,
  } = {}) {
    // Decks.log 的初始构筑跨局保留，竞技场本帧只按实体记牌。
    const hasInitialDeck = !isArena && this.hasInitialDeck;
    const deckName = (!isArena && this.initialDeckName) || deckMeta?.archetype || "";
    // 不在对局中（选牌前 / 已结束）就丢掉原型锁定与手牌趋势，下一局重新开始判断。
    if (!parserState || parserState.phase !== "IN_GAME") {
      this.lockedArchetype = null;
      this._handSeries = [];
      this._lastCurrentPlayer = null;
      this._lastOppHand = 0;
      this._lastSeriesTurn = 0;
      this._oppHandRetention = new Map();
      this._cardLedger.reset();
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
          mode: hasInitialDeck ? "deck" : "seen",
          deckName,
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
          secretCount: 0,
          secrets: { active: [], triggered: [], triggeredCount: 0 },
          handSeries: [],
          unseenPool: { total: 0, hand: 0, deck: 0 },
          handRetention: summarizeHandRetention(null, 0),
        },
        // D85：非对局的固定空形状，教练侧不用判空。
        ledger: { mode: "seen", deckTotal: 0, myPlayed: [], myPlayedTotal: 0, lines: emptyLedgerLines() },
        boardSnapshot: boardState
          ? buildBoardSnapshot(boardState, { cardIdIndex, dbfIdIndex })
          : {
              active: false,
              phase: parserState ? parserState.phase : "IDLE",
              turn: 0,
              displayTurn: 0,
              isMyTurn: false,
            },
      };
    }

    const localId = this._inferLocalPlayerId(parserState);
    const oppId = localId === 1 ? 2 : 1;

    const localPlayer = parserState.players.get(localId);
    const oppPlayer = parserState.players.get(oppId);
    const localHeroId = localPlayer ? localPlayer.heroEntityId : null;
    const oppHeroId = oppPlayer ? oppPlayer.heroEntityId : null;

    // 实体归类（三个计数 + 索引表）全在 entityScan，这里只取结果。
    const scan = scanEntities({
      entities: parserState.entities,
      localId,
      oppId,
      localHeroId,
      oppHeroId,
      hasInitialDeck,
    });
    const { playerDeckCount, playerHandCount, oppDeckCount } = scan;

    const playerCards = buildPlayerCards({
      hasInitialDeck,
      initialDeckCounts: hasInitialDeck ? this.initialDeckCounts : null,
      playerDeckCount,
      outOfDeckOriginal: scan.outOfDeckOriginal,
      createdInDeck: scan.createdInDeck,
      seenLocalCards: scan.seenLocalCards,
      cardIdIndex,
      origin: this.origin,
      isKeyCard: (meta) => this._isFocusCard(meta),
    });

    // 已出（底部列表 + 折叠条计数）：明牌在手不计入；revealedCards 另作原型匹配证据。
    const { playedCards: oppPlayedCards, revealedCards: oppRevealedCards } =
      buildOpponentPlayedCards({
        oppRevealedMap: scan.oppRevealedMap,
        cardIdIndex,
        origin: this.origin,
      });

    // 手牌留存表（D76）：每帧按「当前还在 HAND 的实体」重建，出牌/弃牌/洗回自动清理。
    this._oppHandRetention = syncHandRetention({
      previous: this._oppHandRetention,
      handEntities: scan.oppHandEntities,
      currentTurn: parserState.displayTurn,
    });

    const oppHand = buildOpponentHand({
      oppHandEntities: scan.oppHandEntities,
      cardIdIndex,
      currentTurn: parserState.displayTurn,
      retention: this._oppHandRetention,
    });

    // 手牌趋势（D14）：只在「对手回合结束、切回我方」那一刻采一次。
    // 回合开始那一帧他刚摸完牌，会把「他打空了」这个信号抹掉。
    const localIsCurrent = Boolean(localPlayer && localPlayer.isCurrentPlayer);
    const oppIsCurrent = Boolean(oppPlayer && oppPlayer.isCurrentPlayer);
    const currentPlayerId = localIsCurrent ? localId : oppIsCurrent ? oppId : null;
    if (
      this._lastCurrentPlayer === oppId &&
      currentPlayerId === localId &&
      this._lastSeriesTurn > 0
    ) {
      this._handSeries.push({ turn: this._lastSeriesTurn, hand: this._lastOppHand });
      if (this._handSeries.length > HAND_SERIES_LIMIT) this._handSeries.shift();
    }
    if (currentPlayerId != null) this._lastCurrentPlayer = currentPlayerId;
    this._lastOppHand = oppHand.length;
    if (parserState.displayTurn > 0) this._lastSeriesTurn = parserState.displayTurn;

    const draw1Prob =
      playerDeckCount > 0 ? Number(((1 / playerDeckCount) * 100).toFixed(1)) : 0;
    const draw2Prob =
      playerDeckCount > 0 ? Number((Math.min(1, 2 / playerDeckCount) * 100).toFixed(1)) : 0;

    // 奥秘的整理与「扣不扣」判断都在 secretAdvisor / 预测器里，这里只传实体。
    const secrets = collectSecrets({
      activeSecrets: scan.oppActiveSecrets,
      triggeredSecrets: scan.oppTriggeredSecrets,
      metaOf: (cardId) => lookupCardMeta(cardId, cardIdIndex),
      fallbackClassZh: parserState.opponentClassZh || "",
    });

    const prediction = isArena ? buildWaitingPrediction() : predictOpponent({
      oppClassZh: parserState.opponentClassZh,
      oppPlayedCards: oppRevealedCards,
      decks,
      cardIdIndex,
      dbfIdIndex,
      origin: this.origin,
      oppConsumedMap: scan.oppConsumedMap,
      oppKnownHandMap: scan.oppKnownHandMap,
      discardCount: Number(parserState.oppDiscardCount || 0),
      locked: this.lockedArchetype,
      triggeredSecretCounts: secrets.counts,
    });
    // 锁定状态由预测器判定（换不换原型是同一处规矩），这里只负责持久化。
    this.lockedArchetype = prediction.lockNext || null;

    // 候选集要等原型定下来才知道该收窄到哪套构筑（D18），所以放在预测之后。
    // 赛制暂时钉死标准（dataClient 没有模式字段），换狂野再说。
    applySecretCandidates(secrets, {
      deckCode: (prediction.best && prediction.best.deckCode) || "",
      dbfIdIndex,
    });

    // 命中构筑的触发奥秘并进「已出」（带 fromSecret 角标）：保证底部计数与威胁区扣减
    // 说的是同一件事。不并进去的话，威胁区少一行、底部计数却没变。
    for (const item of prediction.triggeredInDeck || []) {
      const meta = lookupCardMeta(item.cardId, cardIdIndex);
      oppPlayedCards.push({
        cardId: item.cardId,
        name: meta.name,
        cost: meta.cost,
        numericCost: meta.numericCost,
        count: item.count,
        isCreated: false,
        fromSecret: true,
        artUrl: `${this.origin}/card-art/${encodeURIComponent(item.cardId)}.jpg`,
      });
    }
    if (prediction.triggeredInDeck && prediction.triggeredInDeck.length > 0) {
      oppPlayedCards.sort(compareCardsByCost);
    }

    // 未露面池 = 身份未知的手牌 + 牌库。它含所有牌（不只威胁牌），所以会大于威胁区行数之和。
    let unknownHandCount = 0;
    for (const e of scan.oppHandEntities) {
      if (!e.cardId && !e.isCoinCard) unknownHandCount += 1;
    }
    const knownHandCount = scan.oppKnownHandMap.size
      ? Array.from(scan.oppKnownHandMap.values()).reduce((a, b) => a + b, 0)
      : 0;

    // 对局台账（D85）：我方已出牌走状态机；牌库剩余量直接吃上面算好的 playerCards，
    // 对手已出牌直接吃 oppPlayedCards —— 两条都不另算一套口径。
    const ledgerMode = hasInitialDeck ? "deck" : "seen";
    const ledgerState = this._cardLedger.sync({
      entities: parserState.entities,
      localId,
      turn: parserState.displayTurn,
      active: true,
    });
    const ledgerLines = buildLedgerLines({
      mode: ledgerMode,
      playerCards,
      deckTotal: playerDeckCount,
      myPlayed: ledgerState.myPlayed,
      oppPlayed: oppPlayedCards,
      cardIdIndex,
      cardTextIndex,
    });

    const snap = {
      active: true,
      phase: parserState.phase,
      turn: parserState.turn,
      displayTurn: parserState.displayTurn,
      friendlyClassZh: parserState.friendlyClassZh,
      opponentClassZh: parserState.opponentClassZh,
      player: {
        mode: ledgerMode,
        deckName,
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
        secretCount: secrets.active.length,
        secrets,
        handSeries: this._handSeries.map((s) => ({ ...s })),
        unseenPool: {
          total: unknownHandCount + oppDeckCount,
          hand: unknownHandCount,
          deck: oppDeckCount,
        },
        handRetention: summarizeHandRetention(
          this._oppHandRetention,
          parserState.displayTurn
        ),
      },
      // D85 对局台账：与 player / opponent 平级，渲染层不读，只给教练 Prompt。
      ledger: {
        mode: ledgerMode,
        deckTotal: playerDeckCount,
        myPlayed: ledgerState.myPlayed,
        myPlayedTotal: ledgerState.myPlayedTotal,
        lines: ledgerLines,
      },
    };
    snap.boardSnapshot = boardState
      ? buildBoardSnapshot(boardState, { cardIdIndex, dbfIdIndex, trackerSnapshot: snap })
      : null;
    return snap;
  }
}

module.exports = {
  TrackerEngine,
  formatProbPct,
};
