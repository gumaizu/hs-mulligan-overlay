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

  // 底层协议仍用 → 分隔，渲染层拆成紧凑竖排编号（横排箭头在窄窗里难读）
  function renderOrder(order) {
    const raw = String(order || "").trim();
    const steps = raw
      .split(/\s*(?:→|->)\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (steps.length < 2) return `<div class="coach-order">${esc(raw)}</div>`;
    return (
      `<div class="coach-order-list">` +
      steps
        .map(
          (s, idx) =>
            `<div class="coach-order-step"><span class="coach-order-idx">${idx + 1}.</span><span>${esc(s)}</span></div>`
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
            `<div class="coach-step"><span class="coach-step-idx">${idx + 1}.</span><span>${esc(s)}</span></div>`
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
          `<span class="coach-tag discover">AI 发现${sec ? ` (${esc(sec)})` : ""}</span>` +
          `</div>` +
          `<div class="coach-order">推荐选第 ${esc(coach.pick)} 张 · ${esc(coach.cardName || "")}</div>` +
          (coach.reason ? `<div class="coach-reason">${esc(coach.reason)}</div>` : "");
        if (shouldFlash) {
          void cardEl.offsetWidth;
          cardEl.classList.add("flash");
        }
        return flashKey;
      }
      const hint = coach.reason === "timeout" ? "AI 发现 · 超时" : "AI 发现 · 未连接";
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
      const sec = coach.latencyMs != null ? `${(Number(coach.latencyMs) / 1000).toFixed(1)}s` : "";
      const flashKey = `${coach.signature || ""}|${coach.order || ""}|${coach.latencyMs || ""}`;
      const shouldFlash = flashKey !== lastFlashKey;
      cardEl.hidden = false;
      cardEl.className = "tracker-coach-card ready no-drag";
      cardEl.innerHTML =
        `<div class="coach-head">` +
        `<span class="coach-tag ready">AI 教练 · ${esc(pickTag)}${sec ? ` (${esc(sec)})` : ""}</span>` +
        refreshBtn +
        `</div>` +
        renderOrder(coach.order) +
        (coach.reason ? `<div class="coach-reason">${esc(coach.reason)}</div>` : "");
      if (shouldFlash) {
        void cardEl.offsetWidth;
        cardEl.classList.add("flash");
      }
      return flashKey;
    }

    if (enabled && coach && coach.status === "loading") {
      cardEl.hidden = false;
      cardEl.className = "tracker-coach-card loading no-drag";
      cardEl.innerHTML =
        `<div class="coach-head"><span class="coach-tag muted">AI 教练 · 思考中...</span></div>` +
        fallbackHtml;
      return lastFlashKey || "";
    }

    if (enabled && coach && (coach.status === "offline" || coach.status === "error")) {
      const hint = coach.reason === "timeout" ? "AI 超时" : "AI 未连接";
      cardEl.hidden = false;
      cardEl.className = "tracker-coach-card offline no-drag";
      cardEl.innerHTML =
        `<div class="coach-head">` +
        `<span class="coach-tag muted">${esc(hint)}</span>` +
        `<button type="button" class="coach-refresh-btn" data-action="refresh-coach" title="重试连线 (Alt+A)">重试</button>` +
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

  window.renderTrackerCoachCard = renderTrackerCoachCard;
})();
