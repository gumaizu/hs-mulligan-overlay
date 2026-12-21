"use strict";

/**
 * 记牌窗纯渲染辅助（从 `tracker.js` 拆出，纯字符串拼接与状态映射，无 DOM / Electron 依赖）。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsTrackerHelpers = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function fallbackEsc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }

  /** 奥秘候选（D18/D21）：最多两行挂着 + 一行「已触发」。 */
  function buildSecretsHtml(secrets, esc = fallbackEsc) {
    const active = (secrets && secrets.active) || [];
    const triggered = (secrets && secrets.triggered) || [];
    if (active.length === 0 && triggered.length === 0) return "";

    const rows = [];
    for (const s of active.slice(0, 2)) {
      const cands = s.candidates || [];
      const names = cands.map((c) => esc(c.name)).join(" · ");
      const more = s.hiddenCount > 0 ? ` +${esc(s.hiddenCount)}` : "";
      const sourceTip = s.source === "deck" ? "按推测构筑" : s.source === "pool" ? "标准奥秘池" : "无候选";
      const tip = [
        s.classZh ? `${s.classZh}奥秘` : "奥秘",
        s.cost != null ? `${s.cost} 费` : "",
        sourceTip,
        cands.length > 0 ? `可能是 ${cands.map((c) => c.name).join(" / ")}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      rows.push(
        `<div class="secret-row" title="${esc(tip)}">` +
          `<span class="secret-tag">奥秘</span>` +
          (s.cost != null ? `<span class="secret-cost">${esc(s.cost)}</span>` : "") +
          `<span class="secret-cands">${names || "未知"}${more}</span>` +
          `</div>`
      );
    }
    if (active.length > 2) {
      rows.push(`<div class="secret-row secret-rest">还有 ${esc(active.length - 2)} 个挂着</div>`);
    }
    for (const t of triggered.slice(0, 1)) {
      rows.push(
        `<div class="secret-row secret-triggered" title="已触发的奥秘，身份已确认">` +
          `<span class="secret-tag triggered">已触发</span>` +
          `<span class="secret-cands">${esc(t.name)}</span>` +
          `</div>`
      );
    }
    return rows.join("");
  }

  function buildOppHandBarHtml(hand, secretCount, esc = fallbackEsc) {
    const list = hand || [];
    const sc = Number(secretCount || 0);
    if (list.length === 0 && sc <= 0) return "";
    const pillsHtml = list.map((h) => {
      const isRet = Boolean(h.isReturned || h.origin === "RETURNED");
      const c = [];
      if (h.isCoin) c.push("coin");
      else if (h.isCreated) c.push("created");
      else if (isRet) { c.push("returned"); if (h.name) c.push("revealed"); }
      else { if (h.fromMulligan) c.push("kept"); if (h.name) c.push("revealed"); }
      const label = h.isCoin ? "币" : h.name ? h.name : h.isCreated ? `${h.turnLabel}·衍` : h.turnLabel;
      const tag = h.isCreated ? " (衍生)" : isRet ? " (回手)" : h.fromMulligan ? " (起手)" : "";
      const title = h.name ? `${h.name} (${h.turnLabel})${tag}` : `${h.turnLabel}${tag}`;
      return `<span class="hand-pill ${c.join(" ")}" title="${esc(title)}"><span class="pill-text">${esc(label)}</span></span>`;
    }).join("");
    const secretHtml =
      sc > 0
        ? `<span class="hand-pill secret-count" title="对手挂着 ${sc} 个奥秘，身份未知">奥秘 ${esc(sc)}</span>`
        : "";
    return pillsHtml + secretHtml;
  }

  function formatOppSummaryHtml(opp, esc = fallbackEsc) {
    const o = opp || {};
    const series = (o.handSeries || []).map((s) => s.hand);
    const seriesHtml =
      series.length >= 2 ? `<span class="hand-series"> · ${esc(series.join("→"))}</span>` : "";
    return `手牌 ${esc(o.handCount || 0)} 张 · 牌库 ${esc(o.deckCount || 0)} 张${seriesHtml}`;
  }

  function formatPlayerSummary(player) {
    const p = player || {};
    return `剩 ${p.deckCount} 张 · 1张 ${Number(p.draw1Prob || 0).toFixed(1)}% · 2张 ${Number(p.draw2Prob || 0).toFixed(1)}%`;
  }

  return {
    buildSecretsHtml,
    buildOppHandBarHtml,
    formatOppSummaryHtml,
    formatPlayerSummary,
  };
});
