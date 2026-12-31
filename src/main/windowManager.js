"use strict";

const path = require("path");
const { BrowserWindow, screen } = require("electron");
const { createOverlayVisibilityGuard } = require("./overlayVisibilityGuard");
const { OverlayRecovery } = require("./overlayRecovery");
const {
  TRACKER_WIDTH,
  MIN_TRACKER_HEIGHT,
  DEFAULT_TRACKER_HEIGHT,
  getMaxTrackerHeight,
  clampTrackerBounds,
  sanitizeSlotBounds,
  buildOverlayWindowOptions,
} = require("./windowBounds");

// D43：记牌窗 / 贴牌条共用同一套图标，任务栏与 ALT+TAB 不再显示 Electron 默认图标。
const ICON_PATH = path.join(__dirname, "../../assets/icon.png");
const DISPLAY_EVENTS = ["display-metrics-changed", "display-removed", "display-added"];

/**
 * 窗口管理（D48 拆出，D73 瘦身）：双侧记牌窗 + 贴牌条。
 */

class WindowManager {
  constructor({
    configStore,
    preloadPath,
    slotStripHtmlPath = null,
    smokeTest = false,
    isHearthstoneForeground = null,
    foregroundPollMs = 300,
    onDisplayChange = null,
  }) {
    this.configStore = configStore;
    this.preloadPath = preloadPath;
    this.slotStripHtmlPath = slotStripHtmlPath || null;
    this.smokeTest = Boolean(smokeTest);
    this._onDisplayChangeCb = typeof onDisplayChange === "function" ? onDisplayChange : null;

    this.trackerWins = { player: null, opponent: null };
    this._recovery = new OverlayRecovery();
    this._wanted = { player: false, opponent: false };
    this._positions = {};
    this.trackerHeights = {
      player: DEFAULT_TRACKER_HEIGHT,
      opponent: DEFAULT_TRACKER_HEIGHT,
    };
    this._trackerMoveTimers = { player: null, opponent: null };
    this._pendingPlayerView = null;
    this._displayBound = false;
    this._handleDisplayChange = () => {
      this.reclampWindows();
      if (this._onDisplayChangeCb) {
        try {
          this._onDisplayChangeCb();
        } catch {
          // 显示器热插拔回调异常不得拖垮主进程
        }
      }
    };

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

  _bindDisplayEvents() {
    if (this._displayBound || !screen || typeof screen.on !== "function") return;
    this._displayBound = true;
    for (const ev of DISPLAY_EVENTS) {
      screen.on(ev, this._handleDisplayChange);
    }
  }

  _unbindDisplayEvents() {
    if (!this._displayBound || !screen || typeof screen.removeListener !== "function") return;
    this._displayBound = false;
    for (const ev of DISPLAY_EVENTS) {
      try {
        screen.removeListener(ev, this._handleDisplayChange);
      } catch {
        // ignore
      }
    }
  }

  _safeSend(win, channel, payload) {
    if (!win || (typeof win.isDestroyed === "function" && win.isDestroyed())) return false;
    try {
      const wc = win.webContents;
      if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return false;
      wc.send(channel, payload);
      return true;
    } catch {
      return false;
    }
  }

  _safeSetBounds(win, rect) {
    if (!win || (typeof win.isDestroyed === "function" && win.isDestroyed()) || !rect) return false;
    const { x, y, width, height } = rect;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      return false;
    }
    try {
      win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }, false);
      return true;
    } catch {
      return false;
    }
  }

  /** 热改缩放或拔插副屏后把双侧记牌窗夹回有效工作区，防止漂在屏幕外死区。 */
  reclampWindows() {
    for (const side of ["player", "opponent"]) {
      const win = this.trackerWins[side];
      if (!win || win.isDestroyed()) continue;
      let b = null;
      try {
        b = win.getBounds();
      } catch {
        continue;
      }
      if (!b) continue;
      const clamped = clampTrackerBounds(screen, side, b.x, b.y, TRACKER_WIDTH, this.trackerHeights[side]);
      this.trackerHeights[side] = clamped.height;
      if (b.x !== clamped.x || b.y !== clamped.y || b.width !== TRACKER_WIDTH || b.height !== clamped.height) {
        this._safeSetBounds(win, { x: clamped.x, y: clamped.y, width: TRACKER_WIDTH, height: clamped.height });
      }
    }
  }

  dispose() {
    if (this._recovery.disposed) return;
    this._recovery.dispose();
    for (const side of ["player", "opponent"]) {
      if (this._trackerMoveTimers[side]) {
        clearTimeout(this._trackerMoveTimers[side]);
        this._trackerMoveTimers[side] = null;
      }
    }
    this._pendingPlayerView = null;
    this._unbindDisplayEvents();
    this._visibilityGuard.stop();
  }

  createTrackers(trackerHtmlPath, sides = ["player", "opponent"]) {
    if (this._recovery.disposed) return this.trackerWins;
    const cfg = this.configStore.getAll();
    const locked = Boolean(cfg.trackerLocked);

    for (const side of sides) {
      if (!this._recovery.canCreate(side)) continue;
      if (this.trackerWins[side] && !this.trackerWins[side].isDestroyed()) continue;
      const saved = this._positions[side] ||
        (side === "player" ? cfg.playerTrackerBounds : cfg.opponentTrackerBounds);
      const pos = clampTrackerBounds(
        screen,
        side,
        saved ? saved.x : null,
        saved ? saved.y : null,
        TRACKER_WIDTH,
        this.trackerHeights[side]
      );

      const win = new BrowserWindow(
        buildOverlayWindowOptions(ICON_PATH, this.preloadPath, {
          x: pos.x,
          y: pos.y,
          width: TRACKER_WIDTH,
          height: pos.height,
        })
      );

      win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.setIgnoreMouseEvents(locked, { forward: true });

      this.trackerWins[side] = win;
      const current = () => this.trackerWins[side];
      const live = () => !this._recovery.disposed && current() === win && !win.isDestroyed();
      win.on("moved", () => {
        if (!live()) return;
        this._positions[side] = win.getBounds();
        if (this._trackerMoveTimers[side]) clearTimeout(this._trackerMoveTimers[side]);
        this._trackerMoveTimers[side] = setTimeout(() => {
          if (!live()) return;
          const b = win.getBounds();
          const key =
            side === "player" ? "playerTrackerBounds" : "opponentTrackerBounds";
          this.configStore.set({ [key]: { x: b.x, y: b.y } });
        }, 300);
      });

      const closed = () => {
        if (this._trackerMoveTimers[side]) {
          clearTimeout(this._trackerMoveTimers[side]);
          this._trackerMoveTimers[side] = null;
        }
        this.trackerWins[side] = null;
        if (side === "player") this._pendingPlayerView = null;
        if (side === "player" && this._visibilityGuard.isPanelOverride()) {
          this._visibilityGuard.setPanelOverride(false);
        }
      };
      if (side === "player") {
        win.on("blur", () => {
          if (live() && this._visibilityGuard.isPanelOverride()) {
            this._visibilityGuard.setPanelOverride(false);
          }
        });
        if (win.webContents && typeof win.webContents.on === "function") {
          win.webContents.on("did-finish-load", () => {
            if (live() && this._pendingPlayerView) {
              const v = this._pendingPlayerView;
              this._pendingPlayerView = null;
              this.sendTrackerSide("player", "panel:view", { view: v });
            }
          });
        }
      }

      this._recovery.watch(side, win, {
        current, closed,
        // tracker.js 在每次加载时通过只读 IPC 获取当前记牌和面板数据。
        load: () => win.loadFile(trackerHtmlPath, { query: { side } }),
        recreate: () => {
          this.createTrackers(trackerHtmlPath, [side]);
          const enabled = this.configStore.getAll()[side === "player" ? "showPlayerTracker" : "showOpponentTracker"];
          if (enabled && this._wanted[side] && this._overlayInMatch && this._guardAllowsOverlay()) {
            this.setTrackerSideVisible(side, true);
          }
        },
      });
    }
    this._bindDisplayEvents();
    if (!this.smokeTest) this._visibilityGuard.start();
    return this.trackerWins;
  }

  _guardAllowsOverlay() {
    if (this._recovery.disposed) return false;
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
    if (this.smokeTest || this._recovery.disposed) return;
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
    if (this._recovery.disposed) return;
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
      this._wanted[side] = showFlags[side];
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
    this._wanted.player = this._wanted.opponent = false;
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
    if (this._recovery.disposed) return;
    this._wanted[side] = Boolean(visible);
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
    let b = null;
    try {
      b = win.getBounds();
    } catch {
      return;
    }
    if (!b) return;
    const maxH = getMaxTrackerHeight(screen, b.x, b.y);
    const numH = Number(height);
    const rawH = Number.isFinite(numH) && numH > 0 ? Math.round(numH) : DEFAULT_TRACKER_HEIGHT;
    const clampedH = Math.max(MIN_TRACKER_HEIGHT, Math.min(maxH, rawH));
    if (Math.abs(clampedH - this.trackerHeights[side]) < 4) return;
    this.trackerHeights[side] = clampedH;
    const clamped = clampTrackerBounds(screen, side, b.x, b.y, TRACKER_WIDTH, clampedH);
    this._safeSetBounds(win, {
      x: clamped.x,
      y: clamped.y,
      width: TRACKER_WIDTH,
      height: clamped.height,
    });
  }

  /**
   * D73：把我方记牌窗叫出来并切到指定视图（托盘「打开设置」用）。
   */
  openPlayerPanel(view = "setup") {
    if (this._recovery.disposed) return false;
    const win = this.trackerWins.player;
    if (!win || win.isDestroyed()) return false;
    const cfg = this.configStore.getAll();
    if (!cfg.showPlayerTracker) this.configStore.set({ showPlayerTracker: true });
    if (cfg.trackerLocked) {
      this.configStore.set({ trackerLocked: false });
      this.setTrackerLocked(false);
    }
    if (!this.smokeTest) this._visibilityGuard.setPanelOverride(true);
    try {
      win.setAlwaysOnTop(true, "screen-saver");
      win.show();
      win.focus();
    } catch {
      return false;
    }
    const wc = win.webContents;
    if (wc && typeof wc.isLoading === "function" && wc.isLoading()) {
      this._pendingPlayerView = view;
    } else {
      this._pendingPlayerView = null;
      this.sendTrackerSide("player", "panel:view", { view });
    }
    return true;
  }

  sendTracker(channel, payload) {
    for (const side of ["player", "opponent"]) {
      this._safeSend(this.trackerWins[side], channel, payload);
    }
  }

  sendTrackerSide(side, channel, payload) {
    this._safeSend(this.trackerWins[side], channel, payload);
  }

  /** 贴牌条窗口（D24）：focusable:false + 常驻鼠标穿透，绝不抢炉石焦点。 */
  createSlotStrip(slotStripHtmlPath = this.slotStripHtmlPath) {
    if (!this._recovery.canCreate("strip")) return null;
    if (slotStripHtmlPath) this.slotStripHtmlPath = slotStripHtmlPath;
    const htmlPath = slotStripHtmlPath || this.slotStripHtmlPath;
    if (!htmlPath) return null;
    if (this.slotStripWin && !this.slotStripWin.isDestroyed()) return this.slotStripWin;

    const win = new BrowserWindow(
      buildOverlayWindowOptions(ICON_PATH, this.preloadPath, {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        title: "",
        movable: false,
        focusable: false,
      })
    );

    win.setTitle("");
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true });

    this.slotStripWin = win;

    // 首次 show 可能早于页面加载完成，补一次，避免第一条永远是空白。
    win.webContents.on("did-finish-load", () => {
      if (!this._recovery.disposed && this.slotStripWin === win && this._slotStripPending) {
        this.sendSlotStrip("slotstrip:data", this._slotStripPending);
      }
    });

    this._recovery.watch("strip", win, {
      current: () => this.slotStripWin,
      closed: () => { this.slotStripWin = null; },
      load: () => win.loadFile(htmlPath),
      recreate: () => {
        if (this._slotStripFrame && this._slotStripPending) {
          this.showSlotStrip(this._slotStripFrame, this._slotStripPending);
        }
      },
    });
    return win;
  }

  /** 贴上去：frame 由 choiceSlots.computeStripFrame 算好（屏幕 DIP 坐标）。 */
  showSlotStrip(frame, payload) {
    if (this._recovery.disposed) return;
    const rect = sanitizeSlotBounds(frame);
    if (!rect) return;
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
    if (!this._safeSetBounds(win, rect)) return;
    try {
      // 每次显示都重申一遍穿透：窗口重建 / 系统策略变更后这行不能省。
      win.setIgnoreMouseEvents(true, { forward: true });
      this.sendSlotStrip("slotstrip:data", payload);
      win.setAlwaysOnTop(true, "screen-saver");
      if (!win.isVisible()) win.showInactive();
    } catch {
      // 窗口正在销毁时静默忽略
    }
  }

  hideSlotStrip() {
    if (this._recovery.disposed) return;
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
    this._safeSend(this.slotStripWin, channel, payload);
  }
}

module.exports = {
  WindowManager,
};
