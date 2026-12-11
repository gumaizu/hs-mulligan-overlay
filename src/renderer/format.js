"use strict";

/**
 * 渲染层格式化工具（D53）。
 *
 * 纯函数：不吃 DOM、不碰状态、不发 IPC，所以能在 Node 里直接 require 测边界。
 * 以前这些函数散在 `app.js` 各处，同一套「胜率怎么显示」的规则被复写了三遍。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsFormat = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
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

  return { esc, pad2, formatBeijing, fmtImpact, getStatusDotClass, fmtWr, wrTone, fmtLocalHHMM };
});
