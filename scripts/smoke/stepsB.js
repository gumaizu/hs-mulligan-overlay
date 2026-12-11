"use strict";

/**
 * 冒烟断言 B：发现贴牌条 / 小样本与回溯 / 出牌建议 / AI 教练 / 发现态切换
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

module.exports = async function stepsB(ctx) {
  const { app, nativeImage, screen, state, ICON_PATH, ICON_ICO_PATH, smokeTempDir, fixturePaths, results } = ctx;
  const { flushTrackerPush, buildTrackerState, pushStateToRenderer } = ctx.helpers;
  // 主窗口在 stepsA 里创建，这里按需重新取引用（同一对象，不是新建）
  const win = state.windowManager.win;
  const pWin = state.windowManager.trackerWins.player;
  const oWin = state.windowManager.trackerWins.opponent;

  // 5c. 贴牌条（D24/D25）：发现三选一 → 3 个槽位贴到量出来的位置，选完自动收起
  const stripWin = state.windowManager.slotStripWin;
  if (!stripWin) throw new Error("slotStrip window was not created");
  if (stripWin.webContents.isLoading()) {
    await new Promise((resolve) => stripWin.webContents.once("did-finish-load", resolve));
  }
  const discoverSmokeLines = [
    "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() - id=9 Player=PlayerOne#1234 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1",
    "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() - Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=68 zone=SETASIDE zonePos=0 cardId= player=1]",
    "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烈焰风暴 id=801 zone=SETASIDE zonePos=1 cardId=CS2_032 player=1]",
    "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=火球术 id=802 zone=SETASIDE zonePos=2 cardId=CS2_029 player=1]",
    "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=寒冰箭 id=803 zone=SETASIDE zonePos=3 cardId=CS2_024 player=1]",
    "D 11:48:00.0000000 GameState.DebugPrintPower() -     tag=TURN value=6",
  ];
  for (const line of discoverSmokeLines) {
    state.parser.feedLine(line);
  }
  await new Promise((r) => setTimeout(r, 250));

  const stripDom = await stripWin.webContents.executeJavaScript(`(() => {
    const slots = Array.from(document.querySelectorAll('#strip .slot'));
    return {
      count: slots.length,
      lefts: slots.map(s => s.style.left),
      widths: slots.map(s => s.style.width),
      text: slots.map(s => s.textContent.trim()),
    };
  })()`);
  const stripLayout = layoutFor("discover", 3);
  const stripFrame = computeStripFrame({
    gameRect: screen.getPrimaryDisplay().bounds,
    layout: stripLayout,
  });
  const stripBounds = stripWin.getBounds();
  if (
    stripDom.count !== 3 ||
    !stripWin.isVisible() ||
    !stripDom.text.every((t) => t.length > 0) ||
    // 烈焰风暴在 AOE 规格表里 → 关键牌星标；同时命中发现牌胜率表（1200 次）→ 胜率 + 增益
    !stripDom.text[0].includes("★") ||
    !stripDom.text[0].includes("发现 56%") ||
    !stripDom.text[0].includes("+2.2%") ||
    stripDom.text[0].includes("全服") ||
    // 火球术只有 180 次样本：出胜率、不出增益（<300）
    !stripDom.text[1].includes("发现 49%") ||
    stripDom.text[1].includes("+") ||
    // 寒冰箭不在表里：明说「无统计」，不能留白也不能编一个数出来
    !stripDom.text[2].includes("无统计") ||
    stripDom.text[2].includes("发现") ||
    stripBounds.width !== stripFrame.width ||
    stripBounds.height !== stripFrame.maxHeight ||
    stripBounds.y !== stripFrame.bottom - stripFrame.maxHeight
  ) {
    throw new Error(
      `Slot strip mismatch: dom=${JSON.stringify(stripDom)} bounds=${JSON.stringify(
        stripBounds
      )} frame=${JSON.stringify(stripFrame)}`
    );
  }
  // 选完就收起，不能留在屏幕上
  state.parser.feedLine("D 11:48:05.0000000 GameState.SendChoices() - id=9 ChoiceType=GENERAL");
  await new Promise((r) => setTimeout(r, 150));
  if (stripWin.isVisible()) {
    throw new Error("Slot strip should be hidden after discover ends");
  }

  // 5d. 小样本档（30~99 次 → `发现 52%·38`）+ 回溯刷新（复用实体 ID 后刷新成火球术）
  const lowSampleSmokeLines = [
    "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() - id=10 Player=PlayerOne#1234 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1",
    "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() - Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=68 zone=SETASIDE zonePos=0 cardId= player=1]",
    "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烈焰风暴 id=801 zone=SETASIDE zonePos=1 cardId=CS2_032 player=1]",
    "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=暴风雪 id=804 zone=SETASIDE zonePos=2 cardId=CS2_031 player=1]",
    "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=寒冰箭 id=803 zone=SETASIDE zonePos=3 cardId=CS2_024 player=1]",
    "D 11:48:06.0000000 GameState.DebugPrintPower() -     tag=TURN value=7",
  ];
  for (const line of lowSampleSmokeLines) state.parser.feedLine(line);
  await new Promise((r) => setTimeout(r, 200));

  const lowSampleDom = await stripWin.webContents.executeJavaScript(`(() => {
    const slots = Array.from(document.querySelectorAll('#strip .slot'));
    return {
      count: slots.length,
      text: slots.map(s => s.textContent.trim()),
      lowSpans: document.querySelectorAll('#strip .disc-low').length,
    };
  })()`);
  if (
    lowSampleDom.count !== 3 ||
    !lowSampleDom.text[0].includes("发现 56%") ||
    !lowSampleDom.text[0].includes("+2.2%") ||
    // 暴风雪 38 次：小样本档 `发现 52%·38`，不出增益
    !lowSampleDom.text[1].includes("发现 52%·38") ||
    lowSampleDom.text[1].includes("+") ||
    lowSampleDom.lowSpans !== 1 ||
    // 寒冰箭无统计
    !lowSampleDom.text[2].includes("无统计") ||
    lowSampleDom.text.some((t) => t.includes("全服"))
  ) {
    throw new Error(`Discover low-sample mismatch: ${JSON.stringify(lowSampleDom)}`);
  }

  const rewindSmokeLines = [
    "D 11:48:07.0000000 GameState.SendChoices() - id=10 ChoiceType=GENERAL",
    "D 11:48:08.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=暴风雪 id=804 zone=HAND zonePos=4 cardId=CS2_031 player=1] CardID=CORE_CS2_029",
    "D 11:48:08.0000000 GameState.DebugPrintPower() -     tag=ZONE value=SETASIDE",
    "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() - id=10 Player=PlayerOne#1234 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1",
    "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烈焰风暴 id=801 zone=SETASIDE zonePos=1 cardId=CS2_032 player=1]",
    "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=暴风雪 id=804 zone=HAND zonePos=4 cardId=CS2_031 player=1]",
    "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=寒冰箭 id=803 zone=SETASIDE zonePos=3 cardId=CS2_024 player=1]",
    "D 11:48:08.1000000 ChoiceCardMgr.WaitThenShowChoices() - id=10 WAIT for taskList 199",
  ];
  for (const line of rewindSmokeLines) state.parser.feedLine(line);
  await new Promise((r) => setTimeout(r, 250));

  const fallbackDom = await stripWin.webContents.executeJavaScript(`(() => {
    const slots = Array.from(document.querySelectorAll('#strip .slot'));
    return {
      count: slots.length,
      text: slots.map(s => s.textContent.trim()),
      lowSpans: document.querySelectorAll('#strip .disc-low').length,
    };
  })()`);
  if (
    fallbackDom.count !== 3 ||
    !fallbackDom.text[0].includes("发现 56%") ||
    !fallbackDom.text[0].includes("+2.2%") ||
    // 回溯重写 id=804 为 火球术（本套 180 次 49%，正常档）
    !fallbackDom.text[1].includes("发现 49%") ||
    fallbackDom.lowSpans !== 0 ||
    !fallbackDom.text[2].includes("无统计") ||
    fallbackDom.text.some((t) => t.includes("全服"))
  ) {
    throw new Error(`Discover rewind mismatch: ${JSON.stringify(fallbackDom)}`);
  }
  state.parser.feedLine("D 11:48:09.0000000 GameState.SendChoices() - id=10 ChoiceType=GENERAL");
  await new Promise((r) => setTimeout(r, 150));
  if (stripWin.isVisible()) {
    throw new Error("Slot strip should be hidden after rewind discover ends");
  }

  // Inject non-lethal my-turn state with playable Quest first to verify 💡 playSuggestion UI
  const suggestSmokeLines = [
    "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1",
    "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=1",
    "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=0",
    "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=HEALTH value=30",
    "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=DAMAGE value=0",
    "D 11:47:48.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=899 CardID=TLC_460",
    "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=COST value=1",
    "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=QUEST value=1",
  ];
  for (const line of suggestSmokeLines) {
    state.parser.feedLine(line);
  }
  flushTrackerPush();
  await new Promise((r) => setTimeout(r, 150));

  const sugMiniDom = await win.webContents.executeJavaScript(`(() => ({
    visible: !document.getElementById('miniTacticalBadge')?.hidden,
    text: document.getElementById('miniTacticalBadge')?.textContent?.trim() || '',
    isSuggest: document.getElementById('miniTacticalBadge')?.classList.contains('suggest') || false,
  }))()`);
  if (!sugMiniDom.visible || !sugMiniDom.isSuggest || !sugMiniDom.text.includes("挂任务：禁忌序列")) {
    throw new Error(`Suggest mini badge mismatch: ${JSON.stringify(sugMiniDom)}`);
  }

  await win.webContents.executeJavaScript(`document.getElementById('miniTacticalBadge').click()`);
  await new Promise((r) => setTimeout(r, 180));
  const sugBarDom = await win.webContents.executeJavaScript(`(() => ({
    barVisible: !document.getElementById('tacticalBar')?.hidden,
    stepsVisible: !document.getElementById('tacticalStepsBox')?.hidden,
    stepsText: document.getElementById('tacticalStepsBox')?.textContent?.trim() || '',
  }))()`);
  if (!sugBarDom.barVisible || !sugBarDom.stepsVisible || !sugBarDom.stepsText.includes("禁忌序列")) {
    throw new Error(`Suggest bar/steps DOM mismatch: ${JSON.stringify(sugBarDom)}`);
  }

  // Smoke check right-side player tracker AI Coach ready & offline rendering without hitting live Ollama
  const readyCoachMock = {
    status: "ready",
    enabled: true,
    pick: "A",
    steps: ["挂任务：禁忌序列", "点英雄技能"],
    reason: "优先启动任务进度并打满费用",
    latencyMs: 410,
    model: "qwen2.5:3b",
  };    state.windowManager.send("overlay:ai-coach", readyCoachMock);
  state.windowManager.sendTrackerSide("player", "overlay:ai-coach", readyCoachMock);
  await new Promise((r) => setTimeout(r, 100));
  const pCoachReadyDom = await pWin.webContents.executeJavaScript(`(() => {
    const card = document.getElementById('trackerCoachCard');
    return {
      visible: Boolean(card && !card.hidden),
      isReady: Boolean(card && card.classList.contains('ready')),
      hasRefresh: Boolean(card && card.querySelector("[data-action='refresh-coach']")),
      stepCount: card ? card.querySelectorAll('.coach-order-step').length : 0,
      text: card ? card.textContent.trim() : '',
    };
  })()`);
  if (
    !pCoachReadyDom.visible ||
    !pCoachReadyDom.isReady ||
    !pCoachReadyDom.hasRefresh ||
    pCoachReadyDom.stepCount !== 2 ||
    !pCoachReadyDom.text.includes("AI 教练") ||
    !pCoachReadyDom.text.includes("挂任务") ||
    !pCoachReadyDom.text.includes("英雄技能")
  ) {
    throw new Error(`Player tracker AI Coach ready DOM mismatch: ${JSON.stringify(pCoachReadyDom)}`);
  }

  // 方案 C（模型自主提的方案）标题必须与 A/B 区分开
  const autoCoachMock = { ...readyCoachMock, pick: "C", steps: ["寒冰箭 解 3/2 海盗", "点英雄技能"] };
  state.windowManager.send("overlay:ai-coach", autoCoachMock);
  state.windowManager.sendTrackerSide("player", "overlay:ai-coach", autoCoachMock);
  await new Promise((r) => setTimeout(r, 100));
  const pCoachAutoDom = await pWin.webContents.executeJavaScript(`(() => {
    const card = document.getElementById('trackerCoachCard');
    return { text: card ? card.textContent.trim() : '' };
  })()`);
  if (!pCoachAutoDom.text.includes("AI 教练 · 自主方案")) {
    throw new Error(`AI Coach 方案C 标题应为「自主方案」: ${JSON.stringify(pCoachAutoDom)}`);
  }

  // Smoke check Discover -> Normal card switch on right-side player tracker
  const discoverCoachMock = {
    mode: "discover",
    status: "ready",
    enabled: true,
    choiceId: 77,
    pick: 2,
    cardName: "寒冰箭",
    reason: "低费直伤兼顾解场与抢血",
    latencyMs: 390,
    model: "qwen2.5:3b",
  };
  state.windowManager.send("overlay:ai-coach", discoverCoachMock);
  state.windowManager.sendTrackerSide("player", "overlay:ai-coach", discoverCoachMock);
  await new Promise((r) => setTimeout(r, 100));
  const pCoachDiscoverDom = await pWin.webContents.executeJavaScript(`(() => {
    const card = document.getElementById('trackerCoachCard');
    return {
      visible: Boolean(card && !card.hidden),
      isDiscover: Boolean(card && card.classList.contains('discover')),
      text: card ? card.textContent.trim() : '',
    };
  })()`);
  if (
    !pCoachDiscoverDom.visible ||
    !pCoachDiscoverDom.isDiscover ||
    !pCoachDiscoverDom.text.includes("AI 发现") ||
    !pCoachDiscoverDom.text.includes("推荐选第 2 张 · 寒冰箭")
  ) {
    throw new Error(`Player tracker AI Discover DOM mismatch: ${JSON.stringify(pCoachDiscoverDom)}`);
  }

  state.windowManager.send("overlay:ai-coach", readyCoachMock);
  state.windowManager.sendTrackerSide("player", "overlay:ai-coach", readyCoachMock);
  await new Promise((r) => setTimeout(r, 80));
  const pCoachBackDom = await pWin.webContents.executeJavaScript(`(() => {
    const card = document.getElementById('trackerCoachCard');
    return {
      isReady: Boolean(card && card.classList.contains('ready')),
      isDiscover: Boolean(card && card.classList.contains('discover')),
    };
  })()`);
  if (!pCoachBackDom.isReady || pCoachBackDom.isDiscover) {
    throw new Error(`Player tracker Discover -> Normal switch mismatch: ${JSON.stringify(pCoachBackDom)}`);
  }

  const offlineCoachMock = {
    status: "offline",
    enabled: true,
    reason: "offline",
    model: "qwen2.5:3b",
  };
  state.windowManager.send("overlay:ai-coach", offlineCoachMock);
  state.windowManager.sendTrackerSide("player", "overlay:ai-coach", offlineCoachMock);
  await new Promise((r) => setTimeout(r, 100));
  const pCoachOffDom = await pWin.webContents.executeJavaScript(`(() => {
    const card = document.getElementById('trackerCoachCard');
    return {
      visible: Boolean(card && !card.hidden),
      isOffline: Boolean(card && card.classList.contains('offline')),
      text: card ? card.textContent.trim() : '',
    };
  })()`);
  if (
    !pCoachOffDom.visible ||
    !pCoachOffDom.isOffline ||
    !pCoachOffDom.text.includes("未连接") ||
    !pCoachOffDom.text.includes("禁忌序列")
  ) {
    throw new Error(`Player tracker AI Coach offline DOM mismatch: ${JSON.stringify(pCoachOffDom)}`);
  }

  state.parser.feedLine("D 11:47:49.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=899 tag=ZONE value=SECRET");
  await state.windowManager.setMode("mini", { inactive: true });

  results.stripCount = stripDom.count;
  results.stripBounds = stripBounds;
};
