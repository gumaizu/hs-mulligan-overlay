"use strict";

/**
 * 赛后上帝视角复盘卡片（独立视图，与 D74 离线硬失误审计互不干扰）。
 *
 * 数据来源是主进程 `panel:state` 里的 `postGameReview`（已脱敏轻量投影）：
 *   - `source === "gemini"` 且带结构化 `points`：按转折回合逐条展示（总评 → 各回合）；
 *   - 其余（`local_fallback` 或结构化缺失）：回退展示已脱敏的 `card` 文本。
 *
 * 全部文本用 `textContent` 写入，绝不拼 `innerHTML`；卡片默认隐藏，
 * 用户点 × 关闭后记住该条 `key`，同一条不再重复弹出，新 `key` 到来重新展示。
 */
(function (root, factory) {
  const exported = factory(root);
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsHindsightReviewView = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  const RESULT_ZH = { win: "胜", loss: "负", tie: "平" };
  // 桌面「赛后复盘 · Gemini」小悬浮弹窗已下线：仅保留后台复盘与主客户端复盘页，不再自动弹出/抢焦点。
  const DESKTOP_POPUP_ENABLED = false;

  function createHindsightReviewView({ doc, syncHeight, onOpenHub } = {}) {
    const $ = (id) => (doc && typeof doc.getElementById === "function" ? doc.getElementById(id) : null);
    const els = {
      card: $("hindsightReviewCard"),
      title: $("hindsightTitle"),
      meta: $("hindsightMeta"),
      body: $("hindsightBody"),
      closeBtn: $("hindsightCloseBtn"),
    };
    let dismissedKey = null;
    let currentKey = "";

    function make(tag, className, text) {
      const el = doc.createElement(tag);
      if (className) el.className = className;
      if (text != null) el.textContent = String(text);
      return el;
    }

    function renderMeta(rev) {
      const parts = [RESULT_ZH[rev.result] || "未知"];
      if (rev.finalTurn) parts.push(`T${rev.finalTurn}`);
      if (rev.oppArchetype) parts.push(`敌方 ${rev.oppArchetype}`);
      if (rev.source !== "gemini" && rev.hardMistakesCount) parts.push(`硬失误 ${rev.hardMistakesCount}`);
      els.meta.textContent = parts.join(" · ");
    }

    function buildStructuredNodes(rev) {
      const nodes = [];
      if (rev.summary) nodes.push(make("div", "hindsight-summary", rev.summary));
      const pts = Array.isArray(rev.points) ? rev.points : [];
      for (const p of pts) {
        if (!p) continue;
        const item = make("div", "hindsight-point");
        const head = [p.turn ? `T${p.turn}` : "", p.verdict || "点评"].filter(Boolean).join(" · ");
        item.appendChild(make("div", "hindsight-point-head", head));
        if (p.reason) item.appendChild(make("div", "hindsight-point-reason", p.reason));
        if (p.lesson) item.appendChild(make("div", "hindsight-point-lesson", `→ ${p.lesson}`));
        nodes.push(item);
      }
      return nodes;
    }

    function buildCardNodes(rev) {
      const lines = String(rev.card || "")
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return lines.map((line, i) =>
        make("div", i === 0 ? "hindsight-card-line lead" : "hindsight-card-line", line)
      );
    }

    function renderBody(rev) {
      els.body.textContent = "";
      let nodes = rev.source === "gemini" ? buildStructuredNodes(rev) : [];
      if (!nodes.length) nodes = buildCardNodes(rev);
      if (!nodes.length) nodes = [make("div", "hindsight-card-line", "本局暂无复盘结论")];
      for (const node of nodes) els.body.appendChild(node);
      const openBtn = make("button", "hindsight-open-hub", "在主窗口查看");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        const key = currentKey;
        try {
          if (typeof onOpenHub === "function") onOpenHub(key);
          else if (root && root.hsOverlay && typeof root.hsOverlay.openHub === "function") root.hsOverlay.openHub(key);
        } catch { /* 主窗口未就绪时静默忽略 */ }
      });
      els.body.appendChild(openBtn);
    }

    function hide() {
      if (els.card) els.card.hidden = true;
      currentKey = "";
      // 复盘清空（新局开始）后重置关闭记忆，避免下一局同 key 被旧 dismissedKey 误隐藏。
      dismissedKey = null;
    }

    function render(review) {
      if (!els.card || !els.body) return false;
      if (!DESKTOP_POPUP_ENABLED) {
        hide();
        return false;
      }
      const hasPoints = Boolean(review && Array.isArray(review.points) && review.points.length);
      if (!review || typeof review !== "object" || (!review.card && !review.summary && !hasPoints)) {
        hide();
        return false;
      }
      const key = String(review.key || (review.ts ? `ts:${review.ts}` : ""));
      currentKey = key;
      if (dismissedKey !== null && key === dismissedKey) {
        els.card.hidden = true;
        return false;
      }
      const isGemini = review.source === "gemini";
      els.title.textContent = `赛后复盘 · ${isGemini ? "Gemini" : "本地兜底"}`;
      els.card.classList.toggle("gemini", isGemini);
      els.card.classList.toggle("local", !isGemini);
      renderMeta(review);
      renderBody(review);
      els.card.hidden = false;
      return true;
    }

    function dismiss() {
      if (!els.card || els.card.hidden) return;
      dismissedKey = currentKey;
      els.card.hidden = true;
      if (typeof syncHeight === "function") syncHeight();
    }

    if (els.closeBtn && typeof els.closeBtn.addEventListener === "function") {
      els.closeBtn.addEventListener("click", dismiss);
    }
    if (els.card) els.card.hidden = true;

    return {
      render,
      dismiss,
      getCurrentKey: () => currentKey,
      isDismissed: (key) => dismissedKey !== null && key === dismissedKey,
    };
  }

  return { createHindsightReviewView };
});
