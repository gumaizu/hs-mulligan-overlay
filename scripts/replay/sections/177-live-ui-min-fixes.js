"use strict";

// 177. 体检 5 条最小修法回归：教练返回同步贴牌条+mode判发现 / 子目录原生尾部热启动 /
//      托盘状态去重与仅状态字变化重建 / 隐藏及跨区先清空帧清定时器 / 对手记牌窗键名 opponent。

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const EventEmitter = require("events");
const { setupCoach } = require("../../../src/main/coachWiring");
const { createWindowRestore } = require("../../../src/main/windowRestore");
const { setupHub, disposeHub } = require("../../../src/main/hubBootstrap");
const { setupLogWatchers, stopLogWatchers } = require("../../../src/main/logWatchers");
const { PowerLogWatcher } = require("../../../src/core/logWatcher");
const { legacyTrayItems } = require("../../../src/main/tray");
const { layoutFor, computeStripFrame, clampFrameToBounds, COMPACT_STRIP_HEIGHT } = require("../../../src/core/choiceSlots");

function testCoachSyncAndModeGuard() {
  let stripSyncs = 0;
  const sent = [];
  const state = {
    configStore: { getAll: () => ({ aiCoachEnabled: true, aiCoachAutoTrigger: false }), get: () => "" },
    windowManager: { sendTrackerSide: (_side, ch) => { if (ch === "coach:state") sent.push(ch); } },
    _syncSlotStrip: () => { stripSyncs += 1; },
  };
  const ctrl = setupCoach({ state, smokeTest: true });
  try {
    ctrl.onStateChange({ status: "ready", mode: "judge", steps: ["打出 火球术"] });
    assert.strictEqual(sent.length, 1, "教练状态仍推记牌窗");
    assert.strictEqual(stripSyncs, 1, "教练异步状态变化必须同步贴牌条");
  } finally {
    ctrl.dispose();
  }

  const resolveWithCoach = (coach) => {
    const wr = createWindowRestore({
      state: {
        parser: { getState: () => ({ phase: "IN_GAME", discoverCards: [] }) },
        configStore: { get: (k) => (k === "counterStripEnabled" ? false : []) },
      },
      screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
      buildStripData: () => null,
      getTrackerSnapshot: () => null,
      layoutFor, computeStripFrame, clampFrameToBounds, COMPACT_STRIP_HEIGHT,
    });
    return wr.resolveSlotStripData({ boardSnapshot: { active: true, isMyTurn: true }, coach });
  };
  const discoverLoading = resolveWithCoach({ status: "loading", mode: "discover", freePlan: true });
  assert.strictEqual(discoverLoading, null, "coach.mode=discover 不得出云端思考条");
  const judgeLoading = resolveWithCoach({ status: "loading", mode: "judge" });
  assert(judgeLoading && judgeLoading.kind === "coach" && judgeLoading.loading === true, "judge loading 仍出思考条");
}

function testNativeSubdirHotStart() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-177-hot-"));
  try {
    const sub = path.join(tmp, "2026-12-24_162000");
    fs.mkdirSync(sub, { recursive: true });
    const file = path.join(sub, "Power.log");
    fs.writeFileSync(file, [
      "D 12:00:00.0 GameState.DebugPrintPower() - CREATE_GAME",
      "D 12:00:00.1 GameState.DebugPrintPower() -     tag=TURN value=4",
      "D 12:00:00.2 GameState.DebugPrintPower() -     tag=STEP value=MAIN_READY",
      "",
    ].join("\n"), "utf8");
    const fed = [];
    const state = {
      watcherStatus: { status: "init" },
      parser: { feedLine: (l) => fed.push(l), reset() {} },
      decksParser: { feedLine() {}, reset() {} },
    };
    setupLogWatchers({
      state,
      inspectLogConfig: () => ({ exists: true }),
      locateLogsDir: () => ({ logsDir: tmp }),
      PowerLogWatcher,
      watchFile: null,
      customLogsDir: tmp,
      onStateChange() {},
      onRotate() {},
    });
    try {
      assert.strictEqual(state.watcher.currentFile, file, "原生定位时间戳子目录 Power.log");
      assert.strictEqual(state.watcher.offset, fs.statSync(file).size, "offset 由原生尾部回溯对齐");
      assert.strictEqual(fed.length, 3, "当前局 3 行恰好回放一次");
      assert.strictEqual(state.watcherStatus.status, "watching", "watcherStatus 进入 watching");
    } finally {
      stopLogWatchers(state);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function testTrayStatusDedupeAndMenuGuard() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-177-tray-"));
  try {
    const logsDir = path.join(tmp, "Logs");
    fs.mkdirSync(logsDir, { recursive: true });
    const w = new EventEmitter();
    w._running = true;
    w.stop = function stop() { this._running = false; };
    let sends = 0, trayRefreshes = 0;
    const fakeWin = {
      createWindow() {}, createTray() {}, notifyHistory() { return true; }, show() {}, destroy() {},
      send(ch) { if (ch === "hub:status-updated") sends += 1; return true; },
      refreshTrayMenu() { trayRefreshes += 1; },
    };
    const state = {
      configStore: { get: (k) => (k === "customLogsDir" ? logsDir : ""), set() {} },
      watcher: null,
      watcherStatus: { status: "waiting_file", filePath: null },
    };
    const hub = setupHub({
      app: null, ipcMain: { handle() {} }, state, userDataDir: path.join(tmp, "ud"), smokeTest: false,
      windowFactory: () => fakeWin, flushTrackerPush() {},
    });
    try {
      assert.strictEqual(state._scanActiveGame, undefined, "hubBootstrap 不再注入根目录全量 _scanActiveGame");
      state.watcher = w;
      const s0 = sends, t0 = trayRefreshes;
      for (let i = 0; i < 3; i += 1) {
        state.watcherStatus = { status: "waiting_file", filePath: null };
        w.emit("status", { status: "waiting_file", filePath: null });
      }
      assert.strictEqual(sends, s0, "重复 waiting_file 状态+路径去重，不重复推 hub 状态");
      assert.strictEqual(trayRefreshes, t0, "重复 waiting_file 不重设托盘菜单");

      state.watcherStatus = { status: "watching", filePath: "X:/Logs/Power.log" };
      assert(sends > s0, "status+filePath 真变化仍推 hub 状态");
      assert.strictEqual(trayRefreshes, t0, "状态字未变（仍已连接）时不调 refreshTrayMenu");

      const s1 = sends;
      state.watcherStatus = { status: "no_logs_dir", filePath: null };
      assert(sends > s1 && trayRefreshes === t0 + 1, "状态字变为未连接时只刷新一次菜单");
    } finally {
      disposeHub(state);
      w.removeAllListeners();
      assert(hub);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function testStripClearAndCrossKind() {
  const events = [];
  let game = { phase: "MULLIGAN", discoverCards: [] };
  const state = {
    parser: { getState: () => game },
    mulliganAdvice: { cards: [1, 2, 3] },
    configStore: { get: (k) => (k === "counterStripEnabled" ? false : k === "slotStripEnabled" ? true : { dx: 0, dy: 0 }) },
    slotStripKey: null,
    slotStripKind: null,
    windowManager: {
      hideSlotStrip() { events.push("hide"); },
      sendSlotStrip(ch, payload) { events.push(ch === "slotstrip:data" && payload && payload.kind === "" ? "clear" : "other"); },
      showSlotStrip(_f, payload) { events.push(`show:${payload.kind}`); },
    },
  };
  const wr = createWindowRestore({
    state,
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    buildStripData: ({ kind }) => ({ kind, slots: [{ cardId: "A" }, { cardId: "B" }, { cardId: "C" }] }),
    getTrackerSnapshot: () => null,
    layoutFor, computeStripFrame, clampFrameToBounds, COMPACT_STRIP_HEIGHT,
  });
  wr.syncSlotStrip();
  assert.deepStrictEqual(events, ["show:mulligan"]);
  events.length = 0;

  game = { phase: "IN_GAME", discoverCards: [] };
  const snap = { boardSnapshot: { active: true, isMyTurn: true }, coach: { status: "ready", mode: "judge", verdict: "confirmed", steps: ["打A"] } };
  wr.syncSlotStrip(snap);
  assert.deepStrictEqual(events, ["hide", "clear", "show:coach"], "跨类别 setBounds 前先隐藏并发清空帧");
  events.length = 0;

  state.coachController = { getState: () => ({ status: "idle", mode: "judge" }) };
  // 让 getTrackerSnapshot 返回非 myTurn 快照触发 hide，或直接关闭 enabled 触发 hide
  state.configStore.get = () => false;
  wr.syncSlotStrip(snap);
  assert.deepStrictEqual(events, ["hide", "clear"], "隐藏贴牌条时同步推空帧清 DOM 与定时器");
  assert.strictEqual(state.slotStripKey, null);
  assert.strictEqual(state.slotStripKind, null);
  events.length = 0;
  wr.syncSlotStrip(snap);
  assert.deepStrictEqual(events, [], "重复隐藏幂等");

  // 渲染层 VM：loading 起 1s 定时器，空帧清 DOM+清定时器，再次 loading 可重新起表
  const stripEl = { innerHTML: "", classList: { toggle() {}, remove() {} } };
  const timers = new Map();
  let nextId = 1, onStrip = null;
  const sandbox = {
    Date, JSON, Math, String, Number, Array,
    setInterval: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
    clearInterval: (id) => { timers.delete(id); },
    document: { getElementById: (id) => (id === "strip" ? stripEl : { textContent: "" }) },
    window: { hsOverlay: { onSlotStrip: (cb) => { onStrip = cb; } }, addEventListener() {} },
  };
  const code = fs.readFileSync(path.join(__dirname, "../../../src/renderer/slotStrip.js"), "utf8");
  vm.runInNewContext(code, sandbox);
  const loadingPayload = { kind: "coach", loading: true, freePlan: true, etaText: "约 10~14s", startedAt: Date.now() };
  onStrip(loadingPayload);
  assert.strictEqual(timers.size, 1, "loading 启动一个读秒定时器");
  onStrip({ kind: "" });
  assert.strictEqual(timers.size, 0, "空帧立即清 loadingTimer");
  assert.strictEqual(stripEl.innerHTML, "", "空帧清空旧 DOM");
  onStrip(loadingPayload);
  assert.strictEqual(timers.size, 1, "清空后可重新启动读秒");
  onStrip({ kind: "coach", verdict: "confirmed", steps: ["打出 奉献"] });
  assert.strictEqual(timers.size, 0, "切到步骤条也清读秒定时器");
}

function testTrayOpponentSideKey() {
  const calls = [];
  const cfg = { showPlayerTracker: true, showOpponentTracker: true, trackerLocked: false };
  const items = legacyTrayItems({
    configStore: { getAll: () => cfg, set: (patch) => Object.assign(cfg, patch) },
    windowManager: { setTrackerSideVisible: (key, visible) => calls.push([key, visible]) },
  });
  const oppItem = items.find((it) => it && it.label === "显示对手记录");
  oppItem.click({ checked: false });
  assert.deepStrictEqual(calls, [["opponent", false]], "对手记牌窗开关传 opponent 而非 opp");
}

module.exports = function section177() {
  testCoachSyncAndModeGuard();
  testNativeSubdirHotStart();
  testTrayStatusDedupeAndMenuGuard();
  testStripClearAndCrossKind();
  testTrayOpponentSideKey();
  console.log("  [177] live-ui 5 项最小修法回归 OK");
};
