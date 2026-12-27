"use strict";

/**
 * 选牌贴牌条的槽位几何（D24/D25）。
 *
 * 全部按「占游戏客户区的比例」表达，不写绝对像素——炉石 UI 是定尺设计再整体缩放，
 * 所以比例在 1080p / 1440p / 4K 下都成立；窗口尺寸用 DIP，跨 DPI 缩放也天然对齐。
 *
 * 比例来源：1920×1080 真实截图，解 PNG 后按卡牌绿边框做竖直边缘检测量出，
 * 见 docs/decisions-tracker.md D24。三套比例都是实测值（先手 3 张那套最初是推导的，
 * 2026-12-10 用真机截图重测后已替换）。
 */

/** 贴牌条底边离卡牌顶部的间距（DIP）。 */
const CARD_GAP = 6;
/**
 * 传说/任务/英雄这类异形框高出「边框盒」的部分（DIP）。
 *
 * 绿边框的顶边不是视觉最高点——传说牌的龙首会从边框上方探出来。只按边框盒算间距时，
 * 贴牌条的第二行会正好压在龙框角上（实测重叠 13px）。这一项只负责把条整体抬上去，
 * 和 CARD_GAP 分开写是为了让「为什么是 26 不是 6」有据可查。
 */
const FRAME_OVERHANG = 20;
/** 贴牌条最大高度（DIP）：3 行 12px 刚好，再高会碰上方横幅（D25）。 */
const MAX_STRIP_HEIGHT = 80;
/** 可用空间再小也要留出 2 行的高度，否则不如不显示。 */
const MIN_STRIP_HEIGHT = 40;
/**
 * 低于这个高度就用紧凑字号（2026-12-10）。
 *
 * 放大后的两行约 47 DIP，而「横幅下沿到卡顶」的空隙在 125% 缩放下只剩 51 DIP、
 * 150% 下只剩 38 DIP（DIP 随缩放变小，比例不变）。所以不是调高上限能解决的，
 * 得按实际可用高度降回 11px/10px 那一档，否则第二行会被窗口裁掉。
 */
const COMPACT_STRIP_HEIGHT = 48;

const LAYOUTS = {
  // 后手起手：4 张，实测中心 30.18 / 43.68 / 56.88 / 70.12，间距 13.31%，卡宽 11.65%
  mulligan4: {
    id: "mulligan4",
    label: "后手起手",
    centers: [0.3018, 0.4368, 0.5688, 0.7012],
    cardWidth: 0.1165,
    cardTop: 0.322,
    bannerBottom: 0.228,
  },
  // 先手起手：3 张，实测中心 622.2 / 964.7 / 1303.4（1920 下），间距 17.74%，卡宽 11.65%。
  // 比后手宽是炉石自己的排版：这一行是固定宽度铺开的，4 张自然挤，3 张就摊开。
  mulligan3: {
    id: "mulligan3",
    label: "先手起手",
    centers: [0.3241, 0.5024, 0.6788],
    cardWidth: 0.1165,
    cardTop: 0.322,
    bannerBottom: 0.228,
  },
  // 发现三选一：3 张，实测中心 29.38 / 49.56 / 69.69，间距 20.16%，卡宽 14.58%
  discover3: {
    id: "discover3",
    label: "发现",
    centers: [0.2938, 0.4956, 0.6969],
    cardWidth: 0.1458,
    cardTop: 0.303,
    bannerBottom: 0.163,
  },
  // 竞技场选牌 3 选 1：右侧 22% 为已选卡组栏，3 张卡实测中心 26.4 / 41.2 / 56.0；贴条抬到“为你的套牌选择新卡牌”红底空白上方，避免与标题文字重叠
  arenaDraft3: {
    id: "arenaDraft3",
    label: "竞技场选牌",
    centers: [0.264, 0.412, 0.56],
    cardWidth: 0.132,
    cardTop: 0.172,
    bannerBottom: 0.085,
  },
};

/**
 * 按类型 + 张数选布局。
 * 张数对不上就返回 null（宁可不显示，也不要按错的槽位贴一列错位的条）。
 */
function layoutFor(kind, count) {
  const n = Number(count) || 0;
  const id =
    kind === "discover"
      ? "discover3"
      : kind === "arenaDraft"
        ? "arenaDraft3"
        : n >= 4
          ? "mulligan4"
          : "mulligan3";
  const layout = LAYOUTS[id];
  if (!layout || layout.centers.length !== n) return null;
  return layout;
}

/** 卡牌带的左/右边界（占宽），= 首尾卡片的外沿。 */
function bandEdges(layout) {
  const half = layout.cardWidth / 2;
  return {
    left: layout.centers[0] - half,
    right: layout.centers[layout.centers.length - 1] + half,
  };
}

/**
 * 算出贴牌条的屏幕矩形与每个槽位在窗口内的局部坐标。
 *
 * 底边固定（贴卡顶上方 CARD_GAP），高度由渲染层量完内容再回报，
 * 所以这里给的是 `bottom` 和 `maxHeight`，不是 `height`——内容短时窗口自动变矮。
 *
 * @param {object} opts
 * @param {{x:number,y:number,width:number,height:number}} opts.gameRect 游戏客户区（DIP）
 * @param {object} opts.layout   layoutFor 的返回值
 * @param {number} [opts.offsetX] 用户校准偏移（DIP）
 * @param {number} [opts.offsetY]
 */
function computeStripFrame({
  gameRect,
  layout,
  offsetX = 0,
  offsetY = 0,
  gap = CARD_GAP,
  overhang = FRAME_OVERHANG,
  maxHeight = MAX_STRIP_HEIGHT,
} = {}) {
  if (!gameRect || !layout) return null;
  const w = Number(gameRect.width) || 0;
  const h = Number(gameRect.height) || 0;
  if (w <= 0 || h <= 0) return null;

  const edges = bandEdges(layout);
  const left = Math.round(gameRect.x + edges.left * w + (Number(offsetX) || 0));
  const right = Math.round(gameRect.x + edges.right * w + (Number(offsetX) || 0));
  // 底边要让开「边框盒 + 异形框探出的部分」，否则传说牌的龙首会被压在条下面。
  const inset = (Number(gap) || 0) + (Number(overhang) || 0);
  const bottom = Math.round(gameRect.y + layout.cardTop * h - inset + (Number(offsetY) || 0));

  // 横幅下沿到卡顶之间的空隙决定高度上限：宁可矮一点，也不能压住「起始手牌」那条横幅。
  const available = Math.round((layout.cardTop - layout.bannerBottom) * h) - inset - 4;
  const cap = Math.max(MIN_STRIP_HEIGHT, Math.min(MAX_STRIP_HEIGHT, Math.floor(maxHeight)));
  const height = Math.max(MIN_STRIP_HEIGHT, Math.min(cap, available));

  // 槽位用同一套比例换算成窗口内坐标：窗口左右边界就是首尾卡片的外沿，
  // 所以第一个槽位的 left 恒为 0，最后一个槽位的 right 恒等于窗口宽度。
  const slots = layout.centers.map((c) => ({
    center: Math.round((c - edges.left) * w),
    left: Math.round((c - layout.cardWidth / 2 - edges.left) * w),
    width: Math.round(layout.cardWidth * w),
  }));

  return { x: left, width: Math.max(1, right - left), bottom, maxHeight: height, slots };
}

/** 把贴牌条夹进屏幕：只在游戏窗口比屏幕还大 / 校准偏出边界时才会触发。 */
function clampFrameToBounds(frame, bounds) {
  if (!frame || !bounds) return frame;
  const bw = Number(bounds.width);
  const bh = Number(bounds.height);
  if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0 || bh <= 0) return frame;
  const bx = Number.isFinite(Number(bounds.x)) ? Number(bounds.x) : 0;
  const by = Number.isFinite(Number(bounds.y)) ? Number(bounds.y) : 0;
  const width = Number.isFinite(Number(frame.width))
    ? Math.max(1, Math.min(Math.round(Number(frame.width)), Math.round(bw)))
    : 1;
  const maxHeight = Number.isFinite(Number(frame.maxHeight))
    ? Math.max(1, Math.min(Math.round(Number(frame.maxHeight)), Math.round(bh)))
    : 1;
  const fx = Number.isFinite(Number(frame.x)) ? Number(frame.x) : bx;
  const fb = Number.isFinite(Number(frame.bottom)) ? Number(frame.bottom) : by + maxHeight;
  const maxX = bx + bw - width;
  const x = Math.max(bx, Math.min(fx, Math.max(bx, maxX)));
  const maxBottom = by + bh;
  const bottom = Math.max(by + maxHeight, Math.min(fb, maxBottom));
  return { ...frame, x, width, bottom, maxHeight };
}

module.exports = {
  LAYOUTS,
  layoutFor,
  bandEdges,
  computeStripFrame,
  clampFrameToBounds,
  CARD_GAP,
  FRAME_OVERHANG,
  MAX_STRIP_HEIGHT,
  MIN_STRIP_HEIGHT,
  COMPACT_STRIP_HEIGHT,
};
