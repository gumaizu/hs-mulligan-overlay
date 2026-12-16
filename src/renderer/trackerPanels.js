"use strict";

/**
 * 记牌窗面板接线（D73）：视图切换 + 战绩 + 设置 + 卡组切换。
 *
 * 主悬浮窗下线后，这三块搬到我方记牌窗。为了不把 `tracker.js` 顶过 20KB 硬线，
 * 面板相关的 DOM 查找、子视图装配与事件绑定全部收在这里，`tracker.js` 只负责
 * 「创建 → 转发面板状态 → 把高度算进 syncHeight」。
 *
 * 视图切换只切 `hidden`：牌库列表与 AI 教练卡始终留在 DOM 里，来回切不会丢状态。
 */
(function () {
  const $ = (id) => document.getElementById(id);

  window.createTrackerPanel = function createTrackerPanel({ format, api, syncHeight, doc }) {
    const els = {
      nav: $("trackerViewNav"),
      tabDeck: $("viewTabDeck"),
      tabStats: $("viewTabStats"),
      tabSetup: $("viewTabSetup"),
      viewDeck: $("trackerViewDeck"),
      viewStats: $("trackerViewStats"),
      viewSetup: $("trackerViewSetup"),
      mismatchBanner: $("mismatchBanner"),
      mismatchText: $("mismatchText"),
      mismatchQuickSwitch: $("mismatchQuickSwitch"),
      // 战绩
      miniStatsBtn: null,
      statsTabOverview: $("statsTabOverview"),
      statsTabRecent: $("statsTabRecent"),
      statsKpiGrid: $("statsKpiGrid"),
      statsOverviewBody: $("statsOverviewBody"),
      statsRecentBody: $("statsRecentBody"),
      clearTodayStatsBtn: $("clearTodayStatsBtn"),
      clearAllStatsBtn: $("clearAllStatsBtn"),
      // 战绩 · 离线复盘（D74）
      auditReplayBtn: $("auditReplayBtn"),
      auditToggleBtn: $("auditToggleBtn"),
      auditStatus: $("auditStatus"),
      auditResult: $("auditResult"),
      auditSummary: $("auditSummary"),
      auditIssues: $("auditIssues"),
      // 赛后上帝视角复盘（独立卡片，所有视图可见）
      hindsightReviewCard: $("hindsightReviewCard"),
      // 设置
      deckPickerBtn: $("deckPickerBtn"),
      deckPickerClassDot: $("deckPickerClassDot"),
      deckPickerName: $("deckPickerName"),
      deckPickerDrawer: $("deckPickerDrawer"),
      deckSearchInput: $("deckSearchInput"),
      deckListBox: $("deckListBox"),
      refreshDataBtn: $("refreshDataBtn"),
      logConfigDetail: $("logConfigDetail"),
      fixLogConfigBtn: $("fixLogConfigBtn"),
      logWatchDetail: $("logWatchDetail"),
      chooseLogsDirBtn: $("chooseLogsDirBtn"),
      aiCoachHealthText: $("aiCoachHealthText"),
      aiCoachEnabledChk: $("aiCoachEnabledChk"),
      aiCoachAutoChk: $("aiCoachAutoChk"),
      aiCoachUrlInput: $("aiCoachUrlInput"),
      aiCoachModelInput: $("aiCoachModelInput"),
      aiCoachSaveBtn: $("aiCoachSaveBtn"),
      aiCoachTestBtn: $("aiCoachTestBtn"),
    };

    const VIEWS = ["deck", "stats", "setup"];
    let view = "deck";
    let latestPanel = null;
    let deckDrawerOpen = false;
    let quickSwitchDeckCode = "";
    let confirmClearTarget = null;
    let confirmClearTimer = null;

    const stats = window.HsStatsView.createStatsView({ els, format, syncHeight });
    const audit = window.HsAuditView.createAuditView({ els, format });
    const hindsight = window.HsHindsightReviewView.createHindsightReviewView({ doc, syncHeight });
    const setup = window.HsSetupView.createSetupView({ els, doc });
    const deck = window.HsDeckPicker.createDeckPicker({
      els,
      format,
      onDeckPicked: async (code) => {
        deckDrawerOpen = false;
        els.deckPickerDrawer.hidden = true;
        await api.selectDeck(code);
        syncHeight();
      },
    });

    function setView(next) {
      view = VIEWS.includes(next) ? next : "deck";
      els.tabDeck.classList.toggle("active", view === "deck");
      els.tabStats.classList.toggle("active", view === "stats");
      els.tabSetup.classList.toggle("active", view === "setup");
      els.viewDeck.hidden = view !== "deck";
      els.viewStats.hidden = view !== "stats";
      els.viewSetup.hidden = view !== "setup";
      if (view === "stats" && latestPanel) stats.renderMatchStats(latestPanel.matchStats);
      if (view === "setup" && api.inspectLogConfig) api.inspectLogConfig();
      syncHeight();
    }

    function renderPanel(st) {
      if (!st) return;
      latestPanel = st;
      hindsight.render(st.postGameReview || null);
      stats.renderMatchStats(st.matchStats);
      setup.renderSetup(st);
      deck.renderDeckPill(st);
      quickSwitchDeckCode = deck.renderMismatch(st);
      if (deckDrawerOpen) deck.renderDeckList(st, els.deckSearchInput.value);
    }

    function resetClearConfirm() {
      if (confirmClearTimer) {
        clearTimeout(confirmClearTimer);
        confirmClearTimer = null;
      }
      confirmClearTarget = null;
      els.clearTodayStatsBtn.textContent = "清空今日";
      els.clearTodayStatsBtn.classList.remove("confirming");
      els.clearAllStatsBtn.textContent = "清空全部";
      els.clearAllStatsBtn.classList.remove("confirming");
    }

    function bind() {
      els.tabDeck.addEventListener("click", () => setView("deck"));
      els.tabStats.addEventListener("click", () => setView("stats"));
      els.tabSetup.addEventListener("click", () => setView("setup"));

      els.deckPickerBtn.addEventListener("click", () => {
        deckDrawerOpen = !deckDrawerOpen;
        els.deckPickerDrawer.hidden = !deckDrawerOpen;
        if (deckDrawerOpen && latestPanel) {
          deck.renderDeckList(latestPanel, els.deckSearchInput.value);
          setTimeout(() => els.deckSearchInput.focus(), 20);
        }
        syncHeight();
      });
      els.deckSearchInput.addEventListener("input", () => {
        if (latestPanel) deck.renderDeckList(latestPanel, els.deckSearchInput.value);
      });
      els.mismatchQuickSwitch.addEventListener("click", async () => {
        if (quickSwitchDeckCode) await api.selectDeck(quickSwitchDeckCode);
      });

      els.refreshDataBtn.addEventListener("click", async () => {
        els.refreshDataBtn.disabled = true;
        els.refreshDataBtn.textContent = "刷新中";
        try {
          await api.refreshData();
        } finally {
          els.refreshDataBtn.disabled = false;
          els.refreshDataBtn.textContent = "刷新";
        }
      });

      els.statsTabOverview.addEventListener("click", () => stats.setTab("overview"));
      els.statsTabRecent.addEventListener("click", () => stats.setTab("recent"));
      els.auditReplayBtn.addEventListener("click", async () => {
        audit.renderLoading();
        syncHeight();
        try {
          const res = await api.auditReplay();
          audit.renderResult(res);
        } catch {
          audit.renderMessage("复盘失败：主进程没有响应。");
        }
        syncHeight();
      });
      els.auditToggleBtn.addEventListener("click", () => {
        audit.toggle();
        syncHeight();
      });
      els.statsRecentBody.addEventListener("click", async (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest(".match-del-btn") : null;
        if (!btn || !btn.dataset.matchId) return;
        await api.deleteMatch(btn.dataset.matchId);
      });

      els.clearTodayStatsBtn.addEventListener("click", async () => {
        if (confirmClearTarget === "today") {
          resetClearConfirm();
          await api.clearTodayMatches();
          return;
        }
        resetClearConfirm();
        confirmClearTarget = "today";
        els.clearTodayStatsBtn.textContent = "确认清空今日?";
        els.clearTodayStatsBtn.classList.add("confirming");
        confirmClearTimer = setTimeout(resetClearConfirm, 3000);
      });
      els.clearAllStatsBtn.addEventListener("click", async () => {
        if (confirmClearTarget === "all") {
          resetClearConfirm();
          await api.clearAllMatches();
          return;
        }
        resetClearConfirm();
        confirmClearTarget = "all";
        els.clearAllStatsBtn.textContent = "确认清空全部?";
        els.clearAllStatsBtn.classList.add("confirming");
        confirmClearTimer = setTimeout(resetClearConfirm, 3000);
      });

      els.fixLogConfigBtn.addEventListener("click", async () => {
        await api.fixLogConfig();
      });
      els.chooseLogsDirBtn.addEventListener("click", async () => {
        await api.chooseLogsDir();
      });

      if (els.aiCoachSaveBtn) {
        els.aiCoachSaveBtn.addEventListener("click", async () => {
          els.aiCoachSaveBtn.textContent = "已保存";
          await api.updateAiCoachConfig({
            enabled: els.aiCoachEnabledChk.checked,
            autoTrigger: els.aiCoachAutoChk.checked,
            url: els.aiCoachUrlInput.value,
            model: els.aiCoachModelInput.value,
          });
          setTimeout(() => {
            els.aiCoachSaveBtn.textContent = "保存";
          }, 1000);
        });
      }
      if (els.aiCoachTestBtn) {
        els.aiCoachTestBtn.addEventListener("click", async () => {
          els.aiCoachHealthText.textContent = "检测中...";
          els.aiCoachHealthText.className = "setup-health-pill";
          await api.updateAiCoachConfig({
            enabled: els.aiCoachEnabledChk.checked,
            autoTrigger: els.aiCoachAutoChk.checked,
            url: els.aiCoachUrlInput.value,
            model: els.aiCoachModelInput.value,
          });
          const res = await api.checkAiCoachHealth();
          if (res && res.ok) {
            els.aiCoachHealthText.textContent = res.hasModel ? `已就绪 (${res.latencyMs}ms)` : "在线(缺模型)";
            els.aiCoachHealthText.className = res.hasModel ? "setup-health-pill ok" : "setup-health-pill";
          } else {
            els.aiCoachHealthText.textContent = "未启动";
            els.aiCoachHealthText.className = "setup-health-pill";
          }
        });
      }
    }

    /** 导航条 + 错配横幅的高度（牌库视图里 syncHeight 也要算进去）。 */
    function measureChrome() {
      const navH = els.nav && !els.nav.hidden ? els.nav.offsetHeight || 0 : 0;
      const bannerH = els.mismatchBanner && !els.mismatchBanner.hidden ? els.mismatchBanner.offsetHeight || 0 : 0;
      const reviewH =
        els.hindsightReviewCard && !els.hindsightReviewCard.hidden ? els.hindsightReviewCard.offsetHeight || 0 : 0;
      return navH + bannerH + reviewH;
    }

    /** 战绩 / 设置视图的内容高度（牌库视图走 tracker.js 自己的分项累加）。 */
    function measureBody() {
      const el = view === "stats" ? els.viewStats : els.viewSetup;
      return Math.min(el.scrollHeight || 0, 900);
    }

    bind();
    return { setView, getView: () => view, renderPanel, measureChrome, measureBody, els };
  };
})();
