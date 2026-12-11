"use strict";

/**
 * 冒烟断言 C：战术斩杀与爆牌 / 偏差复盘 / 局后复盘兜底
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

  // Deviation review: drive one synthetic deviated turn through the real pipeline
  state.deviationTracker.reset();
  state.deviationTracker.onState({
    board: {
      active: true,
      isMyTurn: true,
      turn: 2,
      displayTurn: 1,
      availableMana: 3,
      friendlyMinions: [],
      opponentMinions: [],
      handCount: 1,
    },
    tactical: {
      active: true,
      isMyTurn: true,
      hasLethal: false,
      playSuggestion: {
        summary: "",
        steps: [],
        reason: "",
        plan: {
          plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
          useCoin: false,
          tradeSteps: [],
        },
      },
    },
  });
  state.deviationTracker.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
  state.deviationTracker.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 7, isCoinCard: false });
  state.deviationTracker.onState({
    board: { active: true, isMyTurn: false, turn: 3, displayTurn: 2, availableMana: 3 },
    tactical: null,
  });
  state.deviationTracker.endGame({ result: "loss", turns: 4, fingerprint: "seed:smoke-dev" });

  const smokeDeviation = state.deviationTracker.getReport();
  if (
    !smokeDeviation ||
    smokeDeviation.games < 1 ||
    !smokeDeviation.heldMana ||
    smokeDeviation.heldMana.turns < 1
  ) {
    throw new Error(`Deviation report smoke check failed: ${JSON.stringify(smokeDeviation)}`);
  }

  await win.webContents.executeJavaScript(`document.getElementById('statsTabDeviation').click()`);
  await new Promise((r) => setTimeout(r, 300));
  const devPanelDom = await win.webContents.executeJavaScript(`(() => ({
    tabActive: document.getElementById('statsTabDeviation')?.classList.contains('active') || false,
    bodyVisible: !document.getElementById('statsDeviationBody')?.hidden,
    bodyText: document.getElementById('statsDeviationBody')?.textContent?.trim() || '',
  }))()`);
  if (
    !devPanelDom.tabActive ||
    !devPanelDom.bodyVisible ||
    !devPanelDom.bodyText.includes("偏差回合率") ||
    !devPanelDom.bodyText.includes("留手") ||
    !devPanelDom.bodyText.includes("火球术")
  ) {
    throw new Error(`Deviation panel DOM mismatch: ${JSON.stringify(devPanelDom)}`);
  }
  state.deviationTracker.clear();
  await win.webContents.executeJavaScript(`document.getElementById('statsTabOverview').click()`);
  await new Promise((r) => setTimeout(r, 150));

  state.matchHistory.deleteMatch(smokeStats.recent[0].id);
  pushStateToRenderer();
  await new Promise((r) => setTimeout(r, 120));
  const statsAfterDelete = await win.webContents.executeJavaScript(
    `document.getElementById('miniStatsBtn')?.textContent?.trim() || ''`
  );
  if (statsAfterDelete !== "今日 0场") {
    throw new Error(`Expected mini stats badge reset to '今日 0场', got '${statsAfterDelete}'`);
  }

  // 局后复盘（D40）：真实管线走一遍 —— 记录漏斩回合 → 单次请求（smoke 是离线 stub）
  // → 静默降级成本地兜底卡片 → 收起后缩回迷你条。
  state.postgameTracker.reset();
  const pgSnap = {
    active: true,
    isMyTurn: true,
    turn: 15,
    displayTurn: 8,
    mana: { avail: 8, max: 8 },
    availableMana: 8,
    me: { hp: 12, armor: 0, hand: [], minions: [] },
    opp: { hp: 5, armor: 0, minions: [] },
  };
  state.postgameTracker.onState({
    boardSnapshot: pgSnap,
    tactical: { hasLethal: true, lethalSteps: ["火球术打脸"] },
    coachState: null,
  });
  state.postgameTracker.onState({
    boardSnapshot: { ...pgSnap, isMyTurn: false },
    tactical: null,
    coachState: null,
  });
  const smokePostgameTurns = state.postgameTracker.endGame({ result: "loss" }).turns;
  if (!smokePostgameTurns.length) {
    throw new Error("Postgame tracker 应记下漏斩回合");
  }
  state.windowManager.setMode("expanded", { inactive: true });
  await state.coachController.startPostgameReview({
    turns: smokePostgameTurns,
    result: "loss",
    deckName: "任务法",
    oppClassZh: "星舰法",
  });
  pushStateToRenderer();
  await new Promise((r) => setTimeout(r, 220));
  const postgameDom = await win.webContents.executeJavaScript(`(() => {
    const card = document.getElementById('postgameCard');
    return {
      visible: Boolean(card && !card.hidden),
      title: document.getElementById('postgameTitle')?.textContent?.trim() || '',
      text: card ? card.textContent.trim() : '',
      items: card ? card.querySelectorAll('.postgame-item').length : 0,
    };
  })()`);
  if (
    !postgameDom.visible ||
    !postgameDom.title.includes("局后复盘") ||
    !postgameDom.title.includes("本地") ||
    !postgameDom.text.includes("T8") ||
    postgameDom.items < 1
  ) {
    throw new Error(`Postgame card DOM mismatch: ${JSON.stringify(postgameDom)}`);
  }
  await win.webContents.executeJavaScript(`document.getElementById('postgameDismissBtn').click()`);
  await new Promise((r) => setTimeout(r, 220));
  const postgameAfter = await win.webContents.executeJavaScript(`(() => ({
    cardHidden: Boolean(document.getElementById('postgameCard')?.hidden),
    miniVisible: !document.getElementById('miniBar')?.hidden,
  }))()`);
  if (!postgameAfter.cardHidden || !postgameAfter.miniVisible) {
    throw new Error(`Postgame dismiss should hide card and collapse to mini: ${JSON.stringify(postgameAfter)}`);
  }

  results.postgameItems = postgameDom.items;
};
