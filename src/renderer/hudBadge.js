"use strict";

/**
 * HUD 角标：浮窗顶部 1 行显示双方明牌可攻场攻/血甲 + 我方回合参考思考计时。
 * 复用核心 hudMetrics 纯函数；不改 tracker.js / tracker.css，无有效快照时隐藏不占位。
 */
(function (root, factory) {
  const exported = factory(root);
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsHudBadge = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  function extractSnapshot(st) {
    if (!st || typeof st !== "object") return null;
    if (st.boardSnapshot && typeof st.boardSnapshot === "object") return st.boardSnapshot;
    if (st.me || st.opp) return st;
    return null;
  }

  function createHudMetricsBadge({ doc, metrics, now, setIntervalFn, clearIntervalFn } = {}) {
    if (!doc || typeof doc.createElement !== "function") return null;
    const m = metrics || (root && root.HsHudMetrics);
    if (!m || typeof m.computeBoardAttackSummary !== "function" || typeof m.formatTurnTimer !== "function") {
      return null;
    }
    const trackerRoot = typeof doc.getElementById === "function" ? doc.getElementById("trackerRoot") : null;
    const header =
      trackerRoot && typeof trackerRoot.querySelector === "function"
        ? trackerRoot.querySelector(".tracker-header")
        : typeof doc.querySelector === "function"
          ? doc.querySelector(".tracker-header")
          : null;
    if (!header || typeof header.appendChild !== "function") return null;

    const bar = doc.createElement("div");
    bar.id = "hudMetricsBar";
    bar.className = "hud-metrics-bar no-drag";
    bar.hidden = true;
    Object.assign(bar.style || (bar.style = {}), {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "6px",
      flex: "1 0 100%",
      order: "3",
      minWidth: "0",
      padding: "2px 0 0",
      marginTop: "2px",
      borderTop: "1px solid var(--border-subtle, rgba(148,163,184,.18))",
      fontSize: "10px",
      lineHeight: "14px",
      fontWeight: "600",
      color: "var(--text-sub, #cbd5e1)",
      whiteSpace: "nowrap",
      overflow: "hidden",
    });

    const attackEl = doc.createElement("span");
    attackEl.className = "hud-attack";
    Object.assign(attackEl.style || (attackEl.style = {}), {
      flex: "1 1 auto",
      minWidth: "0",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });

    const timerEl = doc.createElement("span");
    timerEl.className = "hud-turn-timer";
    timerEl.title = "参考思考计时，非官方烧绳精确秒数";
    Object.assign(timerEl.style || (timerEl.style = {}), {
      flex: "0 0 auto",
      fontVariantNumeric: "tabular-nums",
      color: "var(--text-muted, #94a3b8)",
    });

    bar.appendChild(attackEl);
    bar.appendChild(timerEl);
    if (header.style) {
      header.style.flexWrap = "wrap";
      header.style.rowGap = "2px";
    }
    header.appendChild(bar);

    const nowFn = typeof now === "function" ? now : () => Date.now();
    const startInt = typeof setIntervalFn === "function" ? setIntervalFn : (fn, ms) => setInterval(fn, ms);
    const stopInt = typeof clearIntervalFn === "function" ? clearIntervalFn : (id) => clearInterval(id);

    let timerId = null;
    let startedAt = null;
    let turnKey = "";
    let destroyed = false;

    function stopTimer() {
      if (timerId !== null) {
        try {
          stopInt(timerId);
        } catch (_) {}
        timerId = null;
      }
    }

    function paintTimer(elapsed) {
      const t = m.formatTurnTimer(elapsed);
      timerEl.textContent = `⏱ ${t.text}`;
      if (timerEl.style) {
        timerEl.style.color =
          t.level === "urgent" ? "#f87171" : t.level === "warn" ? "#fbbf24" : "var(--text-muted, #94a3b8)";
      }
      if (timerEl.dataset) timerEl.dataset.level = t.level;
      return t;
    }

    function tick() {
      if (startedAt === null || destroyed) return;
      paintTimer(nowFn() - startedAt);
    }

    function hide() {
      bar.hidden = true;
      attackEl.textContent = "";
      timerEl.textContent = "";
    }

    function resetTimer() {
      stopTimer();
      startedAt = null;
      turnKey = "";
    }

    function reset() {
      resetTimer();
      hide();
      return false;
    }

    function render(st) {
      if (destroyed) return false;
      try {
        const snap = extractSnapshot(st);
        const summary = m.computeBoardAttackSummary(snap);
        if (!snap || !summary || !summary.valid || !summary.text) return reset();
        bar.hidden = false;
        const marks = `${summary.myLethal ? " · 可斩" : ""}${summary.oppLethal ? " · 敌斩" : ""}`;
        attackEl.textContent = summary.text + marks;
        bar.title = `${summary.text}${marks}（明牌可攻；参考思考计时非官方烧绳秒数）`;
        if (!(snap.active === true && snap.isMyTurn === true)) {
          resetTimer();
          paintTimer(0);
          return true;
        }
        const key = `${Number(snap.turn) || 0}:${Number(snap.displayTurn) || 0}`;
        if (startedAt === null || turnKey !== key) {
          stopTimer();
          startedAt = nowFn();
          turnKey = key;
          paintTimer(0);
          timerId = startInt(tick, 1000);
        } else {
          paintTimer(nowFn() - startedAt);
        }
        return true;
      } catch (_) {
        return reset();
      }
    }

    function destroy() {
      destroyed = true;
      resetTimer();
      try {
        if (bar.parentNode && typeof bar.parentNode.removeChild === "function") {
          bar.parentNode.removeChild(bar);
        }
      } catch (_) {}
      return false;
    }

    return { render, reset, destroy, getBar: () => bar, getTimerId: () => timerId };
  }

  function autoMount() {
    try {
      if (!root || typeof root.document === "undefined") return null;
      const api = root.hsOverlay;
      const badge = createHudMetricsBadge({ doc: root.document, metrics: root.HsHudMetrics });
      if (!badge) return null;
      if (api && typeof api.onTrackerState === "function") {
        api.onTrackerState((st) => badge.render(st));
      }
      if (api && typeof api.getTrackerState === "function") {
        api.getTrackerState().then((st) => badge.render(st)).catch(() => {});
      }
      if (typeof root.addEventListener === "function") {
        root.addEventListener("beforeunload", () => badge.destroy());
      }
      return badge;
    } catch (_) {
      return null;
    }
  }

  if (typeof window !== "undefined" && typeof document !== "undefined") autoMount();

  return { createHudMetricsBadge, extractSnapshot };
});
