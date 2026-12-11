"use strict";

/**
 * 记牌器推送（D51）。
 *
 * `Power.log` 每来一行都会触发 `tracker:update`，实测一局能到几百次；这里用 100ms 节流
 * 合并成「一帧」，再把同一份盘面同时分发给三端：
 * 偏差统计（客观错）、AI 教练（Prompt）、局后复盘（讲故事）——外加双记牌窗与主窗横幅。
 *
 * **三端必须看到同一份 `tactical`**（姿态/防关键回合只算一次），否则横幅说的和 Prompt
 * 里写的会对不上。
 *
 * 依赖全部由外层注入（本文件不 require electron，也不 require 任何 core 模块）。
 */

const PUSH_INTERVAL_MS = 100;

/**
 * @param {object} ctx
 * @param {object} ctx.state            主进程共享状态（读 parser/dataClient/coachController…，写 `_trackerPushTimer` 与 `lastOppArchetype`）
 * @param {object} ctx.CLASS_COLORS     职业配色表
 * @param {Function} ctx.buildTacticalState 战术引擎评估
 * @param {Function} ctx.withPosture    D45 姿态挂载（与横幅共用同一实现）
 */
function createTrackerPush(ctx) {
  const { state, CLASS_COLORS, buildTacticalState, withPosture } = ctx;

  function buildTrackerState() {
    const cfg = state.configStore ? state.configStore.getAll() : {};
    const parserState = state.parser.getTrackerInput();
    const deck = state.selectedDeckFull;
    const deckMeta = deck
      ? {
          code: deck["卡组代码"] || "",
          archetype: deck["卡组原型"] || "",
          classZh: deck["职业"] || "",
        }
      : null;

    const snapshot = state.trackerEngine.buildSnapshot({
      parserState,
      boardState: state.parser.getBoardState(),
      cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
      dbfIdIndex: state.dataClient ? state.dataClient.dbfIdIndex : null,
      decks: state.dataClient ? state.dataClient.decks : null,
      deckMeta,
    });

    // 结算时要复用「这一局对手是什么」，所以顺手记在 state 上（不额外算一次）。
    if (
      snapshot.active &&
      snapshot.opponent &&
      snapshot.opponent.prediction &&
      snapshot.opponent.prediction.status === "matched" &&
      snapshot.opponent.prediction.best &&
      snapshot.opponent.prediction.best.archetype
    ) {
      state.lastOppArchetype = snapshot.opponent.prediction.best.archetype;
    }

    return {
      ...snapshot,
      classColors: CLASS_COLORS,
      locked: Boolean(cfg.trackerLocked),
      trackerHotkey: cfg.trackerHotkey || "Alt+D",
      showPlayerTracker: Boolean(cfg.showPlayerTracker),
      showOpponentTracker: Boolean(cfg.showOpponentTracker),
      tactical: buildTacticalState(),
      aiCoach: state.coachController ? state.coachController.getState() : null,
    };
  }

  function flushTrackerPush() {
    if (state._trackerPushTimer) {
      clearTimeout(state._trackerPushTimer);
      state._trackerPushTimer = null;
    }
    const tactical = buildTacticalState();
    const trackerSnapshot = buildTrackerState();
    // 姿态 / 防关键回合要在三处消费（偏差统计、教练 Prompt、渲染横幅）看到同一份结果，
    // 所以先挂到 tactical 上，再统一用这一份。
    const deckName =
      (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
      (state.autoMatch && state.autoMatch.userDeckName) ||
      "";
    const oppPred =
      trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.prediction;
    const oppArchetype = (oppPred && oppPred.best && oppPred.best.archetype) || "";
    const oppKeyCards = (oppPred && oppPred.keyCards) || [];
    withPosture(tactical, {
      boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
      deckName,
      oppArchetype,
      oppKeyCards,
    });
    if (state.deviationTracker) {
      try {
        state.deviationTracker.onState({
          board: state.parser.getBoardState(),
          tactical,
        });
      } catch {
        // Bookkeeping must never break the overlay
      }
    }
    if (state.coachController) {
      try {
        state.coachController.onBoardUpdate({
          boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
          tactical,
          deckName,
          oppArchetype,
          oppKeyCards,
          cardTextIndex: state.cardTextIndex || null,
        });
      } catch {
        // AI coach must never block 100ms push
      }
    }
    if (state.postgameTracker) {
      try {
        state.postgameTracker.onState({
          boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
          tactical,
          coachState: state.coachController ? state.coachController.getState() : null,
          // 原始盘面才有 numAttacksThisTurn（判「有没有攻击过」要用）
          board: state.parser.getBoardState(),
        });
      } catch {
        // 局后记录同样不能影响 100ms 推送
      }
    }
    if (state.windowManager) {
      state.windowManager.sendTracker("tracker:state", trackerSnapshot);
      state.windowManager.sendTrackerSide("player", "overlay:tactical", tactical);
      state.windowManager.send("overlay:tactical", tactical);
    }
  }

  /** 节流合并：窗口内只留一个定时器，到点补一帧最新状态（不是排队，是覆盖）。 */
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
