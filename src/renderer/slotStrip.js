"use strict";

/**
 * 贴牌条渲染（D24/D25）。
 *
 * 只做一件事：把主进程算好的槽位（窗口内局部 left/width）贴到底部对齐的位置上。
 * 不做布局计算、不做数据推断、不接受鼠标事件——数据和几何都在主进程/核心层定好。
 */

const strip = document.getElementById("strip");

let lastKey = "";

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 起手：徽章 + 增益（第一行）、一行参考（第二行）。 */
function mulliganRows(slot) {
  const rows = [];
  const delta = slot.delta
    ? `<span class="delta ${esc(slot.deltaTone || "flat")}">${esc(slot.delta)}</span>`
    : "";
  rows.push(
    `<div class="row"><span class="badge tone-${esc(slot.tone || "unknown")}">${esc(
      slot.badge
    )}</span>${delta}</div>`
  );
  if (slot.ref) rows.push(`<div class="row row-ref">${esc(slot.ref)}</div>`);
  return rows.join("");
}

/**
 * 发现：费用 + 标签（第一行）、发现胜率 + 增益（第二行）。
 *
 * 第二行的 `发现` 二字不能省：这是「这张牌被发现自己选到时」的胜率（按卡组统计），
 * 和起手条的「抽到胜率」不是一回事，混在一起会被读成同一个数。不给推荐结论（D25）。
 *
 * 三层口径（D28 第四轮）：本套命中 → `发现 56%` + 增益；本套没有/样本不足 → `全服 51%`
 * （`.disc-global` 次级配色 + 虚线下划线，**不带增益**）；两边都无 → `无统计`。
 * 文案由 `slotAdvisor` 定好（`discoverLabel`），这里只负责套 class，不再拼字。
 */
function discoverRows(slot) {
  const rows = [];
  const label = slot.label ? `<span class="tag">${esc(slot.label)}</span>` : "";
  rows.push(`<div class="row"><span class="cost">${esc(slot.cost)}</span>${label}</div>`);

  const stat = [];
  if (slot.discoverLabel) {
    const cls = slot.discoverSource === "global" ? "disc-global" : "disc-deck";
    stat.push(`<span class="${cls}">${esc(slot.discoverLabel)}</span>`);
  }
  if (slot.discoverImpact) {
    stat.push(
      `<span class="delta ${esc(slot.discoverTone || "flat")}">${esc(slot.discoverImpact)}</span>`
    );
  }
  const star = slot.key ? `<span class="row-key">★</span>` : "";
  if (stat.length) {
    rows.push(`<div class="row row-ref">${star}${stat.join("")}</div>`);
  } else {
    // 查不到 / 样本不足：明说「无统计」，别留白——留白会被当成条坏了。
    rows.push(`<div class="row row-ref row-none">${star}<span>无统计</span></div>`);
  }
  return rows.join("");
}

function slotHtml(slot) {
  const left = Math.max(0, Math.round(Number(slot.left) || 0));
  const width = Math.max(24, Math.round(Number(slot.width) || 0));
  const inner = slot.kind === "discover" ? discoverRows(slot) : mulliganRows(slot);
  return `<div class="slot" style="left:${left}px;width:${width}px">${inner}</div>`;
}

function render(payload) {
  const slots = payload && Array.isArray(payload.slots) ? payload.slots : [];
  // 高 DPI 缩放下可用高度不足时主进程会下发 compact，换回小字号，避免第二行被窗口裁掉。
  strip.classList.toggle("compact", Boolean(payload && payload.compact));
  if (!slots.length) {
    strip.innerHTML = "";
    lastKey = "";
    return;
  }
  // 同一份数据重复推送（每次 state 都会来一遍）就不重建 DOM，避免闪烁。
  const key = `${payload.kind}|${payload.compact ? "c" : "n"}|${JSON.stringify(slots)}`;
  if (key === lastKey) return;
  lastKey = key;
  strip.innerHTML = slots.map(slotHtml).join("");
}

if (window.hsOverlay && typeof window.hsOverlay.onSlotStrip === "function") {
  window.hsOverlay.onSlotStrip(render);
}
