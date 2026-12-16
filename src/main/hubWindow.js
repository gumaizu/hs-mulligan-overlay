"use strict";

/**
 * 圣光罗盘主窗口与系统托盘（Electron 主进程模块）。
 *
 * 视觉与窗口契约：
 *   · 标题「圣光罗盘」、默认 1160×740（最小 920×600）、底色 #111316 防启动白屏；
 *   · 加载 assets/lightcompass.ico，隐藏默认菜单栏；
 *   · 点击右上角 × 仅隐藏到托盘，不销毁窗口，不中断记牌与 Power.log 监听；
 *   · 托盘悬停「圣光罗盘」、单击切显主窗口，右键菜单：打开主窗口 / 显示/隐藏悬浮窗 / 退出。
 */

const path = require("path");
const { app, BrowserWindow, Tray, Menu, nativeImage } = require("electron");

const TITLE = "圣光罗盘";
const WIDTH = 1160;
const HEIGHT = 740;
const MIN_WIDTH = 920;
const MIN_HEIGHT = 600;
const BG = "#111316";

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
    win.once("ready-to-show", () => {
      if (!this.smokeTest) win.show();
    });
    if (win.webContents && typeof win.webContents.on === "function") {
      win.webContents.on("did-finish-load", () => {
        this.send("hub:refresh", {});
        this._flushPendingFocus();
      });
    }
    win.loadFile(this.htmlPath);
    this.win = win;
    return win;
  }

  createTray() {
    if (this.tray || this.smokeTest) return this.tray;
    const img = nativeImage.createFromPath(this.iconIcoPath);
    if (!img || img.isEmpty()) throw new Error(`Hub tray icon is empty: ${this.iconIcoPath}`);
    const tray = new Tray(img);
    tray.setToolTip(TITLE);
    this._buildTrayMenu = () =>
      Menu.buildFromTemplate([
        { label: "打开主窗口", click: () => this.show() },
        {
          label: "显示/隐藏悬浮窗",
          click: () => {
            if (typeof this._onToggleOverlay === "function") this._onToggleOverlay();
          },
        },
        { type: "separator" },
        {
          label: "退出",
          click: () => {
            if (typeof this._onQuit === "function") this._onQuit();
            else if (app && typeof app.quit === "function") app.quit();
          },
        },
      ]);
    tray.setContextMenu(this._buildTrayMenu());
    tray.on("click", () => this.toggle());
    this.tray = tray;
    return tray;
  }

  refreshTrayMenu() {
    if (this.tray && typeof this._buildTrayMenu === "function") {
      this.tray.setContextMenu(this._buildTrayMenu());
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

module.exports = { HubWindow, HUB_TITLE: TITLE, HUB_WIDTH: WIDTH, HUB_HEIGHT: HEIGHT, HUB_MIN_WIDTH: MIN_WIDTH, HUB_MIN_HEIGHT: MIN_HEIGHT, HUB_BG: BG };
