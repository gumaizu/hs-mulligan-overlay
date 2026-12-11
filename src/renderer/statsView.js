"use strict";

/**
 * 战绩 / 偏差复盘渲染（D53）。
 *
 * 自带三个状态：最近一次报表、是否需要重渲染、当前激活的页签。
 * 「偏差率不许混进留法力」这条口径在本文件里只实现一次 —— 以前入口与横幅各写一份，
 * 改动时很容易只改一处。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsStatsView = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DEVIATION_KIND_LABELS = {
    pass: "空过",
    coin: "白跳币",
    trade: "该换没换",
    missed_lethal: "漏斩杀",
  };

  const TABS = ["overview", "recent", "deviation"];

  function createStatsView({ els, format, api, syncHeight, isDrawerOpen }) {
    const { esc, fmtWr, wrTone, fmtLocalHHMM } = format;

    let latestDeviation = null;
    let deviationDirty = true;
    let deviationLoading = false;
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

      els.statsTabRecent.textContent = `最近对局 (${recent.length})`;
      els.statsTabOverview.classList.toggle("active", statsActiveTab === "overview");
      els.statsTabRecent.classList.toggle("active", statsActiveTab === "recent");
      els.statsTabDeviation.classList.toggle("active", statsActiveTab === "deviation");
      els.statsOverviewBody.hidden = statsActiveTab !== "overview";
      els.statsRecentBody.hidden = statsActiveTab !== "recent";
      els.statsDeviationBody.hidden = statsActiveTab !== "deviation";
      if (statsActiveTab === "deviation" && isDrawerOpen() && deviationDirty) {
        renderDeviation();
      }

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

    function renderDeviation() {
      deviationDirty = false;
      const rep = latestDeviation;
      if (!rep || !rep.games) {
        els.statsDeviationBody.innerHTML =
          `<div class="setup-desc" style="padding:6px 2px;">暂无偏差记录。打完一局炉石后会自动按回合对齐引擎建议，赛后在这里复盘。</div>`;
        return;
      }

      const kpi = (label, val, tone, sub) => `<div class="stats-kpi-card">
      <div class="stats-kpi-label">${esc(label)}</div>
      <div class="stats-kpi-val ${tone || ""}">${esc(val)}</div>
      <div class="stats-kpi-sub">${esc(sub || "")}</div>
    </div>`;

      const withDev = rep.winrate && rep.winrate.withDev ? rep.winrate.withDev : { wins: 0, losses: 0, winrate: null };
      const withoutDev = rep.winrate && rep.winrate.withoutDev ? rep.winrate.withoutDev : { wins: 0, losses: 0, winrate: null };

      const kpiHtml = `<div class="stats-kpi-grid">
      ${kpi("偏差回合率", rep.deviationRate == null ? "—" : `${rep.deviationRate}%`, wrTone(rep.deviationRate == null ? null : 100 - rep.deviationRate), `${rep.deviatedTurns}/${rep.evaluatedTurns} 回合`)}
      ${kpi("有偏差胜率", fmtWr(withDev.winrate), wrTone(withDev.winrate), `${withDev.wins}胜 ${withDev.losses}负`)}
      ${kpi("无偏差胜率", fmtWr(withoutDev.winrate), wrTone(withoutDev.winrate), `${withoutDev.wins}胜 ${withoutDev.losses}负`)}
      ${kpi("已复盘对局", String(rep.games), "", "按回合对齐")}
    </div>`;

      const kindOrder = ["pass", "coin", "trade", "missed_lethal"];
      const kindRows = kindOrder
        .map((k) => {
          const v = (rep.byKind && rep.byKind[k]) || 0;
          return `<div class="stats-group-row">
          <span class="stats-group-name">${esc(DEVIATION_KIND_LABELS[k])}</span>
          <span class="stats-group-meta">${v} 次</span>
        </div>`;
        })
        .join("");

      // Held mana is a style marker, not a mistake — shown separately so it never
      // inflates the deviation rate.
      // 每侧独立判样本量：只要一侧不够，胜率就不出数字。3 局全输时两侧都是 0%，
      // 直接显示会让人以为「留手更差」，其实那只是样本太小。
      const held = rep.heldMana || {};
      const heldMin = Number(held.minGamesPerSide) || 5;
      const withN = Number(held.gamesWithHold) || 0;
      const withoutN = Number(held.gamesWithoutHold) || 0;
      const heldSideRow = (label, games, wr) => {
        const enough = games >= heldMin;
        return `<div class="stats-group-row"><span class="stats-group-name">${label}</span><span class="stats-group-meta">${enough ? fmtWr(wr) : "—"} · ${games} 局${enough ? "" : `（需 ${heldMin} 局）`}</span></div>`;
      };
      const heldHtml = `<div><div class="stats-section-title">留手（回合结束剩一半以上法力，不计偏差）</div>
      <div class="stats-group-grid">
        <div class="stats-group-row"><span class="stats-group-name">留手回合数</span><span class="stats-group-meta">${Number(held.turns) || 0} 回合</span></div>
        ${heldSideRow("留手对局胜率", withN, held.winrateWithHold)}
        ${heldSideRow("不留手对局胜率", withoutN, held.winrateWithoutHold)}
        ${held.sampleSufficient === false ? `<div class="stats-group-row"><span class="stats-group-name">样本不足</span><span class="stats-group-meta">${withN}/${heldMin} · ${withoutN}/${heldMin} 局</span></div>` : ""}
      </div></div>`;

      const missedRows = (rep.topMissed || []).length
        ? rep.topMissed
            .map(
              (m) => `<div class="stats-group-row">
              <span class="stats-group-name" title="${esc(m.name)}">${esc(m.name)}</span>
              <span class="stats-group-meta">${m.count} 次</span>
            </div>`
            )
            .join("")
        : `<div class="setup-desc">暂无记录</div>`;

      const recentRows = (rep.recent || []).length
        ? rep.recent
            .map((r) => {
              const rLabel = r.result === "win" ? "胜" : r.result === "loss" ? "负" : "平";
              const chips = (r.deviations || [])
                .slice(0, 4)
                .map((d) => {
                  const kinds = (d.kinds || []).map((k) => DEVIATION_KIND_LABELS[k] || k).join("/");
                  const first = (d.missed || [])[0];
                  const actual = [...(d.played || []), ...(d.heroPowerUsed ? ["英雄技能"] : [])];
                  const tip = [
                    `建议：${(d.missed || []).join("、") || "—"}`,
                    `实际：${actual.join("、") || "什么都没做"}`,
                    d.mana != null ? `费用：剩 ${d.manaLeft}/${d.mana}` : "",
                  ]
                    .filter(Boolean)
                    .join("\n");
                  return `<span class="dev-chip" title="${esc(tip)}">T${esc(d.turn)} ${esc(kinds)}${first ? `·${esc(first)}` : ""}</span>`;
                })
                .join("");
              return `<div class="dev-match-row">
              <div class="recent-match-main">
                <span class="result-tag ${esc(r.result)}">${rLabel}</span>
                <span class="recent-match-text" title="${esc(r.deckName)} vs ${esc(r.oppClassZh || "未知")}">${esc(r.deckName)} <span class="vs-sep">vs</span> ${esc(r.oppClassZh || "未知")}</span>
              </div>
              <div class="dev-chip-row">${chips || `<span class="dev-chip clean">全程贴合建议</span>`}</div>
              <span class="recent-match-sub">${r.deviatedTurns}/${r.evaluatedTurns} 回合${r.heldManaTurns ? ` · 留手 ${r.heldManaTurns}` : ""} · ${esc(fmtLocalHHMM(r.timestamp))}</span>
            </div>`;
            })
            .join("")
        : `<div class="setup-desc">暂无已复盘对局</div>`;

      els.statsDeviationBody.innerHTML =
        kpiHtml +
        `<div><div class="stats-section-title">偏差类型分布</div><div class="stats-group-grid">${kindRows}</div></div>` +
        heldHtml +
        `<div><div class="stats-section-title">最常未采纳的建议牌（参考，不计入偏差）</div><div class="stats-group-grid">${missedRows}</div></div>` +
        `<div><div class="stats-section-title">最近复盘</div>${recentRows}</div>` +
        `<div class="dev-footer"><span class="dev-hint">偏差只统计客观可判错的决策点（空过/白跳币/该换没换/漏斩杀），不包含打法风格差异；留手单独统计，不计入偏差率。</span><button class="mini-action-btn deviation-clear-btn" title="清空偏差复盘记录">清空偏差</button></div>`;
    }

    async function loadDeviationReport() {
      if (deviationLoading) return;
      deviationLoading = true;
      try {
        latestDeviation = await api.getDeviationReport();
      } catch {
        latestDeviation = null;
      } finally {
        deviationLoading = false;
      }
      deviationDirty = true;
      renderDeviation();
      syncHeight();
    }

    /** 清空偏差记录：按钮在偏差面板里，逻辑跟着面板走。 */
    async function clearDeviation() {
      try {
        latestDeviation = await api.clearDeviationLog();
      } catch {
        latestDeviation = null;
      }
      renderDeviation();
      syncHeight();
    }

    /**
     * 页签切换。缓存上一份 stats 以便重渲染，入口不必再递一次。
     * @param {"overview"|"recent"|"deviation"} tab
     */
    function setTab(tab) {
      statsActiveTab = TABS.includes(tab) ? tab : "overview";
      if (lastStats) renderMatchStats(lastStats);
      if (statsActiveTab === "deviation") loadDeviationReport();
      syncHeight();
    }

    function getTab() {
      return statsActiveTab;
    }

    function getDeviation() {
      return latestDeviation;
    }

    return {
      renderMatchStats,
      renderDeviation,
      loadDeviationReport,
      clearDeviation,
      setTab,
      getTab,
      getDeviation,
      DEVIATION_KIND_LABELS,
    };
  }

  return { createStatsView, DEVIATION_KIND_LABELS, TABS };
});
