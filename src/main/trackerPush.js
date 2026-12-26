"use strict";

/**
 * 记牌器推送（D51）：Power.log 高频 update 经 100ms 节流合成一帧，
 * 同一份盘面分发给 AI 教练与记牌窗；战术 / 情报都只算一次。
 * 依赖由外层注入，不 require electron；情报统一走 core/turnIntelligence。
 */

const { buildTurnIntelligence, createTurnIntelligenceCache } = require("../core/turnIntelligence");
const { createMyDeckTracker } = require("../core/myDeckTracker");
const { toPostGameReviewView } = require("../core/postGameHindsightReview");
const { createSecretFrameTracker, syncSecretTracker } = require("../core/secretFrameDiff");
const { annotateArenaTrackerRows } = require("../core/arenaTierDb");

const PUSH_INTERVAL_MS = 100;

/**
 * @param {object} ctx.state 共享状态（读 parser/dataClient/coachController，写 _trackerPushTimer）
 * @param {object} ctx.CLASS_COLORS 职业配色表
 * @param {Function} ctx.buildTacticalState 战术引擎评估
 * @param {Function} ctx.withPosture 姿态挂载（与横幅共用同一实现）
 * @param {Function} [ctx.resolvePlaybookHint] 卡组攻略（命中才有一行）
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
    const isArenaMode = Boolean(
      state &&
        (state.isArenaMatch ||
          (state.sceneSync && typeof state.sceneSync.isArenaMatch === "function" && state.sceneSync.isArenaMatch()))
    );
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
      myDeckCode: state.myDeckCode || "",
      myDeckTracker,
      cache: intelligenceCache,
    });

    // 抽牌概率直接并进我方剩余牌库行，渲染层无需另算一遍（renderer 保持轻）。
    const myDeck = intelligence.myDeck || null;
    if (myDeck && snapshot.player && Array.isArray(myDeck.cards) && Array.isArray(snapshot.player.cards)) {
      const odds = new Map(myDeck.cards.map((c) => [String(c.cardId).toUpperCase(), c]));
      for (const row of snapshot.player.cards) {
        const hit = odds.get(String(row.cardId || "").toUpperCase());
        if (hit) {
          row.nextDrawPct = hit.nextDrawPct;
          row.draw2Pct = hit.draw2Pct;
        }
      }
    }

    const isArena = annotateArenaTrackerRows(snapshot, state) || isArenaMode;

    return {
      ...snapshot,
      isArena,
      overlayIntel: typeof intel === "function" ? intel() : null,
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
          boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
          tactical,
          deckName,
          oppArchetype,
          oppKeyCards,
          oppDeckInference,
          // 阶段二：同帧情报总线结果，Prompt 与云端规划共用一份，杜绝重复推演
          turnIntelligence: trackerSnapshot ? trackerSnapshot.turnIntelligence || null : null,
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
          // 赛后复盘回流：历史复盘条目供意外斩杀 / 复盘提醒注入
          reviewEntries: state.reviewHistory ? state.reviewHistory.list() : null,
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
    if (typeof state._syncSlotStrip === "function") {
      try {
        state._syncSlotStrip(trackerSnapshot);
      } catch {
        // counter strip must never block tracker push
      }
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
