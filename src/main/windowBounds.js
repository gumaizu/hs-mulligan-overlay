"use strict";

/**
 * 窗口边界与多屏混搭 DPI 夹取纯函数（零 Electron 顶层依赖，screen 显式注入）。
 */

const TRACKER_WIDTH = 256;
const MIN_TRACKER_HEIGHT = 180;
const DEFAULT_TRACKER_HEIGHT = 420;
const FALLBACK_WORK_AREA = { x: 0, y: 0, width: 1920, height: 1080 };

function normalizeWorkArea(display) {
  const raw = (display && (display.workArea || display.bounds)) || null;
  if (!raw) return { ...FALLBACK_WORK_AREA };
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ...FALLBACK_WORK_AREA };
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function safePrimaryDisplay(screen) {
  const primary =
    screen && typeof screen.getPrimaryDisplay === "function" ? screen.getPrimaryDisplay() : null;
  return { ...(primary || {}), workArea: normalizeWorkArea(primary) };
}

function findDisplayForPoint(screen, x, y, width = TRACKER_WIDTH) {
  const primary = safePrimaryDisplay(screen);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return primary;
  const w = Number.isFinite(Number(width)) && Number(width) > 0 ? Number(width) : TRACKER_WIDTH;
  const displays =
    (screen && typeof screen.getAllDisplays === "function" ? screen.getAllDisplays() : null) || [];
  for (const d of displays) {
    const raw = d && (d.workArea || d.bounds);
    if (!raw || !(Number(raw.width) > 0) || !(Number(raw.height) > 0)) continue;
    const wa = normalizeWorkArea(d);
    if (
      x >= wa.x - w + 40 &&
      x <= wa.x + wa.width - 40 &&
      y >= wa.y - 20 &&
      y <= wa.y + wa.height - 40
    ) {
      return { ...d, workArea: wa };
    }
  }
  return primary;
}

function getMaxTrackerHeight(screen, x, y) {
  const display = findDisplayForPoint(screen, x, y, TRACKER_WIDTH);
  const wa = normalizeWorkArea(display);
  return Math.max(240, Math.floor(wa.height * 0.75));
}

function clampTrackerBounds(screen, side, x, y, width = TRACKER_WIDTH, height = DEFAULT_TRACKER_HEIGHT) {
  const w = Number.isFinite(Number(width)) && Number(width) > 0 ? Math.round(Number(width)) : TRACKER_WIDTH;
  const rawH =
    Number.isFinite(Number(height)) && Number(height) > 0
      ? Math.round(Number(height))
      : DEFAULT_TRACKER_HEIGHT;

  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    const wa = normalizeWorkArea(safePrimaryDisplay(screen));
    const maxH = Math.max(240, Math.floor(wa.height * 0.75));
    const h = Math.max(MIN_TRACKER_HEIGHT, Math.min(rawH, maxH));
    const rawX =
      side === "player" ? Math.round(wa.x + wa.width - w - 14) : Math.round(wa.x + 14);
    const rawY = Math.round(wa.y + 96);
    const maxX = Math.max(wa.x, wa.x + wa.width - w);
    const maxY = Math.max(wa.y, wa.y + wa.height - h);
    return {
      x: Math.max(wa.x, Math.min(rawX, maxX)),
      y: Math.max(wa.y, Math.min(rawY, maxY)),
      height: h,
    };
  }

  const display = findDisplayForPoint(screen, x, y, w);
  const wa = normalizeWorkArea(display);
  const maxH = Math.max(240, Math.floor(wa.height * 0.75));
  const clampedH = Math.max(MIN_TRACKER_HEIGHT, Math.min(rawH, maxH));
  const maxX = Math.max(wa.x, wa.x + wa.width - w);
  const maxY = Math.max(wa.y, wa.y + wa.height - clampedH);
  const clampedX = Math.max(wa.x, Math.min(Math.round(x), maxX));
  const clampedY = Math.max(wa.y, Math.min(Math.round(y), maxY));
  return { x: clampedX, y: clampedY, height: clampedH };
}

function sanitizeSlotBounds(frame) {
  if (!frame || typeof frame !== "object") return null;
  const fx = Number(frame.x);
  const fb = Number(frame.bottom);
  const fw = Number(frame.width);
  const fh = Number(frame.maxHeight);
  if (!Number.isFinite(fx) || !Number.isFinite(fb) || !Number.isFinite(fw) || !Number.isFinite(fh)) {
    return null;
  }
  const width = Math.max(1, Math.round(fw));
  const height = Math.max(1, Math.round(fh));
  return {
    x: Math.round(fx),
    y: Math.round(fb - height),
    width,
    height,
  };
}

function buildOverlayWindowOptions(iconPath, preloadPath, extra = {}) {
  return {
    icon: iconPath,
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
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    ...extra,
  };
}

module.exports = {
  TRACKER_WIDTH,
  MIN_TRACKER_HEIGHT,
  DEFAULT_TRACKER_HEIGHT,
  FALLBACK_WORK_AREA,
  normalizeWorkArea,
  findDisplayForPoint,
  getMaxTrackerHeight,
  clampTrackerBounds,
  sanitizeSlotBounds,
  buildOverlayWindowOptions,
};
