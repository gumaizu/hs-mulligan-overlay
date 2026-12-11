"use strict";

/**
 * 战绩抽屉渲染（D53，D69 收口）。
 *
 * D69 移除「客观偏差统计」后只剩两页：胜率概览与最近对局。
 * 只渲染自己那片 DOM，状态一律走入参，不读全局。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsStatsView = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const TABS = ["overview", "recent"];

  function createStatsView({ els, format, syncHeight }) {
    const { esc, fmtWr, wrTone, fmtLocalHHMM } = format;
    let statsActiveTab = "overview";
    let lastStats = null;

    function renderMatchStats(stats) {
      lastStats = stats || null;
      const today = (stats && stats.today) || { wins: 0, losses: 0, ties: 0, total: 0, winrate: null };
      const overall = (stats && stats.overall) || { wins: 0, losses: 0, ties: 0, total: 0, winrate: null };
      const bySide = (stats && stats.bySide) || {
        first: { wins: 0, losses: 0, total: 0, winrate: null },
        coin: { wins: 0, losses: 0, total: 0, winrate: null },
      };
      const byDeck = (stats && stats.byDeck) || [];
      const byOpp = (stats && stats.byOpponentClass) || [];
      const recent = (stats && stats.recent) || [];

      // D73：主窗迷你条已下线，这个入口现在只有部分宿主提供（可缺省）。
      if (els.miniStatsBtn) {
        els.miniStatsBtn.classList.remove("good", "bad");
        if (today.total === 0) {
          els.miniStatsBtn.textContent = "今日 0场";
        } else {
          const tieStr = today.ties > 0 ? `${today.ties}平` : "";
          const wrStr = today.winrate != null ? ` ${Math.round(today.winrate)}%` : "";
          els.miniStatsBtn.textContent = `今日 ${today.wins}胜${today.losses}负${tieStr}${wrStr}`;
          const tone = wrTone(today.winrate);
          if (tone) els.miniStatsBtn.classList.add(tone);
        }
      }

      els.statsTabRecent.textContent = `最近对局 (${recent.length})`;
      els.statsTabOverview.classList.toggle("active", statsActiveTab === "overview");
      els.statsTabRecent.classList.toggle("active", statsActiveTab === "recent");
      els.statsOverviewBody.hidden = statsActiveTab !== "overview";
      els.statsRecentBody.hidden = statsActiveTab !== "recent";

      const kpiCard = (label, b) => `<div class="stats-kpi-card">
      <div class="stats-kpi-label">${esc(label)}</div>
      <div class="stats-kpi-val ${wrTone(b.winrate)}">${fmtWr(b.winrate)}</div>
      <div class="stats-kpi-sub">${b.wins}胜 ${b.losses}负${b.ties ? ` ${b.ties}平` : ""}</div>
    </div>`;

      els.statsKpiGrid.innerHTML =
        kpiCard("今日胜率", today) +
        kpiCard("累计胜率", overall) +
        kpiCard("先手", bySide.first) +
        kpiCard("后手", bySide.coin);

      const renderGroupList = (title, items, nameKey) => {
        if (!items.length) {
          return `<div><div class="stats-section-title">${esc(title)}</div><div class="setup-desc">暂无对局记录</div></div>`;
        }
        const rows = items
          .slice(0, 8)
          .map(
            (it) => `<div class="stats-group-row">
            <span class="stats-group-name" title="${esc(it[nameKey])}">${esc(it[nameKey])}</span>
            <span class="stats-group-meta">${it.wins}-${it.losses} · <span class="wr ${wrTone(it.winrate)}">${fmtWr(it.winrate)}</span></span>
          </div>`
          )
          .join("");
        return `<div><div class="stats-section-title">${esc(title)}</div><div class="stats-group-grid">${rows}</div></div>`;
      };

      els.statsOverviewBody.innerHTML =
        renderGroupList("按卡组胜率", byDeck, "deckName") +
        renderGroupList("按对手职业", byOpp, "oppClassZh");

      if (!recent.length) {
        els.statsRecentBody.innerHTML = `<div class="setup-desc" style="padding:6px 2px;">暂无已记录的对局，打完一局炉石后会自动记账。</div>`;
      } else {
        els.statsRecentBody.innerHTML = recent
          .map((m) => {
            const rLabel = m.result === "win" ? "胜" : m.result === "loss" ? "负" : "平";
            const sideTxt = m.isCoin === true ? "后" : m.isCoin === false ? "先" : "";
            const oppLabel = m.oppArchetype
              ? `${m.oppClassZh || "未知"}(${m.oppArchetype})`
              : m.oppClassZh || "未知";
            return `<div class="recent-match-row">
            <div class="recent-match-main">
              <span class="result-tag ${esc(m.result)}">${rLabel}</span>
              <span class="recent-match-text" title="${esc(m.deckName)} vs ${esc(oppLabel)}">${esc(m.deckName)} <span class="vs-sep">vs</span> ${esc(oppLabel)}</span>
            </div>
            <span class="recent-match-sub">${sideTxt}${m.turns ? ` T${m.turns}` : ""} · ${fmtLocalHHMM(m.timestamp)}</span>
            <button class="match-del-btn" data-match-id="${esc(m.id)}" title="删除该局记录（如测试局）">×</button>
          </div>`;
          })
          .join("");
      }
    }

    /** 页签切换。缓存上一份 stats 以便重渲染，入口不必再递一次。 */
    function setTab(tab) {
      statsActiveTab = TABS.includes(tab) ? tab : "overview";
      if (lastStats) renderMatchStats(lastStats);
      if (typeof syncHeight === "function") syncHeight();
    }

    function getTab() {
      return statsActiveTab;
    }

    return { renderMatchStats, setTab, getTab };
  }

  return { createStatsView };
});
