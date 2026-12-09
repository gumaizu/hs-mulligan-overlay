"use strict";

const { assert, PowerLogParser, buildCardIdIndex } = require("../helpers");
const { buildDiscoverSlots, buildStripData } = require("../../../src/core/slotAdvisor");

/**
 * 16. 回溯（Rewind）刷新发现选牌 + 纯本卡组发现胜率口径（D28 第五轮）。
 *
 * 夹具脱敏自 2026-12-10 02:39 真实 Power.log：
 *   1) 首次发现 id=7 给 烧蚀毒雾(TLC_447) / 孵化仪典(DINO_405) / 扭曲虚空(CORE_EX1_312)；
 *   2) 点了《回溯时间线》后触发 RESET_GAME，客户端复用 id=121/122/123，
 *      用 FULL_ENTITY - Updating 改成 BE_258(星界坠雨) / DINO_429(绵羊面具) / EDR_872(生命火花)；
 *   3) 紧接着发来的新 id=7 DebugPrintEntityChoices 括号里仍带着未回放完的旧名与旧 cardId。
 * 解析器必须认出 FULL_ENTITY - Updating 并以实体表最新 cardId 为准。
 */

const REAL_REWIND_LINES = [
  // 回溯前首次《时间之沙》发现（id=7）
  "D 02:39:27.0987100 GameState.DebugPrintEntityChoices() - id=7 Player=PlayerOne#1234 TaskList=185 ChoiceType=GENERAL CountMin=1 CountMax=1",
  "D 02:39:27.0987100 GameState.DebugPrintEntityChoices() -   Source=[entityName=时间之沙 id=31 zone=PLAY zonePos=0 cardId=TIME_EVENT_999 player=1]",
  "D 02:39:27.0987100 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烧蚀毒雾 id=121 zone=SETASIDE zonePos=0 cardId=TLC_447 player=1]",
  "D 02:39:27.0987100 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=孵化仪典 id=122 zone=SETASIDE zonePos=0 cardId=DINO_405 player=1]",
  "D 02:39:27.0987100 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=扭曲虚空 id=123 zone=SETASIDE zonePos=0 cardId=CORE_EX1_312 player=1]",
  "D 02:39:27.0987100 ChoiceCardMgr.WaitThenShowChoices() - id=7 WAIT for taskList 185",
  "D 02:39:31.9545588 GameState.SendChoices() - id=7 ChoiceType=GENERAL",
  "D 02:39:32.5198494 GameState.DebugPrintEntitiesChosen() - id=7 Player=PlayerOne#1234 EntitiesCount=1",
  // 回溯二选一（id=8）——只有 2 个选项，不得触发发现条
  "D 02:39:32.7950764 GameState.DebugPrintEntityChoices() - id=8 Player=PlayerOne#1234 TaskList=190 ChoiceType=GENERAL CountMin=1 CountMax=1",
  "D 02:39:32.7950764 GameState.DebugPrintEntityChoices() -   Source=[entityName=时间之沙 id=31 zone=PLAY zonePos=0 cardId=TIME_EVENT_999 player=1]",
  "D 02:39:32.7950764 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=维持时间线 id=124 zone=SETASIDE zonePos=0 cardId=TIME_000ta player=1]",
  "D 02:39:32.7950764 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=回溯时间线 id=125 zone=SETASIDE zonePos=0 cardId=TIME_000tb player=1]",
  "D 02:39:32.7950764 ChoiceCardMgr.WaitThenShowChoices() - id=8 WAIT for taskList 190",
  "D 02:39:33.5783253 GameState.SendChoices() - id=8 ChoiceType=GENERAL",
  "D 02:39:34.1122308 GameState.DebugPrintEntitiesChosen() - id=8 Player=PlayerOne#1234 EntitiesCount=1",
  // GAME_RESET + 玩家快照（无 id 行）+ 复用 id=121/122/123 的 FULL_ENTITY - Updating
  "D 02:39:34.3514040 GameState.DebugPrintPower() - BLOCK_START BlockType=GAME_RESET Entity=[entityName=时间之沙 id=31 zone=PLAY zonePos=0 cardId=TIME_EVENT_999 player=1] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=-1 Target=0 SubOption=-1",
  "D 02:39:34.3514040 GameState.DebugPrintPower() -     RESET_GAME",
  "D 02:39:34.3514040 GameState.DebugPrintPower() -     FULL_ENTITY - Updating PlayerOne CardID=",
  "D 02:39:34.3514040 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
  "D 02:39:34.3514040 GameState.DebugPrintPower() -         tag=CARDTYPE value=PLAYER",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -     BLOCK_START BlockType=POWER Entity=[entityName=时间之沙 id=31 zone=PLAY zonePos=0 cardId=TIME_EVENT_999 player=1] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -         FULL_ENTITY - Updating [entityName=烧蚀毒雾 id=121 zone=GRAVEYARD zonePos=0 cardId=TLC_447 player=1] CardID=BE_258",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=CONTROLLER value=1",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=CARDTYPE value=SPELL",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=COST value=4",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=ZONE value=SETASIDE",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -         TAG_CHANGE Entity=[entityName=烧蚀毒雾 id=121 zone=GRAVEYARD zonePos=0 cardId=TLC_447 player=1] tag=4901 value=0",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -         FULL_ENTITY - Updating [entityName=孵化仪典 id=122 zone=HAND zonePos=4 cardId=DINO_405 player=1] CardID=DINO_429",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=CONTROLLER value=1",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=CARDTYPE value=SPELL",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=COST value=4",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=ZONE value=SETASIDE",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -         TAG_CHANGE Entity=[entityName=孵化仪典 id=122 zone=HAND zonePos=4 cardId=DINO_405 player=1] tag=4901 value=0",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -         FULL_ENTITY - Updating [entityName=扭曲虚空 id=123 zone=GRAVEYARD zonePos=0 cardId=CORE_EX1_312 player=1] CardID=EDR_872",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=CONTROLLER value=1",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=CARDTYPE value=SPELL",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=COST value=1",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -             tag=ZONE value=SETASIDE",
  "D 02:39:34.6094976 GameState.DebugPrintPower() -         TAG_CHANGE Entity=[entityName=扭曲虚空 id=123 zone=GRAVEYARD zonePos=0 cardId=CORE_EX1_312 player=1] tag=4901 value=0",
  // 回溯后的新三选一：括号里仍是旧缓存，只能靠实体表更新后的 CardID 认出新三张
  "D 02:39:34.6155903 GameState.DebugPrintEntityChoices() - id=7 Player=PlayerOne#1234 TaskList=199 ChoiceType=GENERAL CountMin=1 CountMax=1",
  "D 02:39:34.6155903 GameState.DebugPrintEntityChoices() -   Source=[entityName=时间之沙 id=31 zone=PLAY zonePos=0 cardId=TIME_EVENT_999 player=1]",
  "D 02:39:34.6155903 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烧蚀毒雾 id=121 zone=GRAVEYARD zonePos=0 cardId=TLC_447 player=1]",
  "D 02:39:34.6155903 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=孵化仪典 id=122 zone=HAND zonePos=4 cardId=DINO_405 player=1]",
  "D 02:39:34.6155903 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=扭曲虚空 id=123 zone=GRAVEYARD zonePos=0 cardId=CORE_EX1_312 player=1]",
  "D 02:39:34.6155903 ChoiceCardMgr.WaitThenShowChoices() - id=7 WAIT for taskList 199",
];

module.exports = async function () {
  console.log("\n=== 16. 回溯刷新发现选牌 + 纯本卡组发现胜率断言 ===");

  // 16A: 真实 02:39 回溯日志，两次 discover:start 必须分别吐出旧三张与新三张
  const parser = new PowerLogParser();
  const starts = [];
  const ends = [];
  parser.on("discover:start", (s) => starts.push(s));
  parser.on("discover:end", (s) => ends.push(s));
  for (const line of REAL_REWIND_LINES) {
    parser.feedLine(line);
  }

  assert.strictEqual(starts.length, 2, "回溯前后应各触发一次 discover:start，二选一不触发");
  assert.strictEqual(ends.length, 1, "首次发现选完后应触发一次 discover:end");
  assert.deepStrictEqual(
    starts[0].discoverCards.map((c) => c.cardId),
    ["TLC_447", "DINO_405", "CORE_EX1_312"],
    "首次发现应为 烧蚀毒雾 / 孵化仪典 / 扭曲虚空"
  );
  assert.deepStrictEqual(
    starts[1].discoverCards.map((c) => c.cardId),
    ["BE_258", "DINO_429", "EDR_872"],
    "回溯后必须刷新成 星界坠雨 / 绵羊面具 / 生命火花，不能停在旧三张"
  );
  assert.deepStrictEqual(
    starts[1].discoverCards.map((c) => c.entityName),
    ["", "", ""],
    "id 与新卡冲突的旧括号牌名必须丢弃，不得回灌旧名"
  );
  assert.strictEqual(parser.entities.get(122).isCreated, false, "回溯 Updating 不得误标 isCreated");

  // 16B: 经 slotAdvisor 映射新三张真实名称、费用、AOE 标签，且撤掉全服兜底后只看本卡组胜率
  const cardIdIndex = buildCardIdIndex({
    9101: ["BE_258", "星界坠雨", 4, "S", 0, 1, 0],
    9102: ["DINO_429", "绵羊面具", 4, "S", 0, 0, 0],
    9103: ["EDR_872", "生命火花", 1, "S", 1, 0, 0],
    9104: ["TLC_447", "烧蚀毒雾", 4, "S", 0, 1, 0],
    9105: ["CORE_EX1_312", "扭曲虚空", 8, "S", 0, 0, 0],
  });
  const deck = {
    发现牌胜率: [
      { 卡牌ID: "BE_258", 卡牌名称: "星界坠雨", 费用: 4, 发现次数: 620, "发现胜率(%)": 58.2, "胜率增益(%)": 3.1 },
      { 卡牌ID: "DINO_429", 卡牌名称: "绵羊面具", 费用: 4, 发现次数: 38, "发现胜率(%)": 52.4, "胜率增益(%)": 4.0 },
      { 卡牌ID: "EDR_872", 卡牌名称: "生命火花", 费用: 1, 发现次数: 29, "发现胜率(%)": 65.0, "胜率增益(%)": 5.0 },
    ],
  };

  const slots = buildDiscoverSlots(starts[1].discoverCards, { cardIdIndex, deck });
  assert.strictEqual(slots.length, 3);
  assert.strictEqual(slots[0].name, "星界坠雨");
  assert.strictEqual(slots[0].cost, "4");
  assert.strictEqual(slots[0].discoverSource, "deck");
  assert.strictEqual(slots[0].discoverLowSample, false);
  assert.strictEqual(slots[0].discoverLabel, "发现 58%");
  assert.strictEqual(slots[0].discoverImpact, "+3.1%");

  assert.strictEqual(slots[1].name, "绵羊面具");
  assert.strictEqual(slots[1].discoverSource, "deck_low", "30~99 次走本卡组小样本档");
  assert.strictEqual(slots[1].discoverLowSample, true);
  assert.strictEqual(slots[1].discoverLabel, "发现 52%·38");
  assert.strictEqual(slots[1].discoverImpact, "", "小样本档不出增益");

  assert.strictEqual(slots[2].name, "生命火花");
  assert.strictEqual(slots[2].discoverSource, "", "样本 <30 直接走无统计，不出全服");
  assert.strictEqual(slots[2].discoverLowSample, false);
  assert.strictEqual(slots[2].discoverLabel, "");

  const strip = buildStripData({
    kind: "discover",
    discoverCards: starts[1].discoverCards,
    cardIdIndex,
    deck,
  });
  assert.strictEqual(strip.slots[0].name, "星界坠雨");
  assert.strictEqual(strip.slots[1].discoverLabel, "发现 52%·38");
  assert.strictEqual(strip.slots[2].discoverLabel, "");

  // 16C: 严格边界校验（29 vs 30、99 vs 100）
  const bDeck = (n) => ({
    发现牌胜率: [{ 卡牌ID: "BE_258", 发现次数: n, "发现胜率(%)": 54.6, "胜率增益(%)": 3.5 }],
  });
  const b29 = buildDiscoverSlots([{ cardId: "BE_258" }], { cardIdIndex, deck: bDeck(29) })[0];
  assert.strictEqual(b29.discoverLabel, "");
  assert.strictEqual(b29.discoverLowSample, false);
  const b30 = buildDiscoverSlots([{ cardId: "BE_258" }], { cardIdIndex, deck: bDeck(30) })[0];
  assert.strictEqual(b30.discoverSource, "deck_low");
  assert.strictEqual(b30.discoverLowSample, true);
  assert.strictEqual(b30.discoverLabel, "发现 55%·30");
  assert.strictEqual(b30.discoverImpact, "");
  const b99 = buildDiscoverSlots([{ cardId: "BE_258" }], { cardIdIndex, deck: bDeck(99) })[0];
  assert.strictEqual(b99.discoverSource, "deck_low");
  assert.strictEqual(b99.discoverLowSample, true);
  assert.strictEqual(b99.discoverLabel, "发现 55%·99");
  assert.strictEqual(b99.discoverImpact, "");
  const b100 = buildDiscoverSlots([{ cardId: "BE_258" }], { cardIdIndex, deck: bDeck(100) })[0];
  assert.strictEqual(b100.discoverSource, "deck");
  assert.strictEqual(b100.discoverLowSample, false);
  assert.strictEqual(b100.discoverLabel, "发现 55%");
  assert.strictEqual(b100.discoverImpact, "", "100 次未达 300 门槛，不出增益");

  console.log(
    "  [PASS] 回溯刷新发现选牌（FULL_ENTITY - Updating 覆写复用 ID / 丢弃旧括号名与旧 cardId）+ 纯本卡组发现胜率（≥100 正常 / 30~99 小样本档 / <30 无统计）"
  );
};
