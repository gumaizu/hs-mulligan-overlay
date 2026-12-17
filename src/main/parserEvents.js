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
 * @param {Function} ctx.syncSlotStrip         贴牌条同步
 * @param {Function} ctx.pushPanelState        我方记牌窗面板状态推送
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
    syncSlotStrip,
    pushPanelState,
    maybeApplyPowerFallback,
    buildTrackerState,
    buildTacticalState,
    resolveMetaMatch = null,
  } = ctx;

  // 起手留牌 / 抽牌实局采集（仅本局内存）：开局、切局、回溯清零，避免串号。
  const collect = { opening: [], mulliganed: new Set(), drawn: [], zones: new Map(), lastTurn: 0 };
  function resetCollect() {
    collect.opening = [];
    collect.mulliganed = new Set();
    collect.drawn = [];
    collect.zones = new Map();
    collect.lastTurn = 0;
  }
  function cardKey(c) {
    return String((c && (c.cardId || c.entityName || c.name)) || "").trim();
  }
  function seedZones() {
    try {
      const entities = state.parser && state.parser.entities;
      if (!entities || typeof entities.forEach !== "function") return;
      entities.forEach((e, id) => {
        if (e && typeof e === "object" && e.zone) collect.zones.set(id, String(e.zone));
      });
    } catch {
      // ignore
    }
  }
  function collectTracker() {
    try {
      const parser = state.parser;
      if (!parser) return;
      const turn = Number(parser.displayTurn != null ? parser.displayTurn : parser.turn) || 0;
      if (turn > 0 && turn < collect.lastTurn) resetCollect();
      if (turn > collect.lastTurn) collect.lastTurn = turn;
      const entities = parser.entities;
      if (!entities || typeof entities.forEach !== "function") return;
      const localId = parser.localPlayerId;
      const openingIds = new Set(collect.opening.map((c) => c.entityId));
      entities.forEach((e, id) => {
        if (!e || typeof e !== "object") return;
        const curr = String(e.zone || "");
        const prev = collect.zones.get(id);
        if (!curr || curr === prev) return;
        if (
          curr === "HAND" &&
          prev === "DECK" &&
          parser.mainGameStarted === true &&
          localId != null &&
          Number(e.controller) === Number(localId) &&
          !e.isCoinCard
        ) {
          const key = cardKey(e);
          if (key) collect.drawn.push(key);
        } else if (prev === "HAND" && curr === "DECK" && openingIds.has(id)) {
          collect.mulliganed.add(id);
        }
        collect.zones.set(id, curr);
      });
    } catch {
      // 采集失败不影响对局主流程
    }
  }
  resetCollect();

  // D98：LoadingScreen.log 切局清理（logWatchers 在 GAMEPLAY → 大厅时回调）。
  // 把解析器 / 教练 / 记牌窗 / 面板一起收回空闲态，避免结算退出后残留上一局画面。
  state.onSceneLeaveGameplay = () => {
    resetCollect();
    try {
      if (state.parser && typeof state.parser.reset === "function") state.parser.reset();
    } catch {
      // ignore
    }
    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    state.recentDecksLogMatch = null;
    state.mulliganAi = null;
    if (state.coachController && typeof state.coachController.reset === "function") {
      try {
        state.coachController.reset();
      } catch {
        // ignore
      }
    }
    if (state.blunderLoop) {
      try {
        // 离开对局回大厅只清采集器，保留赛后复盘卡片；新对局 game:create 才清空收起。
        if (typeof state.blunderLoop.onSceneLeave === "function") state.blunderLoop.onSceneLeave();
        else if (typeof state.blunderLoop.onGameCreate === "function") state.blunderLoop.onGameCreate();
      } catch {
        // ignore
      }
    }
    recomputeMulliganAdvice();
    const keepReview = Boolean(state.lastPostGameReview);
    if (state.windowManager && typeof state.windowManager.hideTrackers === "function" && !keepReview) {
      try {
        state.windowManager.hideTrackers();
      } catch {
        // ignore
      }
    } else if (keepReview && state.windowManager && typeof state.windowManager.setTrackerSideVisible === "function") {
      try {
        state.windowManager.setTrackerSideVisible("opponent", false);
      } catch {
        // ignore
      }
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

  state.parser.on("tracker:update", () => {
    collectTracker();
    scheduleTrackerPush();
  });

  state.parser.on("mulligan:start", (payload) => {
    recomputeMulliganAdvice();
    // D86：把起手牌交给云端定调（锚点 + 关键回合触发器 + 逐张留换）。
    // 只走云端、10s 超时、失败静默——换牌倒计时不能被它拖住。
    // 起手牌优先取事件载荷：桩测试里的 parser 不一定有 `getState`。
    const game =
      payload && Array.isArray(payload.mulliganCards)
        ? payload
        : typeof state.parser.getState === "function"
          ? state.parser.getState()
          : null;
    resetCollect();
    const openingCards = game && Array.isArray(game.mulliganCards) ? game.mulliganCards : [];
    collect.opening = openingCards
      .map((c) => ({ entityId: c && c.entityId, cardId: cardKey(c) }))
      .filter((c) => c.entityId != null && c.cardId);
    seedZones();
    if (state.coachController && game) {
      try {
        state.coachController.onMulliganStart({
          cards: game.mulliganCards,
          deckName: (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) || "",
          deckClass: (state.selectedDeckFull && state.selectedDeckFull["职业"]) || "",
          isCoin: Boolean(game.isCoin),
          opponentClassZh: game.opponentClassZh || "",
          oppArchetype: state.lastOppArchetype || "",
          cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
          cardTextIndex: state.cardTextIndex || null,
          stats: state.mulliganAdvice,
          metaMatch: typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null,
        });
      } catch {
        // 留牌请求失败绝不能挡住贴牌条与记牌窗
      }
    }
    // D73：主悬浮窗已下线，留牌建议只由贴牌条 + 我方记牌窗承载，不再有「自动展开」动作。
    if (state.configStore.get("trackerEnabled") && state.windowManager) {
      state.windowManager.showTrackers({ inactive: true });
    }
    pushPanelState();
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
        // P2：触发本次发现的来源牌（淹没的地图 / 线圈携载机 …），供 Prompt 注入效果文本。
        source: payload.source || null,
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
        // D85：剩余牌库 + 双方已交牌（台账没算出来就是空串，Prompt 自动省略）
        ledgerLines:
          (trackerSnapshot &&
            trackerSnapshot.ledger &&
            trackerSnapshot.ledger.lines &&
            trackerSnapshot.ledger.lines.text) ||
          "",
        // D86：本局锚点 / 下回合前瞻（还没定调时是空串）
        anchorLines: planLines(),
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
      try {
        state.coachController.recordPlay(play.turn, play);
      } catch {
        // ignore
      }
    }
    if (state.blunderLoop && play) {
      try {
        state.blunderLoop.onCardPlayed(play);
      } catch {
        // ignore
      }
    }
  });

  state.parser.on("game:end", (payload) => {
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

      const openingKept = [];
      const openingMulliganed = [];
      for (const c of collect.opening) {
        if (collect.mulliganed.has(c.entityId)) openingMulliganed.push(c.cardId);
        else openingKept.push(c.cardId);
      }
      const drawnCards = collect.drawn.slice();
      const hasOpening = openingKept.length + openingMulliganed.length > 0;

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
        ...(hasOpening ? { openingKept, openingMulliganed } : {}),
        ...(hasOpening || drawnCards.length ? { drawnCards } : {}),
      });

    }

    if (state.coachController && payload) {
      try {
        state.coachController.finishGame(payload.result === "win");
      } catch {
        // ignore
      }
      try {
        // 先 reset 再启动赛后复盘：避免 reset 的 cancelInFlight() 掐断刚发出的云端复盘请求。
        state.coachController.reset();
      } catch {
        // ignore
      }
    }
    if (state.blunderLoop && payload) {
      try {
        state.blunderLoop.onGameEnd(payload);
      } catch {
        // ignore
      }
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
  });

  state.parser.on("game:create", () => {
    state.gameSeq += 1;
    resetCollect();

    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    // D86：上一局的留牌 AI 结论不许带进新局（锚点由 controller.reset() 一起清）。
    state.mulliganAi = null;
    if (state.coachController) state.coachController.reset();
    if (state.blunderLoop) {
      try {
        state.blunderLoop.onGameCreate();
      } catch {
        // ignore
      }
    }
    // D56：开局预热。起手换牌有 30~60 秒空窗，正好用来把模型加载进显存，
    // 否则这一局第一个出牌请求会撞上冷启动（实测 72s）直接超时。后台跑，不阻塞对局。
    if (state.ollamaClient && typeof state.ollamaClient.warmup === "function") {
      state.ollamaClient.warmup().catch(() => {});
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
    pushPanelState();
    flushTrackerPush();
  });
}

module.exports = { setupParserEvents };
