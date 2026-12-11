"use strict";

/**
 * 渲染入口（D53）：只做「取 DOM → 装配子模块 → 绑定事件 → 分发状态」。
 *
 * 具体怎么画已经各自成块：
 *   format.js      纯格式化（零 DOM，可在 Node 里直测）
 *   domRefs.js     DOM 节点表（id → 节点，收在一处）
 *   mulliganView   起手卡片 / 空闲总览
 *   tacticalView   战术横幅 / 姿态 / 斩杀摘要 / 步骤抽屉
 *   statsView      战绩 / 偏差复盘
 *   panelViews     卡组抽屉 / 设置抽屉 / 局后复盘卡
 *
 * 依赖方向单向：入口 → 子模块。子模块不认识 `app.js`，也不互相 require。
 */
(function () {
  const api = window.hsOverlay;
  if (!api) return;

  const format = window.HsFormat;
  const els = window.HsDomRefs.collectEls(document);

  let latestState = null;
  let deckDrawerOpen = false;
  let setupDrawerOpen = false;
  let statsDrawerOpen = false;
  let confirmClearTarget = null;
  let confirmClearTimer = null;
  let quickSwitchDeckCode = "";
  // 贴牌条已接管起手卡片时，用户仍可手动要求面板显示完整卡片详情；离开选牌阶段自动复位。
  let gridOverride = false;

  function syncWindowHeight() {
    if (!latestState || latestState.mode !== "expanded") return;
    requestAnimationFrame(() => {
      const h = els.expandedPanel.scrollHeight;
      if (h > 100) {
        api.setContentHeight(h + 2);
      }
    });
  }

  const mulligan = window.HsMulliganView.createMulliganView({ els, format });
  const tactical = window.HsTacticalView.createTacticalView({ els, format, syncHeight: syncWindowHeight });
  const stats = window.HsStatsView.createStatsView({
    els,
    format,
    api,
    syncHeight: syncWindowHeight,
    isDrawerOpen: () => statsDrawerOpen,
  });
  const panels = window.HsPanelViews.createPanelViews({
    els,
    format,
    api,
    doc: document,
    onDeckPicked: async (code) => {
      deckDrawerOpen = false;
      els.deckPickerDrawer.hidden = true;
      await api.selectDeck(code);
    },
  });

  const renderDeckList = (filterText) => panels.renderDeckList(latestState, filterText);

  function render(st) {
    if (!st) return;
    latestState = st;

    const isExpanded = st.mode === "expanded";
    els.miniBar.hidden = isExpanded;
    els.expandedPanel.hidden = !isExpanded;

    const dotClass = format.getStatusDotClass(st);
    els.miniStatusDot.className = `status-dot ${dotClass}`;
    els.footerStatusDot.className = `status-dot ${dotClass}`;

    const deckMeta = st.selectedDeckMeta;
    const deckLabel = deckMeta ? deckMeta.archetype : st.dataStatus.loading ? "加载卡组..." : "未选卡组";
    const classColor =
      deckMeta && st.classColors && st.classColors[deckMeta.classZh]
        ? st.classColors[deckMeta.classZh].border
        : "#f5c451";

    els.miniClassDot.style.background = classColor;
    els.headerClassDot.style.background = classColor;
    els.miniDeckName.textContent =
      st.game && st.game.phase === "MULLIGAN" && st.game.opponentClassZh
        ? `选牌中 · vs ${st.game.opponentClassZh}`
        : deckLabel;
    els.headerDeckName.textContent = deckLabel;

    els.pinBtn.classList.toggle("active", Boolean(st.pinned));
    els.footerHotkeyHint.textContent = `${st.hotkey || "Alt+M"} 切换`;

    // Matchup badge
    const game = st.game || {};
    if (game.phase === "MULLIGAN" && st.mulliganAdvice) {
      const ms = st.mulliganAdvice.matchupSummary;
      const wrText =
        ms && ms.sideWinrate != null
          ? `胜率 ${ms.sideWinrate.toFixed(1)}%`
          : ms && ms.winrate != null
            ? `胜率 ${ms.winrate.toFixed(1)}%`
            : "";
      els.matchupBadge.hidden = false;
      els.matchupBadge.innerHTML = `<span>vs ${format.esc(game.opponentClassZh || "未知")}</span><span class="side-chip">${format.esc(st.mulliganAdvice.sideLabel)}</span>${wrText ? `<span>${format.esc(wrText)}</span>` : ""}`;
    } else {
      els.matchupBadge.hidden = true;
    }

    // Auto-match badge (avoid repeating deck archetype already shown in deck pill)
    if (st.autoMatch && st.autoMatch.label) {
      els.autoMatchBadge.hidden = false;
      let shortAuto = st.autoMatch.label;
      if (st.autoMatch.overlap != null && st.autoMatch.total != null) {
        shortAuto = `自动 ${st.autoMatch.overlap}/${st.autoMatch.total}`;
      } else if (st.autoMatch.source === "power_fallback") {
        shortAuto = "兜底匹配";
      }
      els.autoMatchBadge.textContent = shortAuto;
      els.autoMatchBadge.title = st.autoMatch.userDeckName
        ? `识别自 Decks.log「${st.autoMatch.userDeckName}」· ${st.autoMatch.label}`
        : st.autoMatch.label;
      els.autoMatchBadge.classList.toggle("fallback", st.autoMatch.source === "power_fallback");
    } else {
      els.autoMatchBadge.hidden = true;
    }

    // Class mismatch banner
    const friendlyClass = game.friendlyClassZh;
    if (friendlyClass && deckMeta && friendlyClass !== deckMeta.classZh) {
      const sameClassDecks = (st.decks || []).filter((d) => d.classZh === friendlyClass);
      quickSwitchDeckCode = sameClassDecks[0] ? sameClassDecks[0].code : "";
      els.mismatchText.textContent = `当前对局我方为「${friendlyClass}」，与已选卡组「${deckMeta.archetype}」职业不一致`;
      els.mismatchQuickSwitch.hidden = !quickSwitchDeckCode;
      els.mismatchBanner.hidden = false;
    } else {
      els.mismatchBanner.hidden = true;
    }

    // Main content: Mulligan cards or Idle overview
    const isMulligan =
      game.phase === "MULLIGAN" && st.mulliganAdvice && st.mulliganAdvice.cards.length > 0;
    // 贴牌条已经在卡上显示了留/换与增益，面板再渲染一遍就是同一批数据重复出现。
    // 只在起手阶段去重（发现没有面板对应 UI），且条真的在显示（关掉开关 / 无数据时照常渲染）。
    const stripCoversCards = Boolean(
      isMulligan && st.slotStrip && st.slotStrip.showing && st.slotStrip.kind === "mulligan"
    );
    if (game.phase !== "MULLIGAN") gridOverride = false;
    const hideGrid = stripCoversCards && !gridOverride;

    els.stripHint.hidden = !hideGrid;
    if (hideGrid) {
      els.mulliganGrid.hidden = true;
      // 连 DOM 一起清掉：留着旧节点会继续挂懒加载的卡图，也容易让人以为面板没去重。
      els.mulliganGrid.innerHTML = "";
      els.idleView.hidden = true;
    } else if (isMulligan) {
      els.mulliganGrid.hidden = false;
      els.idleView.hidden = true;
      mulligan.renderCards(st.mulliganAdvice);
    } else {
      els.mulliganGrid.hidden = true;
      els.idleView.hidden = false;
      mulligan.renderIdleOverview(st);
    }

    // Footer data status
    const ds = st.dataStatus || {};
    if (ds.loading) {
      els.footerSyncText.textContent = "正在同步 hs-mulligan.pages.dev 数据...";
    } else if (ds.error) {
      els.footerSyncText.textContent = `同步失败：${ds.error}`;
    } else {
      const bj = format.formatBeijing(ds.syncedAt);
      // 数据来源：本地兄弟仓库 / 云端 / 磁盘缓存
      const sourceLabel =
        ds.source === "local" ? "本地" : ds.source === "cache" ? "缓存" : ds.source === "remote" ? "云端" : "";
      const dataDate = ds.dataUpdatedAt ? format.formatBeijing(ds.dataUpdatedAt).slice(0, 5) : "";
      const parts = [`${ds.deckCount || 0} 套卡组`];
      if (sourceLabel) parts.push([sourceLabel, dataDate].filter(Boolean).join(" "));
      if (bj) parts.push(`同步 ${bj}`);
      if (!sourceLabel && ds.fromCache) parts.push("缓存");
      els.footerSyncText.textContent = parts.join(" · ");
      els.footerSyncText.title = ds.localFile ? `本地数据：${ds.localFile}` : "";
    }

    els.setupToggleBtn.classList.toggle("active", setupDrawerOpen);
    els.statsToggleBtn.classList.toggle("active", statsDrawerOpen);
    stats.renderMatchStats(st.matchStats);
    if (st.aiCoach) tactical.setCoach(st.aiCoach);
    panels.renderPostgame(st.aiCoach && st.aiCoach.postgame);
    tactical.renderTactical(st.tactical);
    panels.renderSetupDrawer(st);
    if (deckDrawerOpen) {
      renderDeckList(els.deckSearchInput.value);
    }
    syncWindowHeight();
  }

  function setOpenDrawer(target) {
    deckDrawerOpen = target === "deck";
    setupDrawerOpen = target === "setup";
    statsDrawerOpen = target === "stats";
    els.deckPickerDrawer.hidden = !deckDrawerOpen;
    els.setupDrawer.hidden = !setupDrawerOpen;
    els.statsDrawer.hidden = !statsDrawerOpen;
    els.setupToggleBtn.classList.toggle("active", setupDrawerOpen);
    els.statsToggleBtn.classList.toggle("active", statsDrawerOpen);
    if (deckDrawerOpen && latestState) {
      renderDeckList(els.deckSearchInput.value);
      setTimeout(() => els.deckSearchInput.focus(), 20);
    }
    if (setupDrawerOpen) {
      api.inspectLogConfig();
    }
    if (statsDrawerOpen && latestState) {
      stats.renderMatchStats(latestState.matchStats);
    }
    if (statsDrawerOpen && stats.getTab() === "deviation") {
      stats.loadDeviationReport();
    }
    syncWindowHeight();
  }

  // Event bindings
  els.miniExpandBtn.addEventListener("click", () => api.setMode("expanded"));
  els.miniTacticalBadge.addEventListener("click", async () => {
    tactical.openStepsForCurrent();
    await api.setMode("expanded");
    syncWindowHeight();
  });
  els.tacticalStepsToggle.addEventListener("click", () => tactical.toggleSteps());
  els.aiCoachBtn.addEventListener("click", async () => {
    if (typeof api.requestAiCoach === "function") {
      await api.requestAiCoach();
    }
  });
  els.showGridBtn.addEventListener("click", () => {
    gridOverride = true;
    if (latestState) render(latestState);
  });
  els.miniStatsBtn.addEventListener("click", async () => {
    setOpenDrawer("stats");
    await api.setMode("expanded");
    syncWindowHeight();
  });
  els.miniSetupBtn.addEventListener("click", async () => {
    setOpenDrawer("setup");
    await api.setMode("expanded");
    syncWindowHeight();
  });
  els.miniHideBtn.addEventListener("click", () => api.hideWindow());

  els.collapseBtn.addEventListener("click", () => api.setMode("mini"));
  els.pinBtn.addEventListener("click", () => api.togglePin());

  if (els.postgameDismissBtn) {
    els.postgameDismissBtn.addEventListener("click", () => {
      // 先本地收起再通知主进程：主进程会顺手把窗口缩回迷你条
      els.postgameCard.hidden = true;
      els.postgameBody.innerHTML = "";
      if (typeof api.dismissPostgame === "function") api.dismissPostgame().catch(() => {});
    });
  }

  els.deckPickerBtn.addEventListener("click", () => {
    setOpenDrawer(deckDrawerOpen ? null : "deck");
  });

  els.deckSearchInput.addEventListener("input", () => {
    renderDeckList(els.deckSearchInput.value);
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

  els.setupToggleBtn.addEventListener("click", () => {
    setOpenDrawer(setupDrawerOpen ? null : "setup");
  });

  els.statsToggleBtn.addEventListener("click", () => {
    setOpenDrawer(statsDrawerOpen ? null : "stats");
  });

  els.statsTabOverview.addEventListener("click", () => stats.setTab("overview"));
  els.statsTabRecent.addEventListener("click", () => stats.setTab("recent"));
  els.statsTabDeviation.addEventListener("click", () => stats.setTab("deviation"));

  els.statsDeviationBody.addEventListener("click", async (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest(".deviation-clear-btn") : null;
    if (!btn) return;
    btn.disabled = true;
    await stats.clearDeviation();
  });

  els.statsRecentBody.addEventListener("click", async (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest(".match-del-btn") : null;
    if (!btn || !btn.dataset.matchId) return;
    await api.deleteMatch(btn.dataset.matchId);
  });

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

  if (els.aiCoachSaveBtn && typeof api.updateAiCoachConfig === "function") {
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

  if (els.aiCoachTestBtn && typeof api.checkAiCoachHealth === "function") {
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

  els.mismatchQuickSwitch.addEventListener("click", async () => {
    if (quickSwitchDeckCode) {
      await api.selectDeck(quickSwitchDeckCode);
    }
  });

  els.openSiteBtn.addEventListener("click", () => {
    api.openExternal((latestState && latestState.siteOrigin) || "https://hs-mulligan.pages.dev/");
  });

  api.onState((st) => render(st));
  if (typeof api.onTactical === "function") {
    api.onTactical((tac) => tactical.renderTactical(tac));
  }
  if (typeof api.onAiCoach === "function") {
    api.onAiCoach((coach) => {
      tactical.syncAiCoachBtn(coach);
      // 局后复盘只走这条通道（局中教练状态与它同包），到货后重算窗口高度
      panels.renderPostgame(coach && coach.postgame);
      syncWindowHeight();
    });
  }
  api.getState().then((st) => render(st));
})();
