"use strict";

const H = require("../helpers");
const { FIXTURES_DIR, PowerLogParser, assert, fs, path, runParserFixture } = H;

module.exports = async function (ctx) {
  console.log("=== 1. PowerLogParser 状态机断言 ===");

  // Test 1A: Going first (3 cards, duplicate BE_558, PowerTaskList noise, SendChoices collapse)
  const firstRes = runParserFixture("sample_first_mulligan.log");
  const firstStart = firstRes.events.filter((e) => e.type === "mulligan:start");
  const firstEnd = firstRes.events.filter((e) => e.type === "mulligan:end");
  assert.strictEqual(firstStart.length, 1, "PowerTaskList 噪声不应造成重复触发 mulligan:start");
  assert.strictEqual(firstEnd.length, 1, "应只触发一次 mulligan:end");
  assert.strictEqual(firstEnd[0].state.reason, "SendChoices", "点击确认换牌(SendChoices)后应立刻收起");
  assert.strictEqual(firstStart[0].state.friendlyClassZh, "战士");
  assert.strictEqual(firstStart[0].state.opponentClassZh, "萨满祭司");
  assert.strictEqual(firstStart[0].state.isCoin, false);
  assert.strictEqual(firstStart[0].state.sideLabel, "先手");
  assert.deepStrictEqual(
    firstStart[0].state.mulliganCards.map((c) => c.cardId),
    ["BE_558", "BE_558", "FIR_929"],
    "应按从左到右顺序保留重复起手牌"
  );
  console.log("  [PASS] 先手 3 张（含重复牌 + PowerTaskList 过滤 + SendChoices 立刻收起）");

  // Test 1B: Going second (PlayerID=2 as local, 4 cards, GAME_005 Coin excluded, game:end)
  const coinRes = runParserFixture("sample_coin_mulligan.log");
  const coinStart = coinRes.events.filter((e) => e.type === "mulligan:start");
  const coinEnd = coinRes.events.filter((e) => e.type === "mulligan:end");
  const coinGameEnd = coinRes.events.filter((e) => e.type === "game:end");
  assert.strictEqual(coinStart.length, 1);
  assert.strictEqual(coinEnd.length, 1);
  assert.strictEqual(coinEnd[0].state.reason, "SendChoices");
  assert.strictEqual(coinGameEnd.length, 1);
  assert.strictEqual(coinStart[0].state.localPlayerId, 2);
  assert.strictEqual(coinStart[0].state.opponentPlayerId, 1);
  assert.strictEqual(coinStart[0].state.friendlyClassZh, "战士");
  assert.strictEqual(coinStart[0].state.opponentClassZh, "法师");
  assert.strictEqual(coinStart[0].state.isCoin, true);
  assert.strictEqual(coinStart[0].state.sideLabel, "后手");
  assert.deepStrictEqual(
    coinStart[0].state.mulliganCards.map((c) => c.cardId),
    ["BE_558", "BE_561", "BE_572", "CORE_REV_990"],
    "后手 4 张牌应完整提取且排除幸运币 GAME_005"
  );
  console.log("  [PASS] 后手 4 张（PlayerID=2 + 排除 GAME_005 + 对局结束重置）");

  // Test 1C: Real sanitized Hearthstone log (Source=GameEntity, empty inline cardId, DINO_COIN1, CountMax=5, opponent DebugPrintEntitiesChosen)
  const realLines = fs
    .readFileSync(path.join(FIXTURES_DIR, "sample_real_coin_mulligan.log"), "utf8")
    .split(/\r?\n/);
  const realSendIdx = realLines.findIndex((l) => l.includes("SendChoices"));
  assert.ok(realSendIdx > 0);
  const realParser = new PowerLogParser();
  const realEvents = [];
  realParser.on("mulligan:start", (s) => realEvents.push({ type: "mulligan:start", state: s }));
  realParser.on("mulligan:end", (s) => realEvents.push({ type: "mulligan:end", state: s }));

  // Feed up to just before local SendChoices (already includes opponent's DebugPrintEntityChoices + DebugPrintEntitiesChosen)
  for (let i = 0; i < realSendIdx; i++) {
    realParser.feedLine(realLines[i]);
  }
  assert.strictEqual(realParser.getState().phase, "MULLIGAN", "对手选牌完成不应提前关闭本地 MULLIGAN 状态");
  const realStarts = realEvents.filter((e) => e.type === "mulligan:start");
  assert.strictEqual(realStarts.length, 1, "真实日志应只触发一次 mulligan:start");
  assert.strictEqual(realStarts[0].state.friendlyClassZh, "德鲁伊");
  assert.strictEqual(realStarts[0].state.opponentClassZh, "法师");
  assert.strictEqual(realStarts[0].state.isCoin, true);
  assert.strictEqual(realStarts[0].state.sideLabel, "后手");
  assert.deepStrictEqual(
    realStarts[0].state.mulliganCards.map((c) => c.cardId),
    ["BE_855", "TIME_702", "CATA_136", "BE_208"],
    "应从 SHOW_ENTITY 关联真实 CardID 并排除异画幸运币 DINO_COIN1"
  );

  // Now feed local SendChoices and verify immediate collapse
  for (let i = realSendIdx; i < realLines.length; i++) {
    realParser.feedLine(realLines[i]);
  }
  const realEnds = realEvents.filter((e) => e.type === "mulligan:end");
  assert.strictEqual(realEnds.length, 1);
  assert.strictEqual(realEnds[0].state.reason, "SendChoices");
  console.log("  [PASS] 真实脱敏日志（Source=GameEntity + SHOW_ENTITY 关联 + DINO_COIN1 排除 + 忽略对手 EntitiesChosen）");

  // Test 1D: Battlegrounds / non-standard ignored
  const bgRes = runParserFixture("sample_bg_ignore.log");
  assert.strictEqual(
    bgRes.events.filter((e) => e.type === "mulligan:start").length,
    0,
    "酒馆战棋/中立英雄模式不应误弹悬浮窗"
  );
  assert.strictEqual(bgRes.parser.getState().ignoredMode, true);
  console.log("  [PASS] 酒馆战棋/非标准模式静默忽略");

  // Test 1E: Quest Mage going first with empty TaskList= in DebugPrintEntityChoices header
  const questLines = fs
    .readFileSync(path.join(FIXTURES_DIR, "sample_quest_first_mulligan.log"), "utf8")
    .split(/\r?\n/);
  const questSendIdx = questLines.findIndex((l) => l.includes("SendChoices"));
  assert.ok(questSendIdx > 0);
  const questParser = new PowerLogParser();
  const questEvents = [];
  questParser.on("mulligan:start", (s) => questEvents.push({ type: "mulligan:start", state: s }));
  questParser.on("mulligan:end", (s) => questEvents.push({ type: "mulligan:end", state: s }));

  for (let i = 0; i < questSendIdx; i++) {
    questParser.feedLine(questLines[i]);
  }
  assert.strictEqual(questParser.getState().phase, "MULLIGAN", "任务法开局 TaskList= 为空时也应触发 MULLIGAN");
  const questStarts = questEvents.filter((e) => e.type === "mulligan:start");
  assert.strictEqual(questStarts.length, 1, "任务法开局应只触发一次 mulligan:start");
  assert.strictEqual(questStarts[0].state.isCoin, false);
  assert.strictEqual(questStarts[0].state.sideLabel, "先手");
  assert.strictEqual(questStarts[0].state.friendlyClassZh, "法师");
  assert.strictEqual(questStarts[0].state.opponentClassZh, "法师");
  assert.deepStrictEqual(
    questStarts[0].state.mulliganCards.map((c) => c.cardId),
    ["TLC_460", "BE_150", "CORE_EDR_004_2026"],
    "应完整提取任务法先手 3 张起手牌 (禁忌序列 / 线圈携载机 / 迅猛龙先锋)"
  );

  for (let i = questSendIdx; i < questLines.length; i++) {
    questParser.feedLine(questLines[i]);
  }
  const questEnds = questEvents.filter((e) => e.type === "mulligan:end");
  assert.strictEqual(questEnds.length, 1);
  assert.strictEqual(questEnds[0].state.reason, "SendChoices");
  console.log("  [PASS] 任务法真实脱敏日志（TaskList= 为空兼容 + 先手 3 张起手牌提取 + SendChoices 收起）");

  Object.assign(ctx, { firstStart, coinStart, realStarts });
};
