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
    oppHandBar: $("oppHandBar"),
    oppPredictBar: $("oppPredictBar"),
    list: $("trackerList"),
    oppThreatsPanel: $("oppThreatsPanel"),
    oppThreatsToggle: $("oppThreatsToggle"),
    oppThreatsTitle: $("oppThreatsTitle"),
    oppThreatsCaret: $("oppThreatsCaret"),
    oppThreatsBody: $("oppThreatsBody"),
    hotkeyText: $("trackerHotkeyText"),
    modeTag: $("trackerModeTag"),
  };

  let threatsCollapsed = false;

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

        return `<div class="tracker-card-row${createdCls}${depletedCls}" title="${esc(c.name)} (${esc(c.cardId)})${probTip}">
          <img class="row-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />
          <div class="row-shade"></div>
          <span class="row-cost">${esc(c.cost)}</span>
          <span class="row-name">${esc(c.name)}</span>
          ${tagHtml}
          <span class="row-count">${esc(countDisplay)}</span>
        </div>`;
      })
      .join("");
  }

  function renderThreatRows(keyCards) {
    return (keyCards || [])
      .map((c) => {
        const cntLabel = c.remaining > 1 ? `×${c.remaining}` : `${c.remaining}`;
        const tagHtml = c.tag ? `<span class="threat-tag">${esc(c.tag)}</span>` : "";
        // 群体解牌额外标出范围与伤害，让「还剩几张解牌」变成「还剩几张能清场的牌」
        const aoeHtml = c.aoeLabel
          ? `<span class="threat-tag threat-tag-aoe">${esc(c.aoeLabel)}</span>`
          : "";
        return `<div class="tracker-card-row threat-row" title="${esc(c.name)} (${esc(c.cardId)}) · 剩余 ${esc(c.remaining)}/${esc(c.initial)}${c.aoeLabel ? ` · ${esc(c.aoeLabel)}` : ""}">
          <img class="row-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />
          <div class="row-shade"></div>
          <span class="row-cost">${esc(c.cost)}</span>
          <span class="row-name">${esc(c.name)}</span>
          ${tagHtml}${aoeHtml}
          <span class="row-count">${esc(cntLabel)}</span>
        </div>`;
      })
      .join("");
  }

  function renderPrediction(prediction) {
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
    const secHtml = prediction.secondary
      ? `<div class="predict-sec-row">次选：${esc(prediction.secondary.archetype)} (${esc(prediction.secondary.hits)}/${esc(prediction.secondary.totalRevealed)})</div>`
      : "";

    els.oppPredictBar.hidden = false;
    els.oppPredictBar.innerHTML = `
      <div class="predict-main-row">
        <span class="predict-label">预测：${esc(b.archetype)}</span>
        <span class="predict-badge ${confClass}">${esc(b.hits)}/${esc(b.totalRevealed)}</span>
      </div>
      ${secHtml}
    `;

    const keyCards = prediction.keyCards || [];
    if (keyCards.length > 0) {
      els.oppThreatsPanel.hidden = false;
      els.oppThreatsTitle.textContent = `防解牌 / 关键牌 (${keyCards.length})`;
      els.oppThreatsCaret.textContent = threatsCollapsed ? "展开" : "收起";
      els.oppThreatsBody.hidden = threatsCollapsed;
      els.oppThreatsBody.innerHTML = renderThreatRows(keyCards);
    } else {
      els.oppThreatsPanel.hidden = true;
    }
  }

  function syncHeight() {
    requestAnimationFrame(() => {
      const headerH = els.root.querySelector(".tracker-header")?.offsetHeight || 30;
      const sumH = els.summary.hidden ? 0 : els.summary.offsetHeight || 0;
      const handH = els.oppHandBar.hidden ? 0 : els.oppHandBar.offsetHeight || 0;
      const predictH = els.oppPredictBar.hidden ? 0 : els.oppPredictBar.offsetHeight || 0;
      const threatsH = els.oppThreatsPanel.hidden ? 0 : els.oppThreatsPanel.offsetHeight || 0;
      const footerH = els.root.querySelector(".tracker-footer")?.offsetHeight || 22;
      const listScrollH = els.list.scrollHeight || 60;
      const desired = headerH + sumH + handH + predictH + threatsH + footerH + Math.min(listScrollH + 8, 900) + 4;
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
      els.oppThreatsPanel.hidden = true;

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
    } else {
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
        els.oppThreatsPanel.hidden = true;
        els.list.innerHTML = `<div class="tracker-empty">对局开始后展示对手记录</div>`;
        els.modeTag.textContent = "";
      } else {
        els.summary.hidden = false;
        els.summary.textContent = `手牌 ${o.handCount || 0} 张 · 牌库 ${o.deckCount || 0} 张`;
        els.modeTag.textContent = st.displayTurn > 0 ? `第 ${st.displayTurn} 回合` : "选牌阶段";

        const hand = o.hand || [];
        if (hand.length > 0) {
          els.oppHandBar.hidden = false;
          els.oppHandBar.innerHTML = hand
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
                : h.isCreated
                  ? `${h.turnLabel}·衍`
                  : h.turnLabel;
              const title = h.name ? `${h.name} (${h.turnLabel})` : `${h.turnLabel}${h.isCreated ? " (衍生)" : ""}`;
              return `<span class="hand-pill ${cls}" title="${esc(title)}">${esc(label)}</span>`;
            })
            .join("");
        } else {
          els.oppHandBar.hidden = true;
        }

        els.list.innerHTML = renderCardRows(o.playedCards || [], false);
        renderPrediction(o.prediction);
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

  els.lockBtn.addEventListener("click", () => api.toggleTrackerLock());
  els.hideBtn.addEventListener("click", () => api.hideTrackerSide(side));

  api.onTrackerState((st) => render(st));
  api.getTrackerState().then((st) => render(st));
})();
