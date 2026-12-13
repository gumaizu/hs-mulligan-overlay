"use strict";

/**
 * 全屏 16:9 透明穿透视觉指引窗口管理器（零键鼠模拟、永远不抢焦点）。
 *
 * 严格约束：
 *   - `setIgnoreMouseEvents(true, { forward: true })` 常开；
 *   - `focusable: false` + `alwaysOnTop: true` (`"screen-saver"`)；
 *   - 仅透传 `VisualGuideEngine` 的单步结果，发往渲染层重绘前做浅序列化去重。
 */
const { VisualGuideEngine } = require("../core/guideEngine");

class GuideOverlayController {
  constructor({ configStore = null, preloadPath = "", htmlPath = "", guideHtmlPath = "", screen = null, BrowserWindow = null, smokeTest = false } = {}) {
    this.configStore = configStore;
    this.preloadPath = preloadPath;
    this.htmlPath = guideHtmlPath || htmlPath;
    this.screen = screen;
    this.BrowserWindow = BrowserWindow;
    this.smokeTest = Boolean(smokeTest);

    const cfg = configStore && typeof configStore.getAll === "function" ? configStore.getAll() : {};
    this.engine = new VisualGuideEngine({ calibration: cfg.layoutCalibration || null });
    this.engine.setEnabled(Boolean(cfg.visualGuideEnabled));
    this.win = null;
    this._pendingFrame = null;
    this._lastFrameJson = "";
  }

  _resolveElectron() {
    if (typeof this.BrowserWindow === "function" && this.screen) {
      return { BrowserWindow: this.BrowserWindow, screen: this.screen };
    }
    try {
      const electron = require("electron");
      return {
        BrowserWindow: this.BrowserWindow || electron.BrowserWindow,
        screen: this.screen || electron.screen,
      };
    } catch {
      return { BrowserWindow: null, screen: null };
    }
  }

  _ensureWindow() {
    if (this.smokeTest || !this.htmlPath) return null;
    if (this.win && !this.win.isDestroyed()) return this.win;
    const { BrowserWindow, screen } = this._resolveElectron();
    if (typeof BrowserWindow !== "function" || !screen) return null;

    const bounds = screen.getPrimaryDisplay().bounds;
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true });

    win.on("closed", () => {
      this.win = null;
    });
    win.webContents.on("did-finish-load", () => {
      if (this._pendingFrame) {
        this._send("guide:frame", this._pendingFrame);
      }
    });
    win.loadFile(this.htmlPath);
    this.win = win;
    return win;
  }

  _send(channel, payload) {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.win.webContents && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send(channel, payload);
    }
  }

  _sync(frame) {
    const f = frame || this.engine.getFrame();
    const json = JSON.stringify(f);
    if (json === this._lastFrameJson && f.active === (this._pendingFrame && this._pendingFrame.active)) {
      return f;
    }
    this._lastFrameJson = json;
    this._pendingFrame = f;
    if (this.smokeTest) return f;

    if (!f.enabled || !f.active) {
      if (this.win && !this.win.isDestroyed()) {
        this._send("guide:frame", f);
        if (this.win.isVisible()) this.win.hide();
      }
      return f;
    }
    const win = this._ensureWindow();
    if (!win || win.isDestroyed()) return f;
    const { screen } = this._resolveElectron();
    if (screen) {
      const b = screen.getPrimaryDisplay().bounds;
      win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height }, false);
    }
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, "screen-saver");
    this._send("guide:frame", f);
    if (!win.isVisible()) win.showInactive();
    return f;
  }

  setEnabled(flag) {
    return this._sync(this.engine.setEnabled(flag));
  }

  isEnabled() {
    return Boolean(this.engine.enabled);
  }

  setChoiceActive(flag) {
    return this._sync(this.engine.setChoiceActive(flag));
  }

  setCalibration(cal) {
    return this._sync(this.engine.setCalibration(cal));
  }

  onBoardUpdate(boardSnapshot) {
    return this._sync(this.engine.onBoardUpdate(boardSnapshot));
  }

  onCoachUpdate(coachState) {
    return this._sync(this.engine.onCoachUpdate(coachState));
  }

  getState() {
    return this.engine.getFrame();
  }

  dispose() {
    if (this.win && !this.win.isDestroyed()) {
      try {
        this.win.close();
      } catch {
        // ignore close failure on quit
      }
    }
    this.win = null;
  }
}

module.exports = { GuideOverlayController };
