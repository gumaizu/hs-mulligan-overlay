"use strict";

/**
 * 设置表单渲染（D73，从 `panelViews.js` 拆出）。
 *
 * 只管三块：log.config 状态 / 日志监听状态 / 本地 AI 教练配置。
 * 卡组切换与错配提示在 `deckPicker.js`，两边都只写自己那片 DOM，状态一律走入参。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsSetupView = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function createSetupView({ els, doc }) {
    const document_ = doc || (typeof document !== "undefined" ? document : null);

    function renderSetup(st) {
      if (!st) return;
      const lc = st.logConfig;
      if (!lc) {
        els.logConfigDetail.textContent = "未检测";
        els.logConfigDetail.className = "setup-desc";
      } else if (lc.configured) {
        els.logConfigDetail.textContent = `已就绪 ([Power] + [Decks] LogLevel=1) · ${lc.path}`;
        els.logConfigDetail.className = "setup-desc ok";
        els.fixLogConfigBtn.textContent = lc.fullyConfigured ? "重新校验" : "补全 Verbose";
      } else {
        els.logConfigDetail.textContent = `待补全 (${lc.missingKeys.join(", ")}) · ${lc.path}`;
        els.logConfigDetail.className = "setup-desc warn";
        els.fixLogConfigBtn.textContent =
          lc.powerConfigured && !lc.decksConfigured ? "一键补全 [Decks]" : "一键写入配置";
      }

      const ws = st.watcherStatus || {};
      const ds = st.decksWatcherStatus || {};
      if (ws.filePath) {
        const decksTag = ds.filePath ? "Decks.log 已连" : "等待 Decks.log";
        els.logWatchDetail.textContent = `Power.log 监听中 (${decksTag}) · ${ws.filePath}`;
        els.logWatchDetail.className = "setup-desc ok";
      } else if (ws.logsDir) {
        els.logWatchDetail.textContent = `已定位目录（等待生成日志）：${ws.logsDir}`;
        els.logWatchDetail.className = "setup-desc warn";
      } else {
        els.logWatchDetail.textContent = "未自动定位到炉石 Logs 目录，请手动选择";
        els.logWatchDetail.className = "setup-desc warn";
      }

      const ac = st.aiCoach || {};
      const basicEdition = String(ac.edition || "").toLowerCase() === "basic";
      // 基础版：设置页安静显示纯本地状态，不出现「未启动 / 未检测」这类 Ollama 告警。
      if (els.aiCoachHealthText && basicEdition) {
        els.aiCoachHealthText.textContent = "基础版 · 纯本地免费";
        els.aiCoachHealthText.className = "setup-health-pill ok";
      }
      if (els.aiCoachTestBtn) els.aiCoachTestBtn.disabled = basicEdition;
      if (els.aiCoachSaveBtn) els.aiCoachSaveBtn.disabled = basicEdition;
      els.aiCoachEnabledChk.checked = ac.enabled !== false;
      els.aiCoachAutoChk.checked = ac.autoTrigger !== false;
      // 正在输入的框不许被推送覆盖，否则打字打到一半会被旧值顶回去。
      const active = document_ ? document_.activeElement : null;
      if (active !== els.aiCoachUrlInput) {
        els.aiCoachUrlInput.value = ac.url || "http://127.0.0.1:11434";
      }
      if (active !== els.aiCoachModelInput) {
        els.aiCoachModelInput.value = ac.model || "qwen2.5:7b";
      }
    }

    return { renderSetup };
  }

  return { createSetupView };
});
