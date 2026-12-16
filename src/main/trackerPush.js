"use strict";

/**
 * 记牌器推送（D51）。
 *
 * `Power.log` 每来一行都会触发 `tracker:update`，实测一局能到几百次；这里用 100ms 节流
 * 合并成「一帧」，再把同一份盘面同时分发给 AI 教练（Prompt）与双记牌窗。
 *
 * **教练与玩家记牌卡必须看到同一份 `tactical`**（姿态/防关键回合只算一次），否则两边说的会对不上。
 *
 * 依赖全部由外层注入（本文件不 require electron，也不 require 任何 Electron 模块；
 * 仅 require 零依赖的 core 纯函数 `inferOpponentDeck` 做对手构筑推演）。
 */

const { inferOpponentDeck } = require("../core/oppDeckInferencer");
const { toPostGameReviewView } = require("../core/postGameHindsightReview");
const { createSecretFrameTracker, syncSecretTracker } = require("../core/secretFrameDiff");

const PUSH_INTERVAL_MS = 100;

/**
 * @param {object} ctx
 * @param {object} ctx.state            主进程共享状态（读 parser/dataClient/coachController…，写 `_trackerPushTimer` 与 `lastOppArchetype`）
 * @param {object} ctx.CLASS_COLORS     职业配色表
 * @param {Function} ctx.buildTacticalState 战术引擎评估
 * @param {Function} ctx.withPosture    D45 姿态挂载（与横幅共用同一实现）
 * @param {Function} [ctx.resolvePlaybookHint] D59 卡组攻略（命中才有一行，≤90 字）
 */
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
  } = ctx;

  // D99：单局奥秘追踪 + 前后帧动作差分（新局由 gameSeq 变化 / active=false 重置）。
  const secretHost = createSecretFrameTracker();

  function buildTrackerState(precomputedTactical = null) {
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
      // D85：台账要按「关键牌标签」挑牌，词库是唯一可靠来源（缺了就整行省略）
      cardTextIndex: state.cardTextIndex || null,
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

    if (snapshot.active && snapshot.opponent && typeof resolveOpponentRadar === "function") {
      const radar = resolveOpponentRadar(snapshot);
      if (radar && typeof resolveBlunderReminder === "function") {
        radar.blunderAlert = resolveBlunderReminder(snapshot, radar);
      }
      snapshot.opponent.radar = radar;
      state.lastOppRadarSlug = (radar && radar.slug) || null;
    }

    let mulliganMeta = null;
    if (
      parserState.phase === "MULLIGAN" &&
      typeof resolveMetaMatch === "function" &&
      typeof buildMulliganMetaHint === "function"
    ) {
      const metaMatch = resolveMetaMatch();
      if (metaMatch) {
        mulliganMeta = buildMulliganMetaHint(metaMatch, parserState.opponentClassZh);
      }
    }

    const oppDeckInference =
      snapshot.opponent
        ? inferOpponentDeck({
            oppClass:
              snapshot.opponent.classZh ||
              snapshot.opponentClassZh ||
              (parserState && parserState.opponentClassZh) ||
              "",
            oppPlayed: snapshot.opponent.playedCards || null,
            oppMaxMana:
              snapshot.boardSnapshot && snapshot.boardSnapshot.mana
                ? snapshot.boardSnapshot.mana.oppMax
                : undefined,
            cardTextIndex: state.cardTextIndex || null,
          })
        : null;

    const secretState = syncSecretTracker(secretHost, snapshot, state.gameSeq);

    return {
      ...snapshot,
      mulliganMeta,
      oppDeckInference,
      secretState,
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
    // 姿态 / 防关键回合要在教练 Prompt 与玩家记牌卡看到同一份结果，
    // 所以先挂到 tactical 上，再统一用这一份。
    const deckName =
      (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
      (state.autoMatch && state.autoMatch.userDeckName) ||
      "";
    const oppPred =
      trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.prediction;
    const oppArchetype = (oppPred && oppPred.best && oppPred.best.archetype) || "";
    const oppKeyCards = (oppPred && oppPred.keyCards) || [];
    const oppDeckInference = trackerSnapshot ? trackerSnapshot.oppDeckInference || null : null;
    const metaMatch = typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null;
    withPosture(tactical, {
      boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
      deckName,
      oppArchetype,
      oppKeyCards,
    });
    if (state.coachController) {
      try {
        const coachPayload = {
          boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
          tactical,
          deckName,
          oppArchetype,
          oppKeyCards,
          oppDeckInference,
          // D99：收敛后的敌方奥秘追踪状态（含动作差分排除结果），供 Prompt 与云端规划使用
          secretState: trackerSnapshot ? trackerSnapshot.secretState || null : null,
          cardTextIndex: state.cardTextIndex || null,
          // D75：零手写卡组画像（速度标签 / 核心牌）随盘面一起进教练，攻防定位要用
          deckProfile: state.deckProfile || null,
          metaMatch,
          // D76：读牌要读对手手牌留存（`opponent.hand[*].turnsInHand`），整份快照一起给
          trackerSnapshot,
          // 结构化 Prompt：克苏恩组件进度从实体表只读扫描，不额外写状态
          entities: state.parser ? state.parser.entities : null,
          localPlayerId: state.parser ? state.parser.localPlayerId : null,
          // D85：剩余牌库 + 双方已交牌（空串时 Prompt 一个字都不加）
          ledgerLines:
            (trackerSnapshot &&
              trackerSnapshot.ledger &&
              trackerSnapshot.ledger.lines &&
              trackerSnapshot.ledger.lines.text) ||
            "",
          // D59：命中攻略卡才非空；超预算时 Prompt 会先丢它
          playbookHint:
            typeof resolvePlaybookHint === "function"
              ? resolvePlaybookHint({
                  boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
                  deckName,
                  deckArchetype:
                    (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) || "",
                  deckClass: (state.selectedDeckFull && state.selectedDeckFull["职业"]) || "",
                  oppArchetype,
                })
              : "",
        };
        // D98：运行时由 logWatchers 挂上动画尾门控（安静 280ms 才推最终盘面给教练）；
        // 单测 / 冒烟没有这层门控时保持同步直推。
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
  }

  /**
   * 节流合并：窗口内只留一个定时器，到点补一帧最新状态（不是排队，是覆盖）。
   * D90：`Power.log` 复杂场面短时吐几十行时，多行只触发一次 flush，
   * 避免同一秒向透明窗口推几十次重绘 + 重复跑 buildTacticalState。
   * 句柄挂在 state._trackerPushTimer 上，flush 时先清（见上文），保持与历史一致的语义。
   */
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
