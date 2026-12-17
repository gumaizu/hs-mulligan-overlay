"use strict";

(function () {
  const api = window.hsOverlay;
  if (!api) return;

  const params = new URLSearchParams(window.location.search);
  const side = params.get("side") === "opponent" ? "opponent" : "player";

  const $ = (id) => document.getElementById(id);
  const els = {
    root: $("trackerRoot"),
    classDot: $("trackerClassDot"),
    title: $("trackerTitle"),
    deckSub: $("trackerDeckSub"),
    lockBtn: $("lockBtn"),
    hideBtn: $("hideBtn"),
    summary: $("trackerSummary"),
    coachCard: $("trackerCoachCard"),
    mulliganMetaCard: $("mulliganMetaCard"),
    oppRadarBar: $("oppRadarBar"),
    oppHandBar: $("oppHandBar"),
    oppPredictBar: $("oppPredictBar"),
    oppSecretBar: $("oppSecretBar"),
    list: $("trackerList"),
    oppPlayedBar: $("oppPlayedBar"),
    oppPlayedTitle: $("oppPlayedTitle"),
    oppPlayedCaret: $("oppPlayedCaret"),
    oppThreatsPanel: $("oppThreatsPanel"),
    oppThreatsToggle: $("oppThreatsToggle"),
    oppThreatsTitle: $("oppThreatsTitle"),
    oppThreatsCaret: $("oppThreatsCaret"),
    oppThreatsBody: $("oppThreatsBody"),
    hotkeyText: $("trackerHotkeyText"),
    modeTag: $("trackerModeTag"),
    viewNav: $("trackerViewNav"),
  };

  let threatsCollapsed = false;
  let playedCollapsed = true;
  let latestTactical = null;
  let latestAiCoach = null;
  let latestBoardSnapshot = null;
  let lastCoachFlashKey = "";

  // D73：我方记牌窗是唯一控制面板（战绩 / 设置 / 卡组切换）；对手侧不挂这套。
  const panel =
    side === "player" && typeof window.createTrackerPanel === "function"
      ? window.createTrackerPanel({
          format: window.HsFormat,
          api,
          doc: document,
          syncHeight: () => syncHeight(),
        })
      : null;

  function renderCoachCard() {
    if (typeof window.renderTrackerCoachCard === "function") {
      lastCoachFlashKey = window.renderTrackerCoachCard({
        cardEl: els.coachCard,
        side,
        tac: latestTactical,
        coach: latestAiCoach,
        lastFlashKey: lastCoachFlashKey,
      });
    }
    if (window.HsCoachGuardBar && typeof window.HsCoachGuardBar.decorate === "function") {
      window.HsCoachGuardBar.decorate(els.coachCard, latestAiCoach, latestBoardSnapshot);
    }
  }

  function renderMetaCard(meta) {
    if (typeof window.renderMulliganMetaCard === "function") {
      window.renderMulliganMetaCard(els.mulliganMetaCard, meta || null);
    }
  }

  function renderRadarBar(radar) {
    if (typeof window.renderOpponentRadarBar === "function") {
      window.renderOpponentRadarBar(els.oppRadarBar, radar || null);
    }
  }

  const { esc, renderCardRows, renderThreatRows } = window.HsTrackerRows;
  const {
    buildSecretsHtml,
    buildOppHandBarHtml,
    formatOppSummaryHtml,
    formatPlayerSummary,
  } = window.HsTrackerHelpers;

  function renderSecrets(secrets) {
    const html = buildSecretsHtml(secrets, esc);
    els.oppSecretBar.hidden = !html;
    els.oppSecretBar.innerHTML = html;
  }

  function renderPrediction(prediction, opp) {
    const pool = opp && opp.unseenPool ? opp.unseenPool : null;
    const discard = opp && Number(opp.discardCount) > 0 ? Number(opp.discardCount) : 0;
    const poolHtml = pool
      ? `<div class="predict-pool-row" title="未露面 = 身份未知的手牌 + 牌库；含所有牌，不只威胁牌">未露面 ${esc(
          pool.total
        )} 张 = 手 ${esc(pool.hand)} · 库 ${esc(pool.deck)}${
          discard > 0 ? ` · 已弃/爆 ${esc(discard)}` : ""
        }</div>`
      : "";

    if (!prediction || prediction.status === "waiting") {
      els.oppPredictBar.hidden = false;
      els.oppPredictBar.innerHTML = `<div class="predict-wait">等待对手出牌识别形态...</div>`;
      els.oppThreatsPanel.hidden = true;
      return;
    }

    if (prediction.status !== "matched" || !prediction.best) {
      els.oppPredictBar.hidden = false;
      els.oppPredictBar.innerHTML = `<div class="predict-wait">暂未匹配到标准形态 (已出 ${esc(prediction.totalRevealed || 0)} 张)</div>`;
      els.oppThreatsPanel.hidden = true;
      return;
    }

    const b = prediction.best;
    const confClass = b.confidence === "high" ? "high" : b.confidence === "medium" ? "medium" : "low";
    const upperBound = Boolean(b.upperBound);
    const lowTag = b.lowConfidence ? `<span class="predict-low">低置信</span>` : "";
    const secHtml = prediction.secondary
      ? `<div class="predict-sec-row">次选：${esc(prediction.secondary.archetype)} (${esc(prediction.secondary.hits)}/${esc(prediction.secondary.totalRevealed)})</div>`
      : "";

    els.oppPredictBar.hidden = false;
    els.oppPredictBar.innerHTML = `
      <div class="predict-main-row">
        <span class="predict-label">推测 · 按${esc(b.archetype)}构筑</span>
        <span class="predict-badge ${confClass}">${esc(b.hits)}/${esc(b.totalRevealed)}</span>
        ${lowTag}
      </div>
      ${secHtml}
      ${poolHtml}
    `;

    const keyCards = prediction.keyCards || [];
    if (keyCards.length > 0) {
      els.oppThreatsPanel.hidden = false;
      const hidden = Number(prediction.hiddenCount || 0);
      els.oppThreatsTitle.textContent = `防解牌 / 关键牌 (${keyCards.length}${hidden > 0 ? `+${hidden}` : ""})`;
      els.oppThreatsCaret.textContent = threatsCollapsed ? "展开" : "收起";
      els.oppThreatsBody.hidden = threatsCollapsed;
      els.oppThreatsBody.innerHTML = renderThreatRows(keyCards, upperBound);
    } else {
      els.oppThreatsPanel.hidden = true;
    }
  }

  /** 牌库视图的内容高度：逐项累加（只有这一块需要按元素量，其余视图整体量 scrollHeight）。 */
  function measureDeckBody() {
    const sumH = els.summary.hidden ? 0 : els.summary.offsetHeight || 0;
    const coachH = els.coachCard && !els.coachCard.hidden ? els.coachCard.offsetHeight || 0 : 0;
    const metaH = els.mulliganMetaCard && !els.mulliganMetaCard.hidden ? els.mulliganMetaCard.offsetHeight || 0 : 0;
    const radarH = els.oppRadarBar && !els.oppRadarBar.hidden ? els.oppRadarBar.offsetHeight || 0 : 0;
    const handH = els.oppHandBar.hidden ? 0 : els.oppHandBar.offsetHeight || 0;
    const predictH = els.oppPredictBar.hidden ? 0 : els.oppPredictBar.offsetHeight || 0;
    const secretH = els.oppSecretBar.hidden ? 0 : els.oppSecretBar.offsetHeight || 0;
    const threatsH = els.oppThreatsPanel.hidden ? 0 : els.oppThreatsPanel.offsetHeight || 0;
    const playedBarH = els.oppPlayedBar.hidden ? 0 : els.oppPlayedBar.offsetHeight || 0;
    const listScrollH = els.list.hidden ? 0 : els.list.scrollHeight || 60;
    return sumH + coachH + metaH + handH + predictH + secretH + threatsH + playedBarH + Math.min(listScrollH + 8, 900);
  }

  function syncHeight() {
    requestAnimationFrame(() => {
      const headerH = els.root.querySelector(".tracker-header")?.offsetHeight || 30;
      const footerH = els.root.querySelector(".tracker-footer")?.offsetHeight || 22;
      const chromeH = panel ? panel.measureChrome() : 0;
      const bodyH = panel && panel.getView() !== "deck" ? panel.measureBody() : measureDeckBody();
      const desired = headerH + chromeH + bodyH + footerH + 4;
      api.setTrackerHeight(side, Math.max(200, desired));
    });
  }

  function render(st) {
    if (!st) return;
    if (st.boardSnapshot) latestBoardSnapshot = st.boardSnapshot;

    const locked = Boolean(st.locked);
    els.root.classList.toggle("locked", locked);
    els.lockBtn.classList.toggle("active", locked);
    els.lockBtn.textContent = locked ? "已锁" : "锁定";
    els.hotkeyText.textContent = `${st.trackerHotkey || "Alt+D"} 切换显隐`;

    const colors = st.classColors || {};

    if (side === "player") {
      const p = st.player || {};
      const clsZh = st.friendlyClassZh || "";
      const dotColor = (colors[clsZh] && colors[clsZh].border) || "#b4bcc8";
      els.classDot.style.background = dotColor;
      els.title.textContent = "我方牌库";
      // D73：只有我方记牌窗有视图切换（对手侧不显示）
      if (els.viewNav) els.viewNav.hidden = false;
      els.deckSub.textContent = p.deckName || clsZh || "";
      renderRadarBar(null);
      els.oppHandBar.hidden = true;
      els.oppPredictBar.hidden = true;
      els.oppSecretBar.hidden = true;
      els.oppThreatsPanel.hidden = true;
      els.oppPlayedBar.hidden = true;
      els.list.hidden = false;

      if (!st.active) {
        els.summary.hidden = true;
        els.list.innerHTML = `<div class="tracker-empty">对局开始后展示我方牌库</div>`;
        els.modeTag.textContent = "";
      } else {
        els.summary.hidden = false;
        els.summary.textContent = formatPlayerSummary(p);
        els.modeTag.textContent = p.mode === "deck" ? "完整牌库" : "已见牌";
        const rows = (p.cards || []).map((c) => ({ ...c, mode: p.mode }));
        els.list.innerHTML = renderCardRows(rows, true);
      }
      if (st.tactical !== undefined) latestTactical = st.tactical;
      if (st.aiCoach !== undefined) latestAiCoach = st.aiCoach;
      renderCoachCard();
      renderMetaCard(st.mulliganMeta);
    } else {
      renderCoachCard();
      renderMetaCard(null);
      const o = st.opponent || {};
      const clsZh = o.classZh || st.opponentClassZh || "";
      const dotColor = (colors[clsZh] && colors[clsZh].border) || "#ef4444";
      els.classDot.style.background = dotColor;
      els.title.textContent = "对手记录";
      els.deckSub.textContent = clsZh || "";

      if (!st.active) {
        els.summary.hidden = true;
        renderRadarBar(null);
        els.oppHandBar.hidden = true;
        els.oppPredictBar.hidden = true;
        els.oppSecretBar.hidden = true;
        els.oppThreatsPanel.hidden = true;
        els.oppPlayedBar.hidden = true;
        els.list.hidden = false;
        els.list.innerHTML = `<div class="tracker-empty">对局开始后展示对手记录</div>`;
        els.modeTag.textContent = "";
      } else {
        els.summary.hidden = false;
        // 手牌趋势（D14）：只在对手回合结束时采样，最多 5 点，避免把这一行撑换行。
        els.summary.innerHTML = formatOppSummaryHtml(o, esc);
        els.modeTag.textContent = st.displayTurn > 0 ? `第 ${st.displayTurn} 回合` : "选牌阶段";

        const handHtml = buildOppHandBarHtml(o.hand, o.secretCount, esc);
        if (handHtml) {
          els.oppHandBar.hidden = false;
          els.oppHandBar.innerHTML = handHtml;
        } else {
          els.oppHandBar.hidden = true;
        }

        const played = o.playedCards || [];
        const playedTotal = played.reduce((sum, c) => sum + (Number(c.count) || 0), 0);
        if (played.length > 0) {
          els.oppPlayedBar.hidden = false;
          els.oppPlayedTitle.textContent = `已出 ${played.length} 种 · ${playedTotal} 张`;
          els.oppPlayedCaret.textContent = playedCollapsed ? "▸" : "▾";
          els.oppPlayedBar.classList.toggle("expanded", !playedCollapsed);
          els.list.hidden = playedCollapsed;
        } else {
          els.oppPlayedBar.hidden = true;
          els.list.hidden = false;
        }

        els.list.innerHTML = renderCardRows(played, false);
        renderRadarBar(o.radar);
        renderPrediction(o.prediction, o);
        renderSecrets(o.secrets);
      }
    }

    els.root.querySelectorAll("img.row-art").forEach((img) => {
      img.addEventListener("error", () => {
        img.style.display = "none";
      });
    });

    syncHeight();
  }

  if (els.oppThreatsToggle) {
    els.oppThreatsToggle.addEventListener("click", () => {
      threatsCollapsed = !threatsCollapsed;
      els.oppThreatsBody.hidden = threatsCollapsed;
      els.oppThreatsCaret.textContent = threatsCollapsed ? "展开" : "收起";
      syncHeight();
    });
  }

  if (els.oppPlayedBar) {
    els.oppPlayedBar.addEventListener("click", () => {
      playedCollapsed = !playedCollapsed;
      els.list.hidden = playedCollapsed;
      els.oppPlayedCaret.textContent = playedCollapsed ? "▸" : "▾";
      els.oppPlayedBar.classList.toggle("expanded", !playedCollapsed);
      syncHeight();
    });
  }

  if (els.coachCard) {
    els.coachCard.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-action='refresh-coach']");
      if (btn && typeof api.requestAiCoach === "function") {
        api.requestAiCoach();
      }
    });
  }

  els.lockBtn.addEventListener("click", () => api.toggleTrackerLock());
  els.hideBtn.addEventListener("click", () => api.hideTrackerSide(side));

  api.onTrackerState((st) => render(st));
  if (side === "player" && typeof api.onTactical === "function") {
    api.onTactical((tac) => {
      latestTactical = tac || null;
      renderCoachCard();
      syncHeight();
    });
  }
  if (side === "player" && typeof api.onAiCoach === "function") {
    api.onAiCoach((coach) => {
      latestAiCoach = coach || null;
      renderCoachCard();
      syncHeight();
    });
  }
  api.getTrackerState().then((st) => render(st));

  // D73：面板态（战绩 / 设置 / 卡组）走独立通道，不跟 100ms 的牌库推送抢带宽。
  if (panel) {
    if (typeof api.onPanel === "function") {
      api.onPanel((st) => {
        panel.renderPanel(st);
        syncHeight();
      });
    }
    if (typeof api.getPanelState === "function") {
      api.getPanelState().then((st) => {
        panel.renderPanel(st);
        syncHeight();
      });
    }
    // 托盘「打开设置」：主进程直接把视图切过去
    if (typeof api.onView === "function") {
      api.onView((payload) => {
        panel.setView(payload && payload.view);
      });
    }
  }
})();
