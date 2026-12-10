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
  };

  let threatsCollapsed = false;
  let playedCollapsed = true;
  let latestTactical = null;
  let latestAiCoach = null;
  let lastCoachFlashKey = "";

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
  }

  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }

  function renderCardRows(cards, isPlayer) {
    if (!cards || cards.length === 0) {
      return `<div class="tracker-empty">${isPlayer ? "暂无牌库记录" : "对手暂未显露卡牌"}</div>`;
    }
    return cards
      .map((c) => {
        const countVal = isPlayer ? c.remaining : c.count;
        const depleted = isPlayer && c.remaining <= 0;
        const createdCls = c.isCreated ? " created" : "";
        const depletedCls = depleted ? " depleted" : "";
        const countDisplay =
          isPlayer && c.mode === "seen"
            ? c.seenModeCount
            : countVal > 1
              ? `×${countVal}`
              : countVal === 1
                ? "1"
                : "0";
        const probTip =
          isPlayer && c.drawProb > 0 ? ` · 抽到 ${c.drawProb.toFixed(1)}%` : "";
        const tagHtml = c.isCreated ? `<span class="row-tag">衍</span>` : "";
        // 概率只标关键牌行（D13）：全部标等于 20 个数字，挤名字也违反信息克制。
        const probHtml =
          isPlayer && c.isKey && c.probPct ? `<span class="row-prob">${esc(c.probPct)}%</span>` : "";

        return `<div class="tracker-card-row${createdCls}${depletedCls}${c.isKey ? " key-row" : ""}" title="${esc(c.name)} (${esc(c.cardId)})${probTip}">
          <img class="row-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />
          <div class="row-shade"></div>
          <span class="row-cost">${esc(c.cost)}</span>
          <span class="row-name">${esc(c.name)}</span>
          ${tagHtml}${probHtml}
          <span class="row-count">${esc(countDisplay)}</span>
        </div>`;
      })
      .join("");
  }

  function renderThreatRows(keyCards, upperBound) {
    return (keyCards || [])
      .map((c) => {
        const state = c.state || "unseen";
        const tagHtml = c.tag ? `<span class="threat-tag">${esc(c.tag)}</span>` : "";
        // 群体解牌额外标出范围与伤害，让「还剩几张解牌」变成「还剩几张能清场的牌」
        const aoeHtml = c.aoeLabel
          ? `<span class="threat-tag threat-tag-aoe">${esc(c.aoeLabel)}</span>`
          : "";
        // 三态：在手（琥珀）/ 未露面（无标）/ 已出（灰、沉底）。见 decisions-tracker D7。
        const stateTag =
          state === "inHand"
            ? `<span class="threat-tag threat-tag-hand">在手</span>`
            : state === "played"
              ? `<span class="threat-tag threat-tag-played">已出</span>`
              : "";
        const deckTag =
          state === "inHand" && c.left > 0
            ? `<span class="threat-tag threat-tag-deck">库${esc(c.left)}</span>`
            : "";
        const countLabel =
          state === "inHand"
            ? `${esc(c.inHand)}`
            : state === "played"
              ? `${esc(c.consumed)}/${esc(c.initial)}`
              : `${upperBound ? "≤" : ""}${esc(c.left)}`;
        const titleParts = [`${c.name} (${c.cardId})`];
        if (state === "inHand") titleParts.push(`在手 ${c.inHand}`);
        if (c.left > 0) titleParts.push(`未露面 ${c.left}`);
        if (c.consumed > 0) titleParts.push(`已出 ${c.consumed}/${c.initial}`);
        if (c.aoeLabel) titleParts.push(c.aoeLabel);

        return `<div class="tracker-card-row threat-row state-${esc(state)}" title="${esc(titleParts.join(" · "))}">
          <img class="row-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />
          <div class="row-shade"></div>
          <span class="row-cost">${esc(c.cost)}</span>
          <span class="row-name">${esc(c.name)}</span>
          ${tagHtml}${aoeHtml}${stateTag}${deckTag}
          <span class="row-count">${countLabel}</span>
        </div>`;
      })
      .join("");
  }

  /**
   * 奥秘候选（D18/D21）：一行一个奥秘，最多列 3 个候选名 +「+N」，
   * 最多两行挂着 + 一行「已触发」。再多的收成一行计数，避免把窄窗撑高。
   * 候选来源是构筑还是标准池只体现在 title 里——窄窗里不值得为它占字符。
   */
  function renderSecrets(secrets) {
    const active = (secrets && secrets.active) || [];
    const triggered = (secrets && secrets.triggered) || [];
    if (active.length === 0 && triggered.length === 0) {
      els.oppSecretBar.hidden = true;
      els.oppSecretBar.innerHTML = "";
      return;
    }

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

    els.oppSecretBar.hidden = false;
    els.oppSecretBar.innerHTML = rows.join("");
  }

  function renderPrediction(prediction, opp) {
    const pool = opp && opp.unseenPool ? opp.unseenPool : null;
    const discard = opp && Number(opp.discardCount) > 0 ? Number(opp.discardCount) : 0;
    // 未露面池含所有牌（不只威胁牌），所以它会大于威胁区行数之和。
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

  function syncHeight() {
    requestAnimationFrame(() => {
      const headerH = els.root.querySelector(".tracker-header")?.offsetHeight || 30;
      const sumH = els.summary.hidden ? 0 : els.summary.offsetHeight || 0;
      const coachH = els.coachCard && !els.coachCard.hidden ? els.coachCard.offsetHeight || 0 : 0;
      const handH = els.oppHandBar.hidden ? 0 : els.oppHandBar.offsetHeight || 0;
      const predictH = els.oppPredictBar.hidden ? 0 : els.oppPredictBar.offsetHeight || 0;
      const secretH = els.oppSecretBar.hidden ? 0 : els.oppSecretBar.offsetHeight || 0;
      const threatsH = els.oppThreatsPanel.hidden ? 0 : els.oppThreatsPanel.offsetHeight || 0;
      const playedBarH = els.oppPlayedBar.hidden ? 0 : els.oppPlayedBar.offsetHeight || 0;
      const footerH = els.root.querySelector(".tracker-footer")?.offsetHeight || 22;
      const listScrollH = els.list.hidden ? 0 : els.list.scrollHeight || 60;
      const desired =
        headerH + sumH + coachH + handH + predictH + secretH + threatsH + playedBarH + footerH + Math.min(listScrollH + 8, 900) + 4;
      api.setTrackerHeight(side, Math.max(200, desired));
    });
  }

  function render(st) {
    if (!st) return;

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
      els.deckSub.textContent = p.deckName || clsZh || "";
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
        els.summary.textContent = `剩 ${p.deckCount} 张 · 1张 ${Number(p.draw1Prob || 0).toFixed(1)}% · 2张 ${Number(p.draw2Prob || 0).toFixed(1)}%`;
        els.modeTag.textContent = p.mode === "deck" ? "完整牌库" : "已见牌";
        const rows = (p.cards || []).map((c) => ({ ...c, mode: p.mode }));
        els.list.innerHTML = renderCardRows(rows, true);
      }
      if (st.tactical !== undefined) latestTactical = st.tactical;
      if (st.aiCoach !== undefined) latestAiCoach = st.aiCoach;
      renderCoachCard();
    } else {
      renderCoachCard();
      const o = st.opponent || {};
      const clsZh = o.classZh || st.opponentClassZh || "";
      const dotColor = (colors[clsZh] && colors[clsZh].border) || "#ef4444";
      els.classDot.style.background = dotColor;
      els.title.textContent = "对手记录";
      els.deckSub.textContent = clsZh || "";

      if (!st.active) {
        els.summary.hidden = true;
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
        const series = (o.handSeries || []).map((s) => s.hand);
        const seriesHtml =
          series.length >= 2
            ? `<span class="hand-series"> · ${esc(series.join("→"))}</span>`
            : "";
        els.summary.innerHTML = `手牌 ${esc(o.handCount || 0)} 张 · 牌库 ${esc(
          o.deckCount || 0
        )} 张${seriesHtml}`;
        els.modeTag.textContent = st.displayTurn > 0 ? `第 ${st.displayTurn} 回合` : "选牌阶段";

        const hand = o.hand || [];
        const secretCount = Number(o.secretCount || 0);
        if (hand.length > 0 || secretCount > 0) {
          els.oppHandBar.hidden = false;
          const pillsHtml = hand
            .map((h) => {
              const cls = h.isCoin
                ? "coin"
                : h.isCreated
                  ? "created"
                  : h.name
                    ? "revealed"
                    : "";
              const label = h.isCoin
                ? "币"
                : h.name
                  ? h.name
                  : h.isCreated
                    ? `${h.turnLabel}·衍`
                    : h.turnLabel;
              const title = h.name ? `${h.name} (${h.turnLabel})` : `${h.turnLabel}${h.isCreated ? " (衍生)" : ""}`;
              return `<span class="hand-pill ${cls}" title="${esc(title)}"><span class="pill-text">${esc(label)}</span></span>`;
            })
            .join("");
          // 奥秘只给数量不给身份（D15）：既能解释「已出列表为什么少一张」，又不泄露。
          const secretHtml =
            secretCount > 0
              ? `<span class="hand-pill secret-count" title="对手挂着 ${secretCount} 个奥秘，身份未知">奥秘 ${esc(secretCount)}</span>`
              : "";
          els.oppHandBar.innerHTML = pillsHtml + secretHtml;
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
})();
