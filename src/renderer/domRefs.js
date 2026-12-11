"use strict";

/**
 * 渲染层 DOM 节点表（D53）。
 *
 * 把 60 多个 `getElementById` 收成一张表：`app.js` 不再自己列一遍，
 * 新模块只认表里的键，不认 HTML 里的 id —— 改 id 时只需改这里一处。
 * 传入 `doc` 而不是直接摸 `document`，是为了在回放测试里用假文档桩住整张表。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsDomRefs = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const IDS = [
    "miniBar",
    "miniStatusDot",
    "miniClassDot",
    "miniDeckName",
    "miniExpandBtn",
    "miniTacticalBadge",
    "miniStatsBtn",
    "miniSetupBtn",
    "miniHideBtn",

    "expandedPanel",
    "deckPickerBtn",
    "headerClassDot",
    "headerDeckName",
    "matchupBadge",
    "autoMatchBadge",
    "pinBtn",
    "statsToggleBtn",
    "setupToggleBtn",
    "collapseBtn",

    "tacticalBar",
    "tacticalPosture",
    "tacticalSummaryText",
    "tacticalWarnings",
    "aiCoachBtn",
    "tacticalStepsToggle",
    "tacticalStepsBox",
    "tacticalStepsList",

    "mismatchBanner",
    "mismatchText",
    "mismatchQuickSwitch",

    "deckPickerDrawer",
    "deckSearchInput",
    "refreshDataBtn",
    "deckListBox",

    "setupDrawer",
    "logConfigDetail",
    "fixLogConfigBtn",
    "logWatchDetail",
    "chooseLogsDirBtn",
    "aiCoachHealthText",
    "aiCoachEnabledChk",
    "aiCoachAutoChk",
    "aiCoachUrlInput",
    "aiCoachModelInput",
    "aiCoachSaveBtn",
    "aiCoachTestBtn",

    "statsDrawer",
    "statsTabOverview",
    "statsTabRecent",
    "statsTabDeviation",
    "clearTodayStatsBtn",
    "clearAllStatsBtn",
    "statsKpiGrid",
    "statsOverviewBody",
    "statsRecentBody",
    "statsDeviationBody",

    "mulliganGrid",
    "stripHint",
    "showGridBtn",
    "postgameCard",
    "postgameTitle",
    "postgameBody",
    "postgameDismissBtn",
    "idleView",
    "idleStatusText",
    "idleDeckStats",
    "overviewColumns",

    "footerStatusDot",
    "footerSyncText",
    "footerHotkeyHint",
    "openSiteBtn",
  ];

  /**
   * @param {Document} doc 渲染进程的 document（测试可传假文档）
   * @returns {Record<string, Element|null>} 键名与 HTML id 完全一致
   */
  function collectEls(doc) {
    const get = (id) => (doc && typeof doc.getElementById === "function" ? doc.getElementById(id) : null);
    const out = {};
    for (const id of IDS) out[id] = get(id);
    return out;
  }

  return { collectEls, IDS };
});
