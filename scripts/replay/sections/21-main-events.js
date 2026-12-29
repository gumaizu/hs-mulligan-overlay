"use strict";

const path = require("path");
const fs = require("fs");
const os = require("os");
const { MatchHistoryStore } = require("../../../src/core/matchHistory");
const { assert, mkEmitter, mkSpy } = require("../helpers");
const { setupParserEvents } = require("../../../src/main/parserEvents");

/**
 * 21. D50 解析事件模块：`Power.log` / `Decks.log` 的事件订阅与对局流转分发。
 *
 * 这块原来长在 `main.js` 里近 300 行。拆出来的前提是依赖全显式注入，
 * 所以先在纯 Node 下 require（有 electron 依赖会直接炸），再用桩事件跑通整局。
 * IPC 路由在下一节（`22-main-ipc.js`）。
 */

const MAIN_DIR = path.join(__dirname, "../../../src/main");

function testElectronFree() {
  const src = require("fs").readFileSync(path.join(MAIN_DIR, "parserEvents.js"), "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(src), "parserEvents.js 不应 require electron");
  assert(!/\bnew\s+BrowserWindow\b/.test(src), "parserEvents.js 不应直接构造 BrowserWindow");
  assert(!/\bfrom\s+["']electron["']/.test(src), "parserEvents.js 不应 import electron");
}

function mkEventState(over = {}) {
  const spy = mkSpy();
  const cfg = Object.assign(
    { slotStripEnabled: true, autoExpand: true, trackerEnabled: true, pinned: false },
    over.cfg || {}
  );
  const state = {
    parser: mkEmitter(),
    decksParser: mkEmitter(),
    trackerEngine: { setInitialDeckFromCode: spy.fn("setInitialDeckFromCode") },
    dataClient: over.dataClient !== undefined ? over.dataClient : null,
    configStore: { get: (k) => cfg[k] },
    windowManager: {
      setMode: spy.fn("setMode"),
      setMatchActive: spy.fn("setMatchActive"),
      showTrackers: spy.fn("showTrackers"),
      hideTrackers: spy.fn("hideTrackers"),
    },
    coachController: {
      reset: spy.fn("coachReset"),
      onDiscoverStart: spy.fn("onDiscoverStart"),
      onDiscoverEnd: spy.fn("onDiscoverEnd"),
      getState: () => ({ status: "idle" }),
    },
    matchHistory: { recordMatch: spy.fn("recordMatch") },
    cardTextIndex: new Map(),
    watcher: { isCatchup: false },
    selectedDeckFull: null,
    autoMatch: null,
    gameSeq: 0,
    lastOppArchetype: "快攻",
    manualDeckOverrideInGame: false,
    recentDecksLogMatch: null,
    pendingDecksLogPayload: null,
  };
  // 结算路径要读原始盘面；缺这个方法会被 try/catch 静默吞掉，测出来就是「没调」
  state.parser.getBoardState = () => ({ turn: 8 });
  state.parser.getTrackerInput = () => ({ phase: "IN_GAME" });
  return { state, spy };
}

function mkEventCtx(state, spy, over = {}) {
  return {
    state,
    applyDecksLogMatch: () => {
      spy.fn("applyDecksLogMatch")();
      return Promise.resolve();
    },
    flushTrackerPush: spy.fn("flushTrackerPush"),
    scheduleTrackerPush: spy.fn("scheduleTrackerPush"),
    recomputeMulliganAdvice: spy.fn("recomputeMulliganAdvice"),
    syncSlotStrip: spy.fn("syncSlotStrip"),
    pushPanelState: spy.fn("pushPanelState"),
    maybeApplyPowerFallback: () => {
      spy.fn("maybeApplyPowerFallback")();
      return Promise.resolve();
    },
    buildTrackerState: () => ({ boardSnapshot: { turn: 5 }, opponent: { prediction: null } }),
    buildTacticalState: () => ({ active: true, isMyTurn: true }),
  };
}

module.exports = async function testMainEvents() {
  console.log("\n=== 21. D50 解析事件（对局流转分发）断言 ===");
  testElectronFree();

  // 1) 订阅覆盖面：少一个事件就有一整块功能静默失效
  {
    const { state, spy } = mkEventState();
    setupParserEvents(mkEventCtx(state, spy));
    const got = state.parser.names().sort();
    const expect = [
      // D80：实际出牌要喂给偏好采集
      "card:played",
      "choice:end",
      "choice:start",
      "discover:end",
      "discover:start",
      "game:create",
      "game:end",
      "game:over",
      "mulligan:end",
      "mulligan:start",
      "tracker:update",
    ].sort();
    assert(JSON.stringify(got) === JSON.stringify(expect), `parser 事件应全覆盖，实际 ${got.join(",")}`);
    assert(
      JSON.stringify(state.decksParser.names()) === JSON.stringify(["deck:selected"]),
      "Decks.log 只订阅 deck:selected"
    );
  }

  // 2) deck:selected：有 dbfId 索引时先落初始卡组，再走匹配；并清手动覆盖标记
  {
    const { state, spy } = mkEventState({
      dataClient: { dbfIdIndex: new Map([["1", {}]]), cardIdIndex: new Map(), decks: [] },
    });
    state.manualDeckOverrideInGame = true;
    setupParserEvents(mkEventCtx(state, spy));
    state.decksParser.emit("deck:selected", { code: "AAE", name: "快攻瞎" });
    assert(spy.count("setInitialDeckFromCode") === 1, "应落初始卡组");
    assert(spy.count("applyDecksLogMatch") === 1, "应走卡组匹配");
    assert(spy.count("flushTrackerPush") === 1, "应立刻推一帧");
    assert(state.manualDeckOverrideInGame === false, "应清掉手动覆盖标记");
  }

  // 3) mulligan:start：只显示记牌器，不再有任何主窗尺寸动作（D73）
  {
    const a = mkEventState();
    setupParserEvents(mkEventCtx(a.state, a.spy, { stripData: { kind: "mulligan" } }));
    a.state.parser.emit("mulligan:start");
    assert(a.spy.count("setMode") === 0, "主窗已下线，不该再有 setMode");
    assert(a.spy.count("showTrackers") === 1, "记牌器仍要显示");
    assert(a.spy.count("recomputeMulliganAdvice") === 1, "应重算留牌建议");
    assert(a.spy.count("maybeApplyPowerFallback") === 1, "应尝试 Power.log 兜底");
    assert(a.spy.count("pushPanelState") === 1, "应推一帧面板态");
  }

  // 6) mulligan:end：不再缩回迷你条，只推面板态
  {
    const a = mkEventState();
    setupParserEvents(mkEventCtx(a.state, a.spy));
    a.state.parser.emit("mulligan:end");
    assert(a.spy.count("setMode") === 0, "主窗已下线，mulligan:end 不该有 setMode");
    assert(a.spy.count("pushPanelState") === 1, "应推一帧面板态");
    assert(a.spy.count("flushTrackerPush") === 1, "应推一帧记牌器");
  }

  // 7) 发现选牌只同步贴牌条，不动记牌窗面板
  {
    const { state, spy } = mkEventState();
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("discover:start");
    state.parser.emit("discover:end");
    assert(spy.count("syncSlotStrip") === 2, "两次都应同步贴牌条");
    assert(spy.count("pushPanelState") === 0, "发现选牌不应推记牌窗面板");
  }

  // 8) choice:start 要把盘面 / 战术态 / 词库都带进教练（缺一个三选一就退化成瞎猜）
  {
    const { state, spy } = mkEventState({
      dataClient: { cardIdIndex: new Map([["A", {}]]), dbfIdIndex: new Map(), decks: [] },
    });
    state.selectedDeckFull = { 卡组原型: "快攻瞎" };
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("choice:start", {
      choiceId: 7,
      cards: [{ cardId: "A" }, { cardId: "B" }, { cardId: "C" }],
    });
    assert(spy.count("onDiscoverStart") === 1, "应通知教练");
    const arg = spy.calls.onDiscoverStart[0][0];
    assert(arg.choiceId === 7 && arg.cards.length === 3, "choiceId 与候选要透传");
    assert(arg.deckName === "快攻瞎", "卡组原型要透传");
    assert(arg.boardSnapshot && arg.boardSnapshot.turn === 5, "盘面快照要透传");
    assert(arg.tactical && arg.tactical.active === true, "战术态要透传");
    assert(arg.cardTextIndex instanceof Map && arg.cardIdIndex instanceof Map, "词库与索引要透传");

    const empty = mkEventState();
    setupParserEvents(mkEventCtx(empty.state, empty.spy));
    empty.state.parser.emit("choice:start", { choiceId: 1, cards: null });
    assert(empty.spy.count("onDiscoverStart") === 0, "没有候选就不该通知教练");

    const noCoach = mkEventState();
    noCoach.state.coachController = null;
    setupParserEvents(mkEventCtx(noCoach.state, noCoach.spy));
    noCoach.state.parser.emit("choice:start", { choiceId: 2, cards: [{ cardId: "A" }] });
    assert(noCoach.spy.count("onDiscoverEnd") === 0, "没有教练时不能抛");
  }

  // 9) game:end：写历史 + 教练重置 + 收起记牌器
  {
    const { state, spy } = mkEventState();
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("game:end", {
      result: "win",
      fingerprint: "fp1",
      oppClassZh: "法师",
      friendlyClassZh: "恶魔猎手",
      turns: 8,
    });
    assert(spy.count("recordMatch") === 1, "应写对局历史");
    assert(spy.count("coachReset") === 1, "教练要重置");
    assert(spy.count("setMode") === 0, "主窗已下线，局后不该再有 setMode");
    assert(spy.count("hideTrackers") === 1, "局后应收起记牌器");
    assert(state.lastOppArchetype === null, "对手原型要清空");
  }

  // 竞技场不得读取任何标准线索，重读战绩仍能区分模式。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-history-21-"));
    try {
      const file = path.join(dir, "match-history.json");
      const store = new MatchHistoryStore(file);
      const end = { result: "win", oppClassZh: "法师", friendlyClassZh: "战士" };
      for (const mode of [{ isArenaMatch: true }, { sceneSync: { isArenaMatch: () => true } }]) {
        const { state, spy } = mkEventState({ dataClient: {} });
        Object.assign(state, mode, { matchHistory: store });
        for (const key of ["selectedDeckFull", "autoMatch", "lastOppArchetype"]) {
          Object.defineProperty(state, key, {
            get() { throw new Error("竞技场结算读取了 " + key); },
            set(value) { assert(value === null, "只允许局末清理"); },
          });
        }
        state.trackerEngine.buildSnapshot = () => { throw new Error("竞技场不应预测对手"); };
        setupParserEvents(mkEventCtx(state, spy));
        state.parser.emit("game:end", end);
      }

      const { state, spy } = mkEventState({ dataClient: {} });
      state.matchHistory = store;
      state.selectedDeckFull = { 卡组原型: "标准战" };
      state.autoMatch = { userDeckName: "自动战" };
      let predictions = 0;
      state.trackerEngine.buildSnapshot = () => {
        predictions++;
        return { opponent: { prediction: { status: "matched", best: { archetype: "预测法" } } } };
      };
      setupParserEvents(mkEventCtx(state, spy));
      state.parser.emit("game:end", end);
      state.selectedDeckFull = null;
      state.parser.emit("game:end", end);
      const matches = new MatchHistoryStore(file).matches;
      assert(matches.length === 4 && predictions === 1, "仅标准局无缓存时补预测");
      for (const m of matches.slice(0, 2)) {
        assert(m.mode === "arena" && m.deckName === "地下竞技场" && m.oppArchetype === "", "竞技场战绩隔离");
        assert(m.oppClassZh === "法师" && m.playerClassZh === "战士", "保留双方真实职业");
      }
      const [, , selected, auto] = matches;
      assert(!("mode" in selected) && !("mode" in auto), "标准战绩结构不变");
      assert(selected.deckName === "标准战" && selected.oppArchetype === "快攻", "标准局保留已知原型");
      assert(auto.deckName === "自动战" && auto.oppArchetype === "预测法", "标准局仍能自动匹配和补预测");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // 10) 三种不记情形：catchup 回放 / 被忽略的模式 / 结果不是胜负平
  {
    const cases = [
      ["catchup", { watcher: { isCatchup: true } }, { result: "win", fingerprint: "f" }],
      ["ignoredMode", {}, { result: "win", ignoredMode: true }],
      ["result 异常", {}, { result: "unknown" }],
    ];
    for (const [label, patch, payload] of cases) {
      const { state, spy } = mkEventState();
      Object.assign(state, patch);
      setupParserEvents(mkEventCtx(state, spy));
      state.parser.emit("game:end", payload);
      assert(spy.count("recordMatch") === 0, `${label} 不该写历史`);
    }
  }

  // 11) game:create：局序号 +1、记账器重置、超时残留清空
  {
    const { state, spy } = mkEventState();
    state.recentDecksLogMatch = { matchedAt: Date.now() - 120000 };
    state.autoMatch = { source: "power_fallback" };
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("game:create");
    assert(state.gameSeq === 1, "局序号要 +1");
    assert(spy.count("coachReset") === 1, "教练要重置");
    assert(state.recentDecksLogMatch === null, "超过 90 秒的残留要清空");
    assert(state.autoMatch === null, "Power.log 兜底的自动匹配要清空");
    assert(spy.count("showTrackers") === 1, "记牌器要显示");
  }

  // 12) 悬浮窗双条件守卫的对局态接线：开局/起手置 true，结算/game:over/切回大厅置 false
  {
    const { state, spy } = mkEventState();
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("game:create");
    assert(spy.count("setMatchActive") === 1 && spy.calls.setMatchActive[0][0] === true, "game:create 应置对局中");
    state.parser.emit("mulligan:start");
    assert(spy.count("setMatchActive") === 2 && spy.calls.setMatchActive[1][0] === true, "mulligan:start 应保持对局中");
    state.parser.emit("game:end", { result: "loss", fingerprint: "fp2", turns: 6 });
    assert(spy.count("setMatchActive") === 3 && spy.calls.setMatchActive[2][0] === false, "game:end 应置对局结束");
    const hideBeforeOver = spy.count("hideTrackers");
    state.parser.emit("game:over");
    assert(spy.count("setMatchActive") === 4 && spy.calls.setMatchActive[3][0] === false, "game:over 应置对局结束");
    assert(spy.count("hideTrackers") === hideBeforeOver + 1, "game:over 应额外收起悬浮窗");
    state.onSceneLeaveGameplay();
    assert(spy.count("setMatchActive") === 5 && spy.calls.setMatchActive[4][0] === false, "切回大厅应置对局结束");

    // 老桩没有 setMatchActive 也不能抛
    const legacy = mkEventState();
    delete legacy.state.windowManager.setMatchActive;
    setupParserEvents(mkEventCtx(legacy.state, legacy.spy));
    legacy.state.parser.emit("game:create");
    legacy.state.parser.emit("game:end", { result: "win", fingerprint: "fp3", turns: 5 });
    assert(legacy.spy.count("showTrackers") === 1 && legacy.spy.count("hideTrackers") === 1, "缺 setMatchActive 的老桩应继续可用");
  }

  console.log("  [PASS] 零 Electron 依赖 + 10 个事件全覆盖 + 结算四分支 + 对局态接线");
};
