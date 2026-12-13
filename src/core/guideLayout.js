"use strict";

/**
 * 16:9 透明视觉指引坐标映射（纯数学计算，零 Electron / 零图像识别）。
 *
 * 所有坐标均以炉石 16:9 客户端归一化百分比 `{ x, y, w, h }` 表示：
 *   - `x, y` 为目标中心点（0..1）；`w, h` 为建议高亮框宽高（0..1）；
 *   - 支持全局/分区 `layoutCalibration` 微调，后续无需改动算法即可对齐不同窗口边框。
 */

const DEFAULT_CALIBRATION = {
  dx: 0,
  dy: 0,
  scaleX: 1,
  scaleY: 1,
  zones: {},
};

const ANCHORS = {
  board_center: { x: 0.5, y: 0.555, w: 0.24, h: 0.11 },
  my_hero: { x: 0.5, y: 0.775, w: 0.088, h: 0.135 },
  opp_hero: { x: 0.5, y: 0.195, w: 0.088, h: 0.135 },
  hero_power: { x: 0.592, y: 0.785, w: 0.062, h: 0.098 },
  my_weapon: { x: 0.408, y: 0.785, w: 0.064, h: 0.098 },
  end_turn: { x: 0.802, y: 0.451, w: 0.074, h: 0.056 },
};

const clamp01 = (v, min = 0.02, max = 0.98) => Math.max(min, Math.min(max, Number(v) || 0));

function mergeCalibration(cal) {
  const c = cal && typeof cal === "object" ? cal : {};
  return {
    dx: Number(c.dx) || 0,
    dy: Number(c.dy) || 0,
    scaleX: Number.isFinite(Number(c.scaleX)) && Number(c.scaleX) > 0 ? Number(c.scaleX) : 1,
    scaleY: Number.isFinite(Number(c.scaleY)) && Number(c.scaleY) > 0 ? Number(c.scaleY) : 1,
    zones: c.zones && typeof c.zones === "object" ? c.zones : {},
  };
}

function applyCalibration(box, calibration = null, zoneKey = "") {
  if (!box) return null;
  const cal = mergeCalibration(calibration);
  const z = (zoneKey && cal.zones[zoneKey]) || {};
  const zdx = Number(z.dx) || 0;
  const zdy = Number(z.dy) || 0;
  const x = clamp01(0.5 + (box.x - 0.5) * cal.scaleX + cal.dx + zdx);
  const y = clamp01(0.5 + (box.y - 0.5) * cal.scaleY + cal.dy + zdy);
  const w = Math.max(0.02, Math.min(0.6, box.w * cal.scaleX));
  const h = Math.max(0.02, Math.min(0.4, box.h * cal.scaleY));
  return { x, y, w, h };
}

/**
 * 16:9 我方手牌区（1–10 张扇形/水平紧凑排布）。
 * 中心点整体略偏左（xCenter = 0.475），4 张以上逐步收紧步长并叠加轻微向下扇形弧度。
 */
function handCardBox(index, total, calibration = null) {
  const n = Math.max(1, Math.min(10, Math.round(Number(total) || 1)));
  const i = Math.max(0, Math.min(n - 1, Math.round(Number(index) || 0)));
  const centerIdx = (n - 1) / 2;
  const step = n === 1 ? 0 : n <= 4 ? 0.082 : Math.max(0.041, 0.37 / (n - 1));
  const norm = n > 1 ? (2 * i) / (n - 1) - 1 : 0;
  const x = 0.475 + (i - centerIdx) * step;
  const y = 0.916 + norm * norm * 0.016;
  const w = n >= 8 ? 0.056 : 0.072;
  const h = 0.145;
  return applyCalibration({ x, y, w, h }, calibration, "hand");
}

/**
 * 16:9 我方/敌方战场随从区（1–7 格居中对称分布）。
 */
function boardSlotBox(side, index, total, calibration = null) {
  const n = Math.max(1, Math.min(7, Math.round(Number(total) || 1)));
  const i = Math.max(0, Math.min(n - 1, Math.round(Number(index) || 0)));
  const isOpp = side === "opp" || side === "opponent";
  const centerIdx = (n - 1) / 2;
  const step = n <= 5 ? 0.076 : 0.073;
  const x = 0.5 + (i - centerIdx) * step;
  const y = isOpp ? 0.385 : 0.565;
  const w = 0.068;
  const h = 0.142;
  return applyCalibration({ x, y, w, h }, calibration, isOpp ? "opp_board" : "my_board");
}

function anchorBox(key, calibration = null) {
  const raw = ANCHORS[key];
  if (!raw) return null;
  return applyCalibration(raw, calibration, key);
}

function sortByPos(list) {
  return (Array.isArray(list) ? list : [])
    .map((item, idx) => ({
      item,
      pos: Number(item && item.pos) > 0 ? Number(item.pos) : idx + 1,
      idx,
    }))
    .sort((a, b) => a.pos - b.pos || a.idx - b.idx)
    .map((entry) => entry.item);
}

/**
 * 将 boardSnapshot 映射成可直接按 entityId 查询的归一化坐标索引。
 */
function resolveBoardLayout(boardSnapshot, calibration = null) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};

  const hand = sortByPos(me.hand).slice(0, 10);
  const myUnits = sortByPos([...(me.minions || []), ...(me.locations || [])]).slice(0, 7);
  const oppUnits = sortByPos([...(opp.minions || []), ...(opp.locations || [])]).slice(0, 7);

  const handById = new Map();
  hand.forEach((c, i) => {
    if (c && c.id != null) handById.set(String(c.id), handCardBox(i, hand.length, calibration));
  });

  const myBoardById = new Map();
  myUnits.forEach((u, i) => {
    if (u && u.id != null) myBoardById.set(String(u.id), boardSlotBox("me", i, myUnits.length, calibration));
  });

  const oppBoardById = new Map();
  oppUnits.forEach((u, i) => {
    if (u && u.id != null) oppBoardById.set(String(u.id), boardSlotBox("opp", i, oppUnits.length, calibration));
  });

  const anchors = {};
  for (const key of Object.keys(ANCHORS)) {
    anchors[key] = anchorBox(key, calibration);
  }
  return { handById, myBoardById, oppBoardById, anchors };
}

module.exports = {
  DEFAULT_CALIBRATION,
  ANCHORS,
  applyCalibration,
  handCardBox,
  boardSlotBox,
  anchorBox,
  resolveBoardLayout,
};
