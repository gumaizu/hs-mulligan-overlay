"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const { setupLogWatchers, stopLogWatchers } = require("../../../src/main/logWatchers");
const { registerHotkeys, unregisterHotkeys, DEFAULT_HOTKEYS } = require("../../../src/main/hotkeys");
const { createWindowRestore } = require("../../../src/main/windowRestore");
const { layoutFor, computeStripFrame, clampFrameToBounds, COMPACT_STRIP_HEIGHT } = require("../../../src/core/choiceSlots");

/**
 * 20. D49 main.js 减负：日志监听 / 全局热键 / 贴牌条落位三块独立模块。
 *
 * 这三块原来都长在 `main.js` 里、直接吃模块级 `state` 与 Electron 全局。
 * 拆出来的前提是**依赖全部显式注入**，所以这一节先在纯 Node 下 require 一遍
 * （有任何 electron 依赖就会直接炸），再用桩验证行为与拆分前逐条一致。
 */

const MAIN_DIR = path.join(__dirname, "../../../src/main");

function readSrc(name) {
  return fs.readFileSync(path.join(MAIN_DIR, name), "utf8");
}

/** 三份新模块都不许 require electron —— 否则 replay 在无 Electron 环境下跑不了。 */
function testModulesAreElectronFree() {
  for (const name of ["logWatchers.js", "hotkeys.js", "windowRestore.js"]) {
    const src = readSrc(name);
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${name} 不应 require electron`);
    assert(!/\bnew\s+BrowserWindow\b/.test(src), `${name} 不应直接构造 BrowserWindow`);
    assert(!/\bfrom\s+["']electron["']/.test(src), `${name} 不应 import electron`);
  }
}

/* ---------------------------------- 热键 ---------------------------------- */

function mkShortcut({ fail = [] } = {}) {
  const shortcut = {
    regs: [],
    unregistered: false,
    register(acc, fn) {
      if (fail.includes(acc)) throw new Error("accelerator busy");
      shortcut.regs.push({ acc, fn });
      return true;
    },
    unregisterAll() {
      shortcut.unregistered = true;
    },
  };
  return shortcut;
}

function mkHotkeyState(cfgValues = {}) {
  const calls = { toggleTrackers: 0, flush: 0, manual: 0 };
  return {
    calls,
    state: {
      trackerHotkeyRegistered: false,
      aiCoachHotkeyRegistered: false,
      configStore: { get: (k) => (k in cfgValues ? cfgValues[k] : null) },
      windowManager: {
        toggleTrackersVisible: () => {
          calls.toggleTrackers += 1;
        },
      },
      coachController: {
        requestManual: () => {
          calls.manual += 1;
          return Promise.resolve();
        },
      },
    },
  };
}

function testHotkeys() {
  // 1) 配置为空时用默认加速键，两只都注册成功（D73：Alt+M 随主窗一起删）
  {
    const { state, calls } = mkHotkeyState();
    const shortcut = mkShortcut();
    const res = registerHotkeys({
      state,
      globalShortcut: shortcut,
      flushTrackerPush: () => {
        calls.flush += 1;
      },
    });
    assert(shortcut.regs.length === 2, "两只热键都应注册");
    assert(shortcut.regs[0].acc === DEFAULT_HOTKEYS.trackerHotkey, "记牌器默认 Alt+D");
    assert(shortcut.regs[1].acc === DEFAULT_HOTKEYS.aiCoachHotkey, "教练默认 Alt+A");
    assert(!("hotkey" in DEFAULT_HOTKEYS), "主窗 Alt+M 不该还在默认表里");
    assert(res.trackerHotkey && res.aiCoachHotkey, "两个状态位都应为 true");
    assert(res.hotkey === undefined, "返回值不再带主窗热键位");

    // 2) 触发分发：各自只做自己的事
    shortcut.regs[0].fn();
    assert(calls.toggleTrackers === 1 && calls.flush === 1, "记牌器热键切换后立刻补一帧");
    shortcut.regs[1].fn();
    assert(calls.manual === 1, "教练热键走 requestManual");
  }

  // 3) 配置覆盖默认值
  {
    const { state } = mkHotkeyState({
      trackerHotkey: "Ctrl+2",
      aiCoachHotkey: "Ctrl+3",
    });
    const shortcut = mkShortcut();
    registerHotkeys({ state, globalShortcut: shortcut, flushTrackerPush: () => {} });
    assert(shortcut.regs[0].acc === "Ctrl+2", "配置应覆盖默认记牌器热键");
    assert(shortcut.regs[1].acc === "Ctrl+3", "配置应覆盖默认教练热键");
  }

  // 4) 单只被占用不影响另一只（逐个 try/catch 的全部意义）
  {
    const { state } = mkHotkeyState();
    const shortcut = mkShortcut({ fail: [DEFAULT_HOTKEYS.trackerHotkey] });
    const res = registerHotkeys({ state, globalShortcut: shortcut, flushTrackerPush: () => {} });
    assert(res.trackerHotkey === false, "被占用的记牌器热键应为 false");
    assert(res.aiCoachHotkey === true, "教练热键不受影响");
    assert(shortcut.regs.length === 1, "失败的那只不应进注册表");
  }

  // 5) 注销：传 null 不抛，正常时调 unregisterAll
  {
    unregisterHotkeys(null);
    const shortcut = mkShortcut();
    unregisterHotkeys(shortcut);
    assert(shortcut.unregistered === true, "退出时应 unregisterAll");
  }
}

/* --------------------------------- 日志监听 -------------------------------- */

class FakeWatcher {
  constructor(opts) {
    this.opts = opts || {};
    this.handlers = {};
    this.started = false;
    this.stopped = false;
    FakeWatcher.instances.push(this);
  }
  on(ev, fn) {
    (this.handlers[ev] = this.handlers[ev] || []).push(fn);
    return this;
  }
  emit(ev, payload) {
    for (const fn of this.handlers[ev] || []) fn(payload);
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}

function mkLogState() {
  const calls = { feed: 0, reset: 0, decksReset: 0, state: 0, rotate: 0 };
  return {
    calls,
    state: {
      logConfigPath: undefined,
      logConfigStatus: null,
      logsLocator: null,
      watcher: null,
      decksWatcher: null,
      watcherStatus: { status: "init", logsDir: null, filePath: null },
      decksWatcherStatus: { status: "init", logsDir: null, filePath: null },
      parser: {
        feedLine: () => {
          calls.feed += 1;
        },
        reset: () => {
          calls.reset += 1;
        },
      },
      decksParser: {
        feedLine: () => {},
        reset: () => {
          calls.decksReset += 1;
        },
      },
    },
  };
}

function mkLogCtx({ watchFile = null } = {}) {
  const { state, calls } = mkLogState();
  const ctx = {
    state,
    calls,
    inspectLogConfig: () => ({ exists: true }),
    locateLogsDir: () => ({ logsDir: "D:/Logs" }),
    PowerLogWatcher: FakeWatcher,
    watchFile,
    customLogsDir: null,
    onStateChange: () => {
      calls.state += 1;
    },
    onRotate: () => {
      calls.rotate += 1;
    },
  };
  return ctx;
}

function testLogWatchers() {
  // 1) 显式 --watch-file：只建一只 watcher，不定位目录、不碰 Decks.log
  {
    FakeWatcher.instances = [];
    const ctx = mkLogCtx({ watchFile: "C:/tmp/Power.log" });
    ctx.locateLogsDir = () => {
      throw new Error("显式文件模式不应定位目录");
    };
    setupLogWatchers(ctx);
    assert(FakeWatcher.instances.length === 1, "显式文件模式只建一只 watcher");
    const w = FakeWatcher.instances[0];
    assert(w.opts.explicitFile === "C:/tmp/Power.log", "应把显式路径透传下去");
    assert(w.opts.startFromTail === false, "显式文件要从头读（复现整局）");
    assert(w.opts.pollIntervalMs === 150, "显式文件轮询 150ms");
    assert(ctx.state.decksWatcher === null, "显式文件模式不监听 Decks.log");
    assert(ctx.state.logConfigStatus && ctx.state.logConfigStatus.exists === true, "应记录 log.config 现状");
    assert(w.started === true, "watcher 应启动");
  }

  // 2) 目录模式：Power.log + Decks.log + LoadingScreen.log 三只，轮转/截断分别重置对应解析器
  {
    FakeWatcher.instances = [];
    const ctx = mkLogCtx();
    setupLogWatchers(ctx);
    assert(FakeWatcher.instances.length === 3, "目录模式建三只 watcher");
    const [power, decks, loading] = FakeWatcher.instances;
    assert(power.opts.fileName === "Power.log" && power.opts.startFromTail === true, "Power.log 从尾部跟");
    assert(decks.opts.fileName === "Decks.log", "第二只是 Decks.log");
    assert(decks.opts.tailAnchorRegex.test("Finding Game With Deck: 123"), "Decks.log 锚点正则要能命中选卡组行");
    assert(loading.opts.fileName === "LoadingScreen.log" && loading.opts.tailAnchorRegex === null, "第三只是 LoadingScreen.log（从尾跟、无锚点回溯）");
    assert(ctx.state.logsLocator.logsDir === "D:/Logs", "定位结果应留在 state");

    // D98：LoadingScreen.log 的 GAMEPLAY → 大厅切换要触发切局清理回调
    ctx.calls.sceneLeave = 0;
    ctx.state.onSceneLeaveGameplay = () => {
      ctx.calls.sceneLeave += 1;
    };
    loading.emit("line", "LoadingScreen.OnSceneLoaded() - prevMode=GAMEPLAY currMode=HUB");
    assert(ctx.calls.sceneLeave === 1, "切出对局应触发切局清理");
    loading.emit("line", "LoadingScreen.OnSceneLoaded() - prevMode=HUB currMode=COLLECTION");
    assert(ctx.calls.sceneLeave === 1, "大厅内部切换不该触发切局清理");
    assert(ctx.state.coachUpdateGate && typeof ctx.state.coachUpdateGate.push === "function", "应挂上动画尾门控");

    // 行分发
    power.emit("line", "D 12:00 GameState");
    assert(ctx.calls.feed === 1, "Power.log 的行应喂给主解析器");
    // 轮转：重置解析器 + 触发外层补偿
    power.emit("file-change", { filePath: "D:/Logs/Power.log", reason: "rotated" });
    assert(ctx.calls.reset === 1 && ctx.calls.rotate === 1, "轮转要重置解析器并触发补偿");
    assert(ctx.state.watcherStatus.status === "watching", "轮转后状态回到 watching");
    // 非轮转原因（例如 created）不重置
    power.emit("file-change", { filePath: "D:/Logs/Power.log", reason: "appended" });
    assert(ctx.calls.reset === 1, "只有 rotated/truncated 才重置");
    // 状态事件
    power.emit("status", { status: "watching", filePath: "D:/Logs/Power.log" });
    assert(ctx.calls.state >= 3, "状态变化应通知外层刷 UI");

    // Decks.log 侧
    decks.emit("file-change", { filePath: "D:/Logs/Decks.log", reason: "truncated" });
    assert(ctx.calls.decksReset === 1, "Decks.log 截断要重置牌组解析器");
  }

  // 3) 退出停表
  {
    FakeWatcher.instances = [];
    const ctx = mkLogCtx();
    setupLogWatchers(ctx);
    stopLogWatchers(ctx.state);
    assert(
      FakeWatcher.instances.every((w) => w.stopped === true),
      "stopLogWatchers 应停掉全部 watcher"
    );
    assert(ctx.state.coachUpdateGate.isPending() === false, "退出时应清掉未触发的动画尾门控");
  }
}

/* ------------------------------- 贴牌条落位 ------------------------------- */

function mkRestoreCtx({ gameState, mulliganAdvice = null, enabled = true, offset = {}, stripData = null }) {
  const calls = { show: [], hide: 0 };
  const state = {
    parser: { getState: () => gameState },
    configStore: {
      get: (k) => {
        if (k === "slotStripEnabled") return enabled;
        if (k === "slotStripOffset") return offset;
        if (k === "focusCards") return [];
        return null;
      },
    },
    dataClient: null,
    selectedDeckFull: null,
    mulliganAdvice,
    slotStripKey: null,
    slotStripKind: null,
    windowManager: {
      showSlotStrip: (frame, payload) => calls.show.push({ frame, payload }),
      hideSlotStrip: () => {
        calls.hide += 1;
      },
    },
  };
  const restore = createWindowRestore({
    state,
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    buildStripData: () => stripData,
    layoutFor,
    computeStripFrame,
    clampFrameToBounds,
    COMPACT_STRIP_HEIGHT,
  });
  return { restore, state, calls };
}

function mkStripData(kind, count, tag) {
  return { kind, slots: Array.from({ length: count }, (_, i) => ({ cardId: `${tag}-${i}` })) };
}

function testWindowRestore() {
  const mulliganGame = { phase: "MULLIGAN", discoverCards: [] };

  // 1) 起手：3 张 → 贴一次，几何来自真实 choiceSlots
  {
    const { restore, state, calls } = mkRestoreCtx({
      gameState: mulliganGame,
      mulliganAdvice: { keep: [] },
      stripData: mkStripData("mulligan", 3, "m"),
    });
    assert(restore.resolveSlotStripData().kind === "mulligan", "起手阶段应贴起手条");
    restore.syncSlotStrip();
    assert(calls.show.length === 1, "应贴一次");
    assert(calls.show[0].payload.kind === "mulligan", "kind 应为 mulligan");
    assert(calls.show[0].payload.slots.length === 3, "三张牌三个槽");
    assert(typeof calls.show[0].payload.slots[0].left === "number", "槽位 left 来自几何层");
    assert(typeof calls.show[0].payload.compact === "boolean", "compact 由可用高度决定");
    assert(state.slotStripKey !== null && state.slotStripKind === "mulligan", "应记下签名与类别");

    // 2) 同一份数据再同步：幂等，不重复 show（否则窗口会闪）
    restore.syncSlotStrip();
    assert(calls.show.length === 1, "签名未变不应重复 show");
  }

  // 3) 内容变了 → 签名变 → 重贴
  {
    const ctx = mkRestoreCtx({
      gameState: mulliganGame,
      mulliganAdvice: { keep: [] },
      stripData: mkStripData("mulligan", 3, "m"),
    });
    ctx.restore.syncSlotStrip();
    const before = ctx.calls.show.length;
    // 换一份内容（槽位 cardId 变 → JSON 变）
    const restore2 = createWindowRestore({
      state: ctx.state,
      screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
      buildStripData: () => mkStripData("mulligan", 3, "n"),
      layoutFor,
      computeStripFrame,
      clampFrameToBounds,
      COMPACT_STRIP_HEIGHT,
    });
    restore2.syncSlotStrip();
    assert(ctx.calls.show.length === before + 1, "内容变化应重贴");
  }

  // 4) 发现优先于起手
  {
    const { restore } = mkRestoreCtx({
      gameState: { phase: "IN_GAME", discoverCards: [{ cardId: "A" }, { cardId: "B" }, { cardId: "C" }] },
      mulliganAdvice: { keep: [] },
      stripData: mkStripData("discover", 3, "d"),
    });
    assert(restore.resolveSlotStripData().kind === "discover", "发现应优先");
  }

  // 5) 功能关掉 / 没数据 / 张数不合法 → 一律 hide
  {
    const off = mkRestoreCtx({
      gameState: mulliganGame,
      mulliganAdvice: { keep: [] },
      enabled: false,
      stripData: mkStripData("mulligan", 3, "m"),
    });
    off.restore.syncSlotStrip();
    assert(off.calls.show.length === 0 && off.calls.hide === 0, "关掉时本来就没贴，不该白 hide 一次");

    const noData = mkRestoreCtx({
      gameState: { phase: "IN_GAME", discoverCards: [] },
      mulliganAdvice: null,
      stripData: null,
    });
    assert(noData.restore.resolveSlotStripData() === null, "无数据应返回 null");
    noData.restore.syncSlotStrip();
    assert(noData.calls.show.length === 0, "无数据不贴");

    // 先贴起来，再切到无数据 → 必须 hide 一次
    const flip = mkRestoreCtx({
      gameState: mulliganGame,
      mulliganAdvice: { keep: [] },
      stripData: mkStripData("mulligan", 3, "m"),
    });
    flip.restore.syncSlotStrip();
    assert(flip.calls.show.length === 1, "先贴起来");
    flip.state.mulliganAdvice = null;
    flip.restore.syncSlotStrip();
    assert(flip.calls.hide === 1, "没数据要收起");
    assert(flip.state.slotStripKey === null && flip.state.slotStripKind === null, "收起后签名清空");

    // 张数对不上布局 → layoutFor 返回 null → 不贴
    const badCount = mkRestoreCtx({
      gameState: mulliganGame,
      mulliganAdvice: { keep: [] },
      stripData: mkStripData("mulligan", 5, "x"),
    });
    badCount.restore.syncSlotStrip();
    assert(badCount.calls.show.length === 0, "张数对不上布局就不贴");
  }
}

module.exports = async function testMainModules() {
  console.log("\n=== 20. D49 主进程三块边界模块（日志监听 / 热键 / 贴牌条落位）断言 ===");
  testModulesAreElectronFree();
  testHotkeys();
  testLogWatchers();
  testWindowRestore();
  console.log(
    "  [PASS] 三模块零 Electron 依赖 + 双热键隔离与默认键（Alt+M 已删） + 日志轮转重置与双 watcher + 贴牌条落位幂等与收起"
  );
};
