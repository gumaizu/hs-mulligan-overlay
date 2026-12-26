"use strict";

const path = require("path");
const { BrowserWindow, screen } = require("electron");
const { createOverlayVisibilityGuard } = require("./overlayVisibilityGuard");

// D43：记牌窗 / 贴牌条共用同一套图标，任务栏与 ALT+TAB 不再显示 Electron 默认图标。
const ICON_PATH = path.join(__dirname, "../../assets/icon.png");

const TRACKER_WIDTH = 256;
const MIN_TRACKER_HEIGHT = 180;
const DEFAULT_TRACKER_HEIGHT = 420;

/**
 * 窗口管理（D48 拆出，D73 瘦身）。
 *
 * D73 下线主悬浮窗后这里只剩三类窗口：双侧记牌窗 + 贴牌条。
 * 我方记牌窗兼任控制面板（战绩 / 设置 / 卡组），所以多了一个 `openPlayerPanel()`：
 * 托盘「打开设置」直接把它叫出来并切到指定视图。
 */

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

class WindowManager {
  constructor({
    configStore,
    preloadPath,
    slotStripHtmlPath = null,
    smokeTest = false,
    isHearthstoneForeground = null,
    foregroundPollMs = 300,
  }) {
    this.configStore = configStore;
    this.preloadPath = preloadPath;
    this.slotStripHtmlPath = slotStripHtmlPath || null;
    this.smokeTest = Boolean(smokeTest);

    this.trackerWins = { player: null, opponent: null };
    this.trackerHeights = {
      player: DEFAULT_TRACKER_HEIGHT,
      opponent: DEFAULT_TRACKER_HEIGHT,
    };
    this._trackerMoveTimers = { player: null, opponent: null };

    // 贴牌条（D24 特批的第三个窗口）：只显示、不吃鼠标、不抢焦点。
    this.slotStripWin = null;
    this._slotStripPending = null;
    this._slotStripFrame = null;

    // 显隐双条件守卫：(对局中 或 竞技场选牌条激活) + 炉石在前台；openPlayerPanel 可临时放行面板。
    this._overlayInMatch = false;
    const isArenaStrip = (p) => Boolean(p && (p.kind === "arenaDraft" || p.kind === "arenaCut"));
    this._visibilityGuard = createOverlayVisibilityGuard({
      isHearthstoneForeground,
      isInMatch: () => this._overlayInMatch || isArenaStrip(this._slotStripPending),
      pollIntervalMs: foregroundPollMs,
      onVisibilityChange: (next) => this._applyOverlayVisibility(next),
    });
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
        if (side === "player" && this._visibilityGuard.isPanelOverride()) {
          this._visibilityGuard.setPanelOverride(false);
        }
      });
      if (side === "player") {
        win.on("blur", () => {
          if (this._visibilityGuard.isPanelOverride()) {
            this._visibilityGuard.setPanelOverride(false);
          }
        });
      }

      win.loadFile(trackerHtmlPath, { query: { side } });
      this.trackerWins[side] = win;
    }
    if (!this.smokeTest) this._visibilityGuard.start();
    return this.trackerWins;
  }

  _guardAllowsOverlay() {
    if (this.smokeTest) return true;
    const st = this._visibilityGuard.getState();
    return Boolean(st.overlayAllowed && !st.panelOverride);
  }

  _hideSlotStripWindow() {
    const win = this.slotStripWin;
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
  }

  _hideTrackerWindows() {
    for (const side of ["player", "opponent"]) {
      const win = this.trackerWins[side];
      if (win && !win.isDestroyed()) win.hide();
    }
  }

  _hideOverlayWindows() {
    this._hideTrackerWindows();
    this._hideSlotStripWindow();
  }

  _showOverlayWindows() {
    if (this.smokeTest) return;
    if (this._overlayInMatch) this.showTrackers({ inactive: true });
    if (this._slotStripFrame && this._slotStripPending) {
      this.showSlotStrip(this._slotStripFrame, this._slotStripPending);
    }
  }

  _applyOverlayVisibility(next) {
    if (this.smokeTest) return;
    if (next.panelOverride) {
      // 面板临时放行：只留我方面板，对侧记牌窗与贴牌条先收起。
      const opp = this.trackerWins.opponent;
      if (opp && !opp.isDestroyed() && opp.isVisible()) opp.hide();
      this._hideSlotStripWindow();
      return;
    }
    if (next.overlayAllowed) this._showOverlayWindows();
    else this._hideOverlayWindows();
  }

  /** 对局开始/结束由 parserEvents 通知；同一状态重复通知也会强制刷新一次前台判定。 */
  setMatchActive(active) {
    const next = Boolean(active);
    if (this._overlayInMatch === next) {
      if (!this.smokeTest) this._visibilityGuard.refresh();
      return;
    }
    this._overlayInMatch = next;
    if (this.smokeTest) return;
    this._visibilityGuard.refresh();
  }

  showTrackers({ inactive = true } = {}) {
    if (this.smokeTest) return;
    if (!this._guardAllowsOverlay()) return;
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
    if (!this.smokeTest && this._visibilityGuard.isPanelOverride()) {
      this._visibilityGuard.setPanelOverride(false);
    }
    this._hideTrackerWindows();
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
    // 两侧开关都为 false 时点「记牌器显隐」会 show 不出来：先恢复双开并落盘，再尝试显示。
    if (!this.smokeTest && this._guardAllowsOverlay()) {
      const cfg = this.configStore.getAll();
      if (!cfg.showPlayerTracker && !cfg.showOpponentTracker) {
        this.configStore.set({ showPlayerTracker: true, showOpponentTracker: true });
      }
    }
    this.showTrackers({ inactive: true });
    return this.isAnyTrackerVisible();
  }

  setTrackerSideVisible(side, visible) {
    const win = this.trackerWins[side];
    if (!win || win.isDestroyed() || this.smokeTest) return;
    if (visible) {
      const st = this._visibilityGuard.getState();
      const allowed = st.panelOverride ? side === "player" : st.overlayAllowed;
      if (!allowed) {
        win.hide();
        return;
      }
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

  /**
   * D73：把我方记牌窗叫出来并切到指定视图（托盘「打开设置」用）。
   *
   * 顺手做两件必要的事：关掉「隐藏我方牌库」的开关，否则窗口 show 了也看不见；
   * 解锁鼠标穿透，否则设置页点不动。两处都写进 config，托盘勾选态才不会脱节。
   */
  openPlayerPanel(view = "setup") {
    const win = this.trackerWins.player;
    if (!win || win.isDestroyed()) return false;
    const cfg = this.configStore.getAll();
    if (!cfg.showPlayerTracker) this.configStore.set({ showPlayerTracker: true });
    if (cfg.trackerLocked) {
      this.configStore.set({ trackerLocked: false });
      this.setTrackerLocked(false);
    }
    if (!this.smokeTest) this._visibilityGuard.setPanelOverride(true);
    win.setAlwaysOnTop(true, "screen-saver");
    win.show();
    win.focus();
    this.sendTrackerSide("player", "panel:view", { view });
    return true;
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
  createSlotStrip(slotStripHtmlPath = this.slotStripHtmlPath) {
    if (slotStripHtmlPath) this.slotStripHtmlPath = slotStripHtmlPath;
    const htmlPath = slotStripHtmlPath || this.slotStripHtmlPath;
    if (!htmlPath) return null;
    if (this.slotStripWin && !this.slotStripWin.isDestroyed()) return this.slotStripWin;

    const win = new BrowserWindow({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      title: "",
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

    win.setTitle("");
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

    win.loadFile(htmlPath);
    this.slotStripWin = win;
    return win;
  }

  /** 贴上去：frame 由 choiceSlots.computeStripFrame 算好（屏幕 DIP 坐标）。 */
  showSlotStrip(frame, payload) {
    if (!frame) return;
    const isArena = (p) => Boolean(p && (p.kind === "arenaDraft" || p.kind === "arenaCut"));
    const wasDraft = isArena(this._slotStripPending);
    this._slotStripFrame = frame;
    this._slotStripPending = payload || null;
    if (!this.smokeTest && isArena(payload) && !wasDraft) {
      this._visibilityGuard.refresh();
    }
    if (!this._guardAllowsOverlay()) return;
    if ((!this.slotStripWin || this.slotStripWin.isDestroyed()) && this.slotStripHtmlPath) {
      this.createSlotStrip(this.slotStripHtmlPath);
    }
    const win = this.slotStripWin;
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
    const wasDraft = Boolean(
      this._slotStripPending &&
        (this._slotStripPending.kind === "arenaDraft" || this._slotStripPending.kind === "arenaCut")
    );
    this._slotStripFrame = null;
    this._slotStripPending = null;
    this.sendSlotStrip("slotstrip:data", null);
    this._hideSlotStripWindow();
    if (!this.smokeTest && wasDraft) this._visibilityGuard.refresh();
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
