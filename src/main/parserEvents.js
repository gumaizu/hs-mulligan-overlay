"use strict";

const { createMulliganCollector } = require("./mulliganCollector");

/**
 * 解析事件装配（D50）：承接 PowerLogParser / DecksLogParser 事件订阅与对局流转。
 * 依赖全由外层注入（零 electron / core / renderer 依赖），可在纯 Node 下测试。
 */
function setupParserEvents(ctx) {
  const {
    state,
    applyDecksLogMatch,
    flushTrackerPush,
    scheduleTrackerPush,
    recomputeMulliganAdvice,
    syncSlotStrip,
    pushPanelState,
    maybeApplyPowerFallback,
    buildTrackerState,
    buildTacticalState,
    resolveMetaMatch = null,
  } = ctx;

  const safe = (fn) => {
    try {
      fn();
    } catch {
      // ignore
    }
  };
  const setMatchActive = (active) => {
    if (state.windowManager && typeof state.windowManager.setMatchActive === "function") {
      safe(() => state.windowManager.setMatchActive(active));
    }
  };
  const collector = createMulliganCollector(() => state.parser);

  // D98：LoadingScreen.log 切局清理（GAMEPLAY -> 大厅）。
  state.onSceneLeaveGameplay = () => {
    setMatchActive(false);
    collector.resetCollect();
    safe(() => {
      if (state.parser && typeof state.parser.reset === "function") state.parser.reset();
    });
    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    state.recentDecksLogMatch = null;
    state.mulliganAi = null;
    state.arenaDraftStrip = null;
    if (state.coachController && typeof state.coachController.reset === "function") {
      safe(() => state.coachController.reset());
    }
    if (state.blunderLoop) {
      safe(() => {
        if (typeof state.blunderLoop.onSceneLeave === "function") state.blunderLoop.onSceneLeave();
        else if (typeof state.blunderLoop.onGameCreate === "function") state.blunderLoop.onGameCreate();
      });
    }
    recomputeMulliganAdvice();
    const keepReview = Boolean(state.lastPostGameReview);
    if (state.windowManager && typeof state.windowManager.hideTrackers === "function" && !keepReview) {
      safe(() => state.windowManager.hideTrackers());
    } else if (keepReview && state.windowManager && typeof state.windowManager.setTrackerSideVisible === "function") {
      safe(() => state.windowManager.setTrackerSideVisible("opponent", false));
    }
    pushPanelState();
    flushTrackerPush();
  };

  state.decksParser.on("deck:selected", (payload) => {
    state.manualDeckOverrideInGame = false;
    state.pendingDecksLogPayload = payload;
    if (state.dataClient && state.dataClient.dbfIdIndex.size > 0) {
      state.trackerEngine.setInitialDeckFromCode(payload.code, {
        dbfIdIndex: state.dataClient.dbfIdIndex,
        deckName: payload.name,
      });
    }
    applyDecksLogMatch(payload).catch(() => {});
    flushTrackerPush();
  });

  /** D86：本局锚点 / 前瞻的注入串；桩控制器可能没有 gamePlan，缺了就当空串。 */
  function planLines() {
    const ctrl = state.coachController;
    return ctrl && ctrl.gamePlan && typeof ctrl.gamePlan.promptText === "function"
      ? ctrl.gamePlan.promptText()
      : "";
  }
  const isArenaMatch = () =>
    Boolean(state.isArenaMatch || (state.sceneSync && typeof state.sceneSync.isArenaMatch === "function" && state.sceneSync.isArenaMatch()));

  state.parser.on("tracker:update", () => {
    collector.collectTracker();
    scheduleTrackerPush();
  });

  state.parser.on("mulligan:start", (payload) => {
    state.arenaDraftStrip = null;
    setMatchActive(true);
    recomputeMulliganAdvice();
    const game =
      payload && Array.isArray(payload.mulliganCards)
        ? payload
        : typeof state.parser.getState === "function"
          ? state.parser.getState()
          : null;
    collector.startMulligan(game && game.mulliganCards);
    const arena = isArenaMatch();
    if (state.coachController && game) {
      safe(() => {
        state.coachController.onMulliganStart({
          cards: game.mulliganCards,
          deckName: arena ? "地下竞技场" : (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) || "",
          deckClass: arena ? (game.friendlyClassZh || "") : (state.selectedDeckFull && state.selectedDeckFull["职业"]) || "",
          isCoin: Boolean(game.isCoin),
          opponentClassZh: game.opponentClassZh || "",
          oppArchetype: arena ? "" : state.lastOppArchetype || "",
          cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
          cardTextIndex: state.cardTextIndex || null,
          stats: arena ? null : state.mulliganAdvice,
          metaMatch: arena ? null : typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null,
          isArena: arena,
        });
      });
    }
    // D73：主悬浮窗已下线，留牌建议只由贴牌条 + 我方记牌窗承载，不再有「自动展开」动作。
    if (state.configStore.get("trackerEnabled") && state.windowManager) {
      state.windowManager.showTrackers({ inactive: true });
    }
    pushPanelState();
    flushTrackerPush();
    if (!arena) maybeApplyPowerFallback(state.gameSeq).catch(() => {});

    const missingShardDeck = state.selectedDeckFull;
    if (
      missingShardDeck &&
      !missingShardDeck["先后手留牌"] &&
      missingShardDeck["卡组原型英文"] &&
      state.dataClient
    ) {
      const expectedSeq = state.gameSeq;
      const expectedCode = missingShardDeck["卡组代码"];
      state.dataClient
        .loadArchShard(missingShardDeck["卡组原型英文"])
        .then(() => {
          // 异步回来时对局可能已经换了：序号与卡组代码都要复核，否则会把上一局的
          // 留牌建议贴到这一局（切卡组比一次 shard 请求快得多）。
          if (
            expectedSeq === state.gameSeq &&
            state.selectedDeckFull &&
            state.selectedDeckFull["卡组代码"] === expectedCode
          ) {
            recomputeMulliganAdvice();
            pushPanelState();
          }
        })
        .catch(() => {});
    }
  });

  state.parser.on("mulligan:end", () => {
    recomputeMulliganAdvice();
    // D86：换牌结束——晚到的留牌结果作废，不许再改锚点或贴牌条。
    if (state.coachController && typeof state.coachController.onMulliganEnd === "function") {
      state.coachController.onMulliganEnd();
    }
    pushPanelState();
    flushTrackerPush();
  });

  // 发现选牌只影响贴牌条，不动记牌窗面板，所以不走 pushPanelState。
  state.parser.on("discover:start", () => {
    syncSlotStrip();
  });

  state.parser.on("discover:end", () => {
    syncSlotStrip();
  });

  state.parser.on("choice:start", (payload) => {
    if (!state.coachController || !payload || !Array.isArray(payload.cards)) return;
    try {
      const arena = isArenaMatch();
      const trackerSnapshot = buildTrackerState();
      const deckName = arena
        ? "地下竞技场"
        : (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
          (state.autoMatch && state.autoMatch.userDeckName) ||
          "";
      const oppPred =
        !arena && trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.prediction;
      state.coachController.onDiscoverStart({
        choiceId: payload.choiceId,
        cards: payload.cards,
        // P2：触发本次发现的来源牌（淹没的地图 / 线圈携载机 …），供 Prompt 注入效果文本。
        source: payload.source || null,
        boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
        deckName,
        oppArchetype: (oppPred && oppPred.best && oppPred.best.archetype) || "",
        oppKeyCards: (oppPred && oppPred.keyCards) || [],
        cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
        entities: state.parser.entities,
        deck: arena ? null : state.selectedDeckFull,
        // D42：发现找牌要判「是不是在斩杀射程内」，必须带上战术态
        tactical: buildTacticalState(),
        // D46：光环随从的效果要从词库取，否则三选一看不到对面的持续收益
        cardTextIndex: state.cardTextIndex || null,
        // D59：发现侧只按卡组赢法给一句极简思路，不给配合锁也不给对阵预警
        playbookHint:
          !arena && typeof state.resolvePlaybookHint === "function"
            ? state.resolvePlaybookHint({
                boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
                deckName,
                deckArchetype:
                  (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) || "",
                deckClass: (state.selectedDeckFull && state.selectedDeckFull["职业"]) || "",
                oppArchetype: (oppPred && oppPred.best && oppPred.best.archetype) || "",
                mode: "discover",
              })
            : "",
        // D85：剩余牌库 + 双方已交牌（台账没算出来就是空串，Prompt 自动省略）
        ledgerLines:
          (trackerSnapshot &&
            trackerSnapshot.ledger &&
            trackerSnapshot.ledger.lines &&
            trackerSnapshot.ledger.lines.text) ||
          "",
        // D86：本局锚点 / 下回合前瞻（还没定调时是空串）
        anchorLines: planLines(),
        // 对手视角闭环：剩余牌推断 + 已出牌（含发现牌），供发现三选一情报层使用
        oppInference: arena ? null : (trackerSnapshot && trackerSnapshot.oppDeckInference) || null,
        oppPlayed:
          (trackerSnapshot &&
            trackerSnapshot.boardSnapshot &&
            trackerSnapshot.boardSnapshot.opp &&
            trackerSnapshot.boardSnapshot.opp.playedCards) ||
          null,
        db: state.dataClient || null,
        isArena: arena,
      });
    } catch {
      // Discover coach failure must never break overlay
    }
  });

  state.parser.on("choice:end", () => {
    if (state.coachController) {
      state.coachController.onDiscoverEnd();
    }
  });

  // D80：把实际出牌喂给偏好采集（静默，失败不影响任何流程）。
  state.parser.on("card:played", (play) => {
    if (state.coachController && play) {
      safe(() => state.coachController.recordPlay(play.turn, play));
    }
    if (state.blunderLoop && play) {
      safe(() => state.blunderLoop.onCardPlayed(play));
    }
  });

  state.parser.on("game:end", (payload) => {
    setMatchActive(false);
    const isCatchup = Boolean(state.watcher && state.watcher.isCatchup);
    if (
      state.matchHistory &&
      !isCatchup &&
      payload &&
      !payload.ignoredMode &&
      (payload.result === "win" || payload.result === "loss" || payload.result === "tie")
    ) {
      let oppArchetype = state.lastOppArchetype || "";
      if (!oppArchetype && payload.oppClassZh && state.dataClient) {
        const snap = state.trackerEngine.buildSnapshot({
          parserState: { ...state.parser.getTrackerInput(), phase: "IN_GAME" },
          cardIdIndex: state.dataClient.cardIdIndex,
          dbfIdIndex: state.dataClient.dbfIdIndex,
          decks: state.dataClient.decks,
        });
        if (
          snap &&
          snap.opponent &&
          snap.opponent.prediction &&
          snap.opponent.prediction.status === "matched" &&
          snap.opponent.prediction.best
        ) {
          oppArchetype = snap.opponent.prediction.best.archetype || "";
        }
      }

      const deckName =
        (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
        (state.autoMatch && state.autoMatch.userDeckName) ||
        (payload.friendlyClassZh ? `未知${payload.friendlyClassZh}` : "未知卡组");

      state.matchHistory.recordMatch({
        fingerprint: payload.fingerprint,
        timestamp: payload.gameEndTs || Date.now(),
        deckName,
        playerClassZh: payload.friendlyClassZh || "",
        oppClassZh: payload.oppClassZh || "",
        oppArchetype,
        isCoin: payload.isCoin,
        result: payload.result,
        turns: payload.turns || 0,
        durationSec: payload.durationSec || 0,
        ...collector.buildMatchRecordFields(),
      });
    }
    collector.resetCollect();

    if (state.coachController && payload) {
      if (
        !isCatchup &&
        !payload.ignoredMode &&
        (payload.result === "win" || payload.result === "loss" || payload.result === "conceded")
      ) {
        safe(() => state.coachController.finishGame(payload.result === "win"));
      }
      // 先 reset 再启动赛后复盘：避免 reset 的 cancelInFlight() 掐断刚发出的云端复盘请求。
      safe(() => state.coachController.reset());
    }
    if (state.blunderLoop && payload) {
      safe(() => state.blunderLoop.onGameEnd(payload));
    }

    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    state.recentDecksLogMatch = null;
    recomputeMulliganAdvice();
    if (state.windowManager) {
      state.windowManager.hideTrackers();
    }
    pushPanelState();
    flushTrackerPush();
    if (state.diagnosticsBridge && typeof state.diagnosticsBridge.sampleMemory === "function") {
      safe(() => state.diagnosticsBridge.sampleMemory());
    }
  });

  // 兼容别名：部分旧路径/测试夹具直接发 game:over，同样视为对局结束收起悬浮窗。
  state.parser.on("game:over", () => {
    setMatchActive(false);
    if (state.windowManager && typeof state.windowManager.hideTrackers === "function") {
      safe(() => state.windowManager.hideTrackers());
    }
    pushPanelState();
    flushTrackerPush();
  });

  state.parser.on("game:create", () => {
    setMatchActive(true);
    state.gameSeq += 1;
    collector.resetCollect();

    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    // D86：上一局的留牌 AI 结论不许带进新局（锚点由 controller.reset() 一起清）。
    state.mulliganAi = null;
    if (state.coachController) state.coachController.reset();
    if (state.blunderLoop) {
      safe(() => state.blunderLoop.onGameCreate());
    }
    // Decks.log 的选卡组行可能比 CREATE_GAME 早一点点，留 90 秒窗口复用；
    // 超时视为上一局的残留，不能带到新局。
    if (
      state.recentDecksLogMatch &&
      Date.now() - state.recentDecksLogMatch.matchedAt > 90000
    ) {
      state.recentDecksLogMatch = null;
    }
    if (state.autoMatch && state.autoMatch.source === "power_fallback") {
      state.autoMatch = null;
    }
    // 开局自动收起主控台大窗：仅当它当前可见时隐藏，静默托盘态无操作。
    safe(() => {
      const hubWindow = state.hub && state.hub.window;
      const hubWin = hubWindow && hubWindow.win;
      if (!hubWin) return;
      const visible =
        typeof hubWin.isVisible === "function"
          ? hubWin.isVisible()
          : typeof hubWindow.isVisible === "function"
            ? hubWindow.isVisible()
            : true;
      if (!visible) return;
      if (typeof hubWindow.hide === "function") hubWindow.hide();
      else if (typeof hubWin.hide === "function") hubWin.hide();
    });
    if (state.configStore.get("trackerEnabled") && state.windowManager) {
      state.windowManager.showTrackers({ inactive: true });
    }
    recomputeMulliganAdvice();
    pushPanelState();
    flushTrackerPush();
  });
}

module.exports = { setupParserEvents };
