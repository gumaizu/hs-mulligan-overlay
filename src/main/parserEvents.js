"use strict";

/**
 * 解析事件装配（D50）。
 *
 * 承接 `PowerLogParser` / `DecksLogParser` 的全部事件订阅：对局状态流转（create / mulligan /
 * discover / choice / end）、向渲染层与记牌器推送、向教练与偏差统计分发。
 *
 * 这一块是「一局怎么往前走」的唯一真相，原来长在 `main.js` 里 300 行，每次改对局流程
 * 都要翻主进程。抽出来后 `main.js` 只剩一句装配调用。
 *
 * 依赖全部由外层注入（本文件不 require electron，也不 require 任何 core / renderer 模块），
 * 因此可以在纯 Node 环境下用桩事件直接跑通整局流程。
 */

/**
 * @param {object} ctx
 * @param {object} ctx.state                  主进程共享状态
 * @param {Function} ctx.applyDecksLogMatch    Decks.log 选中卡组后的落库与切换
 * @param {Function} ctx.flushTrackerPush      立刻推一帧记牌器
 * @param {Function} ctx.scheduleTrackerPush   100ms 节流推送
 * @param {Function} ctx.recomputeMulliganAdvice 重算留牌建议
 * @param {Function} ctx.resolveSlotStripData  当前该不该贴牌条（用于决定主面板是否自动展开）
 * @param {Function} ctx.syncSlotStrip         贴牌条同步
 * @param {Function} ctx.pushStateToRenderer   主面板状态推送
 * @param {Function} ctx.maybeApplyPowerFallback Power.log 兜底认卡组
 * @param {Function} ctx.buildTrackerState     记牌器快照（发现侧要拿盘面与对手原型）
 * @param {Function} ctx.buildTacticalState    战术态（发现侧斩杀找牌要用）
 */
function setupParserEvents(ctx) {
  const {
    state,
    applyDecksLogMatch,
    flushTrackerPush,
    scheduleTrackerPush,
    recomputeMulliganAdvice,
    resolveSlotStripData,
    syncSlotStrip,
    pushStateToRenderer,
    maybeApplyPowerFallback,
    buildTrackerState,
    buildTacticalState,
  } = ctx;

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

  state.parser.on("tracker:update", () => {
    scheduleTrackerPush();
  });

  state.parser.on("card:played", (payload) => {
    if (state.deviationTracker) {
      try {
        state.deviationTracker.onCardPlayed(payload);
      } catch {
        // Ignore bookkeeping errors
      }
    }
    if (state.postgameTracker) {
      try {
        state.postgameTracker.onCardPlayed(payload);
      } catch {
        // Ignore bookkeeping errors
      }
    }
  });

  state.parser.on("hero:power-used", () => {
    if (state.deviationTracker) {
      try {
        state.deviationTracker.onHeroPowerUsed();
      } catch {
        // Ignore bookkeeping errors
      }
    }
    if (state.postgameTracker) {
      try {
        state.postgameTracker.onHeroPowerUsed();
      } catch {
        // Ignore bookkeeping errors
      }
    }
  });

  state.parser.on("mulligan:start", () => {
    recomputeMulliganAdvice();
    // 贴牌条已经把「留/换 + 增益」摆到每张牌正上方了，主面板就别再自动展开——
    // 同一份数据在顶部和卡牌上方各说一遍，还会挡住选牌区（D24）。
    // 贴不出来的情况（没选卡组 / 功能关掉）仍然展开，否则玩家什么都看不到。
    const stripWillShow =
      state.configStore.get("slotStripEnabled") && Boolean(resolveSlotStripData());
    if (state.configStore.get("autoExpand") && !stripWillShow && state.windowManager) {
      state.windowManager.setMode("expanded", { inactive: true });
    }
    if (state.configStore.get("trackerEnabled") && state.windowManager) {
      state.windowManager.showTrackers({ inactive: true });
    }
    pushStateToRenderer();
    flushTrackerPush();
    maybeApplyPowerFallback(state.gameSeq).catch(() => {});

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
            pushStateToRenderer();
          }
        })
        .catch(() => {});
    }
  });

  state.parser.on("mulligan:end", () => {
    recomputeMulliganAdvice();
    if (!state.configStore.get("pinned") && state.windowManager) {
      state.windowManager.setMode("mini", { inactive: true });
    }
    pushStateToRenderer();
    flushTrackerPush();
  });

  // 发现选牌只影响贴牌条，不动主面板，所以不走 pushStateToRenderer。
  state.parser.on("discover:start", () => {
    // D55：只给习惯判定记一笔「这回合先找了牌」，不参与偏差统计
    if (state.deviationTracker) {
      try {
        state.deviationTracker.onDiscoverStart();
      } catch {
        // 习惯记账不能影响贴牌条
      }
    }
    syncSlotStrip();
  });

  state.parser.on("discover:end", () => {
    syncSlotStrip();
  });

  state.parser.on("choice:start", (payload) => {
    if (!state.coachController || !payload || !Array.isArray(payload.cards)) return;
    try {
      const trackerSnapshot = buildTrackerState();
      const deckName =
        (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
        (state.autoMatch && state.autoMatch.userDeckName) ||
        "";
      const oppPred =
        trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.prediction;
      state.coachController.onDiscoverStart({
        choiceId: payload.choiceId,
        cards: payload.cards,
        boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
        deckName,
        oppArchetype: (oppPred && oppPred.best && oppPred.best.archetype) || "",
        oppKeyCards: (oppPred && oppPred.keyCards) || [],
        cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
        entities: state.parser.entities,
        deck: state.selectedDeckFull,
        // D42：发现找牌要判「是不是在斩杀射程内」，必须带上战术态
        tactical: buildTacticalState(),
        // D46：光环随从的效果要从词库取，否则三选一看不到对面的持续收益
        cardTextIndex: state.cardTextIndex || null,
        // D59：发现侧只按卡组赢法给一句极简思路，不给配合锁也不给对阵预警
        playbookHint:
          typeof state.resolvePlaybookHint === "function"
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

  state.parser.on("game:end", (payload) => {
    const isCatchup = Boolean(state.watcher && state.watcher.isCatchup);
    let postgameTurns = null;
    let postgameDeckName = "";
    // D55：本局命中的正向习惯（复盘卡「稳健亮点」只读这个）
    let habitKinds = [];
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
      });

      if (state.deviationTracker) {
        try {
          const habitRes = state.deviationTracker.endGame({
            fingerprint: payload.fingerprint,
            timestamp: payload.gameEndTs || Date.now(),
            deckName,
            playerClassZh: payload.friendlyClassZh || "",
            oppClassZh: payload.oppClassZh || "",
            isCoin: payload.isCoin,
            result: payload.result,
            turns: payload.turns || 0,
            durationSec: payload.durationSec || 0,
            // 赢在自己回合时不会有"对手回合开始"那一跳来关闭回合，只能在这里关；
            // 而最后一次推送可能比最后一张牌早一个节流周期，必须把当前盘面显式传进去。
            finalBoard: state.parser.getBoardState(),
          });
          habitKinds =
            habitRes && Array.isArray(habitRes.habits)
              ? habitRes.habits
              : (habitRes && habitRes.record && habitRes.record.habits) || [];
        } catch {
          // Ignore bookkeeping errors
        }
      }

      if (state.postgameTracker) {
        try {
          postgameTurns = state.postgameTracker.endGame({
            result: payload.result,
            finalBoard: state.parser.getBoardState(),
          }).turns;
        } catch {
          postgameTurns = null;
        }
      }
      postgameDeckName = deckName;
    }

    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    state.recentDecksLogMatch = null;
    recomputeMulliganAdvice();
    const hasPostgame = Boolean(postgameTurns && postgameTurns.length);
    if (hasPostgame && state.windowManager) {
      // 有复盘就展开：卡片在面板里，缩成迷你条等于没给看
      state.windowManager.setMode("expanded", { inactive: true });
    } else if (!state.configStore.get("pinned") && state.windowManager) {
      state.windowManager.setMode("mini", { inactive: true });
    }
    if (state.windowManager) {
      state.windowManager.hideTrackers();
    }
    if (state.coachController) {
      state.coachController.reset();
      if (hasPostgame) {
        state.coachController
          .startPostgameReview({
            turns: postgameTurns,
            result: payload ? payload.result : "",
            deckName: postgameDeckName,
            oppClassZh: (payload && payload.oppClassZh) || "",
            // D55：有正向命中才带亮点，没有就是空数组（卡片不占位）
            highlights: habitKinds,
          })
          .catch(() => {});
      }
    }
    pushStateToRenderer();
    flushTrackerPush();
  });

  state.parser.on("game:create", () => {
    state.gameSeq += 1;
    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    if (state.coachController) state.coachController.reset();
    // D56：开局预热。起手换牌有 30~60 秒空窗，正好用来把模型加载进显存，
    // 否则这一局第一个出牌请求会撞上冷启动（实测 72s）直接超时。后台跑，不阻塞对局。
    if (state.ollamaClient && typeof state.ollamaClient.warmup === "function") {
      state.ollamaClient.warmup().catch(() => {});
    }
    if (state.postgameTracker) {
      try {
        state.postgameTracker.reset();
      } catch {
        // Ignore bookkeeping errors
      }
    }
    if (state.deviationTracker) {
      try {
        state.deviationTracker.reset();
      } catch {
        // Ignore bookkeeping errors
      }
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
    if (state.configStore.get("trackerEnabled") && state.windowManager) {
      state.windowManager.showTrackers({ inactive: true });
    }
    recomputeMulliganAdvice();
    pushStateToRenderer();
    flushTrackerPush();
  });
}

module.exports = { setupParserEvents };
