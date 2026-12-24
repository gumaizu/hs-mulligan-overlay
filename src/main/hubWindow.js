"use strict";

/** 无边框主窗口与全进程唯一托盘：frame:false + F11 全屏；托盘只用 lightcompass.ico，合并旧悬浮窗控制项；关闭仅隐藏到托盘；smoke 不建窗口/托盘。 */

const path = require("path");
const { app, BrowserWindow, Tray, Menu, nativeImage } = require("electron");
const { legacyTrayItems } = require("./tray");

const TITLE = "圣光罗盘";
const WIDTH = 1160;
const HEIGHT = 740;
const MIN_WIDTH = 920;
const MIN_HEIGHT = 600;
const BG = "#111316";

function statusTextOf(state) {
  const st = (state && state._hubStatus) || {};
  const l = st.logs || {};
  const logs = st.logWatching === true || l.watching || l.listening ? "已连接" : "未连接";
  const a = st.api || {};
  const basic = st.edition === "basic" || a.edition === "basic";
  // 基础版 / 未配 Key 都安静显示「纯本地」，不出现「未配置」这类告警字样。
  const api = basic ? "纯本地" : st.apiReady === true || a.configured ? "已就绪" : "纯本地";
  return { logs, api, basic };
}

function buildHubTrayTemplate(state = null, deps = {}) {
  const { logs, api, basic } = statusTextOf(state);
  const statusLabel = basic
    ? `日志监听：${logs} · 基础版 · 纯本地免费`
    : `日志监听：${logs} · 云端模型：${api}`;
  const items = [
    { label: statusLabel, enabled: false },
    { label: `打开${TITLE}`, click: deps.onOpen },
    { type: "separator" },
  ];
  const legacy = state && typeof state._legacyTrayItems === "function" ? state._legacyTrayItems() : legacyTrayItems(state, deps);
  for (const item of Array.isArray(legacy) ? legacy : []) {
    if (item && item.label !== "退出悬浮窗") items.push(item); // 退出统一由末项「彻底退出」承载
  }
  items.push(
    { type: "separator" },
    {
      label: "彻底退出",
      click: () => {
        if (typeof deps.onQuit === "function") deps.onQuit();
        else if (app && typeof app.quit === "function") app.quit();
      },
    },
  );
  return items;
}

class HubWindow {
  constructor({
    state = null,
    iconIcoPath = path.join(__dirname, "../../assets/lightcompass.ico"),
    iconPngPath = path.join(__dirname, "../../assets/lightcompass.png"),
    preloadPath = path.join(__dirname, "../hub/hubPreload.js"),
    htmlPath = path.join(__dirname, "../hub/hub.html"),
    smokeTest = false,
    onToggleOverlay = null,
    onQuit = null,
    flushTrackerPush = null,
    loadOnlineData = null,
  } = {}) {
    this.state = state;
    this.smokeTest = Boolean(smokeTest);
    this.iconIcoPath = iconIcoPath;
    this.iconPngPath = iconPngPath;
    this.preloadPath = preloadPath;
    this.htmlPath = htmlPath;
    this.win = null;
    this.tray = null;
    this.quitting = false;
    this._pendingFocus = "";
    this._onToggleOverlay = onToggleOverlay;
    this._onQuit = onQuit;
    this._flushTrackerPush = flushTrackerPush;
    this._loadOnlineData = loadOnlineData;
    this._buildTrayMenu = null;
    this._onBeforeQuit = () => {
      this.quitting = true;
    };
    if (app && typeof app.on === "function") app.on("before-quit", this._onBeforeQuit);
  }

  createWindow() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      frame: false,
      resizable: true,
      maximizable: true,
      fullscreenable: true,
      title: TITLE,
      backgroundColor: BG,
      icon: this.iconIcoPath,
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (typeof win.setMenuBarVisibility === "function") win.setMenuBarVisibility(false);
    win.on("close", (e) => {
      if (!this.quitting && !this.smokeTest) {
        e.preventDefault();
        win.hide();
      }
    });
    win.on("closed", () => {
      this.win = null;
    });
    for (const evt of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
      win.on(evt, () => this.pushWindowState());
    }
    // 启动默认静默缩在托盘：ready-to-show 不再自动 show，由托盘「打开圣光罗盘」按需打开。
    if (win.webContents && typeof win.webContents.on === "function") {
      win.webContents.on("did-finish-load", () => {
        this.send("hub:refresh", {});
        this.pushWindowState();
        this._flushPendingFocus();
      });
    }
    win.loadFile(this.htmlPath);
    this.win = win;
    return win;
  }

  getHubWindowState() {
    const w = this.win;
    const live = w && typeof w.isDestroyed === "function" && !w.isDestroyed();
    return {
      maximized: Boolean(live && typeof w.isMaximized === "function" && w.isMaximized()),
      fullScreen: Boolean(live && typeof w.isFullScreen === "function" && w.isFullScreen()),
    };
  }

  pushWindowState() {
    const st = this.getHubWindowState();
    this.send("hub:window-state", st);
    return st;
  }

  minimizeHub() {
    const w = this.win;
    if (!w || (typeof w.isDestroyed === "function" && w.isDestroyed())) return false;
    try {
      w.minimize();
      return true;
    } catch {
      return false;
    }
  }

  toggleMaximizeHub() {
    const w = this.win;
    if (!w || (typeof w.isDestroyed === "function" && w.isDestroyed())) return this.getHubWindowState();
    try {
      if (typeof w.isFullScreen === "function" && w.isFullScreen()) w.setFullScreen(false);
      if (typeof w.isMaximized === "function" && w.isMaximized()) w.unmaximize();
      else w.maximize();
    } catch {
      // 控制失败不影响窗口本体
    }
    return this.pushWindowState();
  }

  toggleFullscreenHub() {
    const w = this.win;
    if (!w || w.isDestroyed()) return this.getHubWindowState();
    try {
      w.setFullScreen(!(typeof w.isFullScreen === "function" && w.isFullScreen()));
    } catch {
      // 控制失败不影响窗口
    }
    return this.pushWindowState();
  }

  closeHubToTray() {
    const w = this.win;
    if (!w || (typeof w.isDestroyed === "function" && w.isDestroyed())) return false;
    try {
      w.hide();
      return true;
    } catch {
      return false;
    }
  }

  trayTooltip() {
    const { logs, api, basic } = statusTextOf(this.state);
    return basic
      ? `${TITLE} · 基础版 · 纯本地免费 · 日志监听${logs}`
      : `${TITLE} · 日志监听${logs} · 云端模型${api}`;
  }

  createTray() {
    if (this.tray || this.smokeTest) return this.tray;
    const img = nativeImage.createFromPath(this.iconIcoPath);
    if (!img || img.isEmpty()) throw new Error(`Hub tray icon is empty: ${this.iconIcoPath}`);
    const tray = new Tray(img);
    tray.setToolTip(TITLE);
    this._buildTrayMenu = () =>
      Menu.buildFromTemplate(
        buildHubTrayTemplate(this.state, {
          app,
          onOpen: () => this.show(),
          onQuit: this._onQuit,
          flushTrackerPush: this._flushTrackerPush,
          loadOnlineData: this._loadOnlineData,
        }),
      );
    tray.setContextMenu(this._buildTrayMenu());
    tray.on("click", () => this.show());
    this.tray = tray;
    return tray;
  }

  refreshTrayMenu() {
    if (!this.tray || typeof this._buildTrayMenu !== "function") return;
    try {
      this.tray.setContextMenu(this._buildTrayMenu());
      if (typeof this.tray.setToolTip === "function") this.tray.setToolTip(this.trayTooltip());
    } catch {
      // 托盘失效不影响主窗口
    }
  }

  show() {
    const win = this.createWindow();
    if (!win || win.isDestroyed()) return;
    if (typeof win.isMinimized === "function" && win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  toggle() {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.hide();
    else this.show();
  }

  isVisible() {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  send(channel, payload) {
    if (!this.win || this.win.isDestroyed()) return false;
    const wc = this.win.webContents;
    if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return false;
    try {
      wc.send(channel, payload);
      return true;
    } catch {
      return false;
    }
  }

  notifyHistory(entry) {
    const id = entry && entry.id ? String(entry.id) : "";
    return this.send("hub:history:updated", { id, entry: entry || null });
  }

  focusMatch(matchId) {
    this._pendingFocus = String(matchId == null ? "" : matchId);
    this.show();
    if (!this.win || this.win.isDestroyed()) return;
    const wc = this.win.webContents;
    if (wc && typeof wc.isLoading === "function" && wc.isLoading()) return;
    this._flushPendingFocus();
  }

  _flushPendingFocus() {
    if (!this._pendingFocus) return;
    const id = this._pendingFocus;
    this._pendingFocus = "";
    this.send("hub:focus-match", { id });
  }

  prepareQuit() {
    this.quitting = true;
  }

  destroy() {
    this.quitting = true;
    try {
      if (this.tray) {
        this.tray.destroy();
        this.tray = null;
      }
    } catch {
      // ignore
    }
    try {
      if (this.win && !this.win.isDestroyed()) this.win.destroy();
    } catch {
      // ignore
    }
    this.win = null;
    if (app && typeof app.removeListener === "function") {
      try {
        app.removeListener("before-quit", this._onBeforeQuit);
      } catch {
        // ignore
      }
    }
  }
}

module.exports = {
  HubWindow,
  statusTextOf,
  buildHubTrayTemplate,
  HUB_TITLE: TITLE,
  HUB_WIDTH: WIDTH,
  HUB_HEIGHT: HEIGHT,
  HUB_MIN_WIDTH: MIN_WIDTH,
  HUB_MIN_HEIGHT: MIN_HEIGHT,
  HUB_BG: BG,
};
