"use strict";

/**
 * 起手卡片与空闲总览渲染（D53）。
 *
 * 两块都是「给一份 advice / state，吐一段 HTML」的纯投影：不读全局状态、不发 IPC，
 * 所以整块能从 `app.js` 搬出来，且用桩 els 就能断言产出的 DOM 片段。
 * `stripHint` / `gridOverride` 的去重判断留在入口（它要同时看 tactical 与状态）。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsMulliganView = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function createMulliganView({ els, format }) {
    const { esc, fmtImpact } = format;

    function renderCards(advice) {
      const cards = (advice && advice.cards) || [];
      els.mulliganGrid.classList.toggle("cols-4", cards.length >= 4);
      els.mulliganGrid.innerHTML = cards
        .map((c) => {
          const tone = c.verdict ? c.verdict.tone : "unknown";
          const label = c.verdict ? c.verdict.label : "无数据";
          const impClass =
            c.baseImpact === null ? "neu" : c.baseImpact > 0 ? "pos" : c.baseImpact < 0 ? "neg" : "neu";

          const oppHtml = c.oppOverride
            ? `<div class="opp-pill ${c.oppOverride.direction}">
              <span>${esc(c.oppOverride.label)}</span>
              <b>${fmtImpact(c.oppOverride.impact)}</b>
            </div>`
            : "";

          const overrideReasonHtml = c.overrideReason
            ? `<div class="dedup-tag">${esc(c.overrideReason)}</div>`
            : "";

          const contrarianHtml = c.contrarian
            ? `<div class="contrarian-tag">高留率负增益</div>`
            : "";

          const subLine =
            c.baseImpact !== null
              ? `<span>留率 ${c.keepRate != null ? c.keepRate.toFixed(0) + "%" : "—"}</span><span>样本 ${Number(c.sample || 0).toLocaleString()}</span>`
              : `<span>${c.fromFallbackIndex ? "套牌外单卡" : "暂无该卡样本"}</span><span>${esc(c.cardId)}</span>`;

          return `<article class="card-tile tone-${esc(tone)}">
          <div class="card-art-wrap">
            <img class="card-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />
            <div class="card-art-shade"></div>
            <span class="mana-gem">${esc(c.cost)}</span>
            <span class="verdict-badge tone-${esc(tone)}">${esc(label)}</span>
            <div class="card-name" title="${esc(c.name)}">${esc(c.name)}</div>
          </div>
          <div class="card-metrics">
            <div class="metric-primary">
              <span class="metric-label">${esc(advice.sideLabel)}增益</span>
              <span class="impact-val ${impClass}">${fmtImpact(c.baseImpact)}</span>
            </div>
            <div class="metric-sub">${subLine}</div>
            ${oppHtml}
            ${overrideReasonHtml}
            ${contrarianHtml}
          </div>
        </article>`;
        })
        .join("");

      els.mulliganGrid.querySelectorAll("img.card-art").forEach((img) => {
        img.addEventListener("error", () => {
          img.style.display = "none";
        });
      });
    }

    function renderIdleOverview(st) {
      const phaseMap = {
        IDLE: "等待对局进入选牌阶段...",
        GAME_CREATED: "已检测到新对局，等待发牌进入选牌...",
        IN_GAME: "选牌已结束，当前对局进行中",
        MULLIGAN: "选牌中",
      };
      const game = st.game || {};
      let msg = phaseMap[game.phase] || "等待对局进入选牌阶段...";
      if (game.ignoredMode) {
        msg = "当前为非标准模式（如酒馆战棋），悬浮窗已静默忽略";
      }
      els.idleStatusText.textContent = msg;

      const meta = st.selectedDeckMeta;
      els.idleDeckStats.textContent = meta
        ? `${meta.classZh} · 胜率 ${meta.winrate != null ? meta.winrate.toFixed(1) + "%" : "—"} · ${Number(meta.games || 0).toLocaleString()} 场`
        : "";

      const ov = st.deckOverview;
      if (!ov) {
        els.overviewColumns.innerHTML = `<div class="setup-desc">正在加载该卡组留牌参考...</div>`;
        return;
      }

      const renderBox = (title, side) => {
        const keepHtml = (side.keep || [])
          .map((k) => `<span class="ov-chip keep">留 ${esc(k.name)} ${fmtImpact(k.impact)}</span>`)
          .join("");
        const dropHtml = (side.drop || [])
          .map((d) => `<span class="ov-chip drop">换 ${esc(d.name)} ${fmtImpact(d.impact)}</span>`)
          .join("");
        return `<div class="overview-box">
        <div class="overview-head">
          <span>${esc(title)}</span>
          <span class="overview-wr">${side.winrate != null ? side.winrate.toFixed(1) + "%" : "—"}</span>
        </div>
        <div class="overview-row">${keepHtml || '<span class="setup-desc">暂无显著必留</span>'}</div>
        <div class="overview-row">${dropHtml || ""}</div>
      </div>`;
      };

      els.overviewColumns.innerHTML = renderBox("先手参考", ov.play) + renderBox("后手参考", ov.coin);
    }

    return { renderCards, renderIdleOverview };
  }

  return { createMulliganView };
});
