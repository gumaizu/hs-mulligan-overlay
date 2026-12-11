"use strict";

/**
 * 冒烟断言 C：战术斩杀与爆牌 / 战绩记录与删除
 *
 * D48 从 src/main/main.js 的 runSmokeTest 整段搬出，只改了两处：
 *   - `__dirname` 换成 ctx.fixturePaths（搬迁后相对路径不再成立）；
 *   - 关键断言结果写进 ctx.results，供 index.js 拼 PASS 汇总行。
 * 断言逻辑本身一字未改。
 */

const fs = require("fs");
const path = require("path");
const { SITE_ORIGIN } = require("../../src/core/constants");
const { inspectLogConfig, ensurePowerLogConfig } = require("../../src/core/logConfig");
const { DataClient } = require("../../src/core/dataClient");
const { defaultLocalDataDirs } = require("../../src/core/localDataSource");
const { loadCardTextIndex } = require("../../src/core/cardTextIndex");
const { layoutFor, computeStripFrame, clampFrameToBounds } = require("../../src/core/choiceSlots");
const { buildStripData } = require("../../src/core/slotAdvisor");

module.exports = async function stepsC(ctx) {
  const { app, nativeImage, screen, state, ICON_PATH, ICON_ICO_PATH, smokeTempDir, fixturePaths, results } = ctx;
  const { flushTrackerPush, buildTrackerState, pushPanelState } = ctx.helpers;
  // D73：主悬浮窗已下线，战绩 / 设置都长在玩家记牌窗里
  const { trackerLines, completeIdx } = ctx.shared;
  const pWin = state.windowManager.trackerWins.player;
  const oWin = state.windowManager.trackerWins.opponent;

  // Inject my-turn combat board state for tactical lethal + 9-card mill warning check
  const tacticalSmokeLines = [
    "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=6",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=0",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=HEALTH value=30",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=DAMAGE value=22",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=900 CardID=BE_855",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ATK value=5",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=5",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=901 CardID=CORE_CS2_029",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=COST value=4",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=902 CardID=BE_558",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=903 CardID=BE_558",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=904 CardID=BE_558",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=905 CardID=BE_558",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=906 CardID=BE_558",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
  ];
  for (const line of tacticalSmokeLines) {
    state.parser.feedLine(line);
  }
  flushTrackerPush();
  await new Promise((r) => setTimeout(r, 150));

  // D73：主悬浮窗整窗下线，必斩/爆牌信息统一看玩家记牌窗的教练卡。
  const pCoachLethalDom = await pWin.webContents.executeJavaScript(`(() => {
    const card = document.getElementById('trackerCoachCard');
    return {
      visible: Boolean(card && !card.hidden),
      isLethal: Boolean(card && card.classList.contains('lethal')),
      text: card ? card.textContent.trim() : '',
    };
  })()`);
  if (
    !pCoachLethalDom.visible ||
    !pCoachLethalDom.isLethal ||
    !pCoachLethalDom.text.includes("可斩杀") ||
    !pCoachLethalDom.text.includes("火球术") ||
    pCoachLethalDom.text.includes("AI 教练")
  ) {
    throw new Error(`Player tracker lethal card DOM mismatch: ${JSON.stringify(pCoachLethalDom)}`);
  }

  state.parser.feedLine("D 11:47:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=WON");
  state.parser.feedLine("D 11:47:59.1000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=LOST");
  for (let i = completeIdx; i < trackerLines.length; i++) {
    state.parser.feedLine(trackerLines[i]);
  }
  flushTrackerPush();
  const afterEnd = buildTrackerState();
  if (afterEnd.active) {
    throw new Error("Expected tracker state active=false after STATE=COMPLETE");
  }

  const smokeStats = state.matchHistory ? state.matchHistory.getStats() : null;
  if (
    !smokeStats ||
    smokeStats.today.wins !== 1 ||
    smokeStats.recent.length !== 1 ||
    smokeStats.recent[0].oppArchetype !== "星舰法"
  ) {
    throw new Error(`MatchHistory smoke check failed: ${JSON.stringify(smokeStats)}`);
  }

  // D73：战绩视图迁进玩家记牌窗 —— 点顶部「战绩」页签，KPI 应显示 100%
  await new Promise((r) => setTimeout(r, 150));
  // 切视图前先记下牌库页的列表与教练卡片段，切回来要一字不差（视图切换不许丢状态）
  const deckBefore = await pWin.webContents.executeJavaScript(`(() => ({
    listHtml: document.getElementById('trackerList').innerHTML,
    coachHtml: document.getElementById('trackerCoachCard').innerHTML,
  }))()`);
  await pWin.webContents.executeJavaScript(`document.getElementById('viewTabStats').click()`);
  await new Promise((r) => setTimeout(r, 250));
  const statsViewDom = await pWin.webContents.executeJavaScript(`(() => ({
    viewVisible: !document.getElementById('trackerViewStats').hidden,
    deckHidden: document.getElementById('trackerViewDeck').hidden,
    kpiText: document.getElementById('statsKpiGrid')?.textContent?.trim() || '',
    recentRows: document.querySelectorAll('#statsRecentBody .recent-match-row').length,
  }))()`);
  if (
    !statsViewDom.viewVisible ||
    !statsViewDom.deckHidden ||
    !statsViewDom.kpiText.includes("100%") ||
    statsViewDom.recentRows !== 1
  ) {
    throw new Error(`Expected tracker stats view with 100% KPI, got ${JSON.stringify(statsViewDom)}`);
  }

  // D74：「复盘最近对局」按钮要在战绩页，点一下必须给出中文反馈（不抛、不卡主进程）。
  // 冒烟不碰真实机器（不定位注册表/进程），所以这里走的是「没有日志目录」分支。
  const auditBtnDom = await pWin.webContents.executeJavaScript(`(() => {
    const btn = document.getElementById('auditReplayBtn');
    return { exists: Boolean(btn), text: btn ? btn.textContent.trim() : '' };
  })()`);
  if (!auditBtnDom.exists || !auditBtnDom.text.includes("复盘")) {
    throw new Error(`Audit replay button missing: ${JSON.stringify(auditBtnDom)}`);
  }
  await pWin.webContents.executeJavaScript(`document.getElementById('auditReplayBtn').click()`);
  await new Promise((r) => setTimeout(r, 800));
  const auditAfterClick = await pWin.webContents.executeJavaScript(`(() => {
    const btn = document.getElementById('auditReplayBtn');
    const status = document.getElementById('auditStatus');
    return {
      status: status ? status.textContent.trim() : '',
      statusClass: status ? status.className : '',
      btnText: btn ? btn.textContent.trim() : '',
      disabled: btn ? btn.disabled : null,
      resultHidden: document.getElementById('auditResult').hidden,
    };
  })()`);
  if (!auditAfterClick.status || auditAfterClick.disabled || auditAfterClick.resultHidden !== true) {
    throw new Error(`Audit replay click gave no usable feedback: ${JSON.stringify(auditAfterClick)}`);
  }
  if (auditAfterClick.btnText !== "复盘最近对局") {
    throw new Error(`Audit replay button should be clickable again, got '${auditAfterClick.btnText}'`);
  }
  results.auditStatus = auditAfterClick.status.slice(0, 40);

  // 删除该局后：最近对局清空、今日胜率回到破折号
  state.matchHistory.deleteMatch(smokeStats.recent[0].id);
  pushPanelState();
  await new Promise((r) => setTimeout(r, 250));
  const statsAfterDelete = await pWin.webContents.executeJavaScript(`(() => ({
    recentRows: document.querySelectorAll('#statsRecentBody .recent-match-row').length,
    kpiText: document.getElementById('statsKpiGrid')?.textContent?.trim() || '',
  }))()`);
  if (statsAfterDelete.recentRows !== 0 || statsAfterDelete.kpiText.includes("100%")) {
    throw new Error(`Expected tracker stats reset after delete, got ${JSON.stringify(statsAfterDelete)}`);
  }

  // 切回牌库视图：教练卡内容不许被视图切换弄丢（D73 红线）
  await pWin.webContents.executeJavaScript(`document.getElementById('viewTabDeck').click()`);
  await new Promise((r) => setTimeout(r, 200));
  const backToDeck = await pWin.webContents.executeJavaScript(`(() => ({
    deckVisible: !document.getElementById('trackerViewDeck').hidden,
    statsHidden: document.getElementById('trackerViewStats').hidden,
    listHtml: document.getElementById('trackerList').innerHTML,
    coachHtml: document.getElementById('trackerCoachCard').innerHTML,
  }))()`);
  if (
    !backToDeck.deckVisible ||
    !backToDeck.statsHidden ||
    backToDeck.listHtml !== deckBefore.listHtml ||
    backToDeck.coachHtml !== deckBefore.coachHtml
  ) {
    throw new Error(
      `Switching back to deck view lost content: ${JSON.stringify({ backToDeck, deckBefore })}`
    );
  }
  // PASS 汇总行只放一段可读摘要，KPI 原文是多行带缩进的 DOM 文本
  results.statsViewKpi = statsViewDom.kpiText.replace(/\s+/g, " ").trim().slice(0, 24);
};
