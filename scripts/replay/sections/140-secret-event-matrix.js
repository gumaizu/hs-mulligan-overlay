"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { createLiveIntelAdapter } = require("../../../src/core/liveIntelAdapter");
const { getSecretRule } = require("../../../src/core/secretRules");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const L = (s) => `D 12:00:00.000000 GameState.DebugPrintPower() - ${s}`;
const mkS = (id, cardClass, cost, set, name) => ({
  id, cardClass, cost, set, name: name || id, type: "SPELL", mechanics: ["SECRET"], collectible: true,
});

const DB = {
  cards: {
    HERO_05bp: { name: "稳固射击", type: "HERO_POWER" },
    CS2_142: { name: "狗头人地卜师", type: "MINION" },
    LOE_021: mkS("LOE_021", "HUNTER", 2, "LOE", "毒镖陷阱"),
    EX1_610: mkS("EX1_610", "HUNTER", 2, "EXPERT1", "爆炸陷阱"),
    EX1_611: mkS("EX1_611", "HUNTER", 2, "EXPERT1", "冰冻陷阱"),
    LOOT_079: mkS("LOOT_079", "HUNTER", 2, "LOOT", "游荡怪物"),
    EX1_554: mkS("EX1_554", "HUNTER", 2, "EXPERT1", "毒蛇陷阱"),
    SCH_706: mkS("SCH_706", "ROGUE", 2, "SCH", "抄袭"),
    BT_707: mkS("BT_707", "ROGUE", 2, "BT", "伏击"),
    AT_073: mkS("AT_073", "PALADIN", 1, "TGT", "争强好胜"),
    EX1_136: mkS("EX1_136", "PALADIN", 1, "EXPERT1", "救赎"),
    FP1_020: mkS("FP1_020", "PALADIN", 1, "NAXX", "复仇"),
    EX1_130: mkS("EX1_130", "PALADIN", 1, "EXPERT1", "崇高牺牲"),
  },
};
const SETS = ["LOE", "EXPERT1", "LOOT", "SCH", "BT", "TGT", "NAXX"];

function setupBase(oppClass) {
  const ad = createLiveIntelAdapter({ db: DB, standardSets: SETS });
  const lines = [
    L("CREATE_GAME"),
    L("Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]"),
    L("tag=FIRST_PLAYER value=1"),
    L("tag=CURRENT_PLAYER value=1"),
    L("Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]"),
    L("FULL_ENTITY - Creating ID=64 CardID=HERO_05"),
    L("tag=CONTROLLER value=1"), L("tag=CARDTYPE value=HERO"), L("tag=ZONE value=PLAY"), L("tag=CLASS value=HUNTER"),
    L("FULL_ENTITY - Creating ID=65 CardID=HERO_05bp"),
    L("tag=CONTROLLER value=1"), L("tag=CARDTYPE value=HERO_POWER"), L("tag=ZONE value=PLAY"),
    L("FULL_ENTITY - Creating ID=66 CardID=HERO_05"),
    L("tag=CONTROLLER value=2"), L("tag=CARDTYPE value=HERO"), L("tag=ZONE value=PLAY"), L(`tag=CLASS value=${oppClass}`),
    L("TAG_CHANGE Entity=GameEntity tag=TURN value=1"),
    L("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION"),
  ];
  for (const line of lines) ad.feedLine(line);
  return ad;
}

function testSizesAndRules() {
  const srPath = path.join(ROOT, "src/core/secretEventRouter.js");
  assert(fs.statSync(srPath).size <= 4096, "secretEventRouter.js > 4096");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(srPath, "utf8")));
  const bar = getSecretRule("BAR_812");
  assert.deepStrictEqual(bar.events, ["ATTACK_MINION"]);
  assert.strictEqual(bar.requires.oppBoardNotFull, true);
  const ns = getSecretRule("EX1_130");
  assert(ns.events.includes("ATTACK_HERO_BY_HERO") && ns.requires.oppBoardNotFull === true);
}

function testHeroPowerAndTriggeredInBlock() {
  const ad = setupBase("HUNTER");
  const lines = [
    L("FULL_ENTITY - Creating ID=201 CardID="),
    L("tag=CONTROLLER value=2"), L("tag=COST value=2"), L("tag=ZONE value=SECRET"),
    L("FULL_ENTITY - Creating ID=202 CardID="),
    L("tag=CONTROLLER value=2"), L("tag=COST value=2"), L("tag=ZONE value=SECRET"),
    // 点英雄技能（未触发）-> 排除 LOE_021 毒镖陷阱
    L("BLOCK_START BlockType=PLAY Entity=[entityName=稳固射击 id=65 zone=PLAY zonePos=0 cardId=HERO_05bp player=1] EffectCardId="),
    L("BLOCK_END"),
  ];
  for (const line of lines) ad.feedLine(line);
  let snap = ad.getSnapshot();
  assert.strictEqual(snap.oppSecrets.length, 2);
  assert(!snap.oppSecrets[0].candidates.some((c) => c.cardId === "LOE_021"), "点技能未触发应排除毒镖陷阱");
  assert(snap.oppSecrets[0].candidates.some((c) => c.cardId === "EX1_610"));

  // 我方随从打脸，块内 201 揭晓为冰冻陷阱 -> 202 受 triggeredInBlock 保护，不应误杀爆炸/游荡
  const atk1 = [
    L("FULL_ENTITY - Creating ID=301 CardID=CS2_142"),
    L("tag=CONTROLLER value=1"), L("tag=CARDTYPE value=MINION"), L("tag=ZONE value=PLAY"),
    L("BLOCK_START BlockType=ATTACK Entity=[entityName=狗头人 id=301 zone=PLAY zonePos=1 cardId=CS2_142 player=1] Target=[entityName=HERO_05 id=66 zone=PLAY zonePos=0 cardId=HERO_05 player=2]"),
    L("SHOW_ENTITY - Updating Entity=201 CardID=EX1_611"),
    L("tag=ZONE value=GRAVEYARD"),
    L("BLOCK_END"),
  ];
  for (const line of atk1) ad.feedLine(line);
  snap = ad.getSnapshot();
  assert.strictEqual(snap.oppSecrets.length, 1);
  const c2 = snap.oppSecrets[0].candidates.map((c) => c.cardId);
  assert(!c2.includes("EX1_611"), "同款奥秘互斥应排除冰冻陷阱");
  assert(c2.includes("EX1_610") && c2.includes("LOOT_079"), `块内已触发奥秘时应保护其余候选，实际 ${c2}`);

  // 二次打脸未触发任何奥秘 -> 正常排除爆炸与游荡
  ad.feedLine(L("BLOCK_START BlockType=ATTACK Entity=[entityName=狗头人 id=301 zone=PLAY zonePos=1 cardId=CS2_142 player=1] Target=[entityName=HERO_05 id=66 zone=PLAY zonePos=0 cardId=HERO_05 player=2]"));
  ad.feedLine(L("BLOCK_END"));
  snap = ad.getSnapshot();
  const c3 = snap.oppSecrets[0].candidates.map((c) => c.cardId);
  assert.deepStrictEqual(c3, ["EX1_554"], `无触发块结束应排除打脸奥秘仅留毒蛇陷阱，实际 ${c3}`);
}

function testTurnEndAndOppTurnStart() {
  // 盗贼：我方回合结束未触发 -> 排除 SCH_706 抄袭
  const adR = setupBase("ROGUE");
  adR.feedLine(L("FULL_ENTITY - Creating ID=210 CardID="));
  adR.feedLine(L("tag=CONTROLLER value=2"));
  adR.feedLine(L("tag=COST value=2"));
  adR.feedLine(L("tag=ZONE value=SECRET"));
  adR.feedLine(L("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_CLEANUP"));
  const rc = adR.getSnapshot().oppSecrets[0].candidates.map((c) => c.cardId);
  assert(!rc.includes("SCH_706") && rc.includes("BT_707"), `回合结束未触发应排除抄袭，实际 ${rc}`);

  // 圣骑士：空场敌方回合开始不排除 AT_073；有怪时敌方回合开始排除 AT_073
  const adP = setupBase("PALADIN");
  adP.feedLine(L("FULL_ENTITY - Creating ID=220 CardID="));
  adP.feedLine(L("tag=CONTROLLER value=2"));
  adP.feedLine(L("tag=COST value=1"));
  adP.feedLine(L("tag=ZONE value=SECRET"));
  adP.feedLine(L("TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1"));
  adP.feedLine(L("TAG_CHANGE Entity=GameEntity tag=TURN value=2"));
  adP.feedLine(L("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_START"));
  let pc = adP.getSnapshot().oppSecrets[0].candidates.map((c) => c.cardId);
  assert(pc.includes("AT_073"), "对手空场时回合开始不应误排争强好胜");

  adP.feedLine(L("FULL_ENTITY - Creating ID=401 CardID=CS2_142"));
  adP.feedLine(L("tag=CONTROLLER value=2"));
  adP.feedLine(L("tag=CARDTYPE value=MINION"));
  adP.feedLine(L("tag=ZONE value=PLAY"));
  adP.feedLine(L("TAG_CHANGE Entity=GameEntity tag=TURN value=4"));
  adP.feedLine(L("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_START"));
  pc = adP.getSnapshot().oppSecrets[0].candidates.map((c) => c.cardId);
  assert(!pc.includes("AT_073"), "对手有怪时回合开始未触发应排除争强好胜");
}

module.exports = async function section140() {
  console.log("\n=== 140. HDT 奥秘未触发事件矩阵与块级护盾断言 ===");
  testSizesAndRules();
  testHeroPowerAndTriggeredInBlock();
  testTurnEndAndOppTurnStart();
  console.log("  [PASS] HERO_POWER / TURN_END / OPP_TURN_START + triggeredInBlock 护盾 + 规则修正");
};
