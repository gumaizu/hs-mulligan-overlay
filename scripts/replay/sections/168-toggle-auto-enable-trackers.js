"use strict";

const { assert } = require("../helpers");

/**
 * 168. 记牌器显隐开关（toggleTrackersVisible）兜底：
 * 双侧开关都为 false 时，对局中 + 炉石前台点「记牌器显隐」应先把两侧开关写回 true
 * 再显示，避免点了没反应；非对局时不得偷改配置。
 */

const ELECTRON_PATH = require.resolve("electron");
const WM_PATH = require.resolve("../../../src/main/windowManager");

async function runToggleAutoEnablesTrackers() {
  const prevElectron = require.cache[ELECTRON_PATH];
  const prevWm = require.cache[WM_PATH];

  class FakeWindow {
    constructor() {
      this.handlers = {};
      this.visible = false;
      this.destroyed = false;
      this.bounds = { x: 0, y: 0, width: 256, height: 420 };
      this.webContents = { on: () => {}, isDestroyed: () => false, send: () => {} };
    }
    on(ev, fn) {
      (this.handlers[ev] = this.handlers[ev] || []).push(fn);
    }
    emit(ev, ...args) {
      for (const fn of this.handlers[ev] || []) fn(...args);
    }
    loadFile() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    showInactive() {
      this.visible = true;
    }
    show() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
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
    focus() {}
  }
  const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
  require.cache[ELECTRON_PATH] = {
    id: ELECTRON_PATH,
    filename: ELECTRON_PATH,
    loaded: true,
    exports: {
      BrowserWindow: FakeWindow,
      screen: { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0] },
    },
  };
  delete require.cache[WM_PATH];

  let wm = null;
  try {
    const { WindowManager } = require(WM_PATH);
    let fg = true;
    const cfg = {
      trackerLocked: false,
      trackerEnabled: true,
      showPlayerTracker: false,
      showOpponentTracker: false,
      playerTrackerBounds: null,
      opponentTrackerBounds: null,
      slotStripEnabled: true,
      slotStripOffset: {},
    };
    const setCalls = [];
    const configStore = {
      getAll: () => ({ ...cfg }),
      set: (patch) => {
        setCalls.push({ ...patch });
        Object.assign(cfg, patch);
        return { ...cfg };
      },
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

    // 非对局：toggle 不应改写开关
    assert(wm.toggleTrackersVisible() === false, "非对局 toggle 不应报告可见");
    assert(setCalls.length === 0, "非对局 toggle 不得改写配置");
    assert(cfg.showPlayerTracker === false && cfg.showOpponentTracker === false, "非对局开关保持关闭");

    // 对局中 + 炉石前台：双关状态 toggle 应自动写回 true 并显示
    wm.setMatchActive(true);
    await wm._visibilityGuard.refresh();
    assert(wm.isAnyTrackerVisible() === false, "双关状态即使守卫放行也不应自行显示");
    assert(wm.toggleTrackersVisible() === true, "双关状态点显隐应能显示记牌窗");
    assert(wm.isAnyTrackerVisible() === true, "双侧记牌窗应已显示");
    assert(cfg.showPlayerTracker === true && cfg.showOpponentTracker === true, "两侧开关应写回 true");
    assert(
      setCalls.some((p) => p.showPlayerTracker === true && p.showOpponentTracker === true),
      "应通过 configStore.set 落盘双侧开关"
    );

    // 再点一次：隐藏，开关不被改回 false
    const afterShow = setCalls.length;
    assert(wm.toggleTrackersVisible() === false, "再次 toggle 应隐藏");
    assert(wm.isAnyTrackerVisible() === false, "记牌窗应已隐藏");
    assert(cfg.showPlayerTracker === true && cfg.showOpponentTracker === true, "隐藏不得改开关");
    assert(setCalls.length === afterShow, "隐藏不得写配置");

    // 开关已开启时：toggle 正常显示且不改配置
    wm.toggleTrackersVisible();
    assert(wm.isAnyTrackerVisible() === true, "开关开启时 toggle 应显示");
    assert(setCalls.length === afterShow, "开关已开启时 toggle 不应再改配置");
  } finally {
    if (wm) wm._visibilityGuard.stop();
    delete require.cache[WM_PATH];
    if (prevWm) require.cache[WM_PATH] = prevWm;
    if (prevElectron) require.cache[ELECTRON_PATH] = prevElectron;
    else delete require.cache[ELECTRON_PATH];
  }
}

module.exports = async function section168() {
  console.log("\n=== 168. 记牌器显隐双关兜底自动开启 ===");
  await runToggleAutoEnablesTrackers();
  console.log("  [PASS] 双关时 toggle 自动置 true 并显示，非对局不改配置");
};
