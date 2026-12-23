"use strict";

const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");
const { assert } = require("../helpers");
const {
  FOREGROUND_POLL_MS,
  buildForegroundScript,
  createHearthstoneForegroundProbe,
  createOverlayVisibilityGuard,
} = require("../../../src/main/overlayVisibilityGuard");

/**
 * 165. 悬浮窗显隐双条件守卫：inMatch && 前台为 Hearthstone.exe 才显示；
 * openPlayerPanel 可临时放行面板，失焦/关闭恢复守卫。
 */

const GUARD_PATH = path.join(__dirname, "../../../src/main/overlayVisibilityGuard.js");

function testGuardSourceRules() {
  const src = fs.readFileSync(GUARD_PATH, "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(src), "守卫模块不应 require electron");
  assert(!/\bnew\s+BrowserWindow\b/.test(src), "守卫模块不应直接构造 BrowserWindow");
  assert(Buffer.byteLength(src) <= 20000, `守卫单文件应 <= 20KB，实际 ${Buffer.byteLength(src)}B`);
}

async function testGuardLogic() {
  const changes = [];
  let inMatch = false;
  let fg = false;
  const timers = [];
  const guard = createOverlayVisibilityGuard({
    isHearthstoneForeground: () => fg,
    isInMatch: () => inMatch,
    onVisibilityChange: (s) => changes.push(s),
    pollIntervalMs: 123,
    setIntervalFn: (fn, ms) => {
      const t = { fn, ms, unrefed: false, cleared: false, unref() { this.unrefed = true; } };
      timers.push(t);
      return t;
    },
    clearIntervalFn: (t) => {
      t.cleared = true;
    },
  });

  // 初始全 false：不触发回调
  await guard.refresh();
  assert(changes.length === 0 && guard.isVisible() === false, "初始应保持隐藏且不打扰调用方");

  // 只满足对局中：仍隐藏
  inMatch = true;
  await guard.refresh();
  let st = guard.getState();
  assert(st.inMatch === true && st.foreground === false && st.visible === false && st.overlayAllowed === false, "仅对局中不够");
  assert(changes.length === 1, "状态变化应通知一次");

  // 双条件满足：显示
  fg = true;
  await guard.refresh();
  st = guard.getState();
  assert(st.visible === true && st.overlayAllowed === true, "双条件满足应放行");
  assert(changes.length === 2 && changes[1].visible === true, "放行应通知");

  // 切出到桌面/浏览器：立刻收起
  fg = false;
  await guard.refresh();
  st = guard.getState();
  assert(st.visible === false && st.overlayAllowed === false, "失焦应立刻隐藏");
  assert(changes.length === 3, "收起应通知");

  // 切回炉石：恢复
  fg = true;
  await guard.refresh();
  assert(guard.isVisible() === true && changes.length === 4, "切回炉石应恢复显示");

  // 对局结束但炉石仍在前台：隐藏
  inMatch = false;
  await guard.refresh();
  st = guard.getState();
  assert(st.inMatch === false && st.visible === false && st.foreground === false, "不在对局一律隐藏");

  // 面板临时放行：不在对局也能显示，清除后恢复隐藏
  await guard.setPanelOverride(true);
  st = guard.getState();
  assert(st.panelOverride === true && st.visible === true && st.overlayAllowed === false, "面板放行应可见但不代表双条件满足");
  await guard.setPanelOverride(false);
  assert(guard.getState().visible === false && guard.getState().panelOverride === false, "清除放行后应恢复守卫");

  // 关键切换：对局中但未前台 → 面板放行(visible=true) → 切回炉石并清放行，overlayAllowed 必须由 false 变 true
  inMatch = true;
  fg = false;
  await guard.refresh();
  await guard.setPanelOverride(true);
  const before = changes.length;
  fg = true;
  await guard.setPanelOverride(false);
  st = guard.getState();
  assert(st.panelOverride === false && st.foreground === true && st.overlayAllowed === true && st.visible === true, "清放行后应重新判定双条件");
  assert(changes.length === before + 1 && changes[changes.length - 1].overlayAllowed === true, "overlayAllowed 变化也要通知（即使 visible 仍为 true）");

  // 定时器启停：tick 会刷新，stop 清理
  guard.start();
  assert(timers.length === 1 && timers[0].ms === 123 && timers[0].unrefed === true, "start 应建 unref 定时器");
  fg = false;
  timers[0].fn();
  await guard.refresh();
  assert(guard.isVisible() === false, "tick 后应重新判定并隐藏");
  guard.stop();
  assert(timers[0].cleared === true && guard.isStarted() === false, "stop 应清掉定时器");

  // 注入异步前台判定
  {
    const asyncGuard = createOverlayVisibilityGuard({
      isHearthstoneForeground: () => Promise.resolve(true),
      isInMatch: () => true,
    });
    await asyncGuard.refresh();
    assert(asyncGuard.isVisible() === true && asyncGuard.isOverlayAllowed() === true, "异步 isHearthstoneForeground 也应生效");
  }

  // 默认探测桩：只在对局中 start，对局结束 stop
  {
    const calls = [];
    const fakeProbe = {
      current: () => true,
      start: () => calls.push("start"),
      stop: () => calls.push("stop"),
    };
    let active = true;
    const probeGuard = createOverlayVisibilityGuard({
      probe: fakeProbe,
      isInMatch: () => active,
    });
    await probeGuard.refresh();
    assert(calls.join(",") === "start" && probeGuard.isVisible() === true, "对局中应启动默认探测并放行");
    active = false;
    await probeGuard.refresh();
    assert(calls.join(",") === "start,stop" && probeGuard.isVisible() === false, "对局结束应停止探测并隐藏");
  }
}

function testForegroundProbe() {
  assert(FOREGROUND_POLL_MS > 0 && FOREGROUND_POLL_MS <= 500, "默认轮询间隔应足够灵敏");
  assert(buildForegroundScript(1, 200).includes("GetForegroundWindow"), "探测脚本应调用 GetForegroundWindow");

  const stdout = new EventEmitter();
  stdout.setEncoding = () => {};
  const listeners = {};
  const proc = {
    stdout,
    unrefed: false,
    killed: false,
    on(ev, fn) {
      (listeners[ev] = listeners[ev] || []).push(fn);
    },
    unref() {
      this.unrefed = true;
    },
    kill() {
      this.killed = true;
    },
  };
  let spawned = null;
  const probe = createHearthstoneForegroundProbe({
    spawn: (cmd, args, opts) => {
      spawned = { cmd, args, opts };
      return proc;
    },
    parentPid: 4321,
    pollMs: 250,
  });

  assert(probe.current() === false && probe.isRunning() === false, "启动前应为 false");
  probe.start();
  assert(spawned && spawned.cmd === "powershell.exe", "应启动 powershell.exe");
  assert(spawned.opts.windowsHide === true && spawned.opts.stdio[1] === "pipe", "探测进程应隐藏窗口并走管道");
  assert(proc.unrefed === true, "探测进程应 unref，不拖住退出");
  const encIdx = spawned.args.indexOf("-EncodedCommand");
  assert(encIdx >= 0, "应通过 EncodedCommand 传脚本");
  const script = Buffer.from(spawned.args[encIdx + 1], "base64").toString("utf16le");
  assert(script.includes("$parentId = 4321") && script.includes("$sleepMs = 250"), "脚本应带父进程与轮询参数");
  assert(script.includes("Hearthstone") && script.includes("GetWindowThreadProcessId"), "脚本应按进程名比对 Hearthstone");

  stdout.emit("data", "1\n");
  assert(probe.current() === true && probe.isRunning() === true, "收到 1 应判定在前台");
  stdout.emit("data", "0\n0\n1\n");
  assert(probe.current() === true, "应逐行解析并取最后一行");
  stdout.emit("data", "0\n");
  assert(probe.current() === false, "收到 0 应判定不在前台");

  probe.stop();
  assert(proc.killed === true && probe.isRunning() === false && probe.current() === false, "stop 应杀进程并复位");

  // 再次 start 后子进程异常退出：状态复位，可重新拉起
  probe.start();
  assert(probe.isRunning() === true, "应能重新启动");
  for (const fn of listeners.exit || []) fn();
  assert(probe.isRunning() === false && probe.current() === false, "子进程退出后应复位");
}

async function testWindowManagerIntegration() {
  const electronPath = require.resolve("electron");
  const prevElectron = require.cache[electronPath];
  const wmPath = require.resolve("../../../src/main/windowManager");
  const prevWm = require.cache[wmPath];

  const instances = [];
  class FakeWindow {
    constructor(opts) {
      this.opts = opts || {};
      this.handlers = {};
      this.visible = false;
      this.destroyed = false;
      this.bounds = { x: 0, y: 0, width: 256, height: 420 };
      this.showCalls = 0;
      this.showInactiveCalls = 0;
      this.focusCalls = 0;
      this.hideCalls = 0;
      this.sent = [];
      this.webContents = {
        on: () => {},
        isDestroyed: () => false,
        send: (c, p) => this.sent.push([c, p]),
      };
      instances.push(this);
    }
    on(ev, fn) {
      (this.handlers[ev] = this.handlers[ev] || []).push(fn);
    }
    emit(ev, ...args) {
      for (const fn of this.handlers[ev] || []) fn(...args);
    }
    loadFile() {}
    setTitle(t) {
      this.title = t;
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    showInactive() {
      this.visible = true;
      this.showInactiveCalls += 1;
    }
    show() {
      this.visible = true;
      this.showCalls += 1;
    }
    focus() {
      this.focusCalls += 1;
    }
    hide() {
      this.visible = false;
      this.hideCalls += 1;
    }
    isVisible() {
      return this.visible;
    }
    isDestroyed() {
      return this.destroyed;
    }
    setBounds(b) {
      this.bounds = { ...b };
    }
    getBounds() {
      return { ...this.bounds };
    }
  }
  const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
  const fakeElectron = {
    BrowserWindow: FakeWindow,
    screen: {
      getAllDisplays: () => displays,
      getPrimaryDisplay: () => displays[0],
    },
  };
  require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: fakeElectron };
  delete require.cache[wmPath];

  let wm = null;
  try {
    const { WindowManager } = require(wmPath);
    let fg = false;
    const cfg = {
      trackerLocked: false,
      trackerEnabled: true,
      showPlayerTracker: true,
      showOpponentTracker: true,
      playerTrackerBounds: null,
      opponentTrackerBounds: null,
      slotStripEnabled: true,
      slotStripOffset: {},
    };
    const configStore = {
      getAll: () => ({ ...cfg }),
      set: (patch) => Object.assign(cfg, patch),
    };
    wm = new WindowManager({
      configStore,
      preloadPath: "preload.js",
      slotStripHtmlPath: "slotStrip.html",
      smokeTest: false,
      isHearthstoneForeground: () => fg,
      foregroundPollMs: 60000,
    });
    wm.createTrackers("tracker.html");
    const player = wm.trackerWins.player;
    const opponent = wm.trackerWins.opponent;
    assert(player && opponent && player.isVisible() === false && opponent.isVisible() === false, "初始应隐藏双侧记牌窗");

    const frame = { x: 10, y: 20, width: 320, bottom: 120, maxHeight: 80 };
    const payload = { kind: "mulligan", items: [{ cardId: "A" }] };

    // 不在对局：即使炉石在前台也不显示，贴牌条只记挂起不露出
    fg = true;
    await wm._visibilityGuard.refresh();
    wm.showTrackers({ inactive: true });
    wm.showSlotStrip(frame, payload);
    assert(player.isVisible() === false && opponent.isVisible() === false, "不在对局不得显示记牌窗");
    assert(!wm.slotStripWin || wm.slotStripWin.isVisible() === false, "不在对局不得露出贴牌条");
    assert(wm._slotStripPending === payload, "隐藏时应保留贴牌条挂起数据");

    // 开局 + 炉石前台：双侧 + 贴牌条一起恢复，showInactive 不抢焦点
    wm.setMatchActive(true);
    await wm._visibilityGuard.refresh();
    assert(player.isVisible() === true && opponent.isVisible() === true, "双条件满足应显示双侧记牌窗");
    assert(player.showInactiveCalls === 1 && opponent.showInactiveCalls === 1, "恢复必须用 showInactive");
    assert(player.focusCalls === 0 && opponent.focusCalls === 0, "恢复不得抢焦点");
    assert(wm.slotStripWin.isVisible() === true, "贴牌条应随双条件恢复");
    assert(wm.slotStripWin.bounds.width === 320 && wm.slotStripWin.bounds.height === 80, "贴牌条应恢复上次挂起几何");

    // 切出到桌面/浏览器：全部立刻收起，挂起数据保留
    fg = false;
    await wm._visibilityGuard.refresh();
    assert(player.isVisible() === false && opponent.isVisible() === false && wm.slotStripWin.isVisible() === false, "切出前台应全部收起");
    assert(wm._slotStripPending === payload && wm._slotStripFrame === frame, "自动收起不得清掉贴牌条挂起数据");

    // 切回炉石：双侧 + 贴牌条恢复
    fg = true;
    await wm._visibilityGuard.refresh();
    assert(player.isVisible() === true && opponent.isVisible() === true && wm.slotStripWin.isVisible() === true, "切回炉石应恢复全部悬浮窗");
    assert(player.showInactiveCalls === 2 && player.focusCalls === 0, "再次恢复仍走 showInactive 不抢焦点");

    // 对局结束：全部收起
    wm.setMatchActive(false);
    await wm._visibilityGuard.refresh();
    assert(player.isVisible() === false && opponent.isVisible() === false && wm.slotStripWin.isVisible() === false, "对局结束应全部收起");

    // 面板临时放行：只拉我方面板；失焦后恢复守卫并收起
    assert(wm.openPlayerPanel("setup") === true, "openPlayerPanel 应返回 true");
    await wm._visibilityGuard.refresh();
    assert(player.isVisible() === true && player.focusCalls === 1, "面板应主动显示并聚焦");
    assert(opponent.isVisible() === false && wm.slotStripWin.isVisible() === false, "面板放行不拉起对侧与贴牌条");
    assert(wm._visibilityGuard.isPanelOverride() === true, "应置临时放行标志");
    player.emit("blur");
    await wm._visibilityGuard.refresh();
    assert(wm._visibilityGuard.isPanelOverride() === false, "面板失焦应清放行");
    assert(player.isVisible() === false, "失焦后守卫恢复隐藏面板");

    // 面板关闭也恢复守卫
    wm.openPlayerPanel("setup");
    await wm._visibilityGuard.refresh();
    assert(wm._visibilityGuard.isPanelOverride() === true, "再次打开面板应重新放行");
    player.destroyed = true;
    player.emit("closed");
    await wm._visibilityGuard.refresh();
    assert(wm._visibilityGuard.isPanelOverride() === false && wm.trackerWins.player === null, "面板关闭应清放行");

    // setTrackerSideVisible / toggle 也受守卫约束
    const fresh = new WindowManager({
      configStore,
      preloadPath: "preload.js",
      slotStripHtmlPath: "slotStrip.html",
      smokeTest: false,
      isHearthstoneForeground: () => fg,
      foregroundPollMs: 60000,
    });
    fresh.createTrackers("tracker.html");
    const p2 = fresh.trackerWins.player;
    fg = false;
    await fresh._visibilityGuard.refresh();
    fresh.setTrackerSideVisible("player", true);
    assert(p2.isVisible() === false, "未满足双条件时 setTrackerSideVisible 不得显示");
    assert(fresh.toggleTrackersVisible() === false, "未满足双条件时 toggle 不应报告可见");
    fresh._visibilityGuard.stop();
  } finally {
    if (wm) wm._visibilityGuard.stop();
    if (prevElectron) require.cache[electronPath] = prevElectron;
    else delete require.cache[electronPath];
    if (prevWm) require.cache[wmPath] = prevWm;
    else delete require.cache[wmPath];
  }
}

module.exports = async function testOverlayVisibilityGuard() {
  console.log("\n=== 165. 悬浮窗显隐双条件守卫断言 ===");
  testGuardSourceRules();
  await testGuardLogic();
  testForegroundProbe();
  await testWindowManagerIntegration();
  console.log("  [PASS] 双条件显示/隐藏 + 前台切换恢复 + 面板临时放行 + 默认探测进程");
};
