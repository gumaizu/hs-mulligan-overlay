"use strict";

/**
 * 冒烟断言 A：图标 / log.config / 起手贴牌条 / 侧窗记牌 / 奥秘候选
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

module.exports = async function stepsA(ctx) {
  const { app, nativeImage, screen, state, ICON_PATH, ICON_ICO_PATH, smokeTempDir, fixturePaths, results } = ctx;
  const { flushTrackerPush, buildTrackerState, pushPanelState } = ctx.helpers;

  // 0. D43 图标资产：PNG 与 ICO 都必须能被 nativeImage 真正解码（托盘空白回归）
  for (const iconPath of [ICON_PATH, ICON_ICO_PATH]) {
    if (!fs.existsSync(iconPath)) throw new Error(`Missing icon asset: ${iconPath}`);
    const img = nativeImage.createFromPath(iconPath);
    if (img.isEmpty()) throw new Error(`nativeImage cannot decode icon: ${iconPath}`);
  }

  // 1. Isolated log.config inspect/write/backup test
  const tmpLogConfig = path.join(smokeTempDir, "log.config");
  fs.writeFileSync(tmpLogConfig, "[Zone]\r\nLogLevel=1\r\nFilePrinting=true\r\n", "utf8");
  state.logConfigPath = tmpLogConfig;
  const before = inspectLogConfig(tmpLogConfig);
  if (before.configured) throw new Error("Expected unconfigured log.config before fix");
  const fixRes = ensurePowerLogConfig(tmpLogConfig);
  if (!fixRes.ok || !fixRes.status.fullyConfigured) {
    throw new Error("ensurePowerLogConfig failed in smoke test");
  }
  const mergedText = fs.readFileSync(tmpLogConfig, "utf8");
  if (
    !mergedText.includes("[Zone]") ||
    !mergedText.includes("[Power]") ||
    !mergedText.includes("[Decks]")
  ) {
    throw new Error("log.config merge did not preserve [Zone] or write [Power] & [Decks]");
  }
  state.logConfigStatus = fixRes.status;

  // 2. Seed data & wait for tracker windows to load（D73：主悬浮窗已下线）
  ctx.seedSmokeFixtureData(ctx);
  const pWin = state.windowManager.trackerWins.player;
  const oWin = state.windowManager.trackerWins.opponent;
  if (!pWin || !oWin) throw new Error("Side tracker windows were not created");
  if (state.windowManager.win) throw new Error("主悬浮窗不该再被创建（D73 已下线）");
  for (const tw of [pWin, oWin]) {
    if (tw.webContents.isLoading()) {
      await new Promise((resolve) => tw.webContents.once("did-finish-load", resolve));
    }
  }

  const hasBridge = await pWin.webContents.executeJavaScript("typeof window.hsOverlay === 'object'");
  if (!hasBridge) throw new Error("Preload bridge window.hsOverlay missing");

  // 3. Feed sample_coin_mulligan.log up to MULLIGAN：贴牌条顶上去了，主面板保持收起（D24）
  const fixturePath = fixturePaths.coinMulligan;
  const lines = fs.readFileSync(fixturePath, "utf8").split(/\r?\n/);
  const sendIdx = lines.findIndex((l) => l.includes("SendChoices"));
  if (sendIdx === -1) throw new Error("Fixture missing SendChoices line");

  for (let i = 0; i < sendIdx; i++) {
    state.parser.feedLine(lines[i]);
  }
  state.parser.flush();

  // D73：留牌建议只由贴牌条承载（主窗已下线，没有「自动展开」这回事了）
  const mulliganStripWin = state.windowManager.slotStripWin;
  if (!mulliganStripWin || !mulliganStripWin.isVisible()) {
    throw new Error("起手贴牌条未显示");
  }
  if (mulliganStripWin.webContents.isLoading()) {
    await new Promise((resolve) => mulliganStripWin.webContents.once("did-finish-load", resolve));
  }
  await new Promise((r) => setTimeout(r, 200));
  const mulliganStripDom = await mulliganStripWin.webContents.executeJavaScript(`(() => {
    const slots = Array.from(document.querySelectorAll('#strip .slot'));
    return {
      count: slots.length,
      text: slots.map(s => s.textContent.trim()),
    };
  })()`);
  if (
    mulliganStripDom.count !== 4 ||
    !mulliganStripDom.text.every((t) => t.length > 0) ||
    !/留|换|酌情/.test(mulliganStripDom.text[0])
  ) {
    throw new Error(`起手贴牌条 DOM mismatch: ${JSON.stringify(mulliganStripDom)}`);
  }

  const mulliganMetaDom = await pWin.webContents.executeJavaScript(`(() => {
    const el = document.getElementById('mulliganMetaCard');
    return {
      exists: Boolean(el),
      hidden: el ? el.hidden : true,
      text: el ? el.textContent.trim() : '',
    };
  })()`);
  if (
    !mulliganMetaDom.exists ||
    mulliganMetaDom.hidden ||
    !mulliganMetaDom.text.includes("尤格战") ||
    !mulliganMetaDom.text.includes("必留") ||
    !mulliganMetaDom.text.includes("慎留") ||
    /\bpp\b|\bSE\b|Δ/i.test(mulliganMetaDom.text)
  ) {
    throw new Error(`起手环境参考卡 DOM mismatch: ${JSON.stringify(mulliganMetaDom)}`);
  }

  // 4. Feed SendChoices line：留牌阶段收尾，贴牌条必须收起
  for (let i = sendIdx; i < lines.length; i++) {
    state.parser.feedLine(lines[i]);
  }
  await new Promise((r) => setTimeout(r, 150));
  if (mulliganStripWin.isVisible()) {
    throw new Error("留牌结束后贴牌条应收起");
  }
  const mulliganMetaAfterHidden = await pWin.webContents.executeJavaScript(
    `Boolean(document.getElementById('mulliganMetaCard')?.hidden)`
  );
  if (!mulliganMetaAfterHidden) {
    throw new Error("留牌结束后起手环境参考卡应隐藏");
  }

  // 5. Verify side tracker windows (player + opponent) with sample_tracker_game.log

  const trackerFixturePath = fixturePaths.trackerGame;
  const trackerLines = fs.readFileSync(trackerFixturePath, "utf8").split(/\r?\n/);
  const completeIdx = trackerLines.findIndex((l) => l.includes("STATE value=COMPLETE"));
  if (completeIdx === -1) throw new Error("Tracker fixture missing STATE value=COMPLETE");

  // Seed an initial 30-card decklist for player tracker
  const decksFixture = fs.readFileSync(
    fixturePaths.decksLog,
    "utf8"
  );
  state.decksParser.feedText(decksFixture);
  const queued = state.decksParser.getLastDeck();
  // Map synthetic deck using our seeded dbfIds for smoke verification
  state.trackerEngine.initialDeckCounts = new Map([
    ["BE_855", 2],
    ["TIME_702", 2],
    ["CATA_136", 2],
    ["BE_208", 2],
    ["TIME_701", 2],
    ["JAIL_860", 2],
  ]);
  state.trackerEngine.initialDeckName = (queued && queued.name) || "测试卡组";
  state.trackerEngine.hasInitialDeck = true;
  // 关注名单（D12）：命中后该行应出现取整后的抽到概率
  state.trackerEngine.setFocusCards(["始生怪熊"]);

  for (let i = 0; i < completeIdx; i++) {
    state.parser.feedLine(trackerLines[i]);
  }
  state.parser.flush();
  flushTrackerPush();
  await new Promise((r) => setTimeout(r, 250));

  const playerDom = await pWin.webContents.executeJavaScript(`(() => ({
    title: document.getElementById('trackerTitle')?.textContent?.trim() || '',
    summary: document.getElementById('trackerSummary')?.textContent?.trim() || '',
    rows: document.querySelectorAll('.tracker-card-row').length,
    probCount: document.querySelectorAll('#trackerList .row-prob').length,
    probText: Array.from(document.querySelectorAll('#trackerList .row-prob')).map(el => el.textContent.trim()),
  }))()`);
  const oppDom = await oWin.webContents.executeJavaScript(`(() => ({
    title: document.getElementById('trackerTitle')?.textContent?.trim() || '',
    handBadges: Array.from(document.querySelectorAll('.hand-pill')).map(el => el.textContent.trim()),
    rows: document.querySelectorAll('#trackerList .tracker-card-row').length,
    predictVisible: !document.getElementById('oppPredictBar')?.hidden,
    predictText: document.getElementById('oppPredictBar')?.textContent?.trim() || '',
    threatsVisible: !document.getElementById('oppThreatsPanel')?.hidden,
    tabsVisible: !document.getElementById('oppListTabs')?.hidden,
    tabPlayedText: document.getElementById('oppTabPlayed')?.textContent?.trim() || '',
    tabGraveyardText: document.getElementById('oppTabGraveyard')?.textContent?.trim() || '',
    graveyardHidden: document.getElementById('oppGraveyardList')?.hidden === true,
    listVisible: !document.getElementById('trackerList')?.hidden,
    threatRows: Array.from(document.querySelectorAll('#oppThreatsBody .threat-row')).map(el => ({
      name: el.querySelector('.row-name')?.textContent?.trim() || '',
      count: el.querySelector('.row-count')?.textContent?.trim() || '',
      state: el.className,
    })),
  }))()`);

  if (
    playerDom.rows < 6 ||
    playerDom.probCount < 1 ||
    !playerDom.probText.every((t) => /^<1%$|^\d+%$/.test(t)) ||
    oppDom.handBadges.length < 3 ||
    oppDom.rows < 1 ||
    !oppDom.predictVisible ||
    !oppDom.predictText.includes("星舰法") ||
    !oppDom.predictText.includes("推测") ||
    !oppDom.threatsVisible ||
    oppDom.threatRows.length < 3 ||
    !oppDom.tabsVisible ||
    !oppDom.tabPlayedText.includes("已出牌") ||
    !oppDom.tabGraveyardText.includes("墓地") ||
    !oppDom.graveyardHidden ||
    !oppDom.listVisible
  ) {
    throw new Error(
      `Tracker DOM mismatch: player=${JSON.stringify(playerDom)}, opp=${JSON.stringify(oppDom)}`
    );
  }
  const fireballThreat = oppDom.threatRows.find((r) => r.name === "火球术");
  if (!fireballThreat || fireballThreat.count !== "1") {
    throw new Error(`Expected remaining 火球术 count '1' in smoke test, got ${JSON.stringify(oppDom.threatRows)}`);
  }

  // 5b. 奥秘候选（D18/D21）：对手挂一个法师奥秘 → 出一行候选；触发后转「已触发」
  const secretSmokeLines = [
    "D 11:47:51.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=777 CardID=",
    "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=CLASS value=MAGE",
    "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=ZONE value=SECRET",
    "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=COST value=3",
    "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=TAG_LAST_KNOWN_COST_IN_HAND value=3",
    "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=SECRET value=1",
  ];
  for (const line of secretSmokeLines) {
    state.parser.feedLine(line);
  }
  flushTrackerPush();
  await new Promise((r) => setTimeout(r, 200));

  const secretDom = await oWin.webContents.executeJavaScript(`(() => ({
    visible: !document.getElementById('oppSecretBar')?.hidden,
    rows: document.querySelectorAll('#oppSecretBar .secret-row').length,
    tags: Array.from(document.querySelectorAll('#oppSecretBar .secret-tag')).map(el => el.textContent.trim()),
    cands: Array.from(document.querySelectorAll('#oppSecretBar .secret-cands')).map(el => el.textContent.trim()),
    countPills: document.querySelectorAll('.hand-pill.secret-count').length,
  }))()`);
  // 候选名至少一个、超额的用「+N」收口；挂着时手牌条仍保留「奥秘 1」计数（D15）。
  if (
    !secretDom.visible ||
    secretDom.rows !== 1 ||
    secretDom.tags[0] !== "奥秘" ||
    !secretDom.cands[0] ||
    !/\+\d+$/.test(secretDom.cands[0]) ||
    secretDom.countPills !== 1
  ) {
    throw new Error(`Secret candidate DOM mismatch: ${JSON.stringify(secretDom)}`);
  }

  state.parser.feedLine(
    "D 11:47:52.0000000 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=777 zone=SECRET zonePos=1 cardId= player=2] CardID=CORE_LOOT_101"
  );
  state.parser.feedLine(
    "D 11:47:52.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=777 zone=SECRET zonePos=1 cardId= player=2] tag=ZONE value=GRAVEYARD"
  );
  flushTrackerPush();
  await new Promise((r) => setTimeout(r, 200));

  const secretAfterDom = await oWin.webContents.executeJavaScript(`(() => ({
    visible: !document.getElementById('oppSecretBar')?.hidden,
    tags: Array.from(document.querySelectorAll('#oppSecretBar .secret-tag')).map(el => el.textContent.trim()),
    text: document.getElementById('oppSecretBar')?.textContent?.trim() || '',
    countPills: document.querySelectorAll('.hand-pill.secret-count').length,
  }))()`);
  // 触发后：候选行消失、只剩「已触发 爆炸符文」，手牌条的奥秘计数归零。
  if (
    !secretAfterDom.visible ||
    !secretAfterDom.tags.includes("已触发") ||
    !secretAfterDom.text.includes("爆炸符文") ||
    secretAfterDom.countPills !== 0
  ) {
    throw new Error(`Triggered secret DOM mismatch: ${JSON.stringify(secretAfterDom)}`);
  }

  results.mulliganStripCount = mulliganStripDom.count;
  ctx.shared.trackerLines = trackerLines;
  ctx.shared.completeIdx = completeIdx;
  results.playerRows = playerDom.rows;
  results.oppRows = oppDom.rows;
  results.oppHandBadges = oppDom.handBadges;
  results.secretFirstCand = secretDom.cands[0];
  results.secretTriggeredText = secretAfterDom.text;
};
