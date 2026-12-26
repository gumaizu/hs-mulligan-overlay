"use strict";

/**
 * 贴牌条渲染（D24/D25）。
 *
 * 只做一件事：把主进程算好的槽位（窗口内局部 left/width）贴到底部对齐的位置上。
 * 不做布局计算、不做数据推断、不接受鼠标事件——数据和几何都在主进程/核心层定好。
 */

const strip = document.getElementById("strip");

let lastKey = "";
let loadingTimer = null;

function clearLoadingTimer() {
  if (loadingTimer) {
    clearInterval(loadingTimer);
    loadingTimer = null;
  }
}

function formatElapsedSeconds(startedAt) {
  const base = Number(startedAt) || Date.now();
  return Math.max(0, Math.floor((Date.now() - base) / 1000));
}

function startLoadingTimer(startedAt) {
  clearLoadingTimer();
  const base = Number(startedAt) || Date.now();
  loadingTimer = setInterval(() => {
    const el = document.getElementById("coach-elapsed");
    if (!el) {
      clearLoadingTimer();
      return;
    }
    el.textContent = String(formatElapsedSeconds(base));
  }, 1000);
}

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 起手徽章压成极简色字：强留/AI留 → 留，必换/AI换 → 换，酌情/无数据保留。 */
function shortBadge(raw) {
  const b = String(raw || "");
  if (b.includes("留")) return "留";
  if (b.includes("换")) return "换";
  if (b.includes("酌")) return "酌情";
  if (b.includes("无")) return "无数据";
  return b || "无数据";
}

/** 第二行参考去掉冗余词：对位留 +6.6% → 对位 +6.6%，留率 79% → 留 79%，胜率 64% → 起 64%。 */
function shortRef(ref) {
  const s = String(ref || "");
  if (/^对位[留换]\s+/.test(s)) return s.replace(/^对位[留换]\s+/, "对位 ");
  if (/^留率\s+/.test(s)) return s.replace(/^留率\s+/, "留 ");
  if (/^胜率\s+/.test(s)) return s.replace(/^胜率\s+/, "起 ");
  return s;
}

/** 起手：留/换色字 + 起手影响率（第一行）、一行极简参考（第二行）。 */
function mulliganRows(slot) {
  const rows = [];
  const delta = slot.delta
    ? `<span class="delta ${esc(slot.deltaTone || "flat")}">${esc(slot.delta)}</span>`
    : "";
  rows.push(
    `<div class="row"><span class="badge tone-${esc(slot.tone || "unknown")}">${esc(
      shortBadge(slot.badge)
    )}</span>${delta}</div>`
  );
  const ref = shortRef(slot.ref);
  if (ref) rows.push(`<div class="row row-ref">${esc(ref)}</div>`);
  return rows.join("");
}

/**
 * 发现：推荐 + 费用数字 + 标签（第一行）、发现胜率 + 增益（第二行）。
 *
 * 第二行的 `发现` 二字不能省：这是「这张牌被发现自己选到时」的胜率（按卡组统计），
 * 和起手条的「抽到胜率」不是一回事，混在一起会被读成同一个数。不给推荐结论（D25）。
 * 文案受冒烟/回放契约锁定（`发现 56%` / `发现 52%·38` / `无统计`），只做去底框视觉，不改字样。
 *
 * 只看当前卡组自己的 `发现牌胜率`（D28 第六轮）：≥100 → `发现 56%`（≥300 附增益）；
 * 30~99 → 小样本档 `发现 52%·38`（`.disc-low`，不出增益）；<30 或查不到 → `无统计`。
 */
function discoverRows(slot) {
  const rows = [];
  const label = slot.label ? `<span class="tag">${esc(slot.label)}</span>` : "";
  const dg = slot.darkGiftTag ? `<span class="tag tag-dg">${esc(slot.darkGiftTag)}</span>` : "";
  // D75：情境推荐（当前局势最该拿的那张）。只标一张，理由一行小字。
  const rec = slot.recommend ? `<span class="rec">推荐</span>` : "";
  rows.push(`<div class="row">${rec}<span class="cost">${esc(slot.cost)}</span>${label}${dg}</div>`);

  const stat = [];
  if (slot.discoverLabel) {
    const cls = slot.discoverLowSample ? "disc-low" : "disc-deck";
    stat.push(`<span class="${cls}">${esc(slot.discoverLabel)}</span>`);
  }
  if (slot.discoverImpact) {
    stat.push(
      `<span class="delta ${esc(slot.discoverTone || "flat")}">${esc(slot.discoverImpact)}</span>`
    );
  }
  const reason =
    slot.recommend && slot.recommendReason
      ? `<span class="rec-reason">${esc(slot.recommendReason)}</span>`
      : "";
  const star = slot.key ? `<span class="row-key">★</span>` : "";
  // 查不到 / 样本不足：明说「无统计」（冒烟契约锁定），别留白——留白会被当成条坏了。
  // 有推荐理由时理由在前，统计位仍保留「无统计」，两条信息不互相顶掉。
  const tail = stat.length ? stat.join("") : "<span>无统计</span>";
  rows.push(`<div class="row row-ref${stat.length || reason ? "" : " row-none"}">${reason}${star}${tail}</div>`);
  return rows.join("");
}

function arenaDraftRows(slot) {
  const rec = slot.recommend ? `<span class="rec">推荐</span>` : "";
  const delta = slot.delta
    ? `<span class="delta ${esc(slot.deltaTone || "flat")}">${esc(slot.delta)}</span>`
    : "";
  const row1 = `<div class="row">${rec}<span class="badge tone-${esc(slot.tone || "unknown")}">${esc(
    slot.badge || "未识别"
  )}</span>${delta}</div>`;
  const row2 = slot.ref ? `<div class="row row-ref">${esc(slot.ref)}</div>` : "";
  return row1 + row2;
}

function slotHtml(slot) {
  const left = Math.max(0, Math.round(Number(slot.left) || 0));
  const width = Math.max(24, Math.round(Number(slot.width) || 0));
  const inner =
    slot.kind === "discover"
      ? discoverRows(slot)
      : slot.kind === "arenaDraft"
        ? arenaDraftRows(slot)
        : mulliganRows(slot);
  return `<div class="slot" style="left:${left}px;width:${width}px">${inner}</div>`;
}

/** 极简置顶计数器（复用 slotStrip 窗口）。 */
function counterBarHtml(items) {
  const pills = items.map((it) => {
    const tone = esc(it.tone || "neutral");
    return `<span class="counter-pill tone-${tone}"><span class="counter-label">${esc(
      it.label
    )}</span><span class="counter-val">${esc(it.value)}</span></span>`;
  });
  return `<div class="counter-bar">${pills.join("")}</div>`;
}

function formatCutSample(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return `${(v / 10000).toFixed(1)}万`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return v > 0 ? `${v}` : "";
}

/** 竞技场战败重选「弃掉5张牌」推荐条（HDT 风格，按留存分从低到高排序，附抽到胜率差与样本量）。 */
function arenaCutBarHtml(payload) {
  const cuts = Array.isArray(payload && payload.cuts) ? payload.cuts : [];
  let meta = "";
  if (payload && payload.source === "memory") {
    const total = payload.totalCards || payload.uniqueCount || 0;
    const scored = payload.uniqueCount || 0;
    meta = total ? (scored && scored < total ? `内存${total}种·${scored}有分` : `内存直读${total}张`) : "";
  } else if (payload && payload.uniqueCount) {
    meta = `已扫${payload.uniqueCount}张`;
  }
  const pills = cuts.map((c) => {
    const syn = c.synergyBonus > 0 ? `<span class="cut-syn">配+${c.synergyBonus}</span>` : "";
    const deltaPct = Number.isFinite(Number(c.delta)) && Number(c.delta) !== 0
      ? `${Number(c.delta) > 0 ? "+" : ""}${(Number(c.delta) * 100).toFixed(1)}%`
      : `${esc(c.tier)} ${c.score}`;
    const sample = formatCutSample(c.drawn);
    const stat = sample ? `${deltaPct}·${sample}` : deltaPct;
    return `<span class="cut-pill"><span class="cut-rank">#${c.rank}</span><span class="cut-name">${esc(
      c.name
    )}</span><span class="cut-score">${esc(stat)}</span>${syn}</span>`;
  });
  return `<div class="cut-bar"><span class="cut-head">建议弃掉${meta ? `·${esc(meta)}` : ""}</span><div class="cut-list">${pills.join("")}</div></div>`;
}

/** 云端出牌步骤精简为短胶囊文案，保留目标箭头。 */
function shortCoachStep(raw) {
  const s = String(raw || "").trim();
  return s
    .replace(/^(打出|使用|释放|施放)\s+/, "")
    .replace(/\s*->\s*/g, "→");
}

/** 居中单行云端思考中倒计时提示（复用 slotStrip 窗口，零 box-shadow）。 */
function coachLoadingHtml(etaText, startedAt) {
  const elapsed = formatElapsedSeconds(startedAt);
  const eta = etaText ? ` · ${esc(etaText)}` : "";
  return `<div class="coach-bar is-loading"><span class="coach-loading-dot"></span><span class="coach-loading-text">云端思考中${eta} · 已等 <span id="coach-elapsed">${elapsed}</span>s</span></div>`;
}

/** 居中单行云端出牌步骤条（复用 slotStrip 窗口，零 box-shadow）。 */
function coachBarHtml(verdict, steps, extra) {
  const v = String(verdict || "");
  const badgeText = v === "revised" ? "改判" : v === "confirmed" ? "确认" : "出牌";
  const badgeCls =
    v === "revised" ? " is-revised" : v === "confirmed" ? " is-confirmed" : "";
  const parts = [`<span class="coach-verdict${badgeCls}">${esc(badgeText)}</span>`];
  steps.forEach((raw, i) => {
    if (i > 0) parts.push(`<span class="coach-arrow">→</span>`);
    const idx = String(i + 1).padStart(2, "0");
    parts.push(
      `<span class="coach-step"><span class="coach-idx">${idx}</span><span class="coach-name">${esc(
        shortCoachStep(raw)
      )}</span></span>`
    );
  });
  if (extra && extra.refreshing) {
    const elapsed = formatElapsedSeconds(extra.startedAt);
    const eta = extra.etaText ? ` · ${esc(extra.etaText)}` : "";
    parts.push(
      `<span class="coach-refreshing">更新中${eta} · <span id="coach-elapsed">${elapsed}</span>s</span>`
    );
  }
  return `<div class="coach-bar${v === "revised" ? " is-revised" : ""}">${parts.join("")}</div>`;
}

function render(payload) {
  if (!payload || !payload.kind) {
    clearLoadingTimer();
    strip.classList.toggle("counter-mode", false);
    strip.classList.toggle("coach-mode", false);
    strip.classList.toggle("cut-mode", false);
    strip.classList.toggle("compact", false);
    strip.innerHTML = "";
    lastKey = "";
    return;
  }
  const kind = payload.kind;
  const isCounter = kind === "counter";
  const isCoach = kind === "coach";
  const isCut = kind === "arenaCut";
  strip.classList.toggle("counter-mode", isCounter);
  strip.classList.toggle("coach-mode", isCoach);
  strip.classList.toggle("cut-mode", isCut);
  if (isCut) {
    clearLoadingTimer();
    strip.classList.remove("compact");
    const cuts = Array.isArray(payload.cuts) ? payload.cuts : [];
    if (!cuts.length) {
      strip.innerHTML = "";
      lastKey = "";
      return;
    }
    const key = `arenaCut|${payload.source || ""}|${payload.totalCards || 0}|${payload.uniqueCount || 0}|${JSON.stringify(cuts)}`;
    if (key === lastKey) return;
    lastKey = key;
    strip.innerHTML = arenaCutBarHtml(payload);
    return;
  }
  if (isCoach) {
    strip.classList.remove("compact");
    if (payload.loading) {
      const etaText = String(payload.etaText || (payload.freePlan ? "约 10~14s" : "约 4~6s"));
      const startedAt = Number(payload.startedAt) || Date.now();
      const key = `coach-loading|${etaText}|${startedAt}`;
      if (key === lastKey) return;
      lastKey = key;
      strip.innerHTML = coachLoadingHtml(etaText, startedAt);
      startLoadingTimer(startedAt);
      return;
    }
    const steps = Array.isArray(payload.steps) ? payload.steps.filter(Boolean) : [];
    const verdict = String(payload.verdict || "");
    if (!steps.length) {
      clearLoadingTimer();
      strip.innerHTML = "";
      lastKey = "";
      return;
    }
    const isRefreshing = payload.refreshing === true;
    const etaText = isRefreshing
      ? String(payload.etaText || (payload.freePlan ? "约 10~14s" : "约 4~6s"))
      : "";
    const startedAt = isRefreshing ? Number(payload.startedAt) || Date.now() : 0;
    const key = `coach|${verdict}|${isRefreshing ? `r:${etaText}:${startedAt}` : ""}|${JSON.stringify(steps)}`;
    if (key === lastKey) return;
    lastKey = key;
    strip.innerHTML = coachBarHtml(
      verdict,
      steps,
      isRefreshing ? { refreshing: true, etaText, startedAt } : null
    );
    if (isRefreshing) {
      startLoadingTimer(startedAt);
    } else {
      clearLoadingTimer();
    }
    return;
  }
  clearLoadingTimer();
  if (isCounter) {
    const items = Array.isArray(payload.items) ? payload.items : [];
    strip.classList.remove("compact");
    if (!items.length) {
      strip.innerHTML = "";
      lastKey = "";
      return;
    }
    const key = `counter|${JSON.stringify(items)}`;
    if (key === lastKey) return;
    lastKey = key;
    strip.innerHTML = counterBarHtml(items);
    return;
  }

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
if (typeof window.addEventListener === "function") window.addEventListener("pagehide", clearLoadingTimer);
