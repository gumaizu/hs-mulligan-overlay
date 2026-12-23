"use strict";

const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");
const { assert, mkEmitter } = require("../helpers");
const { setupParserEvents } = require("../../../src/main/parserEvents");

/**
 * 167. 启动静默托盘 + 开局自动收起主控台：
 * - 启动时 ready-to-show 不再自动 show，只有托盘「打开圣光罗盘」才打开；
 * - game:create 时若主控台可见则自动 hide()，已隐藏/无主控台时保持无操作。
 */

const HUB_PATH = require.resolve("../../../src/main/hubWindow");
const ELECTRON_PATH = require.resolve("electron");

function withFakeElectron(fn) {
  const prevHub = require.cache[HUB_PATH];
  const prevElectron = require.cache[ELECTRON_PATH];
  const created = [];
  const trayMenus = [];
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.shown = 0;
      this.focused = 0;
      this.hidden = 0;
      this.visible = false;
      this.destroyed = false;
      this.webContents = { send() {}, on() {}, isDestroyed: () => false };
      created.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    isVisible() {
      return this.visible;
    }
    show() {
      this.shown += 1;
      this.visible = true;
    }
    focus() {
      this.focused += 1;
    }
    hide() {
      this.hidden += 1;
      this.visible = false;
    }
    isMinimized() {
      return false;
    }
    loadFile() {}
    setMenuBarVisibility() {}
    destroy() {
      this.destroyed = true;
      this.visible = false;
    }
  }
  class FakeTray {
    setToolTip() {}
    setContextMenu(menu) {
      trayMenus.push(menu);
    }
    on() {}
    destroy() {}
  }
  const fakeApp = new EventEmitter();
  fakeApp.quit = () => {};
  require.cache[ELECTRON_PATH] = {
    id: ELECTRON_PATH,
    filename: ELECTRON_PATH,
    loaded: true,
    exports: {
      app: fakeApp,
      BrowserWindow: FakeBrowserWindow,
      Tray: FakeTray,
      Menu: { buildFromTemplate: (tpl) => ({ tpl }) },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    },
  };
  delete require.cache[HUB_PATH];
  try {
    return fn({ created, trayMenus, HubWindow: require(HUB_PATH).HubWindow });
  } finally {
    delete require.cache[HUB_PATH];
    if (prevHub) require.cache[HUB_PATH] = prevHub;
    if (prevElectron) require.cache[ELECTRON_PATH] = prevElectron;
    else delete require.cache[ELECTRON_PATH];
  }
}

function testSilentStartAndTrayOpen() {
  const src = fs.readFileSync(HUB_PATH, "utf8");
  assert(!/ready-to-show[\s\S]{0,160}win\.show\(\)/.test(src), "ready-to-show 不得再自动 win.show()");

  withFakeElectron(({ created, trayMenus, HubWindow }) => {
    const hub = new HubWindow({ smokeTest: false });
    try {
      hub.createWindow();
      const win = created[0];
      assert(win && win.opts.show === false, "主控台窗口应 show:false 创建");
      win.emit("ready-to-show");
      assert(win.shown === 0 && win.visible === false, "启动 ready-to-show 后不得自动弹窗");
      assert(hub.isVisible() === false, "启动后主控台应保持隐藏");

      hub.createTray();
      const tpl = trayMenus[0] && trayMenus[0].tpl;
      assert(Array.isArray(tpl), "托盘菜单应已构建");
      const openItem = tpl.find((i) => i && i.label === "打开圣光罗盘");
      assert(openItem && typeof openItem.click === "function", "托盘仍保留「打开圣光罗盘」");
      openItem.click();
      assert(win.shown === 1 && win.focused === 1 && win.visible === true, "点托盘菜单应能打开主控台");
    } finally {
      hub.destroy();
    }
  });
}

function mkState(hub) {
  const cfg = { trackerEnabled: false };
  const parser = mkEmitter();
  parser.getBoardState = () => ({});
  parser.getTrackerInput = () => ({});
  return {
    parser,
    decksParser: mkEmitter(),
    configStore: { get: (k) => cfg[k] },
    windowManager: { setMatchActive() {}, showTrackers() {}, hideTrackers() {} },
    coachController: { reset() {} },
    gameSeq: 0,
    hub,
  };
}

function mkCtx(state) {
  return {
    state,
    applyDecksLogMatch: () => {},
    flushTrackerPush() {},
    scheduleTrackerPush() {},
    recomputeMulliganAdvice() {},
    syncSlotStrip() {},
    pushPanelState() {},
    maybeApplyPowerFallback: () => {},
    buildTrackerState: () => ({}),
    buildTacticalState: () => ({ active: true }),
  };
}

function testGameCreateAutoHidesHub() {
  // 1) 主控台可见：game:create 自动 hide
  {
    const win = { visible: true, hides: 0, isVisible() { return this.visible; }, hide() { this.hides += 1; this.visible = false; } };
    const hubWindow = { win, hides: 0, hide() { this.hides += 1; win.hide(); } };
    const state = mkState({ window: hubWindow });
    setupParserEvents(mkCtx(state));
    state.parser.emit("game:create");
    assert(hubWindow.hides === 1 && win.hides === 1 && win.visible === false, "开局时可见主控台应自动收起");
  }
  // 2) 主控台本来就隐藏：无操作，不重复 hide
  {
    const win = { visible: false, hides: 0, isVisible() { return this.visible; }, hide() { this.hides += 1; } };
    const hubWindow = { win, hides: 0, hide() { this.hides += 1; win.hide(); } };
    const state = mkState({ window: hubWindow });
    setupParserEvents(mkCtx(state));
    state.parser.emit("game:create");
    assert(hubWindow.hides === 0 && win.hides === 0, "主控台已隐藏时不应重复 hide");
  }
  // 3) 无 hub / 无窗口：不抛错
  {
    const state = mkState(null);
    setupParserEvents(mkCtx(state));
    state.parser.emit("game:create");
    const noWin = mkState({ window: { win: null, hide() { throw new Error("不应调用"); } } });
    setupParserEvents(mkCtx(noWin));
    noWin.parser.emit("game:create");
    assert(noWin.gameSeq === 1, "无主控台窗口时 game:create 仍应正常执行");
  }
  // 4) 只有 win.hide 的老桩：兜底直接 hide
  {
    const win = { visible: true, hides: 0, isVisible() { return this.visible; }, hide() { this.hides += 1; this.visible = false; } };
    const state = mkState({ window: { win } });
    setupParserEvents(mkCtx(state));
    state.parser.emit("game:create");
    assert(win.hides === 1 && win.visible === false, "缺少 hubWindow.hide 时应回退调用 win.hide()");
  }
}

module.exports = async function testHubSilentStart() {
  console.log("\n=== 167. 启动静默托盘 + 开局自动收起主控台断言 ===");
  testSilentStartAndTrayOpen();
  testGameCreateAutoHidesHub();
  console.log("  [PASS] 启动不弹大窗 + 托盘可打开 + game:create 自动收起");
};
