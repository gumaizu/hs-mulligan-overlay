"use strict";

const path = require("path");
const { BrowserWindow, screen } = require("electron");

// D43：主窗 / 双记牌窗 / 贴牌条共用同一套图标，任务栏与 ALT+TAB 不再显示 Electron 默认图标。
const ICON_PATH = path.join(__dirname, "../../assets/icon.png");

const MINI_SIZE = { width: 520, height: 40 };
const EXPANDED_SIZE = { width: 640, height: 360 };
const MIN_EXPANDED_HEIGHT = 250;
const MAX_EXPANDED_HEIGHT = 580;

const TRACKER_WIDTH = 256;
const MIN_TRACKER_HEIGHT = 180;
const DEFAULT_TRACKER_HEIGHT = 420;

function findDisplayForPoint(x, y, width) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  if (!Number.isFinite(x) || !Number.isFinite(y)) return primary;

  for (const d of displays) {
    const wa = d.workArea;
    if (
      x >= wa.x - width + 40 &&
      x <= wa.x + wa.width - 40 &&
      y >= wa.y - 20 &&
      y <= wa.y + wa.height - 40
    ) {
      return d;
    }
  }
  return primary;
}

function getMaxTrackerHeight(x, y) {
  const display = findDisplayForPoint(x, y, TRACKER_WIDTH);
  const wa = display.workArea;
  return Math.max(240, Math.floor(wa.height * 0.75));
}

function clampTrackerBounds(side, x, y, width, height) {
  const primary = screen.getPrimaryDisplay();
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    const wa = primary.workArea;
    const defaultX =
      side === "player"
        ? Math.round(wa.x + wa.width - width - 14)
        : Math.round(wa.x + 14);
    const defaultY = Math.round(wa.y + 96);
    const maxH = Math.max(240, Math.floor(wa.height * 0.75));
    const h = Math.max(MIN_TRACKER_HEIGHT, Math.min(height, maxH));
    return { x: defaultX, y: defaultY, height: h };
  }

  const display = findDisplayForPoint(x, y, width);
  const wa = display.workArea;
  const maxH = Math.max(240, Math.floor(wa.height * 0.75));
  const clampedH = Math.max(MIN_TRACKER_HEIGHT, Math.min(Math.round(height), maxH));
  const clampedX = Math.max(wa.x, Math.min(Math.round(x), wa.x + wa.width - width));
  const clampedY = Math.max(wa.y, Math.min(Math.round(y), wa.y + wa.height - clampedH));
  return { x: clampedX, y: clampedY, height: clampedH };
}

function clampBounds(x, y, width, height) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();

  // If no saved position, place near top-center-right of primary workArea
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    const wa = primary.workArea;
    return {
      x: Math.round(wa.x + Math.max(24, (wa.width - width) / 2)),
      y: Math.round(wa.y + 36),
    };
  }

  // Find display containing or nearest to saved point
  let targetDisplay = null;
  for (const d of displays) {
    const wa = d.workArea;
    if (
      x >= wa.x - width + 40 &&
      x <= wa.x + wa.width - 40 &&
      y >= wa.y - 20 &&
      y <= wa.y + wa.height - 40
    ) {
      targetDisplay = d;
      break;
    }
  }

  const wa = (targetDisplay || primary).workArea;
  const clampedX = Math.max(wa.x, Math.min(Math.round(x), wa.x + wa.width - width));
  const clampedY = Math.max(wa.y, Math.min(Math.round(y), wa.y + wa.height - height));
  return { x: clampedX, y: clampedY };
}

class WindowManager {
  constructor({ configStore, preloadPath, htmlPath, smokeTest = false }) {
    this.configStore = configStore;
    this.preloadPath = preloadPath;
    this.htmlPath = htmlPath;
    this.smokeTest = Boolean(smokeTest);

    this.win = null;
    this.mode = "mini"; // "mini" | "expanded"
    this.expandedHeight = EXPANDED_SIZE.height;
    this._moveSaveTimer = null;
    this._onModeChange = null;

    this.trackerWins = { player: null, opponent: null };
    this.trackerHeights = {
      player: DEFAULT_TRACKER_HEIGHT,
      opponent: DEFAULT_TRACKER_HEIGHT,
    };
    this._trackerMoveTimers = { player: null, opponent: null };

    // 贴牌条（D24 特批的第四个窗口）：只显示、不吃鼠标、不抢焦点。
    this.slotStripWin = null;
    this._slotStripPending = null;
  }

  setModeChangeListener(fn) {
    this._onModeChange = fn;
  }

  create() {
    const cfg = this.configStore.getAll();
    const pos = clampBounds(cfg.x, cfg.y, MINI_SIZE.width, MINI_SIZE.height);

    this.win = new BrowserWindow({
      x: pos.x,
      y: pos.y,
      width: MINI_SIZE.width,
      height: MINI_SIZE.height,
      icon: ICON_PATH,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: !this.smokeTest,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    this.win.setAlwaysOnTop(true, "screen-saver");
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    this.win.on("moved", () => {
      if (!this.win || this.win.isDestroyed()) return;
      if (this._moveSaveTimer) clearTimeout(this._moveSaveTimer);
      this._moveSaveTimer = setTimeout(() => {
        if (!this.win || this.win.isDestroyed()) return;
        const b = this.win.getBounds();
        this.configStore.set({ x: b.x, y: b.y });
      }, 300);
    });

    this.win.on("closed", () => {
      this.win = null;
    });

    this.win.loadFile(this.htmlPath);
    if (!this.smokeTest) {
      this.win.once("ready-to-show", () => this.ensureVisibleInactive());
      this.win.webContents.once("did-finish-load", () => this.ensureVisibleInactive());
    }

    return this.win;
  }

  ensureVisibleInactive() {
    if (!this.win || this.win.isDestroyed() || this.smokeTest) return;
    this.win.showInactive();
    this.win.setAlwaysOnTop(true, "screen-saver");
    this.win.moveTop();
  }

  getMode() {
    return this.mode;
  }

  setMode(mode, { inactive = true } = {}) {
    if (!this.win || this.win.isDestroyed()) return;
    const nextMode = mode === "expanded" ? "expanded" : "mini";
    this.mode = nextMode;

    const targetW = nextMode === "expanded" ? EXPANDED_SIZE.width : MINI_SIZE.width;
    const targetH = nextMode === "expanded" ? this.expandedHeight : MINI_SIZE.height;
    const curBounds = this.win.getBounds();
    const clamped = clampBounds(curBounds.x, curBounds.y, targetW, targetH);

    this.win.setBounds(
      {
        x: clamped.x,
        y: clamped.y,
        width: targetW,
        height: targetH,
      },
      false
    );

    this.win.setAlwaysOnTop(true, "screen-saver");

    if (!this.smokeTest) {
      if (inactive) {
        this.win.showInactive();
      } else {
        this.win.show();
        this.win.focus();
      }
    }

    if (typeof this._onModeChange === "function") {
      this._onModeChange(nextMode);
    }
  }

  setExpandedHeight(height) {
    if (!this.win || this.win.isDestroyed()) return;
    const clampedH = Math.max(
      MIN_EXPANDED_HEIGHT,
      Math.min(MAX_EXPANDED_HEIGHT, Math.round(Number(height) || EXPANDED_SIZE.height))
    );
    if (Math.abs(clampedH - this.expandedHeight) < 4) return;
    this.expandedHeight = clampedH;
    if (this.mode === "expanded") {
      const b = this.win.getBounds();
      const clamped = clampBounds(b.x, b.y, EXPANDED_SIZE.width, clampedH);
      this.win.setBounds(
        { x: clamped.x, y: clamped.y, width: EXPANDED_SIZE.width, height: clampedH },
        false
      );
    }
  }

  hide() {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.hide();
  }

  toggleVisibilityOrMode() {
    if (!this.win || this.win.isDestroyed()) return;
    if (!this.win.isVisible()) {
      this.setMode("expanded", { inactive: false });
      return;
    }
    if (this.mode === "expanded") {
      this.setMode("mini", { inactive: true });
    } else {
      this.setMode("expanded", { inactive: false });
    }
  }

  send(channel, payload) {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.win.webContents && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send(channel, payload);
    }
  }

  createTrackers(trackerHtmlPath) {
    const cfg = this.configStore.getAll();
    const locked = Boolean(cfg.trackerLocked);

    for (const side of ["player", "opponent"]) {
      if (this.trackerWins[side] && !this.trackerWins[side].isDestroyed()) continue;
      const saved =
        side === "player" ? cfg.playerTrackerBounds : cfg.opponentTrackerBounds;
      const pos = clampTrackerBounds(
        side,
        saved ? saved.x : null,
        saved ? saved.y : null,
        TRACKER_WIDTH,
        this.trackerHeights[side]
      );

      const win = new BrowserWindow({
        x: pos.x,
        y: pos.y,
        width: TRACKER_WIDTH,
        height: pos.height,
        icon: ICON_PATH,
        frame: false,
        transparent: true,
        hasShadow: false,
        resizable: false,
        maximizable: false,
        minimizable: false,
        fullscreenable: false,
        skipTaskbar: true,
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
      win.setIgnoreMouseEvents(locked, { forward: true });

      win.on("moved", () => {
        if (!win || win.isDestroyed()) return;
        if (this._trackerMoveTimers[side]) clearTimeout(this._trackerMoveTimers[side]);
        this._trackerMoveTimers[side] = setTimeout(() => {
          if (!win || win.isDestroyed()) return;
          const b = win.getBounds();
          const key =
            side === "player" ? "playerTrackerBounds" : "opponentTrackerBounds";
          this.configStore.set({ [key]: { x: b.x, y: b.y } });
        }, 300);
      });

      win.on("closed", () => {
        this.trackerWins[side] = null;
      });

      win.loadFile(trackerHtmlPath, { query: { side } });
      this.trackerWins[side] = win;
    }
    return this.trackerWins;
  }

  showTrackers({ inactive = true } = {}) {
    if (this.smokeTest) return;
    const cfg = this.configStore.getAll();
    const showFlags = {
      player: Boolean(cfg.showPlayerTracker),
      opponent: Boolean(cfg.showOpponentTracker),
    };
    for (const side of ["player", "opponent"]) {
      const win = this.trackerWins[side];
      if (!win || win.isDestroyed()) continue;
      if (!showFlags[side]) {
        win.hide();
        continue;
      }
      win.setAlwaysOnTop(true, "screen-saver");
      win.setIgnoreMouseEvents(Boolean(cfg.trackerLocked), { forward: true });
      if (inactive) {
        win.showInactive();
      } else {
        win.show();
      }
    }
  }

  hideTrackers() {
    for (const side of ["player", "opponent"]) {
      const win = this.trackerWins[side];
      if (win && !win.isDestroyed()) {
        win.hide();
      }
    }
  }

  isAnyTrackerVisible() {
    return ["player", "opponent"].some((side) => {
      const w = this.trackerWins[side];
      return w && !w.isDestroyed() && w.isVisible();
    });
  }

  toggleTrackersVisible() {
    if (this.isAnyTrackerVisible()) {
      this.hideTrackers();
      return false;
    }
    this.showTrackers({ inactive: true });
    return true;
  }

  setTrackerSideVisible(side, visible) {
    const win = this.trackerWins[side];
    if (!win || win.isDestroyed() || this.smokeTest) return;
    if (visible) {
      const cfg = this.configStore.getAll();
      win.setAlwaysOnTop(true, "screen-saver");
      win.setIgnoreMouseEvents(Boolean(cfg.trackerLocked), { forward: true });
      win.showInactive();
    } else {
      win.hide();
    }
  }

  setTrackerLocked(locked) {
    const flag = Boolean(locked);
    for (const side of ["player", "opponent"]) {
      const win = this.trackerWins[side];
      if (win && !win.isDestroyed()) {
        win.setIgnoreMouseEvents(flag, { forward: true });
      }
    }
  }

  setTrackerContentHeight(side, height) {
    const win = this.trackerWins[side];
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const maxH = getMaxTrackerHeight(b.x, b.y);
    const clampedH = Math.max(
      MIN_TRACKER_HEIGHT,
      Math.min(maxH, Math.round(Number(height) || DEFAULT_TRACKER_HEIGHT))
    );
    if (Math.abs(clampedH - this.trackerHeights[side]) < 4) return;
    this.trackerHeights[side] = clampedH;
    const clamped = clampTrackerBounds(side, b.x, b.y, TRACKER_WIDTH, clampedH);
    win.setBounds(
      { x: clamped.x, y: clamped.y, width: TRACKER_WIDTH, height: clamped.height },
      false
    );
  }

  sendTracker(channel, payload) {
    for (const side of ["player", "opponent"]) {
      const win = this.trackerWins[side];
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  }

  sendTrackerSide(side, channel, payload) {
    const win = this.trackerWins[side];
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }

  /**
   * 贴牌条窗口（D24）。
   *
   * 三条硬约束：
   * 1. `focusable: false` —— 绝对不能抢走炉石的键盘焦点（抢了就等于让人点不了牌）；
   * 2. `setIgnoreMouseEvents(true, {forward:true})` 常开 —— 鼠标全程穿透，任何时候都不挡点选；
   * 3. 高度用几何算出的上限，内容靠 CSS 底对齐 —— 不来回 IPC 量高度，避免窗口抖动。
   */
  createSlotStrip(slotStripHtmlPath) {
    if (this.slotStripWin && !this.slotStripWin.isDestroyed()) return this.slotStripWin;

    const win = new BrowserWindow({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      icon: ICON_PATH,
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
      this.slotStripWin = null;
    });

    // 首次 show 可能早于页面加载完成，补一次，避免第一条永远是空白。
    win.webContents.on("did-finish-load", () => {
      if (this._slotStripPending) {
        this.sendSlotStrip("slotstrip:data", this._slotStripPending);
      }
    });

    win.loadFile(slotStripHtmlPath);
    this.slotStripWin = win;
    return win;
  }

  /** 贴上去：frame 由 choiceSlots.computeStripFrame 算好（屏幕 DIP 坐标）。 */
  showSlotStrip(frame, payload) {
    const win = this.slotStripWin;
    if (!frame) return;
    this._slotStripPending = payload || null;
    if (!win || win.isDestroyed()) return;

    const height = Math.max(1, Math.round(frame.maxHeight));
    win.setBounds(
      {
        x: Math.round(frame.x),
        y: Math.round(frame.bottom - height),
        width: Math.max(1, Math.round(frame.width)),
        height,
      },
      false
    );
    // 每次显示都重申一遍穿透：窗口重建 / 系统策略变更后这行不能省。
    win.setIgnoreMouseEvents(true, { forward: true });
    this.sendSlotStrip("slotstrip:data", payload);
    win.setAlwaysOnTop(true, "screen-saver");
    if (!win.isVisible()) win.showInactive();
  }

  hideSlotStrip() {
    const win = this.slotStripWin;
    this._slotStripPending = null;
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
  }

  sendSlotStrip(channel, payload) {
    const win = this.slotStripWin;
    if (!win || win.isDestroyed()) return;
    if (win.webContents && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

module.exports = {
  WindowManager,
};
