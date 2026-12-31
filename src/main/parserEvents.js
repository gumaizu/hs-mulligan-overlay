"use strict";

const { createMulliganCollector } = require("./mulliganCollector");
const { clearArenaDraftState } = require("./arenaDraftOcr");
const { isArenaMatch: readArenaMatch } = require("./dataSync");
const { mulliganKey } = require("./mulliganCoach");
const {
  MATCH_MODE_ARENA, MATCH_MODE_STANDARD, createMatchIdentity, resolveEffectiveMatchMode, buildSettlementSnapshot,
} = require("../core/matchIdentity");

function setupParserEvents(ctx) {
  const {
    state, applyDecksLogMatch, flushTrackerPush, scheduleTrackerPush, recomputeMulliganAdvice,
    syncSlotStrip, pushPanelState, maybeApplyPowerFallback, buildTrackerState, buildTacticalState, resolveMetaMatch = null,
  } = ctx;

  if (!state.matchIdentity) state.matchIdentity = createMatchIdentity();
  const safe = (fn) => { try { fn(); } catch {} };
  const setMatchActive = (active) => {
    if (state.windowManager?.setMatchActive) safe(() => state.windowManager.setMatchActive(active));
  };
  const cancelCoachGate = () => {
    if (state.coachUpdateGate?.cancel) safe(() => state.coachUpdateGate.cancel());
  };
  const hideLeaveUi = () => {
    const keepReview = Boolean(state.lastPostGameReview);
    if (state.windowManager?.hideTrackers && !keepReview) safe(() => state.windowManager.hideTrackers());
    else if (keepReview && state.windowManager?.setTrackerSideVisible) safe(() => state.windowManager.setTrackerSideVisible("opponent", false));
  };
  const collector = createMulliganCollector(() => state.parser);

  state.onSceneEnterGameplay = (info) => safe(() => state.matchIdentity.onLateSceneEnter(info));
  state.onPowerLogRotate = () => {
    safe(() => state.matchIdentity.abortToIdle());
    safe(() => collector.resetCollect());
    if (state.blunderLoop?.onSceneLeave) safe(() => state.blunderLoop.onSceneLeave({ deferCleanup: false }));
  };

  state.onSceneLeaveGameplay = (info) => {
    const idState = state.matchIdentity.getState();
    if (!state.matchIdentity.shouldHandleSceneLeave(info)) {
      if (idState.lifecycle === "settled") {
        setMatchActive(false);
        hideLeaveUi();
        pushPanelState();
        flushTrackerPush();
      }
      return;
    }
    setMatchActive(false);
    cancelCoachGate();
    state.mulliganAi = null;
    clearArenaDraftState(state);
    if (state.coachController?.reset) safe(() => state.coachController.reset());

    if (idState.lifecycle === "active") {
      const isArena = idState.matchMode === MATCH_MODE_ARENA;
      state.matchIdentity.markLeavingPending(
        isArena
          ? { myDeckName: "地下竞技场", mySlug: "arena", oppArchetype: "", oppSlug: "unknown" }
          : {
              myDeckName:
                state.selectedDeckFull?.["卡组原型"] || state.selectedDeckFull?.["卡组名称"] ||
                state.autoMatch?.userDeckName || state.autoMatch?.archetype || "",
              mySlug: String(state.selectedDeckFull?.["卡组原型英文"] || state.autoMatch?.archetypeEn || "unknown"),
              oppArchetype: state.lastOppArchetype || "",
              oppSlug: state.lastOppRadarSlug || "unknown",
            }
      );
      if (state.blunderLoop?.onSceneLeave) safe(() => state.blunderLoop.onSceneLeave({ deferCleanup: true }));
    } else {
      collector.resetCollect();
      safe(() => state.parser?.reset?.());
      state.lastOppArchetype = null;
      state.manualDeckOverrideInGame = false;
      state.recentDecksLogMatch = null;
      if (state.blunderLoop) {
        safe(() => {
          if (typeof state.blunderLoop.onSceneLeave === "function") state.blunderLoop.onSceneLeave({ deferCleanup: false });
          else if (typeof state.blunderLoop.onGameCreate === "function") state.blunderLoop.onGameCreate();
        });
      }
    }
    recomputeMulliganAdvice();
    hideLeaveUi();
    pushPanelState();
    flushTrackerPush();
  };

  state.decksParser.on("deck:selected", (payload) => {
    state.manualDeckOverrideInGame = false;
    state.pendingDecksLogPayload = payload;
    if (state.dataClient && state.dataClient.dbfIdIndex.size > 0) {
      state.trackerEngine.setInitialDeckFromCode(payload.code, {
        dbfIdIndex: state.dataClient.dbfIdIndex, deckName: payload.name,
      });
    }
    applyDecksLogMatch(payload).catch(() => {});
    flushTrackerPush();
  });

  const planLines = () => (state.coachController?.gamePlan?.promptText ? state.coachController.gamePlan.promptText() : "");
  const isArenaMatch = () => readArenaMatch(state) === true;
  const endMulligan = () => {
    state.mulliganAi = null;
    safe(() => state.coachController?.onMulliganEnd?.());
  };

  state.parser.on("tracker:update", () => {
    collector.collectTracker();
    scheduleTrackerPush();
  });

  state.parser.on("mulligan:start", (payload) => {
    clearArenaDraftState(state);
    setMatchActive(true);
    recomputeMulliganAdvice();
    const game = Array.isArray(payload?.mulliganCards) ? payload : state.parser.getState?.();
    collector.startMulligan(game?.mulliganCards);
    const arena = isArenaMatch();
    if (state.coachController && game) {
      safe(() => {
        state.coachController.onMulliganStart({
          requestKey: mulliganKey(state, game, arena),
          currentKey: () => mulliganKey(state, state.parser.getState(), isArenaMatch()),
          cards: game.mulliganCards,
          deckName: arena ? "地下竞技场" : state.selectedDeckFull?.["卡组原型"] || "",
          deckClass: (arena ? game.friendlyClassZh : state.selectedDeckFull?.["职业"]) || "",
          isCoin: Boolean(game.isCoin),
          opponentClassZh: game.opponentClassZh || "",
          oppArchetype: arena ? "" : state.lastOppArchetype || "",
          cardIdIndex: state.dataClient?.cardIdIndex ?? null,
          cardTextIndex: state.cardTextIndex || null,
          stats: arena ? null : state.mulliganAdvice,
          metaMatch: arena ? null : typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null,
          isArena: arena,
        });
      });
    }
    if (state.configStore.get("trackerEnabled") && state.windowManager) state.windowManager.showTrackers({ inactive: true });
    pushPanelState();
    flushTrackerPush();
    if (!arena) maybeApplyPowerFallback(state.gameSeq).catch(() => {});

    const missingShardDeck = state.selectedDeckFull;
    if (missingShardDeck && !missingShardDeck["先后手留牌"] && missingShardDeck["卡组原型英文"] && state.dataClient) {
      const expectedSeq = state.gameSeq;
      const expectedCode = missingShardDeck["卡组代码"];
      state.dataClient.loadArchShard(missingShardDeck["卡组原型英文"]).then(() => {
        if (expectedSeq === state.gameSeq && state.selectedDeckFull?.["卡组代码"] === expectedCode) {
          recomputeMulliganAdvice();
          pushPanelState();
        }
      }).catch(() => {});
    }
  });

  state.parser.on("mulligan:end", () => {
    endMulligan();
    recomputeMulliganAdvice();
    pushPanelState();
    flushTrackerPush();
  });

  state.parser.on("discover:start", () => syncSlotStrip());
  state.parser.on("discover:end", () => syncSlotStrip());

  state.parser.on("choice:start", (payload) => {
    if (!state.coachController || !payload || !Array.isArray(payload.cards)) return;
    try {
      const arena = isArenaMatch();
      const trackerSnapshot = buildTrackerState();
      const deckName = arena ? "地下竞技场" : state.selectedDeckFull?.["卡组原型"] || state.autoMatch?.userDeckName || "";
      const oppPred = !arena && trackerSnapshot?.opponent?.prediction;
      state.coachController.onDiscoverStart({
        choiceId: payload.choiceId,
        cards: payload.cards,
        source: payload.source || null,
        boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
        deckName,
        oppArchetype: oppPred?.best?.archetype || "",
        oppKeyCards: oppPred?.keyCards || [],
        cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
        entities: state.parser.entities,
        deck: arena ? null : state.selectedDeckFull,
        tactical: buildTacticalState(),
        cardTextIndex: state.cardTextIndex || null,
        playbookHint:
          !arena && typeof state.resolvePlaybookHint === "function"
            ? state.resolvePlaybookHint({
                boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
                deckName,
                deckArchetype: state.selectedDeckFull?.["卡组原型"] || "",
                deckClass: state.selectedDeckFull?.["职业"] || "",
                oppArchetype: oppPred?.best?.archetype || "",
                mode: "discover",
              })
            : "",
        ledgerLines: trackerSnapshot?.ledger?.lines?.text || "",
        anchorLines: planLines(),
        oppInference: arena ? null : trackerSnapshot?.oppDeckInference || null,
        oppPlayed: trackerSnapshot?.boardSnapshot?.opp?.playedCards || null,
        db: state.dataClient || null,
        isArena: arena,
      });
    } catch {}
  });

  state.parser.on("choice:end", () => {
    if (state.coachController) state.coachController.onDiscoverEnd();
  });

  state.parser.on("card:played", (play) => {
    if (state.coachController && play) safe(() => state.coachController.recordPlay(play.turn, play));
    if (state.blunderLoop && play) safe(() => state.blunderLoop.onCardPlayed(play));
  });

  state.parser.on("game:end", (payload) => {
    const isCatchup = Boolean(state.watcher?.isCatchup);
    const idBefore = state.matchIdentity.getState();
    const wasLeavingPending = idBefore.lifecycle === "leaving_pending_complete";
    if (!isCatchup && state.matchIdentity.isInMatch() && !state.matchIdentity.markCompleteReceived()) return;

    setMatchActive(false); safe(cancelCoachGate); safe(() => clearArenaDraftState(state));
    let settlement = null, blunderHandled = false;
    try {
      const pending = state.matchIdentity.getPendingSettlement();
      const effectiveMode =
        pending && (pending.matchMode === MATCH_MODE_ARENA || pending.matchMode === MATCH_MODE_STANDARD)
          ? pending.matchMode
          : resolveEffectiveMatchMode(state);
      const isArenaHint = effectiveMode === MATCH_MODE_ARENA;
      let oppArchFallback = isArenaHint ? "" : pending?.oppArchetype || state.lastOppArchetype || "";
      if (
        !isCatchup && !isArenaHint && !(effectiveMode === "unknown" && state.sceneSync) &&
        !oppArchFallback && payload?.oppClassZh && state.dataClient && state.trackerEngine
      ) {
        safe(() => {
          const snap = state.trackerEngine.buildSnapshot({
            parserState: { ...state.parser.getTrackerInput(), phase: "IN_GAME" },
            cardIdIndex: state.dataClient.cardIdIndex, dbfIdIndex: state.dataClient.dbfIdIndex, decks: state.dataClient.decks,
          });
          if (snap?.opponent?.prediction?.status === "matched") oppArchFallback = snap.opponent.prediction.best?.archetype || "";
        });
      }
      const meta = !isArenaHint && typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null;
      const mySlug = isArenaHint
        ? "arena"
        : meta?.slug || String(state.selectedDeckFull?.["卡组原型英文"] || state.autoMatch?.archetypeEn || "unknown");
      settlement = buildSettlementSnapshot({
        identityState: idBefore, pendingSettlement: pending, payload, state,
        mulliganFields: collector.buildMatchRecordFields(), oppArchetype: oppArchFallback,
        oppSlug: isArenaHint ? "unknown" : state.lastOppRadarSlug || "unknown", mySlug,
      });

      if (state.matchHistory && !isCatchup && payload && !payload.ignoredMode && (settlement.result === "win" || settlement.result === "loss" || settlement.result === "tie")) {
        safe(() => state.matchHistory.recordMatch({
          fingerprint: settlement.fingerprint, timestamp: settlement.gameEndTs,
          ...(settlement.matchMode === MATCH_MODE_ARENA ? { mode: MATCH_MODE_ARENA } : {}),
          deckName: settlement.myDeckName, playerClassZh: settlement.friendlyClassZh,
          oppClassZh: settlement.oppClassZh, oppArchetype: settlement.oppArchetype,
          isCoin: settlement.isCoin, result: settlement.result, turns: settlement.turns,
          durationSec: settlement.durationSec, ...settlement.mulliganFields,
        }));
      }
      if (!isCatchup && state.matchIdentity.isInMatch()) state.matchIdentity.markSettled(settlement.settlementId);
      if (state.coachController && payload) {
        if (!isCatchup && !payload.ignoredMode && (payload.result === "win" || payload.result === "loss" || payload.result === "conceded")) {
          safe(() => state.coachController.finishGame(payload.result === "win"));
        }
        safe(() => state.coachController.reset());
      }
      if (state.blunderLoop && payload) { blunderHandled = true; safe(() => state.blunderLoop.onGameEnd(payload, settlement)); }
    } finally {
      if (!blunderHandled && state.blunderLoop?.onSceneLeave) safe(() => state.blunderLoop.onSceneLeave({ deferCleanup: false }));
      safe(collector.resetCollect);
      state.lastOppArchetype = null; state.manualDeckOverrideInGame = false; state.recentDecksLogMatch = null; state.mulliganAi = null;
      if (!isCatchup && wasLeavingPending && state.parser?.phase === "IDLE") safe(() => state.parser.reset());
      if (!isCatchup) safe(() => state.matchIdentity.markCleanupDone());
      safe(recomputeMulliganAdvice);
      if (state.windowManager) safe(() => state.windowManager.hideTrackers());
      safe(pushPanelState); safe(flushTrackerPush);
      if (state.diagnosticsBridge?.sampleMemory) safe(() => state.diagnosticsBridge.sampleMemory());
    }
  });

  state.parser.on("game:over", () => {
    endMulligan(); setMatchActive(false); cancelCoachGate(); clearArenaDraftState(state); collector.resetCollect();
    if (state.windowManager?.hideTrackers) safe(() => state.windowManager.hideTrackers());
    if (state.windowManager?.hideSlotStrip) safe(() => state.windowManager.hideSlotStrip());
    pushPanelState(); flushTrackerPush();
  });

  state.parser.on("game:create", () => {
    cancelCoachGate(); clearArenaDraftState(state); setMatchActive(true);
    state.gameSeq += 1;
    const isCatchup = Boolean(state.watcher?.isCatchup);
    const sceneEntry = state.sceneSync?.getEntrySnapshot ? state.sceneSync.getEntrySnapshot() : null;
    state.matchIdentity.beginGame({ gameSeq: state.gameSeq, sceneEntry, isCatchup });
    collector.resetCollect();
    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    state.mulliganAi = null;
    if (state.coachController) state.coachController.reset();
    if (state.blunderLoop) safe(() => state.blunderLoop.onGameCreate());
    if (state.recentDecksLogMatch && Date.now() - state.recentDecksLogMatch.matchedAt > 90000) state.recentDecksLogMatch = null;
    if (state.autoMatch?.source === "power_fallback") state.autoMatch = null;
    safe(() => {
      const hw = state.hub?.window, w = hw?.win;
      if (!w) return;
      const vis = typeof w.isVisible === "function" ? w.isVisible() : typeof hw.isVisible === "function" ? hw.isVisible() : true;
      if (vis) (typeof hw.hide === "function" ? hw.hide() : w.hide?.());
    });
    if (state.configStore.get("trackerEnabled") && state.windowManager) state.windowManager.showTrackers({ inactive: true });
    recomputeMulliganAdvice(); pushPanelState(); flushTrackerPush();
  });
}

module.exports = { setupParserEvents };
