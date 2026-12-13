"use strict";

const { assert, PowerLogParser } = require("../helpers");
const { TrackerEngine } = require("../../../src/core/trackerEngine");
const {
  evaluateBoard,
  buildBoardSnapshot,
} = require("../../../src/core/tacticalEngine");
const { suggestBoardTrades } = require("../../../src/core/boardTrades");

/**
 * 17. Phase 1 完整战局快照（武器/地标/剧毒/复生/扰魔/沉默/过载）与拆分后战术引擎回归。
 */
module.exports = async function runSection17() {
  console.log("[17] 检查完整盘面字段解析 + boardSnapshot + 剧毒/复生/地标战术求解...");

  const parser = new PowerLogParser();
  const lines = [
    "D 12:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=1",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=4",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=5",
    "D 12:00:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
    "D 12:00:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
    "D 12:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=4 CardID=HERO_08",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=30",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=5 CardID=HERO_05",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=30",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=20 CardID=CS2_029",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=COST value=4",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=1",
    "D 12:00:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=PlayerOne#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 12:00:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
    "D 12:00:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=火球术 id=20 zone=HAND zonePos=1 cardId=CS2_029 player=1]",
    "D 12:00:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    "D 12:00:01.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY",
    "D 12:00:01.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=7",
    "D 12:00:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=10 CardID=HERO_08bp",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO_POWER",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=COST value=2",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:00:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=11 CardID=HERO_05bp",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO_POWER",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=COST value=2",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=EXHAUSTED value=1",
    "D 12:00:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    // 资源（过载/对手水晶）
    "D 12:00:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1",
    "D 12:00:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=6",
    "D 12:00:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=2",
    "D 12:00:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=OVERLOAD_LOCKED value=1",
    "D 12:00:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=OVERLOAD_OWED value=2",
    "D 12:00:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=RESOURCES value=5",
    "D 12:00:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=RESOURCES_USED value=5",
    // 武器 + 地标 + 剧毒/吸血/复生/扰魔/沉默随从
    "D 12:00:03.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=30 CardID=TEST_WPN_1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=WEAPON",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ATK value=3",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=DURABILITY value=2",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=DAMAGE value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=LIFESTEAL value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:00:03.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=31 CardID=TEST_LOC_1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=LOCATION",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=DURABILITY value=3",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=DAMAGE value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=LOCATION_ACTION_COOLDOWN value=0",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=40 CardID=TEST_M_POISON",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ATK value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=POISONOUS value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=2",
    "D 12:00:03.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=41 CardID=TEST_OPP_M",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ATK value=2",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=8",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=TAUNT value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=REBORN value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=CANT_BE_TARGETED_BY_SPELLS value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=SILENCED value=1",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:00:03.0000000 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=1",
  ];
  for (const line of lines) parser.feedLine(line);

  const bs = parser.getBoardState();
  assert(bs.active === true, "盘面应处于激活状态");
  assert(bs.availableMana === 3, `我方可用法力应为 6-2-1=3，实际 ${bs.availableMana}`);
  assert(bs.overloadOwed === 2, `我方下回合过载应为 2，实际 ${bs.overloadOwed}`);
  assert(bs.opponentResources === 5 && bs.opponentAvailableMana === 0, "应解析对手当前/可用水晶");
  assert(bs.friendlyWeapon && bs.friendlyWeapon.atk === 3 && bs.friendlyWeapon.durability === 2 && bs.friendlyWeapon.damage === 1, "应解析我方武器耐久与伤害");
  assert(bs.friendlyWeapon.lifesteal === true, "武器应解析吸血标签");
  assert(bs.friendlyLocations.length === 1 && bs.friendlyLocations[0].locationCooldown === 0, "应解析我方地标");
  assert(bs.opponentHeroPower && bs.opponentHeroPower.exhausted === true, "应解析对手英雄技能");
  assert(bs.friendlyMinions[0].poisonous === true, "应解析剧毒词条");
  assert(
    bs.opponentMinions[0].reborn === true &&
      bs.opponentMinions[0].elusive === true &&
      bs.opponentMinions[0].silenced === true,
    "应解析对手随从的复生/扰魔/沉默"
  );

  const cardIdIndex = new Map([
    ["TEST_WPN_1", { name: "吸血弯刀", cost: 3, type: "W" }],
    ["TEST_LOC_1", { name: "观星台", cost: 2, type: "L" }],
    ["TEST_M_POISON", { name: "剧毒蜘蛛", cost: 1, type: "M" }],
    ["TEST_OPP_M", { name: "复生嘲讽怪", cost: 4, type: "M" }],
    ["CS2_029", { name: "火球术", cost: 4, type: "S", isDamage: true }],
  ]);

  const tracker = new TrackerEngine();
  const snap = tracker.buildSnapshot({
    parserState: parser.getTrackerInput(),
    boardState: bs,
    cardIdIndex,
  });
  assert(snap.boardSnapshot && snap.boardSnapshot.active, "tracker.buildSnapshot 应附带 boardSnapshot");
  assert(snap.boardSnapshot.me.weapon.durability === 1, "剩余武器耐久应为 2-1=1");
  assert(
    snap.boardSnapshot.me.locations.length === 1 &&
      snap.boardSnapshot.me.locations[0].charges === 2 &&
      snap.boardSnapshot.me.locations[0].ready === true,
    "地标剩余次数与就绪态应正确"
  );
  assert(snap.boardSnapshot.mana.overloadOwed === 2 && snap.boardSnapshot.mana.oppMax === 5, "snapshot 应含过载与对手水晶");
  const jsonBytes = Buffer.byteLength(JSON.stringify(snap.boardSnapshot), "utf8");
  assert(jsonBytes < 3000, `精简 boardSnapshot 体积应 < 3000B，实际 ${jsonBytes}B`);

  // 1) 剧毒 1/1 击杀 2/10 嘲讽，让 8/8 满血打脸（8 伤斩杀 8 血）；若不识剧毒会直接撞 8+2=10 失败
  const poisonLethalRes = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 4,
      resources: 6,
      overloadOwed: 1,
      spellPower: 0,
      handCount: 1,
      friendlyHero: { id: 1, health: 30, damage: 0, armor: 0, atk: 3 },
      opponentHero: { id: 2, health: 11, damage: 0, armor: 0, atk: 0 },
      friendlyWeapon: { id: 30, cardId: "TEST_WPN_1", atk: 3, durability: 2, damage: 0 },
      friendlyLocations: [{ id: 31, cardId: "TEST_LOC_1", durability: 2, damage: 0, exhausted: false, locationCooldown: 0 }],
      friendlyHeroPower: null,
      friendlyMinions: [
        { id: 101, atk: 1, health: 1, damage: 0, poisonous: true, entityName: "剧毒蜘蛛" },
        { id: 102, atk: 8, health: 8, damage: 0, entityName: "巨人" },
      ],
      opponentMinions: [
        { id: 201, atk: 2, health: 10, damage: 0, taunt: true, entityName: "高血嘲讽" },
      ],
      friendlyHand: [],
    },
    { cardIdIndex }
  );
  assert(poisonLethalRes.hasLethal === true, "剧毒过嘲讽应算出 8+3=11 斩杀");
  assert(
    poisonLethalRes.lethalSteps.some((s) => s.includes("剧毒撞") && s.includes("击杀")),
    "斩杀步骤应提示剧毒过嘲讽"
  );
  assert(
    poisonLethalRes.boardContext.includes("刀 3/2") &&
      poisonLethalRes.boardContext.includes("地标就绪：观星台") &&
      poisonLethalRes.boardContext.includes("下回合过载 1"),
    `boardContext 应含武器/地标/过载提示，实际: ${poisonLethalRes.boardContext}`
  );

  // 2) 地标占位（6 随从 + 1 地标 = 7 格满场）+ 可用地点不污染 plan.plays
  const fullBoardLocRes = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 3,
      resources: 3,
      spellPower: 0,
      handCount: 2,
      friendlyHero: { id: 1, health: 30, damage: 0, armor: 0, atk: 0 },
      opponentHero: { id: 2, health: 30, damage: 0, armor: 0, atk: 0 },
      friendlyLocations: [{ id: 31, cardId: "TEST_LOC_1", durability: 2, damage: 0, exhausted: false, locationCooldown: 0 }],
      friendlyHeroPower: { id: 10, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: Array.from({ length: 6 }, (_, i) => ({
        id: 100 + i,
        atk: 1,
        health: 1,
        damage: 0,
        exhausted: true,
      })),
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "CS2_124", cardType: "MINION", cost: 3, entityName: "狼骑兵" },
      ],
    },
    { cardIdIndex }
  );
  assert(
    fullBoardLocRes.playSuggestion &&
      fullBoardLocRes.playSuggestion.steps.some((s) => s.includes("可激活地标：观星台")),
    "常规建议步骤应包含就绪地标提醒"
  );
  assert(
    !fullBoardLocRes.playSuggestion.plan.plays.some((p) => p.cardId === "CS2_124"),
    "6 随从 + 1 地标满场时不得再推荐打随从占位"
  );

  // 3) 独立导出 buildBoardSnapshot 也可用
  const directSnap = buildBoardSnapshot(bs, { cardIdIndex });
  assert(directSnap && directSnap.me.hand.length === 1 && directSnap.me.hand[0].name === "火球术", "buildBoardSnapshot 独立导出应正确");

  // 4) 核心回归保留：NUM_ATTACKS_THIS_TURN/EXHAUSTED 实时透出与活嘲讽阻断非嘲讽交换
  const bsExhausted = buildBoardSnapshot({
    active: true,
    turn: 6,
    displayTurn: 3,
    isMyTurn: true,
    friendlyHero: { id: 1, health: 30, damage: 0, atk: 2, exhausted: true },
    friendlyMinions: [
      { id: 401, zonePos: 1, entityName: "已打随从", atk: 3, health: 2, damage: 0, numAttacksThisTurn: 1 },
      { id: 402, zonePos: 2, entityName: "等待随从", atk: 3, health: 2, damage: 0, exhausted: true, justPlayed: true },
    ],
  });
  assert(bsExhausted.me.rem === 0 && bsExhausted.me.canAttack === false, "英雄 exhausted 时 rem=0 且 canAttack=false");
  assert(bsExhausted.me.minions[0].rem === 0 && bsExhausted.me.minions[0].canAttack === false, "已攻击随从 rem=0 且 canAttack=false");
  assert(bsExhausted.me.minions[1].exhausted === true && bsExhausted.me.minions[1].canAttack === false, "等待随从 exhausted=true 且 canAttack=false");

  const tauntTrade = suggestBoardTrades(
    [{ id: 601, name: "光明之翼", atk: 3, hp: 2, rem: 1, canHitFace: true }],
    [
      { id: 701, zonePos: 1, entityName: "嘲讽甲虫", atk: 3, health: 4, damage: 0, taunt: true },
      { id: 702, zonePos: 2, entityName: "非嘲讽脆皮", atk: 4, health: 3, damage: 0, taunt: false },
    ],
    null
  );
  assert(tauntTrade.tradeSteps.length === 0, "存在活嘲讽挡路时不得生成绕过嘲讽解非嘲讽随从的步骤");

  console.log("[17] 通过!");
};
