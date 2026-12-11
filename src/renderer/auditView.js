"use strict";

/**
 * 「复盘最近对局」结果渲染（D74）。
 *
 * 只负责把主进程返回的结构化摘要画到战绩页顶部：加载态 → 一行摘要 + Top 错题列表，
 * 并支持收起 / 展开。请求本身在 `trackerPanels.js` 里发起（那边才持有 `api`）。
 *
 * 文案与 `npm run audit:replay` 的中文错题本保持同一口径：摘要行与错题行都照
 * `formatReport()` 的措辞来，别在这里另起一套说法。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsAuditView = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function createAuditView({ els, format }) {
    const { esc } = format;
    let open = false;

    function syncToggle() {
      els.auditToggleBtn.hidden = !els.auditResult.dataset.hasResult;
      els.auditToggleBtn.textContent = open ? "收起" : "展开";
      els.auditResult.hidden = !open;
    }

    /** 点击「复盘最近对局」的即时反馈：先把上一次结果清掉，避免旧数字冒充新结果。 */
    function renderLoading() {
      open = false;
      els.auditResult.dataset.hasResult = "";
      els.auditResult.hidden = true;
      els.auditSummary.textContent = "";
      els.auditIssues.innerHTML = "";
      els.auditStatus.textContent = "扫描日志中…";
      els.auditStatus.className = "audit-status";
      els.auditReplayBtn.disabled = true;
      els.auditReplayBtn.textContent = "扫描中";
      syncToggle();
    }

    /** 请求失败 / 找不到日志 / 没有可复盘回合：都只给一行中文提示，不摊错误栈。 */
    function renderMessage(text) {
      els.auditStatus.textContent = text;
      els.auditStatus.className = "audit-status warn";
      els.auditResult.dataset.hasResult = "";
      els.auditResult.hidden = true;
      els.auditSummary.textContent = "";
      els.auditIssues.innerHTML = "";
      els.auditReplayBtn.disabled = false;
      els.auditReplayBtn.textContent = "复盘最近对局";
      open = false;
      syncToggle();
    }

    function summaryLine(s) {
      const parts = [
        `复盘：${s.gameCount} 局 / ${s.turnCount} 个我方回合`,
        `漏斩杀 ${s.missedLethal}`,
        `顺序可优化 ${s.orderIssue}`,
        `路线分歧 ${s.lineDivergence}`,
      ];
      return parts.join(" · ");
    }

    function renderResult(res) {
      els.auditReplayBtn.disabled = false;
      els.auditReplayBtn.textContent = "复盘最近对局";
      if (!res || !res.ok) {
        renderMessage((res && res.message) || "复盘失败：没有拿到结果。");
        return;
      }
      const s = res.summary || {};
      els.auditStatus.textContent = res.files && res.files.length ? `已扫描 ${res.files.length} 个日志` : "";
      els.auditStatus.className = "audit-status ok";
      els.auditSummary.textContent = summaryLine(s);

      const issues = res.issues || [];
      if (!issues.length) {
        els.auditIssues.innerHTML =
          '<li class="audit-clean">未发现高价值复盘点，本批回合打得干净。</li>';
      } else {
        els.auditIssues.innerHTML = issues
          .map((it) => {
            const tag = `<span class="audit-tag">T${esc(it.turn)}·${esc(it.label)}</span>`;
            const file = it.file ? `<span class="audit-file">${esc(it.file)}</span>` : "";
            return `<li>${tag}<span class="audit-detail">${esc(it.detail)}</span>${file}</li>`;
          })
          .join("");
      }
      els.auditResult.dataset.hasResult = "1";
      open = true;
      syncToggle();
    }

    function toggle() {
      // 没有结果时也走一次 syncToggle：把按钮状态收敛回「隐藏」，
      // 避免误点之后文案/可见性和真实结果对不上。
      if (!els.auditResult.dataset.hasResult) {
        syncToggle();
        return false;
      }
      open = !open;
      syncToggle();
      return open;
    }

    return { renderLoading, renderResult, renderMessage, toggle };
  }

  return { createAuditView };
});
