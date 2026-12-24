"use strict";

(function () {
  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }

  // D83：状态栏区分「本地硬算 / 本地 7B / Gemini 云端」——玩家一眼知道这条建议谁给的。
  const ENGINE_TEXT = { local: "本地硬算", ollama: "本地 7B", gemini: "Gemini 云端" };
  // 基础版：安静显示「基础版 · 纯本地免费」，不出现「AI 未连接 / 云端超时」这类告警。
  const BASIC_TEXT = "基础版 · 纯本地免费";
  const isBasicCoach = (c) => Boolean(c && (c.edition === "basic" || c.cloudReason === "edition_basic"));
  function engineBadge(coach) {
    // 以本条状态自带的 engine 为准（缓存里的本地硬算不能被当前通道标签覆盖）
    const label = ENGINE_TEXT[String((coach && coach.engine) || "")] || (coach && coach.engineLabel) || "";
    return label ? `<span class="coach-meta">${esc(label)}</span>` : "";
  }

  // D44：两位补零序号是印刷排版的视觉锚点（01 / 02 / 03），不改文案本身。
  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  // D41：服务端直接给「一条命令一个元素」的 steps 数组，这里只负责竖排编号。
  // 仍保留箭头兜底：万一拿到旧缓存/旧形态的字符串，也不至于整段糊成一行。
  function renderSteps(steps) {
    const list = (Array.isArray(steps) ? steps : [steps])
      .flatMap((s) => String(s == null ? "" : s).split(/\s*(?:→|->)\s*/))
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) return "";
    if (list.length === 1) {
      return (
        `<div class="coach-order coach-order-list">` +
        `<div class="coach-order-step"><span class="coach-order-idx">${pad2(1)}</span><span>${esc(list[0])}</span></div>` +
        `</div>`
      );
    }
    return (
      `<div class="coach-order-list">` +
      list
        .map(
          (s, idx) =>
            `<div class="coach-order-step"><span class="coach-order-idx">${pad2(idx + 1)}</span><span>${esc(s)}</span></div>`
        )
        .join("") +
      `</div>`
    );
  }

  function renderTrackerCoachCard({ cardEl, side, tac, coach, lastFlashKey }) {
    if (!cardEl) return lastFlashKey || "";
    if (side !== "player" || !tac || !tac.active || !tac.isMyTurn) {
      cardEl.hidden = true;
      cardEl.className = "tracker-coach-card no-drag";
      cardEl.innerHTML = "";
      return "";
    }

    if (tac.hasLethal) {
      const steps = Array.isArray(tac.lethalSteps) ? tac.lethalSteps : [];
      const stepsHtml = steps
        .slice(0, 6)
        .map(
          (s, idx) =>
            `<div class="coach-step"><span class="coach-step-idx">${pad2(idx + 1)}</span><span>${esc(s)}</span></div>`
        )
        .join("");
      cardEl.hidden = false;
      cardEl.className = "tracker-coach-card lethal no-drag";
      cardEl.innerHTML =
        `<div class="coach-head">` +
        `<span class="coach-tag lethal">可斩杀 ${esc(tac.maxTotalDamage)}/${esc(tac.oppEffectiveHp)}</span>` +
        `<span class="coach-meta">${tac.handCount >= 9 ? `${esc(tac.handCount)}张` : "死账"}</span>` +
        `</div>` +
        (stepsHtml ? `<div class="coach-steps">${stepsHtml}</div>` : "");
      return lastFlashKey || "";
    }

    if (side === "player" && coach && coach.mode === "discover" && coach.enabled !== false) {
      const cands = Array.isArray(coach.candidates) ? coach.candidates : [];
      if (coach.status === "loading") {
        const preview = cands
          .slice(0, 3)
          .map((c) => `${c.index}.${c.name}`)
          .join(" / ");
        cardEl.hidden = false;
        cardEl.className = "tracker-coach-card discover no-drag";
        cardEl.innerHTML =
          `<div class="coach-head"><span class="coach-tag discover">AI 发现 · 分析候选中...</span></div>` +
          (preview ? `<div class="coach-fallback">${esc(preview)}</div>` : "");
        return lastFlashKey || "";
      }
      if (coach.status === "ready") {
        const sec = coach.latencyMs != null ? `${(Number(coach.latencyMs) / 1000).toFixed(1)}s` : "";
        const flashKey = `disc|${coach.choiceId || ""}|${coach.pick}|${coach.latencyMs || ""}`;
        const shouldFlash = flashKey !== lastFlashKey;
        cardEl.hidden = false;
        cardEl.className = "tracker-coach-card discover no-drag";
        cardEl.innerHTML =
          `<div class="coach-head">` +
          `<span class="coach-tag discover">AI 发现</span>` +
          (sec ? `<span class="coach-latency">${esc(sec)}</span>` : "") +
          `</div>` +
          `<div class="coach-order">推荐选第 ${esc(coach.pick)} 张 · ${esc(coach.cardName || "")}</div>` +
          (coach.reason ? `<div class="coach-reason">${esc(coach.reason)}</div>` : "");
        if (shouldFlash) {
          void cardEl.offsetWidth;
          cardEl.classList.add("flash");
        }
        return flashKey;
      }
      const hint = isBasicCoach(coach)
        ? BASIC_TEXT
        : coach.reason === "timeout"
          ? "AI 发现 · 超时"
          : coach.reason === "error" || coach.reason === "invalid_format"
            ? "AI 发现 · 请求异常"
            : "AI 发现 · 未连接";
      cardEl.hidden = false;
      cardEl.className = "tracker-coach-card offline no-drag";
      cardEl.innerHTML = `<div class="coach-head"><span class="coach-tag muted">${esc(hint)}</span></div>`;
      return lastFlashKey || "";
    }

    const sug = tac.playSuggestion || null;
    const enabled = !coach || coach.enabled !== false;
    const refreshBtn = enabled
      ? `<button type="button" class="coach-refresh-btn" data-action="refresh-coach" title="手动重算 (Alt+A)">刷新</button>`
      : "";
    const fallbackHtml = sug
      ? `<div class="coach-fallback">本地：${esc(sug.summary || "空过")}</div>`
      : "";

    if (enabled && coach && coach.status === "ready") {
      // C = 模型自己提的方案（不走本地 A/B），标题要和「选方案」区分开
      const pickTag =
        coach.pick === "C"
          ? "自主方案"
          : coach.pick && coach.pick !== "custom"
            ? `方案${coach.pick}`
            : "微调";
      const isBaseline = coach.source === "local_baseline";
      const verdict = String(coach.verdict || "");
      let headLabel = `AI 教练 · ${pickTag}`;
      let tagClass = "coach-tag ready";
      let cardStateClass = "ready";
      if (isBaseline) {
        headLabel = isBasicCoach(coach) ? "本地保底" : verdict === "timeout" ? "本地保底 · 云端超时" : "本地保底";
      } else if (verdict === "confirmed") {
        headLabel = "云端已确认";
        tagClass = "coach-tag ready confirmed";
      } else if (verdict === "revised") {
        headLabel = "云端改判";
        tagClass = "coach-tag ready revised";
        cardStateClass = "ready revised";
      }
      const sec = coach.latencyMs != null ? `${(Number(coach.latencyMs) / 1000).toFixed(1)}s` : "";
      // D61/路线B：无感刷新时保留步骤，只在状态栏显示「云端复核中…」/「更新中…」，不触发闪屏。
      const refreshing = coach.refreshing === true;
      const refreshText = isBaseline ? (isBasicCoach(coach) ? "本地推演中…" : "云端复核中…") : "更新中…";
      const flashVerdict = verdict === "revised" ? "revised" : "";
      const flashKey = `${coach.signature || ""}|${(coach.steps || []).join("|")}|${flashVerdict}`;
      const shouldFlash =
        flashKey !== lastFlashKey &&
        !refreshing &&
        !isBaseline &&
        verdict !== "confirmed";
      const watchOutRaw = String(coach.watchOut || "");
      // 展示层去掉开头重复的「防」（标签已带「防」），不改原始 coach.watchOut
      const watchOutText = watchOutRaw.replace(/^防[\s：:·]*/, "") || watchOutRaw;
      cardEl.hidden = false;
      cardEl.className = `tracker-coach-card ${cardStateClass} no-drag`;
      cardEl.innerHTML =
        `<div class="coach-head">` +
        `<span class="${tagClass}">${esc(headLabel)}</span>` +
        engineBadge(coach) +
        (refreshing ? `<span class="coach-refreshing">${refreshText}</span>` : sec ? `<span class="coach-latency">${esc(sec)}</span>` : "") +
        refreshBtn +
        `</div>` +
        renderSteps(coach.steps) +
        // D77：取舍句独立一行（轻量左侧竖线），不与理由混排；模型漏写时由主进程兜底补齐。
        (coach.tradeoff ? `<div class="coach-tradeoff">${esc(coach.tradeoff)}</div>` : "") +
        (!isBaseline && coach.watchOut
          ? `<div class="coach-watch-out"><span class="coach-watch-tag">防</span><span>${esc(watchOutText)}</span></div>`
          : "") +
        (coach.reason ? `<div class="coach-reason">${esc(coach.reason)}</div>` : "");
      if (shouldFlash) {
        void cardEl.offsetWidth;
        cardEl.classList.add("flash");
      }
      return flashKey;
    }

    if (enabled && coach && coach.status === "loading") {
      const basic = isBasicCoach(coach);
      cardEl.hidden = false;
      cardEl.className = "tracker-coach-card loading no-drag";
      cardEl.innerHTML =
        `<div class="coach-head"><span class="coach-tag muted">${basic ? "本地推演中..." : "AI 教练 · 思考中..."}</span>` +
        (basic ? "" : engineBadge(coach)) +
        `</div>` +
        fallbackHtml +
        // D87：stale 时把「局面已变，重新规划中…」显示出来，别让玩家对着思考中干等。
        (coach.reason ? `<div class="coach-reason">${esc(coach.reason)}</div>` : "");
      return lastFlashKey || "";
    }

    if (enabled && coach && (coach.status === "offline" || coach.status === "error")) {
      const basic = isBasicCoach(coach);
      const hint = basic ? BASIC_TEXT : coach.reason === "timeout" ? "AI 超时" : "AI 未连接";
      const retryBtn = basic
        ? ""
        : `<button type="button" class="coach-refresh-btn" data-action="refresh-coach" title="重试连线 (Alt+A)">重试</button>`;
      cardEl.hidden = false;
      cardEl.className = "tracker-coach-card offline no-drag";
      cardEl.innerHTML =
        `<div class="coach-head">` +
        `<span class="coach-tag muted">${esc(hint)}</span>` +
        retryBtn +
        `</div>` +
        fallbackHtml;
      return lastFlashKey || "";
    }

    if (!sug) {
      cardEl.hidden = true;
      cardEl.className = "tracker-coach-card no-drag";
      cardEl.innerHTML = "";
      return lastFlashKey || "";
    }

    cardEl.hidden = false;
    cardEl.className = "tracker-coach-card offline no-drag";
    cardEl.innerHTML =
      `<div class="coach-head"><span class="coach-tag muted">本地建议</span>${refreshBtn}</div>` +
      fallbackHtml;
    return lastFlashKey || "";
  }

  function renderMulliganMetaCard(cardEl, meta) {
    if (!cardEl) return;
    if (!meta || !meta.name) {
      cardEl.hidden = true;
      cardEl.className = "mulligan-meta-card no-drag";
      cardEl.innerHTML = "";
      return;
    }

    const headHtml =
      `<div class="meta-head">` +
      `<span class="meta-title">起手参考 · ${esc(meta.name)}</span>` +
      (meta.winRateText ? `<span class="meta-wr">${esc(meta.winRateText)}</span>` : "") +
      `</div>`;

    const m = meta.matchup;
    let alertHtml = "";
    if (m && (m.status === "favored" || m.status === "unfavored")) {
      const label = m.status === "favored" ? "本局优势" : "本局劣势";
      const wr = m.winRateText ? ` ${esc(m.winRateText)}` : "";
      alertHtml = `<div class="meta-alert ${esc(m.status)}">${label} · 对${esc(m.hero)}${wr}</div>`;
    }

    const favText = (meta.favored || [])
      .map((x) => `${esc(x.hero)}${x.winRateText ? ` ${esc(x.winRateText)}` : ""}`)
      .join(" / ");
    const unfavText = (meta.unfavored || [])
      .map((x) => `${esc(x.hero)}${x.winRateText ? ` ${esc(x.winRateText)}` : ""}`)
      .join(" / ");
    const ovBits = [];
    if (favText) ovBits.push(`<span>优：${favText}</span>`);
    if (unfavText) ovBits.push(`<span>劣：${unfavText}</span>`);
    const overviewHtml = ovBits.length ? `<div class="meta-overview">${ovBits.join(" · ")}</div>` : "";

    const keepChips = (meta.keep || [])
      .slice(0, 4)
      .map(
        (c) =>
          `<span class="meta-chip keep">${esc(c.name)}${
            c.gainText ? `<span class="meta-gain">${esc(c.gainText)}</span>` : ""
          }</span>`
      )
      .join("");
    const keepHtml = keepChips
      ? `<div class="meta-row"><span class="meta-label">必留</span><div class="meta-chips">${keepChips}</div></div>`
      : "";

    const dropChips = (meta.drop || [])
      .slice(0, 2)
      .map(
        (c) =>
          `<span class="meta-chip drop">${esc(c.name)}${
            c.gainText ? `<span class="meta-gain">${esc(c.gainText)}</span>` : ""
          }</span>`
      )
      .join("");
    const dropHtml = dropChips
      ? `<div class="meta-row"><span class="meta-label">慎留</span><div class="meta-chips">${dropChips}</div></div>`
      : "";

    cardEl.hidden = false;
    cardEl.className = "mulligan-meta-card no-drag";
    cardEl.innerHTML = headHtml + alertHtml + overviewHtml + keepHtml + dropHtml;
  }

  function renderOpponentRadarBar(barEl, radar) {
    if (!barEl) return;
    if (!radar || radar.state === "unknown" || !radar.name) {
      barEl.hidden = true;
      barEl.className = "opp-radar-bar";
      barEl.innerHTML = "";
      return;
    }
    const isLocked = radar.state === "locked";
    const stateText = isLocked ? "已锁定" : "疑似";
    const alert = radar.alert && radar.alert.text ? radar.alert : null;
    const cat = alert ? alert.category || "swing" : "";
    const alertHtml = alert
      ? `<div class="radar-alert ${esc(cat)}"><span class="radar-dot"></span><span>${esc(alert.text)}</span></div>`
      : "";
    const blunder = radar.blunderAlert && radar.blunderAlert.text ? radar.blunderAlert : null;
    const blunderHtml = blunder
      ? `<div class="radar-blunder"><span class="radar-dot"></span><span>${esc(blunder.text)}</span></div>`
      : "";

    barEl.hidden = false;
    barEl.className = `opp-radar-bar ${isLocked ? "locked" : "likely"}`;
    barEl.innerHTML =
      `<div class="radar-head">` +
      `<span class="radar-state ${isLocked ? "locked" : "likely"}">${stateText}</span>` +
      `<span class="radar-name">${esc(radar.name)}</span>` +
      `</div>` +
      alertHtml +
      blunderHtml;
  }

  if (typeof globalThis !== "undefined" && globalThis.window) {
    globalThis.window.renderTrackerCoachCard = renderTrackerCoachCard;
    globalThis.window.renderMulliganMetaCard = renderMulliganMetaCard;
    globalThis.window.renderOpponentRadarBar = renderOpponentRadarBar;
  }
  if (typeof module === "object" && module.exports) {
    module.exports = { renderTrackerCoachCard, renderMulliganMetaCard, renderOpponentRadarBar };
  }
})();
