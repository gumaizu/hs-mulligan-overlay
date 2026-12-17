"use strict";

(function () {
  const STYLE_ID = "hs-coach-guard-style";
  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }

  function ensureStyle(doc) {
    try {
      if (!doc || !doc.head || doc.getElementById(STYLE_ID)) return;
      const style = doc.createElement("style");
      style.id = STYLE_ID;
      style.textContent =
        ".coach-guard-bar{margin-top:4px;padding:3px 6px;border-left:2px solid #e0a800;background:rgba(224,168,0,.12);color:#f5c542;font-size:11px;line-height:1.35;word-break:break-all;}" +
        ".coach-guard-capture{margin-left:4px;padding:0 4px;font-size:10px;line-height:16px;background:transparent;border:1px solid rgba(232,228,217,.25);color:#8c8980;cursor:pointer;}" +
        ".coach-guard-capture:hover{color:#e8e4d9;border-color:rgba(232,228,217,.5);}";
      doc.head.appendChild(style);
    } catch (_) {
      // 样式挂载失败时退回内联样式
    }
  }

  function capturePayload(stateSnapshot, coach, guardAudit) {
    return {
      stateSnapshot: stateSnapshot || null,
      coachPlan: coach || null,
      guardAudit: guardAudit || null,
      note: "ui-capture",
    };
  }

  function invokeCapture(payload) {
    try {
      if (typeof window !== "undefined" && window.hsOverlay && typeof window.hsOverlay.captureBadCase === "function") {
        return Promise.resolve(window.hsOverlay.captureBadCase(payload));
      }
      if (typeof window !== "undefined" && typeof window.__hsCaptureBadCase === "function") {
        return Promise.resolve(window.__hsCaptureBadCase(payload));
      }
    } catch (_) {
      return Promise.resolve({ ok: false });
    }
    return Promise.resolve({ ok: false });
  }

  function decorate(cardEl, coach, stateSnapshot) {
    try {
      if (!cardEl || !coach || coach.status !== "ready") return;
      const doc = cardEl.ownerDocument || (typeof document !== "undefined" ? document : null);
      if (!doc) return;
      ensureStyle(doc);
      const guard = coach.guardAudit || null;
      const warnings = guard && Array.isArray(guard.warnings) ? guard.warnings.filter(Boolean) : [];
      if (warnings.length && !cardEl.querySelector(".coach-guard-bar")) {
        const bar = doc.createElement("div");
        bar.className = "coach-guard-bar";
        bar.textContent = `⚠ ${warnings[0]}${warnings.length > 1 ? ` 等${warnings.length}项` : ""}`;
        bar.title = warnings.join("\n");
        cardEl.appendChild(bar);
      }
      if (cardEl.querySelector(".coach-guard-capture")) return;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "coach-guard-capture no-drag";
      btn.title = "一键抓包存错题";
      btn.textContent = "👎抓包";
      btn.addEventListener("click", (ev) => {
        try {
          ev.preventDefault();
          ev.stopPropagation();
          btn.disabled = true;
          invokeCapture(capturePayload(stateSnapshot, coach, guard)).then((res) => {
            const ok = !!(res && res.ok);
            const savedPath = res && res.filePath ? String(res.filePath) : "";
            btn.textContent = ok ? "已存" : "失败";
            btn.title = ok ? savedPath || "已存" : `抓包失败：${(res && res.error) || "未知错误"}`;
            setTimeout(() => {
              btn.textContent = "👎抓包";
              btn.title = "一键抓包存错题";
              btn.disabled = false;
            }, 1200);
          });
        } catch (_) {
          btn.textContent = "失败";
          btn.disabled = false;
        }
      });
      const head = cardEl.querySelector(".coach-head");
      if (head) head.appendChild(btn);
      else cardEl.appendChild(btn);
    } catch (_) {
      // 渲染装饰失败绝不影响教练卡片主流程
    }
  }

  if (typeof globalThis !== "undefined" && globalThis.window) {
    globalThis.window.HsCoachGuardBar = { decorate };
  }
  if (typeof module === "object" && module.exports) {
    module.exports = { decorate };
  }
})();
