"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const { PowerLogParser } = require("../../../src/core/powerParser");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { lookupTokenFallback } = require("../../../src/core/tokenCardFallback");
const { lookupStandardToken } = require("../../../src/core/standardTokenFallback");
const { getCardEffectText } = require("../../../src/core/cardTextIndex");

const P = "D 15:10:00.1000000 GameState.DebugPrintPower() - ";
const O = "D 15:10:00.2000000 GameState.DebugPrintOptions() - ";
const C = "D 15:10:00.3000000 GameState.DebugPrintEntityChoices() - ";

function makeParserBase() {
  const parser = new PowerLogParser();
  parser.feedLines([
    `${P}CREATE_GAME`,
    `${P}    GameEntity EntityID=1`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}        tag=HERO_ENTITY value=68`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]`,
    `${P}        tag=HERO_ENTITY value=69`,
    "D 15:10:00.050 GameState.DebugPrintGame() - PlayerID=1, PlayerName=Me#1",
    "D 15:10:00.050 GameState.DebugPrintGame() - PlayerID=2, PlayerName=Opp#2",
    `${P}FULL_ENTITY - Creating ID=68 CardID=HERO_01`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=HEALTH value=30`,
    `${P}FULL_ENTITY - Creating ID=69 CardID=HERO_08`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=HEALTH value=30`,
    `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION`,
    `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=7`,
    `${P}TAG_CHANGE Entity=Me#1 tag=CURRENT_PLAYER value=1`,
    `${P}TAG_CHANGE Entity=Me#1 tag=RESOURCES value=8`,
  ]);
  parser.localPlayerId = 1;
  parser.opponentPlayerId = 2;
  parser.phase = "IN_GAME";
  parser.mainGameStarted = true;
  return parser;
}

function testStandardTokenFallbackCoverage() {
  const bytes = fs.statSync(path.join(process.cwd(), "src/core/standardTokenFallback.js")).size;
  assert(bytes <= 17000, `standardTokenFallback.js 必须 <= 17000 B，实际 ${bytes}`);

  const cases = [
    ["EDR_846T1", "已腐蚀的梦魇", 0, "免疫"],
    ["EDR_846T2", "已腐蚀的梦境", 0, "牌库"],
    ["EDR_846T3", "已腐蚀的欢笑姐妹", 2, "扰魔"],
    ["EDR_846T4", "已腐蚀的苏醒", 2, "5点伤害"],
    ["EDR_846T5", "已腐蚀的幼龙", 4, ""],
    ["BE_017T3", "恩佐斯的召唤", 0, "亡语随从"],
    ["BE_013T1", "克苏恩的愤怒", 0, "7点伤害"],
    ["BE_009T1", "尤格-萨隆的头脑", 0, "施放两次"],
    ["BE_784T1", "亚煞极的凝视", 0, "迫使所有敌方随从"],
    ["DINO_410T", "凯洛斯", 10, "嘲讽"],
    ["DINO_410T2", "凯洛斯的蛋", 3, "破壳4次"],
    ["DINO_410T5", "凯洛斯的蛋", 3, "凯洛斯"],
  ];
  for (const [id, name, cost, textSub] of cases) {
    const std = lookupStandardToken(id);
    const fb = lookupTokenFallback(id);
    assert(std && fb, `${id} 必须命中 standardTokenFallback 与 tokenCardFallback`);
    assert.strictEqual(fb.name, name, `${id} 名称应为 ${name}`);
    assert.strictEqual(fb.cost, cost, `${id} 费用应为 ${cost}`);
    if (textSub) {
      assert(fb.text.includes(textSub), `${id} 文本应含 ${textSub}`);
      assert(getCardEffectText(id, null).includes(textSub), `${id} getCardEffectText 应命中兜底`);
    }
  }
  console.log(`  [PASS] 37.2.2 标准衍生牌字典(${bytes} B)：已腐蚀梦境/四古神/凯洛斯的蛋精确命中`);
}

function testChangeEntityAndShowEntityReset() {
  const parser = makeParserBase();
  parser.feedLines([
    `${P}FULL_ENTITY - Creating ID=80 CardID=DINO_410t2`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=ZONE_POSITION value=2`,
    `${P}    tag=ATK value=0`,
    `${P}    tag=HEALTH value=2`,
    `${P}    tag=TAUNT value=1`,
    `${P}    tag=CANT_PLAY value=1`,
    `${P}    tag=NUM_TURNS_IN_PLAY value=3`,
    `${P}    tag=TAG_SCRIPT_DATA_NUM_1 value=9`,
    `${P}    tag=TAG_SCRIPT_DATA_ENT_1 value=68`,
    `${P}SHOW_ENTITY - Updating Entity=[entityName=神秘牌 id=80 zone=PLAY zonePos=2 cardId=DINO_410t5 player=1] CardID=DINO_410t5`,
  ]);
  const afterShow = parser.entities.get(80);
  assert.strictEqual(afterShow.scriptDataNum1, 0, "SHOW_ENTITY 换卡必须清掉旧 TAG_SCRIPT_DATA_NUM_1");
  assert.strictEqual(afterShow.scriptDataEnt1, 0, "SHOW_ENTITY 换卡必须清掉旧 TAG_SCRIPT_DATA_ENT_1");

  parser.feedLines([
    `${P}CHANGE_ENTITY - Updating Entity=[entityName=凯洛斯的蛋 id=80 zone=PLAY zonePos=2 cardId=DINO_410t5 player=1] CardID=DINO_410t`,
    `${P}    tag=ATK value=20`,
    `${P}    tag=HEALTH value=20`,
    `${P}    tag=RUSH value=1`,
  ]);
  const afterChange = parser.entities.get(80);
  assert.strictEqual(afterChange.cardId, "DINO_410t");
  assert.strictEqual(afterChange.zone, "PLAY");
  assert.strictEqual(afterChange.zonePos, 2);
  assert.strictEqual(afterChange.controller, 1);
  assert.strictEqual(afterChange.numTurnsInPlay, 0, "CHANGE_ENTITY 场上随从必须重置 NUM_TURNS_IN_PLAY=0");
  assert.strictEqual(afterChange.taunt, false, "CHANGE_ENTITY 必须清掉旧 TAUNT");
  assert.strictEqual(afterChange.cantPlay, false, "CHANGE_ENTITY 必须清掉旧 CANT_PLAY");
  assert.strictEqual(afterChange.atk, 20);
  assert.strictEqual(afterChange.rush, true);
  console.log("  [PASS] CHANGE_ENTITY 清脏标签 + 重置 NUM_TURNS_IN_PLAY=0 + SHOW_ENTITY 换卡清 SCRIPT_DATA");
}

function testDebugPrintOptionsAndInvalidation() {
  const parser = makeParserBase();
  parser.feedLines([
    `${P}FULL_ENTITY - Creating ID=90 CardID=CS2_029`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=ZONE_POSITION value=1`,
    `${P}FULL_ENTITY - Creating ID=91 CardID=BE_349t`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=ZONE_POSITION value=1`,
    `${P}    tag=ATK value=4`,
    `${P}    tag=HEALTH value=4`,
    `${P}    tag=RUSH value=1`,
    `${P}    tag=JUST_PLAYED value=1`,
    `${O}id=1`,
    `${O}  option 0 type=END_TURN mainEntity= error=NONE errorParam=`,
    `${O}  option 1 type=POWER mainEntity=[entityName=火球术 id=90 zone=HAND zonePos=1 cardId=CS2_029 player=1] error=REQ_LITERALLY_UNPLAYABLE errorParam=`,
    `${O}  option 2 type=POWER mainEntity=[entityName=震颤元素 id=91 zone=PLAY zonePos=1 cardId=BE_349t player=1] error=NONE errorParam=`,
    `${O}    target 0 entity=[entityName=吉安娜 id=69 zone=PLAY zonePos=0 cardId=HERO_08 player=2] error=NONE`,
  ]);

  const snap1 = buildBoardSnapshot(parser.getBoardState(), {});
  const card90 = snap1.me.hand.find((c) => c.id === 90);
  const min91 = snap1.me.minions.find((m) => m.id === 91);
  assert.strictEqual(card90.cantPlay, true, "DebugPrintOptions REQ_LITERALLY_UNPLAYABLE 必须标 cantPlay=true");
  assert.strictEqual(min91.canAttack, true);
  assert.strictEqual(min91.canHitFace, true, "DebugPrintOptions 含敌方英雄合法目标时突袭随从可打脸");

  // 切换回合后旧 DebugPrintOptions 必须自动失效
  parser.feedLines([`${P}TAG_CHANGE Entity=GameEntity tag=TURN value=8`]);
  const snap2 = buildBoardSnapshot(parser.getBoardState(), {});
  const card90After = snap2.me.hand.find((c) => c.id === 90);
  const min91After = snap2.me.minions.find((m) => m.id === 91);
  assert(!card90After.cantPlay, "换回合后旧 DebugPrintOptions 失效，不再锁死 90");
  assert.strictEqual(min91After.canHitFace, false, "换回合后不再沿用旧 DebugPrintOptions 的打脸许可");
  console.log("  [PASS] DebugPrintOptions 权威锁手/突袭打脸 + 换回合自动失效");
}

function testArrivalLockAndDormantEnchantment() {
  const parser = makeParserBase();
  parser.feedLines([
    `${P}FULL_ENTITY - Creating ID=101 CardID=CS2_029`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=ZONE_POSITION value=1`,
    `${P}FULL_ENTITY - Creating ID=102 CardID=CS2_182`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ATK value=4`,
    `${P}    tag=HEALTH value=5`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=ZONE_POSITION value=2`,
    // 玩家级锁法术附魔（只允许 MINION）
    `${P}FULL_ENTITY - Creating ID=103 CardID=BE_EVENT_100e`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=2`,
    `${P}    tag=ZONE value=PLAY`,
    // 场上随从 + 附魔型休眠倒计时
    `${P}FULL_ENTITY - Creating ID=104 CardID=EDR_840t`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=ATK value=3`,
    `${P}    tag=HEALTH value=3`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=ZONE_POSITION value=1`,
    `${P}FULL_ENTITY - Creating ID=105 CardID=JAIL_850e`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=104`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=TAG_SCRIPT_DATA_NUM_1 value=2`,
  ]);

  const snap = buildBoardSnapshot(parser.getBoardState(), {});
  const spell = snap.me.hand.find((c) => c.id === 101);
  const minionCard = snap.me.hand.find((c) => c.id === 102);
  const boardM = snap.me.minions.find((m) => m.id === 104);
  assert.strictEqual(spell.cantPlay, true, "BE_EVENT_100e 玩家附魔必须锁定法术");
  assert(!minionCard.cantPlay, "BE_EVENT_100e 不应锁定随从牌");
  assert.strictEqual(boardM.dormant, true, "JAIL_850e 附魔必须标 dormant=true");
  assert.strictEqual(boardM.dormantTurns, 2, "附魔型休眠剩余回合应为 2");
  assert.strictEqual(boardM.canAttack, false);
  console.log("  [PASS] 玩家级锁手附魔 BE_EVENT_100e + 附魔型休眠倒计时 JAIL_850e");
}

function testDiscoverRewindButtonGuard() {
  const parser = makeParserBase();
  let discoverStarted = 0;
  let lastChoice = null;
  parser.on("discover:start", () => { discoverStarted += 1; });
  parser.on("choice:start", (p) => { lastChoice = p; });

  parser.feedLines([
    `${C}id=11 Player=Me#1 TaskList=10 ChoiceType=GENERAL CountMin=1 CountMax=1`,
    `${C}  Source=[entityName=回溯 id=200 zone=PLAY zonePos=0 cardId=TIME_000 player=1]`,
    `${C}  Entities[0]=[entityName=重抽 id=201 zone=SETASIDE zonePos=0 cardId=TIME_000ta player=1]`,
    `${C}  Entities[1]=[entityName=保留 id=202 zone=SETASIDE zonePos=0 cardId=TIME_000tb player=1]`,
    `${C}  Entities[2]=[entityName=附加 id=203 zone=SETASIDE zonePos=0 cardId=CS2_029 player=1]`,
    "D 15:10:01.000 ChoiceCardMgr.WaitThenShowChoices() - id=11 BEGIN",
  ]);
  assert.strictEqual(discoverStarted, 0, "含 TIME_000ta/tb 回溯按钮不得触发 discover:start");
  assert.strictEqual(parser.getState().discoverCards.length, 0, "回溯按钮不得写入 discoverCards");
  assert(lastChoice && lastChoice.discoverLayout === false, "choice:start 应标记 discoverLayout=false");
  console.log("  [PASS] TIME_000ta/tb 回溯按钮布局防护禁出发现贴牌条");
}

async function run() {
  console.log("\n[71] 宝藏一标准衍生牌字典 & 宝藏二 Power.log 4项健壮性补强");
  testStandardTokenFallbackCoverage();
  testChangeEntityAndShowEntityReset();
  testDebugPrintOptionsAndInvalidation();
  testArrivalLockAndDormantEnchantment();
  testDiscoverRewindButtonGuard();
}

module.exports = run;
