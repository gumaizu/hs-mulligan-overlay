"use strict";

const path = require("path");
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
      showTrackers: spy.fn("showTrackers"),
      hideTrackers: spy.fn("hideTrackers"),
    },
    coachController: {
      reset: spy.fn("coachReset"),
      onDiscoverStart: spy.fn("onDiscoverStart"),
      onDiscoverEnd: spy.fn("onDiscoverEnd"),
      startPostgameReview: () => {
        spy.fn("startPostgameReview")();
        return Promise.resolve();
      },
      getState: () => ({ status: "idle" }),
    },
    deviationTracker: {
      onCardPlayed: spy.fn("devOnCardPlayed"),
      onHeroPowerUsed: spy.fn("devOnHeroPower"),
      endGame: spy.fn("devEndGame"),
      reset: spy.fn("devReset"),
    },
    postgameTracker: {
      onCardPlayed: spy.fn("pgOnCardPlayed"),
      onHeroPowerUsed: spy.fn("pgOnHeroPower"),
      endGame: () => {
        spy.fn("pgEndGame")();
        return { turns: [{ turn: 3 }] };
      },
      reset: spy.fn("pgReset"),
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
    resolveSlotStripData: () => over.stripData || null,
    syncSlotStrip: spy.fn("syncSlotStrip"),
    pushStateToRenderer: spy.fn("pushStateToRenderer"),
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
      "card:played",
      "choice:end",
      "choice:start",
      "discover:end",
      "discover:start",
      "game:create",
      "game:end",
      "hero:power-used",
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

  // 3) 出牌 / 技能要同时喂偏差统计与局后复盘
  {
    const { state, spy } = mkEventState();
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("card:played", { cardId: "X" });
    state.parser.emit("hero:power-used");
    assert(spy.count("devOnCardPlayed") === 1 && spy.count("pgOnCardPlayed") === 1, "出牌要双写");
    assert(spy.count("devOnHeroPower") === 1 && spy.count("pgOnHeroPower") === 1, "技能要双写");
  }

  // 4) 记账抛异常不能打断后续分发（每次推送都跑，抛一次就整局静默）
  {
    const { state, spy } = mkEventState();
    state.deviationTracker.onCardPlayed = () => {
      throw new Error("boom");
    };
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("card:played", { cardId: "X" });
    assert(spy.count("pgOnCardPlayed") === 1, "偏差统计炸了，局后复盘仍要收到");
  }

  // 5) mulligan:start：贴牌条能贴时主面板不自动展开；贴不出来才展开
  {
    const a = mkEventState();
    setupParserEvents(mkEventCtx(a.state, a.spy, { stripData: { kind: "mulligan" } }));
    a.state.parser.emit("mulligan:start");
    assert(a.spy.count("setMode") === 0, "能贴牌条时不应展开主面板");
    assert(a.spy.count("showTrackers") === 1, "记牌器仍要显示");
    assert(a.spy.count("recomputeMulliganAdvice") === 1, "应重算留牌建议");
    assert(a.spy.count("maybeApplyPowerFallback") === 1, "应尝试 Power.log 兜底");

    const b = mkEventState();
    setupParserEvents(mkEventCtx(b.state, b.spy, { stripData: null }));
    b.state.parser.emit("mulligan:start");
    assert(b.spy.count("setMode") === 1, "贴不出来时应展开主面板");
  }

  // 6) mulligan:end：未置顶缩回迷你条，置顶保持
  {
    const a = mkEventState();
    setupParserEvents(mkEventCtx(a.state, a.spy));
    a.state.parser.emit("mulligan:end");
    assert(a.spy.count("setMode") === 1, "未置顶应缩回迷你条");

    const b = mkEventState({ cfg: { pinned: true } });
    setupParserEvents(mkEventCtx(b.state, b.spy));
    b.state.parser.emit("mulligan:end");
    assert(b.spy.count("setMode") === 0, "置顶时不该缩回");
  }

  // 7) 发现选牌只同步贴牌条，不动主面板
  {
    const { state, spy } = mkEventState();
    setupParserEvents(mkEventCtx(state, spy));
    state.parser.emit("discover:start");
    state.parser.emit("discover:end");
    assert(spy.count("syncSlotStrip") === 2, "两次都应同步贴牌条");
    assert(spy.count("pushStateToRenderer") === 0, "发现选牌不应推主面板");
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

  // 9) game:end：写历史 + 关偏差回合 + 收局后记录 + 开复盘 + 展开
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
    assert(spy.count("devEndGame") === 1, "应关闭偏差回合");
    assert(spy.count("pgEndGame") === 1, "应收局后记录");
    assert(spy.count("coachReset") === 1, "教练要重置");
    assert(spy.count("startPostgameReview") === 1, "有分歧就开复盘");
    assert(spy.count("setMode") === 1, "有复盘应展开");
    assert(state.lastOppArchetype === null, "对手原型要清空");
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
      assert(spy.count("startPostgameReview") === 0, `${label} 不该开复盘`);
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
    assert(spy.count("devReset") === 1 && spy.count("pgReset") === 1, "两个记账器都要重置");
    assert(spy.count("coachReset") === 1, "教练要重置");
    assert(state.recentDecksLogMatch === null, "超过 90 秒的残留要清空");
    assert(state.autoMatch === null, "Power.log 兜底的自动匹配要清空");
    assert(spy.count("showTrackers") === 1, "记牌器要显示");
  }

  console.log("  [PASS] 零 Electron 依赖 + 11 个事件全覆盖 + 分发双写与异常隔离 + 结算四分支");
};
