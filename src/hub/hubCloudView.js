"use strict";
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HsLightCompassCloudView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const SRC_ZH = { remote: "远端", cache: "缓存", seed: "种子" };
  // 基础版 / 未配 Key 的安静状态文案（不出现「未配置 / 缺密钥 / 连接失败」）。
  const BASIC_TEXT = "基础版 · 纯本地免费";
  const GEM_ZH = {
    ready: "正常",
    auth_error: "鉴权失败",
    rate_limited: "限流",
    server_error: "服务端错误",
    timeout: "超时",
    invalid_format: "格式异常",
    offline: "离线",
    not_configured: "未配置",
    error: "异常",
  };

  const tog = (el, cls, flag) => {
    if (el && el.classList && typeof el.classList.toggle === "function") {
      el.classList.toggle(cls, Boolean(flag));
    }
  };
  const setTone = (el, ok, err, warn) => {
    tog(el, "is-ok", ok);
    tog(el, "is-err", err);
    tog(el, "is-warn", warn);
  };

  function formatFeed(f, formatTime) {
    if (!f) return "--";
    const parts = [SRC_ZH[f.source] || "未加载"];
    if (f.updatedAt && typeof formatTime === "function") parts.push(formatTime(f.updatedAt));
    if (f.lastError) parts.push(f.lastError);
    return parts.join(" · ");
  }

  function fmtTok(n) {
    const v = Math.max(0, Number(n) || 0);
    if (v >= 1000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    return String(Math.round(v));
  }

  function formatUsage(b) {
    const calls = Math.max(0, Math.floor(Number(b && b.calls) || 0));
    if (calls <= 0) return "0次";
    const inTok = Number(b && b.inTok) || 0;
    const outTok = Number(b && b.outTok) || 0;
    return `${calls}次 · ${fmtTok(inTok)}/${fmtTok(outTok)}`;
  }

  function applyCloudStatus(E, st, { api, formatTime, num }) {
    const cl = st && st.cloud && typeof st.cloud === "object" ? st.cloud : null;
    const gm = cl && cl.gemini ? cl.gemini : null;
    const edition = String((st && st.edition) || (st && st.api && st.api.edition) || "pro").toLowerCase();
    const basic = edition === "basic";
    const gs = gm && gm.lastStatus ? String(gm.lastStatus) : "";
    const gErr = gs === "auth_error" || gs === "server_error" || gs === "offline" || gs === "error";
    const gWarn = gs === "rate_limited" || gs === "timeout" || gs === "invalid_format";
    tog(E.statusApiDot, "on", basic || (api && !gErr && !gWarn));
    tog(E.statusApiDot, "err", !basic && gErr);
    tog(E.statusApiDot, "warn", !basic && gWarn);
    if (!cl) {
      if (basic && E.cloudGeminiStatus) {
        E.cloudGeminiStatus.textContent = BASIC_TEXT;
        setTone(E.cloudGeminiStatus, false, false, false);
      }
      return;
    }

    const mf = cl.metaFeed || {};
    const rd = cl.opponentRadar || {};
    const bl = cl.blunderSync || {};
    if (E.cloudMetaStatus) {
      E.cloudMetaStatus.textContent = formatFeed(mf, formatTime);
      setTone(E.cloudMetaStatus, mf.source === "remote" && !mf.lastError, Boolean(mf.lastError), mf.source === "cache" || mf.source === "seed");
    }
    if (E.cloudRadarStatus) {
      E.cloudRadarStatus.textContent = formatFeed(rd, formatTime);
      setTone(E.cloudRadarStatus, rd.source === "remote" && !rd.lastError, Boolean(rd.lastError), rd.source === "cache" || rd.source === "seed");
    }
    if (E.cloudBlunderStatus) {
      const pc = Math.max(0, num(bl.pendingCount));
      E.cloudBlunderStatus.textContent = `待传 ${pc} 条`;
      setTone(E.cloudBlunderStatus, pc === 0, false, pc > 0);
    }
    if (E.cloudGeminiStatus) {
      E.cloudGeminiStatus.textContent = basic
        ? BASIC_TEXT
        : gs
          ? `${GEM_ZH[gs] || gs}${gm && gm.lastError ? ` · ${gm.lastError}` : ""}`
          : api
            ? "尚无请求"
            : "纯本地 · 未启用云端";
      setTone(E.cloudGeminiStatus, !basic && gs === "ready", !basic && gErr, !basic && gWarn);
    }
    if (cl.usage) {
      if (E.cloudUsageToday) E.cloudUsageToday.textContent = formatUsage(cl.usage.today);
      if (E.cloudUsageWeek) E.cloudUsageWeek.textContent = formatUsage(cl.usage.week);
    }
    if (E.cloudRefreshStatus && !cl.refreshing && cl.lastRefreshAt && typeof formatTime === "function") {
      E.cloudRefreshStatus.textContent = `上次刷新 ${formatTime(cl.lastRefreshAt)} · 每 15 分钟静默校验`;
    }
  }

  return { SRC_ZH, GEM_ZH, BASIC_TEXT, formatFeed, formatUsage, applyCloudStatus };
});
