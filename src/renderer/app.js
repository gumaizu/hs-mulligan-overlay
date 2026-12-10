"use strict";

(function () {
  const api = window.hsOverlay;
  if (!api) return;

  const $ = (id) => document.getElementById(id);

  const els = {
    miniBar: $("miniBar"),
    miniStatusDot: $("miniStatusDot"),
    miniClassDot: $("miniClassDot"),
    miniDeckName: $("miniDeckName"),
    miniExpandBtn: $("miniExpandBtn"),
    miniTacticalBadge: $("miniTacticalBadge"),
    miniStatsBtn: $("miniStatsBtn"),
    miniSetupBtn: $("miniSetupBtn"),
    miniHideBtn: $("miniHideBtn"),

    expandedPanel: $("expandedPanel"),
    deckPickerBtn: $("deckPickerBtn"),
    headerClassDot: $("headerClassDot"),
    headerDeckName: $("headerDeckName"),
    matchupBadge: $("matchupBadge"),
    autoMatchBadge: $("autoMatchBadge"),
    pinBtn: $("pinBtn"),
    statsToggleBtn: $("statsToggleBtn"),
    setupToggleBtn: $("setupToggleBtn"),
    collapseBtn: $("collapseBtn"),

    tacticalBar: $("tacticalBar"),
    tacticalPosture: $("tacticalPosture"),
    tacticalSummaryText: $("tacticalSummaryText"),
    tacticalWarnings: $("tacticalWarnings"),
    aiCoachBtn: $("aiCoachBtn"),
    tacticalStepsToggle: $("tacticalStepsToggle"),
    tacticalStepsBox: $("tacticalStepsBox"),
    tacticalStepsList: $("tacticalStepsList"),

    mismatchBanner: $("mismatchBanner"),
    mismatchText: $("mismatchText"),
    mismatchQuickSwitch: $("mismatchQuickSwitch"),

    deckPickerDrawer: $("deckPickerDrawer"),
    deckSearchInput: $("deckSearchInput"),
    refreshDataBtn: $("refreshDataBtn"),
    deckListBox: $("deckListBox"),

    setupDrawer: $("setupDrawer"),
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

    statsDrawer: $("statsDrawer"),
    statsTabOverview: $("statsTabOverview"),
    statsTabRecent: $("statsTabRecent"),
    statsTabDeviation: $("statsTabDeviation"),
    clearTodayStatsBtn: $("clearTodayStatsBtn"),
    clearAllStatsBtn: $("clearAllStatsBtn"),
    statsKpiGrid: $("statsKpiGrid"),
    statsOverviewBody: $("statsOverviewBody"),
    statsRecentBody: $("statsRecentBody"),
    statsDeviationBody: $("statsDeviationBody"),

    mulliganGrid: $("mulliganGrid"),
    stripHint: $("stripHint"),
    showGridBtn: $("showGridBtn"),
    postgameCard: $("postgameCard"),
    postgameTitle: $("postgameTitle"),
    postgameBody: $("postgameBody"),
    postgameDismissBtn: $("postgameDismissBtn"),
    idleView: $("idleView"),
    idleStatusText: $("idleStatusText"),
    idleDeckStats: $("idleDeckStats"),
    overviewColumns: $("overviewColumns"),

    footerStatusDot: $("footerStatusDot"),
    footerSyncText: $("footerSyncText"),
    footerHotkeyHint: $("footerHotkeyHint"),
    openSiteBtn: $("openSiteBtn"),
  };

  let latestState = null;
  let latestTactical = null;
  let latestAiCoach = null;
  let latestDeviation = null;
  let deviationDirty = true;
  let deviationLoading = false;
  let tacticalStepsOpen = false;
  let deckDrawerOpen = false;
  let setupDrawerOpen = false;
  let statsDrawerOpen = false;
  let statsActiveTab = "overview";
  let confirmClearTarget = null;
  let confirmClearTimer = null;
  let quickSwitchDeckCode = "";
  // 贴牌条已接管起手卡片时，用户仍可手动要求面板显示完整卡片详情；离开选牌阶段自动复位。
  let gridOverride = false;

  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }

  // D44：印刷目录索引与步骤序号统一两位补零；纯展示改动，不动任何选择器。
  function pad2(n) {
    return String(n == null ? "" : n).padStart(2, "0");
  }

  function formatBeijing(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const bj = new Date(d.getTime() + 8 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(bj.getUTCMonth() + 1)}-${p(bj.getUTCDate())} ${p(bj.getUTCHours())}:${p(bj.getUTCMinutes())}`;
  }

  function fmtImpact(val) {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return "—";
    const n = Number(val);
    return `${n > 0 ? "+" : ""}${n.toFixed(1)}pp`;
  }

  function getStatusDotClass(st) {
    if (!st) return "warn";
    if (st.game && st.game.phase === "MULLIGAN") return "mulligan";
    if (st.logConfig && !st.logConfig.configured) return "err";
    if (st.watcherStatus && st.watcherStatus.status === "watching") return "ok";
    return "warn";
  }

  function syncWindowHeight() {
    if (!latestState || latestState.mode !== "expanded") return;
    requestAnimationFrame(() => {
      const h = els.expandedPanel.scrollHeight;
      if (h > 100) {
        api.setContentHeight(h + 2);
      }
    });
  }

  function renderDeckList(filterText = "") {
    if (!latestState) return;
    const q = String(filterText || "").trim().toLowerCase();
    const decks = latestState.decks || [];
    const filtered = decks.filter((d) => {
      if (!q) return true;
      return (
        String(d.archetype || "").toLowerCase().includes(q) ||
        String(d.classZh || "").toLowerCase().includes(q) ||
        String(d.archetypeEn || "").toLowerCase().includes(q)
      );
    });

    if (filtered.length === 0) {
      els.deckListBox.innerHTML = `<div class="setup-desc" style="padding:8px;">无匹配卡组</div>`;
      return;
    }

    const colors = latestState.classColors || {};
    els.deckListBox.innerHTML = filtered
      .slice(0, 40)
      .map((d) => {
        const c = (colors[d.classZh] && colors[d.classZh].border) || "#f5c451";
        const selected = d.code === latestState.selectedDeckCode;
        return `<div class="deck-opt${selected ? " selected" : ""}" data-code="${esc(d.code)}">
          <div class="deck-opt-left">
            <span class="class-dot" style="background:${esc(c)}"></span>
            <span class="deck-opt-title">${esc(d.archetype)}</span>
            <span class="deck-opt-class">${esc(d.classZh)}</span>
          </div>
          <div class="deck-opt-right">${d.winrate != null ? d.winrate.toFixed(1) + "%" : "—"} · ${Number(d.games || 0).toLocaleString()}场</div>
        </div>`;
      })
      .join("");

    els.deckListBox.querySelectorAll(".deck-opt").forEach((node) => {
      node.addEventListener("click", async () => {
        const code = node.dataset.code;
        deckDrawerOpen = false;
        els.deckPickerDrawer.hidden = true;
        await api.selectDeck(code);
      });
    });
  }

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

  function renderSetupDrawer(st) {
    const lc = st.logConfig;
    if (!lc) {
      els.logConfigDetail.textContent = "未检测";
      els.logConfigDetail.className = "setup-desc";
    } else if (lc.configured) {
      els.logConfigDetail.textContent = `已就绪 ([Power] + [Decks] LogLevel=1) · ${lc.path}`;
      els.logConfigDetail.className = "setup-desc ok";
      els.fixLogConfigBtn.textContent = lc.fullyConfigured ? "重新校验" : "补全 Verbose";
    } else {
      els.logConfigDetail.textContent = `待补全 (${lc.missingKeys.join(", ")}) · ${lc.path}`;
      els.logConfigDetail.className = "setup-desc warn";
      els.fixLogConfigBtn.textContent = lc.powerConfigured && !lc.decksConfigured ? "一键补全 [Decks]" : "一键写入配置";
    }

    const ws = st.watcherStatus || {};
    const ds = st.decksWatcherStatus || {};
    if (ws.filePath) {
      const decksTag = ds.filePath ? "Decks.log 已连" : "等待 Decks.log";
      els.logWatchDetail.textContent = `Power.log 监听中 (${decksTag}) · ${ws.filePath}`;
      els.logWatchDetail.className = "setup-desc ok";
    } else if (ws.logsDir) {
      els.logWatchDetail.textContent = `已定位目录（等待生成日志）：${ws.logsDir}`;
      els.logWatchDetail.className = "setup-desc warn";
    } else {
      els.logWatchDetail.textContent = "未自动定位到炉石 Logs 目录，请手动选择";
      els.logWatchDetail.className = "setup-desc warn";
    }

    const ac = st.aiCoach || {};
    els.aiCoachEnabledChk.checked = ac.enabled !== false;
    els.aiCoachAutoChk.checked = ac.autoTrigger !== false;
    if (document.activeElement !== els.aiCoachUrlInput) {
      els.aiCoachUrlInput.value = ac.url || "http://127.0.0.1:11434";
    }
    if (document.activeElement !== els.aiCoachModelInput) {
      els.aiCoachModelInput.value = ac.model || "qwen2.5:7b";
    }
  }

  /**
   * 局后复盘卡片（D40）。只有 `aiCoach.postgame` 存在时才出现：
   * loading 期间给一句轻提示，ready 后按「回合号 / 建议 vs 实际 / 下次怎么办」三段渲染。
   * 模型挂了会走本地兜底（source === "local"），标题里标出来，别冒充 AI 的话。
   */
  function renderPostgame(pg) {
    if (!els.postgameCard) return;
    if (!pg || pg.mode !== "postgame") {
      els.postgameCard.classList.remove("loading");
      if (!els.postgameCard.hidden) {
        els.postgameCard.hidden = true;
        els.postgameBody.innerHTML = "";
      }
      return;
    }
    els.postgameCard.hidden = false;
    els.postgameCard.classList.toggle("loading", pg.status === "loading");
    if (pg.status === "loading") {
      els.postgameTitle.textContent = "局后复盘 · 回看中...";
      els.postgameBody.innerHTML = `<div class="postgame-hint">正在回看这局的关键回合…</div>`;
      return;
    }
    const resultZh = pg.result === "win" ? "胜" : pg.result === "loss" ? "负" : pg.result === "tie" ? "平" : "";
    const srcTag = pg.source === "local" ? " · 本地" : "";
    const sec = pg.latencyMs != null ? ` (${(Number(pg.latencyMs) / 1000).toFixed(1)}s)` : "";
    els.postgameTitle.textContent = `局后复盘${resultZh ? ` · ${resultZh}` : ""}${srcTag}${sec}`;
    const items = Array.isArray(pg.items) ? pg.items : [];
    els.postgameBody.innerHTML = items.length
      ? items
          .map(
            (it) =>
              `<div class="postgame-item">` +
              `<span class="postgame-turn" data-pad="${pad2(it.turn)}">T${esc(it.turn)}</span>` +
              `<span class="postgame-diff">${esc(it.diff)}</span>` +
              (it.takeaway ? `<span class="postgame-takeaway">${esc(it.takeaway)}</span>` : "") +
              `</div>`
          )
          .join("")
      : `<div class="postgame-hint">这局没抓到明显分歧</div>`;
  }

  function render(st) {
    if (!st) return;
    latestState = st;

    const isExpanded = st.mode === "expanded";
    els.miniBar.hidden = isExpanded;
    els.expandedPanel.hidden = !isExpanded;

    const dotClass = getStatusDotClass(st);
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
      els.matchupBadge.innerHTML = `<span>vs ${esc(game.opponentClassZh || "未知")}</span><span class="side-chip">${esc(st.mulliganAdvice.sideLabel)}</span>${wrText ? `<span>${esc(wrText)}</span>` : ""}`;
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
      renderCards(st.mulliganAdvice);
    } else {
      els.mulliganGrid.hidden = true;
      els.idleView.hidden = false;
      renderIdleOverview(st);
    }

    // Footer data status
    const ds = st.dataStatus || {};
    if (ds.loading) {
      els.footerSyncText.textContent = "正在同步 hs-mulligan.pages.dev 数据...";
    } else if (ds.error) {
      els.footerSyncText.textContent = `同步失败：${ds.error}`;
    } else {
      const bj = formatBeijing(ds.syncedAt);
      // 数据来源：本地兄弟仓库 / 云端 / 磁盘缓存
      const sourceLabel =
        ds.source === "local" ? "本地" : ds.source === "cache" ? "缓存" : ds.source === "remote" ? "云端" : "";
      const dataDate = ds.dataUpdatedAt ? formatBeijing(ds.dataUpdatedAt).slice(0, 5) : "";
      const parts = [`${ds.deckCount || 0} 套卡组`];
      if (sourceLabel) parts.push([sourceLabel, dataDate].filter(Boolean).join(" "));
      if (bj) parts.push(`同步 ${bj}`);
      if (!sourceLabel && ds.fromCache) parts.push("缓存");
      els.footerSyncText.textContent = parts.join(" · ");
      els.footerSyncText.title = ds.localFile ? `本地数据：${ds.localFile}` : "";
    }

    els.setupToggleBtn.classList.toggle("active", setupDrawerOpen);
    els.statsToggleBtn.classList.toggle("active", statsDrawerOpen);
    renderMatchStats(st.matchStats);
    if (st.aiCoach) latestAiCoach = st.aiCoach;
    renderPostgame(st.aiCoach && st.aiCoach.postgame);
    renderTactical(st.tactical);
    renderSetupDrawer(st);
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
      renderMatchStats(latestState.matchStats);
    }
    if (statsDrawerOpen && statsActiveTab === "deviation") {
      loadDeviationReport();
    }
    syncWindowHeight();
  }

  function renderTactical(tac) {
    latestTactical = tac || null;
    if (!tac || !tac.active || !tac.isMyTurn) {
      els.miniTacticalBadge.hidden = true;
      els.miniTacticalBadge.classList.remove("lethal", "suggest");
      els.tacticalBar.hidden = true;
      els.tacticalBar.classList.remove("lethal");
      els.tacticalPosture.hidden = true;
      els.tacticalPosture.textContent = "";
      els.tacticalStepsBox.hidden = true;
      els.tacticalStepsBox.classList.remove("suggest");
      els.tacticalStepsToggle.classList.remove("suggest");
      els.aiCoachBtn.hidden = true;
      tacticalStepsOpen = false;
      syncWindowHeight();
      return;
    }

    const millWarn = (tac.warnings || []).find((w) => w.code === "mill_risk");
    const miniWarnSuffix = millWarn ? ` · ${tac.handCount}张` : "";
    const sug = !tac.hasLethal ? tac.playSuggestion || null : null;

    els.miniTacticalBadge.hidden = false;
    els.miniTacticalBadge.classList.toggle("lethal", Boolean(tac.hasLethal));
    els.miniTacticalBadge.classList.toggle("suggest", Boolean(!tac.hasLethal && sug));
    if (tac.hasLethal) {
      els.miniTacticalBadge.textContent = `斩杀 ${tac.maxTotalDamage}/${tac.oppEffectiveHp}${miniWarnSuffix}`;
    } else if (sug) {
      const dmgPrefix = tac.boardFaceDamage > 0 ? `场攻${tac.boardFaceDamage} · ` : "";
      els.miniTacticalBadge.textContent = `${dmgPrefix}${sug.summary}${miniWarnSuffix}`;
    } else {
      els.miniTacticalBadge.textContent = `场攻 ${tac.boardFaceDamage}/${tac.oppEffectiveHp}${miniWarnSuffix}`;
    }

    els.tacticalBar.hidden = false;
    els.tacticalBar.classList.toggle("lethal", Boolean(tac.hasLethal));

    // D45 战术定调：只显示两字标签（保命/叫杀/抢血/运营），完整理由留在 Prompt 里。
    // 本地已算出必斩时红卡是主角，姿态标签让位，避免一个条上两个「叫杀」。
    const posture = tac.hasLethal ? null : tac.posture || null;
    if (posture && posture.label) {
      els.tacticalPosture.hidden = false;
      els.tacticalPosture.textContent = posture.label;
      els.tacticalPosture.dataset.posture = posture.code || "";
      els.tacticalPosture.title = posture.reason || "";
    } else {
      els.tacticalPosture.hidden = true;
      els.tacticalPosture.textContent = "";
      delete els.tacticalPosture.dataset.posture;
      els.tacticalPosture.removeAttribute("title");
    }
    if (tac.hasLethal) {
      const breakdown =
        tac.handAndPowerDamage > 0
          ? ` (场攻 ${tac.boardFaceDamage} + 手牌/技能 ${tac.handAndPowerDamage})`
          : "";
      els.tacticalSummaryText.textContent = `可斩杀 ${tac.maxTotalDamage} / 敌 ${tac.oppEffectiveHp}${breakdown}`;
    } else {
      const extra =
        tac.handAndPowerDamage > 0 ? ` · 含手牌/技能 ${tac.maxTotalDamage}` : "";
      const sugTxt = sug ? ` · ${sug.summary}` : "";
      els.tacticalSummaryText.textContent = `场攻 ${tac.boardFaceDamage} / 敌 ${tac.oppEffectiveHp}${extra}${sugTxt}`;
    }

    els.tacticalWarnings.innerHTML = (tac.warnings || [])
      .map(
        (w) =>
          `<span class="tactical-warning-chip ${esc(w.severity || "warn")}">${esc(w.label)}</span>`
      )
      .join("");

    const stepsToShow = tac.hasLethal
      ? tac.lethalSteps || []
      : sug && Array.isArray(sug.steps)
        ? sug.steps
        : [];
    const hasSteps = stepsToShow.length > 0;
    const isSuggestMode = !tac.hasLethal && Boolean(sug);

    els.tacticalStepsToggle.hidden = !hasSteps;
    els.tacticalStepsToggle.classList.toggle("suggest", isSuggestMode);
    els.tacticalStepsBox.classList.toggle("suggest", isSuggestMode);
    const coachEnabled = !latestAiCoach || latestAiCoach.enabled !== false;
    els.aiCoachBtn.hidden = Boolean(tac.hasLethal) || !coachEnabled;

    if (hasSteps) {
      if (tac.hasLethal) {
        els.tacticalStepsToggle.textContent = tacticalStepsOpen ? "收起步骤" : "查看步骤";
      } else {
        els.tacticalStepsToggle.textContent = tacticalStepsOpen ? "收起建议" : "出牌建议";
      }
      els.tacticalStepsBox.hidden = !tacticalStepsOpen;
      const contextHtml = tac.boardContext
        ? `<div class="tactical-context">${esc(tac.boardContext)}</div>`
        : "";
      const reasonHtml =
        isSuggestMode && sug.reason
          ? `<div class="tactical-reason">思路：${esc(sug.reason)}</div>`
          : "";
      els.tacticalStepsList.innerHTML =
        contextHtml +
        reasonHtml +
        stepsToShow
          .map(
            (step, i) =>
              `<div class="tactical-step-item"><span class="tactical-step-idx">${pad2(i + 1)}</span><span>${esc(step)}</span></div>`
          )
          .join("");
    } else {
      tacticalStepsOpen = false;
      els.tacticalStepsBox.hidden = true;
    }

    syncAiCoachBtn(latestAiCoach);
    syncWindowHeight();
  }

  function syncAiCoachBtn(coach) {
    latestAiCoach = coach || latestAiCoach;
    const c = latestAiCoach;
    const tac = latestTactical;
    const enabled = !c || c.enabled !== false;
    els.aiCoachBtn.hidden = !tac || !tac.active || !tac.isMyTurn || Boolean(tac.hasLethal) || !enabled;
    els.aiCoachBtn.textContent = c && c.status === "loading" ? "思考中..." : "AI教练";
  }

  function fmtWr(wr) {
    return wr != null && Number.isFinite(Number(wr)) ? `${Number(wr).toFixed(0)}%` : "—";
  }

  function wrTone(wr) {
    if (wr == null || !Number.isFinite(Number(wr))) return "";
    if (Number(wr) >= 52) return "good";
    if (Number(wr) < 48) return "bad";
    return "";
  }

  function fmtLocalHHMM(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function renderMatchStats(stats) {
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
    if (statsActiveTab === "deviation" && statsDrawerOpen && deviationDirty) {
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

  const DEVIATION_KIND_LABELS = {
    pass: "空过",
    coin: "白跳币",
    trade: "该换没换",
    missed_lethal: "漏斩杀",
  };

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
    syncWindowHeight();
  }

  // Event bindings
  els.miniExpandBtn.addEventListener("click", () => api.setMode("expanded"));
  els.miniTacticalBadge.addEventListener("click", async () => {
    if (
      latestTactical &&
      (latestTactical.hasLethal ||
        (latestTactical.playSuggestion &&
          Array.isArray(latestTactical.playSuggestion.steps) &&
          latestTactical.playSuggestion.steps.length > 0))
    ) {
      tacticalStepsOpen = true;
      renderTactical(latestTactical);
    }
    await api.setMode("expanded");
    syncWindowHeight();
  });
  els.tacticalStepsToggle.addEventListener("click", () => {
    tacticalStepsOpen = !tacticalStepsOpen;
    if (latestTactical) {
      renderTactical(latestTactical);
    }
  });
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

  els.statsTabOverview.addEventListener("click", () => {
    statsActiveTab = "overview";
    if (latestState) renderMatchStats(latestState.matchStats);
    syncWindowHeight();
  });

  els.statsTabRecent.addEventListener("click", () => {
    statsActiveTab = "recent";
    if (latestState) renderMatchStats(latestState.matchStats);
    syncWindowHeight();
  });

  els.statsTabDeviation.addEventListener("click", () => {
    statsActiveTab = "deviation";
    if (latestState) renderMatchStats(latestState.matchStats);
    loadDeviationReport();
  });

  els.statsDeviationBody.addEventListener("click", async (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest(".deviation-clear-btn") : null;
    if (!btn) return;
    btn.disabled = true;
    try {
      latestDeviation = await api.clearDeviationLog();
    } catch {
      latestDeviation = null;
    }
    renderDeviation();
    syncWindowHeight();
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
    api.onTactical((tac) => renderTactical(tac));
  }
  if (typeof api.onAiCoach === "function") {
    api.onAiCoach((coach) => {
      syncAiCoachBtn(coach);
      // 局后复盘只走这条通道（局中教练状态与它同包），到货后重算窗口高度
      renderPostgame(coach && coach.postgame);
      syncWindowHeight();
    });
  }
  api.getState().then((st) => render(st));
})();
