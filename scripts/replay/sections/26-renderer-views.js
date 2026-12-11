"use strict";

const { assert, mkEl, mkEls } = require("../helpers");

const format = require("../../../src/renderer/format");
const domRefs = require("../../../src/renderer/domRefs");
const { createStatsView } = require("../../../src/renderer/statsView");
const { createPanelViews } = require("../../../src/renderer/panelViews");

/**
 * 26. D53 渲染层拆分（二）：战绩 / 卡组抽屉 / 设置抽屉（D69 精简）。
 *
 * 硬骨头是口径：留手样本不足时**不许**显示 0%，宁可给破折号。
 * D69 起偏差面板与局后复盘卡已移除，对应断言整段删除。
 */

function testStatsView() {
  const els = mkEls(domRefs.IDS);
  const view = createStatsView({
    els,
    format,
    syncHeight: () => {},
  });

  // 1) 今日 0 场：徽标写 0 场且不给色调
  view.renderMatchStats(null);
  assert(els.miniStatsBtn.textContent === "今日 0场", "无对局写 0 场");
  assert(!els.miniStatsBtn.classList.contains("good"), "无对局不给色调");

  // 2) 有对局：徽标带胜平负与胜率，KPI 四张卡，分组与最近对局各自成行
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
  assert(els.statsKpiGrid.innerHTML.includes("今日胜率"), "KPI 要有今日胜率");
  assert(els.statsKpiGrid.innerHTML.includes("先手"), "KPI 要有先后手");
  assert(els.statsOverviewBody.innerHTML.includes("快攻瞎"), "分组列表要列卡组");
  assert(els.statsRecentBody.innerHTML.includes('data-match-id="m1"'), "最近对局要带删除按钮");
  assert(els.statsRecentBody.innerHTML.includes("T8"), "最近对局要带回合数");

  // 3) 空分组与空最近对局各有兜底文案
  view.renderMatchStats({ recent: [], byDeck: [], byOpponentClass: [] });
  assert(els.statsOverviewBody.innerHTML.includes("暂无对局记录"), "空分组要说明");
  assert(els.statsRecentBody.innerHTML.includes("暂无已记录的对局"), "空最近对局要说明");

  // 4) 页签：记住当前页，未知页签回落总览
  view.setTab("recent");
  assert(view.getTab() === "recent", "页签要记住");
  assert(els.statsRecentBody.hidden === false, "切到最近对局要显示对应面板");
  view.setTab("不存在的页签");
  assert(view.getTab() === "overview", "未知页签回落总览");
  assert(els.statsOverviewBody.hidden === false, "回落总览要显示对应面板");
}

function testPanelViews() {
  const els = mkEls(domRefs.IDS);
  const activeEl = mkEl("aiCoachUrlInput");
  const view = createPanelViews({
    els,
    format,
    api: { selectDeck: async () => {} },
    doc: { activeElement: activeEl, getElementById: () => null },
    onDeckPicked: async () => {},
  });

  // 1) 卡组列表：过滤 + 选中态 + 胜率
  const state = {
    selectedDeckCode: "AA1",
    classColors: { 法师: { border: "#33aaff" } },
    decks: [
      { code: "AA1", archetype: "快攻瞎", classZh: "恶魔猎手", archetypeEn: "aggro", winrate: 55.2, games: 1200 },
      { code: "AA2", archetype: "控制法", classZh: "法师", archetypeEn: "control", winrate: null, games: 30 },
    ],
  };
  view.renderDeckList(state, "");
  assert(els.deckListBox.innerHTML.includes("deck-opt selected"), "选中的卡组要有 selected");
  assert(els.deckListBox.innerHTML.includes("55.2%"), "有胜率要显示");
  assert(els.deckListBox.innerHTML.includes("—"), "无胜率给破折号");
  view.renderDeckList(state, "控制");
  assert(!els.deckListBox.innerHTML.includes("快攻瞎"), "搜索要能过滤");
  view.renderDeckList(state, "zzz");
  assert(els.deckListBox.innerHTML.includes("无匹配卡组"), "无匹配要有兜底文案");

  // 2) 设置抽屉：三种日志配置态各给对应文案
  view.renderSetupDrawer({
    logConfig: { configured: true, fullyConfigured: true, path: "C:/Logs" },
    watcherStatus: { filePath: "C:/Logs/Power.log" },
    decksWatcherStatus: { filePath: "C:/Logs/Decks.log" },
    aiCoach: { enabled: true, autoTrigger: false, url: "http://127.0.0.1:11434", model: "qwen2.5:7b" },
  });
  assert(els.logConfigDetail.textContent.includes("已就绪"), "已配置要有就绪文案");
  assert(els.fixLogConfigBtn.textContent === "重新校验", "完全配置后按钮改校验");
  assert(els.logWatchDetail.textContent.includes("Decks.log 已连"), "双日志都连上要说明");
  assert(els.aiCoachAutoChk.checked === false, "自动触发关闭要反映到勾选");

  view.renderSetupDrawer({
    logConfig: {
      configured: false,
      missingKeys: ["Power"],
      path: "C:/Logs",
      powerConfigured: false,
      decksConfigured: false,
    },
    watcherStatus: { logsDir: "C:/Logs" },
    decksWatcherStatus: {},
    aiCoach: {},
  });
  assert(els.logConfigDetail.textContent.includes("待补全"), "未配置要有待补全文案");
  assert(els.fixLogConfigBtn.textContent === "一键写入配置", "都没配好时按钮写配置");
  assert(els.logWatchDetail.textContent.includes("已定位目录"), "有目录但没文件要说明");

  view.renderSetupDrawer({ logConfig: null, watcherStatus: {}, decksWatcherStatus: {}, aiCoach: {} });
  assert(els.logConfigDetail.textContent === "未检测", "缺配置给未检测");
  assert(els.logWatchDetail.textContent.includes("请手动选择"), "没目录要引导手选");

  // 3) 正在输入的框不许被推送覆盖
  const typing = createPanelViews({
    els,
    format,
    api: {},
    doc: { activeElement: els.aiCoachUrlInput, getElementById: () => null },
    onDeckPicked: async () => {},
  });
  els.aiCoachUrlInput.value = "用户正在输入";
  typing.renderSetupDrawer({ aiCoach: { url: "http://old" }, watcherStatus: {}, decksWatcherStatus: {} });
  assert(els.aiCoachUrlInput.value === "用户正在输入", "焦点在输入框时不许覆盖");
}

module.exports = async function testRendererViewModules() {
  console.log("\n=== 26. D53 渲染层拆分（二）战绩 / 卡组 / 设置（D69 精简）断言 ===");
  testStatsView();
  testPanelViews();
  console.log("  [PASS] 战绩三态与空兜底 + 页签记忆 + 设置抽屉三态");
};
