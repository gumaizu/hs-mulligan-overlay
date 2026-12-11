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
  const { flushTrackerPush, buildTrackerState, pushStateToRenderer } = ctx.helpers;
  // 主窗口在 stepsA 里创建，这里按需重新取引用（同一对象，不是新建）
  const win = state.windowManager.win;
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

  const tacMiniDom = await win.webContents.executeJavaScript(`(() => ({
    visible: !document.getElementById('miniTacticalBadge')?.hidden,
    text: document.getElementById('miniTacticalBadge')?.textContent?.trim() || '',
    isLethal: document.getElementById('miniTacticalBadge')?.classList.contains('lethal') || false,
  }))()`);
  if (!tacMiniDom.visible || !tacMiniDom.isLethal || !tacMiniDom.text.includes("斩杀") || !tacMiniDom.text.includes("9张")) {
    throw new Error(`Tactical mini badge mismatch: ${JSON.stringify(tacMiniDom)}`);
  }

  await win.webContents.executeJavaScript(`document.getElementById('miniTacticalBadge').click()`);
  await new Promise((r) => setTimeout(r, 180));
  const tacBarDom = await win.webContents.executeJavaScript(`(() => ({
    barVisible: !document.getElementById('tacticalBar')?.hidden,
    stepsVisible: !document.getElementById('tacticalStepsBox')?.hidden,
    stepsText: document.getElementById('tacticalStepsBox')?.textContent?.trim() || '',
    warnText: document.getElementById('tacticalWarnings')?.textContent?.trim() || '',
    coachBtnHidden: Boolean(document.getElementById('aiCoachBtn')?.hidden),
  }))()`);
  if (
    !tacBarDom.barVisible ||
    !tacBarDom.stepsVisible ||
    !tacBarDom.stepsText.includes("火球术") ||
    !tacBarDom.warnText.includes("9张防爆牌") ||
    !tacBarDom.coachBtnHidden
  ) {
    throw new Error(`Tactical bar/steps DOM mismatch: ${JSON.stringify(tacBarDom)}`);
  }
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
  await state.windowManager.setMode("mini", { inactive: true });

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

  await new Promise((r) => setTimeout(r, 150));
  const statsMiniDom = await win.webContents.executeJavaScript(`(() => ({
    miniText: document.getElementById('miniStatsBtn')?.textContent?.trim() || '',
  }))()`);
  if (!statsMiniDom.miniText.includes("今日 1胜0负 100%")) {
    throw new Error(`Expected mini stats badge '今日 1胜0负 100%', got '${statsMiniDom.miniText}'`);
  }

  await win.webContents.executeJavaScript(`document.getElementById('miniStatsBtn').click()`);
  await new Promise((r) => setTimeout(r, 200));
  const statsDrawerDom = await win.webContents.executeJavaScript(`(() => ({
    drawerVisible: !document.getElementById('statsDrawer')?.hidden,
    kpiText: document.getElementById('statsKpiGrid')?.textContent?.trim() || '',
  }))()`);
  if (!statsDrawerDom.drawerVisible || !statsDrawerDom.kpiText.includes("100%")) {
    throw new Error(`Expected statsDrawer visible with 100% KPI, got ${JSON.stringify(statsDrawerDom)}`);
  }

  state.matchHistory.deleteMatch(smokeStats.recent[0].id);
  pushStateToRenderer();
  await new Promise((r) => setTimeout(r, 120));
  const statsAfterDelete = await win.webContents.executeJavaScript(
    `document.getElementById('miniStatsBtn')?.textContent?.trim() || ''`
  );
  if (statsAfterDelete !== "今日 0场") {
    throw new Error(`Expected mini stats badge reset to '今日 0场', got '${statsAfterDelete}'`);
  }
};
