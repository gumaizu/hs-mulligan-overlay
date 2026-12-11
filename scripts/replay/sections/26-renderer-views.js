"use strict";

const { assert, mkEls } = require("../helpers");

const format = require("../../../src/renderer/format");
const { createStatsView } = require("../../../src/renderer/statsView");

/**
 * 26. D53 渲染层拆分（二）：战绩视图（D69 精简 / D73 迁移）。
 *
 * 硬骨头是口径：留手样本不足时**不许**显示 0%，宁可给破折号。
 * D69 起偏差面板与局后复盘卡已移除，对应断言整段删除。
 * D73 起战绩从主窗抽屉搬进我方记牌窗的「战绩」视图——`miniStatsBtn` 变成可缺省入口，
 * 卡组 / 设置两块由 `25-renderer-modules.js` 的 `deckPicker` / `setupView` 覆盖。
 */

const STATS_IDS = [
  "statsTabOverview",
  "statsTabRecent",
  "statsOverviewBody",
  "statsRecentBody",
  "statsKpiGrid",
];

function testStatsView() {
  // 1) 宿主不提供迷你条入口（D73 记牌窗就是这种）：不许炸
  {
    const els = mkEls(STATS_IDS);
    const view = createStatsView({ els, format, syncHeight: () => {} });
    view.renderMatchStats(null);
    assert(els.statsKpiGrid.innerHTML.includes("今日胜率"), "缺 miniStatsBtn 也要照常渲染 KPI");
  }

  // 2) 有迷你条入口时：今日 0 场写 0 场且不给色调
  {
    const els = mkEls(STATS_IDS.concat(["miniStatsBtn"]));
    const view = createStatsView({ els, format, syncHeight: () => {} });
    view.renderMatchStats(null);
    assert(els.miniStatsBtn.textContent === "今日 0场", "无对局写 0 场");
    assert(!els.miniStatsBtn.classList.contains("good"), "无对局不给色调");
  }

  // 3) 有对局：徽标带胜平负与胜率，KPI 四张卡，分组与最近对局各自成行
  {
    const els = mkEls(STATS_IDS.concat(["miniStatsBtn"]));
    const view = createStatsView({ els, format, syncHeight: () => {} });
    view.renderMatchStats({
      today: { wins: 3, losses: 2, ties: 1, total: 6, winrate: 50 },
      overall: { wins: 30, losses: 20, ties: 0, total: 50, winrate: 60 },
      bySide: { first: { wins: 20, losses: 10, winrate: 66.7 }, coin: { wins: 10, losses: 10, winrate: 50 } },
      byDeck: [{ deckName: "快攻瞎", wins: 5, losses: 1, winrate: 83.3 }],
      byOpponentClass: [],
      recent: [{ id: "m1", result: "win", deckName: "快攻瞎", oppClassZh: "法师", isCoin: false, turns: 8 }],
    });
    assert(els.miniStatsBtn.textContent.includes("3胜2负1平"), "徽标要带胜平负");
    assert(els.miniStatsBtn.textContent.includes("50%"), "徽标要带胜率");
    assert(els.miniStatsBtn.classList.contains("good") === false, "50% 不给色调");
    assert(els.statsKpiGrid.innerHTML.includes("今日胜率"), "KPI 要有今日胜率");
    assert(els.statsKpiGrid.innerHTML.includes("先手"), "KPI 要有先后手");
    assert(els.statsOverviewBody.innerHTML.includes("快攻瞎"), "分组列表要列卡组");
    assert(els.statsRecentBody.innerHTML.includes('data-match-id="m1"'), "最近对局要带删除按钮");
    assert(els.statsRecentBody.innerHTML.includes("T8"), "最近对局要带回合数");
    assert(els.statsTabRecent.textContent === "最近对局 (1)", "最近对局页签要带条数");
  }

  // 4) 空分组与空最近对局各有兜底文案
  {
    const els = mkEls(STATS_IDS);
    const view = createStatsView({ els, format, syncHeight: () => {} });
    view.renderMatchStats({ recent: [], byDeck: [], byOpponentClass: [] });
    assert(els.statsOverviewBody.innerHTML.includes("暂无对局记录"), "空分组要说明");
    assert(els.statsRecentBody.innerHTML.includes("暂无已记录的对局"), "空最近对局要说明");
  }

  // 5) 页签：记住当前页，未知页签回落总览；切换要回调 syncHeight
  {
    const els = mkEls(STATS_IDS);
    let synced = 0;
    const view = createStatsView({ els, format, syncHeight: () => (synced += 1) });
    view.renderMatchStats({ recent: [], byDeck: [], byOpponentClass: [] });
    view.setTab("recent");
    assert(view.getTab() === "recent", "页签要记住");
    assert(els.statsRecentBody.hidden === false, "切到最近对局要显示对应面板");
    assert(els.statsOverviewBody.hidden === true, "总览要藏起来");
    view.setTab("不存在的页签");
    assert(view.getTab() === "overview", "未知页签回落总览");
    assert(els.statsOverviewBody.hidden === false, "回落总览要显示对应面板");
    assert(synced === 2, "两次切页签都要重新量高度");
  }
}

module.exports = async function testRendererViewModules() {
  console.log("\n=== 26. D53 渲染层拆分（二）战绩视图（D69 精简 / D73 迁移）断言 ===");
  testStatsView();
  console.log("  [PASS] 战绩三态与空兜底 + 迷你条入口可缺省 + 页签记忆与量高回调");
};
