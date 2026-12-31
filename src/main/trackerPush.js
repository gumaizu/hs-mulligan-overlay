"use strict";

// 记牌器推送（D51）：Power.log 高频 update 经 100ms 节流合成一帧分发给 AI 教练与记牌窗。
const { buildTurnIntelligence, createTurnIntelligenceCache } = require("../core/turnIntelligence");
const { createMyDeckTracker, computeDrawOdds } = require("../core/myDeckTracker");
const { stripCorePrefix } = require("../core/cardNormalize");
const { toPostGameReviewView } = require("../core/postGameHindsightReview");
const { createSecretFrameTracker, syncSecretTracker } = require("../core/secretFrameDiff");
const { annotateArenaTrackerRows } = require("../core/arenaTierDb");
const { resolveEffectiveMatchMode, isEffectiveArenaMatch } = require("../core/matchIdentity");

const PUSH_INTERVAL_MS = 100;

function createTrackerPush(ctx) {
  const {
    state,
    CLASS_COLORS,
    buildTacticalState,
    withPosture,
    resolvePlaybookHint,
    resolveMetaMatch = null,
    buildMulliganMetaHint = null,
    resolveOpponentRadar = null,
    resolveBlunderReminder = null,
    onTrackerSnapshot = null,
    intel = null,
  } = ctx;

  // 单局奥秘帧差分 + 情报总线缓存（换局重置）。
  const secretHost = createSecretFrameTracker();
  const intelligenceCache = createTurnIntelligenceCache();
  const myDeckTracker = createMyDeckTracker();
  let intelligenceSeq;

  function buildTrackerState(precomputedTactical = null) {
    const cfg = state.configStore ? state.configStore.getAll() : {};
    const parserState = state.parser.getTrackerInput();
    const matchMode = resolveEffectiveMatchMode(state);
    const isArenaNullable = isEffectiveArenaMatch(state);
    const isArenaMode = isArenaNullable === true;
    const deck = isArenaMode ? null : state.selectedDeckFull;
    const deckMeta = isArenaMode
      ? { code: "", archetype: "地下竞技场", classZh: parserState.friendlyClassZh || "" }
      : deck
        ? {
            code: deck["卡组代码"] || "",
            archetype: deck["卡组原型"] || "",
            classZh: deck["职业"] || "",
          }
        : null;

    const snapshot = state.trackerEngine.buildSnapshot({
      parserState,
      isArena: isArenaMode,
      boardState: state.parser.getBoardState(),
      cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
      dbfIdIndex: state.dataClient ? state.dataClient.dbfIdIndex : null,
      decks: isArenaMode ? null : state.dataClient ? state.dataClient.decks : null,
      deckMeta,
      // D85：台账要按「关键牌标签」挑牌，词库是唯一可靠来源（缺了就整行省略）
      cardTextIndex: state.cardTextIndex || null,
    });

    // 结算复用本局对手原型，不额外算（竞技场跳过标准形态匹配）。
    if (
      !isArenaMode &&
      snapshot.active &&
      snapshot.opponent &&
      snapshot.opponent.prediction &&
      snapshot.opponent.prediction.status === "matched" &&
      snapshot.opponent.prediction.best &&
      snapshot.opponent.prediction.best.archetype
    ) {
      state.lastOppArchetype = snapshot.opponent.prediction.best.archetype;
    }

    if (!isArenaMode && snapshot.active && snapshot.opponent && typeof resolveOpponentRadar === "function") {
      const radar = resolveOpponentRadar(snapshot);
      if (radar && typeof resolveBlunderReminder === "function") {
        radar.blunderAlert = resolveBlunderReminder(snapshot, radar);
      }
      snapshot.opponent.radar = radar;
      state.lastOppRadarSlug = (radar && radar.slug) || null;
    }

    let mulliganMeta = null;
    if (
      !isArenaMode &&
      parserState.phase === "MULLIGAN" &&
      typeof resolveMetaMatch === "function" &&
      typeof buildMulliganMetaHint === "function"
    ) {
      const metaMatch = resolveMetaMatch();
      if (metaMatch) {
        mulliganMeta = buildMulliganMetaHint(metaMatch, parserState.opponentClassZh);
      }
    }

    const secretState = syncSecretTracker(secretHost, snapshot, state.gameSeq);
    if (snapshot.active && intelligenceSeq !== state.gameSeq) {
      intelligenceSeq = state.gameSeq;
      intelligenceCache.reset();
      myDeckTracker.reset();
    } else if (!snapshot.active) {
      intelligenceSeq = undefined;
      intelligenceCache.reset();
      myDeckTracker.reset();
    }
    const board = snapshot.boardSnapshot || snapshot;
    const intelligence = buildTurnIntelligence(board, {
      trackerSnapshot: snapshot,
      oppClass:
        (snapshot.opponent && snapshot.opponent.classZh) ||
        snapshot.opponentClassZh ||
        (parserState && parserState.opponentClassZh) ||
        "",
      oppPlayed: snapshot.opponent ? snapshot.opponent.playedCards : null,
      oppMaxMana: board.mana ? board.mana.oppMax : undefined,
      cardTextIndex: state.cardTextIndex || null,
      secretState,
      myClass: snapshot.friendlyClassZh || "",
      isArena: isArenaMode,
      myDeckCode: isArenaMode ? "" : state.myDeckCode || "",
      myDeckTracker,
      cache: intelligenceCache,
    });

    // 抽牌概率直接并进我方剩余牌库行，渲染层无需另算一遍（renderer 保持轻）。
    const myDeck = intelligence.myDeck || null;
    if (myDeck && snapshot.player && Array.isArray(myDeck.cards) && Array.isArray(snapshot.player.cards)) {
      const odds = new Map(myDeck.cards.map((c) => [stripCorePrefix(c.cardId), c]));
      const seenMode = snapshot.player.mode === "seen";
      for (const row of snapshot.player.cards) {
        if (!row) continue;
        const rowCount = isArenaMode ? Number(row.inDeckCount) || 0 : Number(row.inDeckCount ?? row.remaining) || 0;
        if (isArenaMode ? rowCount <= 0 : row.isCreated || row.created || (!seenMode && rowCount <= 0)) continue;
        const hit = odds.get(stripCorePrefix(row.cardId));
        if (!hit) continue;
        const cell =
          (isArenaMode || !seenMode) && myDeck.remainingTotal > 0 && rowCount !== hit.remainCopies
            ? computeDrawOdds(myDeck.remainingTotal, rowCount)
            : hit;
        row.nextDrawPct = cell.nextDrawPct;
        row.draw2Pct = cell.draw2Pct;
      }
    }

    const isArena = annotateArenaTrackerRows(snapshot, state) || isArenaMode;

    return {
      ...snapshot,
      matchMode,
      isArena: isArena ? true : isArenaNullable,
      overlayIntel: snapshot.active && typeof intel === "function" ? intel() : null,
      mulliganMeta,
      myDeck,
      burnClock: intelligence.burnClock || null,
      oppDeckInference: isArena ? null : intelligence.oppDeck,
      secretState: intelligence.secrets,
      turnIntelligence: intelligence,
      classColors: CLASS_COLORS,
      locked: Boolean(cfg.trackerLocked),
      trackerHotkey: cfg.trackerHotkey || "Alt+D",
      showPlayerTracker: Boolean(cfg.showPlayerTracker),
      showOpponentTracker: Boolean(cfg.showOpponentTracker),
      tactical: precomputedTactical || buildTacticalState(),
      aiCoach: state.coachController ? state.coachController.getState() : null,
      // 赛后上帝视角复盘：与 panel:state 同源同口径的脱敏展示投影
      postGameReview: toPostGameReviewView(state.lastPostGameReview),
    };
  }

  function flushTrackerPush() {
    if (state._trackerPushTimer) {
      clearTimeout(state._trackerPushTimer);
      state._trackerPushTimer = null;
    }
    const tactical = buildTacticalState();
    const trackerSnapshot = buildTrackerState(tactical);
    if (typeof onTrackerSnapshot === "function") {
      try {
        onTrackerSnapshot(trackerSnapshot, tactical);
      } catch {
        // never block push
      }
    }
    // 姿态只挂一次，教练与记牌卡共用同一份 tactical（竞技场不套标准形态/攻略）。
    const isArenaNow = Boolean(trackerSnapshot && trackerSnapshot.isArena);
    const deckName = isArenaNow
      ? "地下竞技场"
      : (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
        (state.autoMatch && state.autoMatch.userDeckName) ||
        "";
    const oppPred =
      !isArenaNow && trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.prediction;
    const oppArchetype = (oppPred && oppPred.best && oppPred.best.archetype) || "";
    const oppKeyCards = (oppPred && oppPred.keyCards) || [];
    const oppDeckInference = isArenaNow ? null : trackerSnapshot ? trackerSnapshot.oppDeckInference || null : null;
    const metaMatch = !isArenaNow && typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null;
    withPosture(tactical, {
      boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
      deckName,
      oppArchetype,
      oppKeyCards,
    });
    if (state.coachController) {
      try {
        const coachPayload = {
          isArena: isArenaNow,
          boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
          tactical,
          deckName,
          oppArchetype,
          oppKeyCards,
          oppDeckInference,
          turnIntelligence: trackerSnapshot ? trackerSnapshot.turnIntelligence || null : null,
          secretState: trackerSnapshot ? trackerSnapshot.secretState || null : null,
          cardTextIndex: state.cardTextIndex || null,
          deckProfile: isArenaNow ? null : state.deckProfile || null,
          metaMatch,
          trackerSnapshot,
          entities: state.parser ? state.parser.entities : null,
          localPlayerId: state.parser ? state.parser.localPlayerId : null,
          ledgerLines:
            (trackerSnapshot &&
              trackerSnapshot.ledger &&
              trackerSnapshot.ledger.lines &&
              trackerSnapshot.ledger.lines.text) ||
            "",
          playbookHint:
            !isArenaNow && typeof resolvePlaybookHint === "function"
              ? resolvePlaybookHint({
                  boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
                  deckName,
                  deckArchetype:
                    (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) || "",
                  deckClass: (state.selectedDeckFull && state.selectedDeckFull["职业"]) || "",
                  oppArchetype,
                })
              : "",
          reviewEntries: state.reviewHistory ? state.reviewHistory.list() : null,
        };
        if (isArenaNow && coachPayload.reviewEntries) {
          coachPayload.reviewEntries = coachPayload.reviewEntries.filter((e) => e.mode === "arena");
        }
        const gate = state.coachUpdateGate;
        if (gate && typeof gate.push === "function") gate.push(coachPayload);
        else state.coachController.onBoardUpdate(coachPayload);
      } catch {
        // AI coach must never block 100ms push
      }
      if (trackerSnapshot) {
        trackerSnapshot.aiCoach = state.coachController.getState();
      }
    }
    if (state.windowManager) {
      state.windowManager.sendTracker("tracker:state", trackerSnapshot);
      // D73：只发玩家侧记牌窗（主窗已下线），AI 教练卡仍靠这份 tactical。
      state.windowManager.sendTrackerSide("player", "tactical:state", tactical);
    }
    if (typeof state._syncSlotStrip === "function") {
      try {
        state._syncSlotStrip(trackerSnapshot);
      } catch {
        // counter strip must never block tracker push
      }
    }
  }

  // 节流合并：窗口内只留一个定时器，到点补一帧最新状态。
  function scheduleTrackerPush() {
    if (state._trackerPushTimer) return;
    state._trackerPushTimer = setTimeout(() => {
      state._trackerPushTimer = null;
      flushTrackerPush();
    }, PUSH_INTERVAL_MS);
  }

  return { buildTrackerState, flushTrackerPush, scheduleTrackerPush };
}

module.exports = { createTrackerPush, PUSH_INTERVAL_MS };
