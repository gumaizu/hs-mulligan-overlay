"use strict";

const H = require("../helpers");
const { PowerLogParser, assert, evaluateBoard, path } = H;

module.exports = async function (ctx) {
  const { offlineCardIdx, makeHero, makeMinion } = ctx;
  // 8G: Integration with PowerLogParser.getBoardState() including OVERLOAD_LOCKED
  const boardParser = new PowerLogParser();
  boardParser.feedText([
    "D 13:30:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 13:30:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_08aj",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=30",
    "D 13:30:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_01",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=30",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=DAMAGE value=19",
    "D 13:30:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
    "D 13:30:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
    "D 13:30:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=CORE_CS2_029",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=COST value=4",
    "D 13:30:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=PlayerOne#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 13:30:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
    "D 13:30:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=火球术 id=80 zone=HAND zonePos=1 cardId=CORE_CS2_029 player=1]",
    "D 13:30:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=7",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=OVERLOAD_LOCKED value=2",
    "D 13:30:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=81 CardID=BE_855",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ATK value=4",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=4",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=SPELLPOWER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=82 CardID=BE_572",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ATK value=3",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=2",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=RUSH value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=JUST_PLAYED value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=83 CardID=BE_558",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ATK value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=3",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=TAUNT value=1",
  ].join("\n"));
  const liveBoard = boardParser.getBoardState();
  assert.strictEqual(liveBoard.availableMana, 4, "availableMana 应扣除 OVERLOAD_LOCKED (7 - 1 - 2 = 4)");
  assert.strictEqual(liveBoard.spellPower, 1);
  assert.strictEqual(liveBoard.isMyTurn, true);
  const liveTac = evaluateBoard(liveBoard, { cardIdIndex: offlineCardIdx });
  assert.strictEqual(liveTac.oppEffectiveHp, 11);
  assert.strictEqual(liveTac.boardFaceDamage, 4, "3/2突袭清1/3嘲讽，4/4法强随从打脸4");
  assert.strictEqual(liveTac.maxTotalDamage, 11, "4场攻 + 法强+1火球术7 = 11刚好斩杀");
  assert.strictEqual(liveTac.hasLethal, true);
  console.log("  [PASS] 普通斩杀 + 圣盾嘲讽破盾 + 风怒双打与阵亡 + 突袭不打脸 + 法强直伤 + 过载扣费 + 防爆牌预警");

  // 8H: Quest-first priority in non-lethal playSuggestion
  const tac8H = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      hasActiveQuest: false,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "BE_558", cost: 1, cardType: "MINION" },
        { id: 302, cardId: "TLC_460", cost: 1, cardType: "SPELL", isQuest: true },
      ],
      handCount: 2,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8H.hasLethal, false);
  assert.ok(tac8H.playSuggestion && tac8H.playSuggestion.summary.includes("挂任务：禁忌序列"));
  assert.ok(tac8H.playSuggestion.steps[0].includes("挂任务：禁忌序列"));

  // 8I: Coin tempo (1 mana + Coin + 2-drop -> Coin into 2-drop) vs Coin discipline (has 1-drop / no card >=2)
  const tac8ICoin = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "GAME_005", isCoinCard: true, cost: 0 },
        { id: 302, cardId: "BE_150", cost: 2, cardType: "MINION" },
      ],
      handCount: 2,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8ICoin.playSuggestion &&
      tac8ICoin.playSuggestion.summary.includes("跳币") &&
      tac8ICoin.playSuggestion.summary.includes("线圈携载机"),
    "无1费随从时应推荐跳币拍2费线圈携载机"
  );

  const tac8INoCoin = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "GAME_005", isCoinCard: true, cost: 0 },
        { id: 302, cardId: "BE_558", cost: 1, cardType: "MINION" },
        { id: 303, cardId: "BE_150", cost: 2, cardType: "MINION" },
      ],
      handCount: 3,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8INoCoin.playSuggestion &&
      !tac8INoCoin.playSuggestion.summary.includes("跳币") &&
      tac8INoCoin.playSuggestion.summary.includes("石头护手"),
    "已有合适1费牌时不应无意义交幸运币"
  );

  const tac8INoCoinHpOnly = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "GAME_005", isCoinCard: true, cost: 0 },
        { id: 302, cardId: "CORE_CS2_029", cost: 4, cardType: "SPELL" },
      ],
      handCount: 2,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(
    tac8INoCoinHpOnly.playSuggestion.summary,
    "空过 / 结束回合",
    "1费不应为了按2费英雄技能而浪费幸运币"
  );

  // 8J: Full mana combo + Hero Power (5 mana: 3-drop + 2-cost Hero Power)
  const tac8J = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 5,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [{ id: 301, cardId: "CORE_EDR_004_2026", cost: 3, cardType: "MINION" }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8J.playSuggestion &&
      tac8J.playSuggestion.steps.some((s) => s.includes("迅猛龙先锋")) &&
      tac8J.playSuggestion.steps.some((s) => s.includes("英雄技能")),
    "5费应打出3费随从并补满2费英雄技能"
  );

  // 8K: Board value trade / threat removal + empty pass fallback
  const tac8KTrade = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 30, 0, 0),
    friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: true },
    friendlyMinions: [makeMinion(101, 4, 5, { entityName: "我方4/5" })],
    opponentMinions: [makeMinion(201, 3, 4, { entityName: "敌方3/4" })],
    friendlyHand: [],
    handCount: 0,
  });
  assert.ok(
    tac8KTrade.playSuggestion &&
      tac8KTrade.playSuggestion.steps.some((s) => s.includes("白吃") && s.includes("敌方3/4"))
  );

  const tac8KPass = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 0,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [{ id: 301, cardId: "CORE_CS2_029", cost: 4, cardType: "SPELL" }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8KPass.playSuggestion.summary, "空过 / 结束回合");

  // 8L: When hasLethal is true, playSuggestion stays null and lethal takes priority
  const tac8L = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      hasActiveQuest: false,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 5, 0, 0),
      friendlyMinions: [makeMinion(101, 6, 6)],
      opponentMinions: [],
      friendlyHand: [{ id: 302, cardId: "TLC_460", cost: 1, cardType: "SPELL", isQuest: true }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8L.hasLethal, true);
  assert.strictEqual(tac8L.playSuggestion, null, "可斩杀时应维持斩杀最高优先级，playSuggestion 置空");

  // 8M: Quest / Sidequest anti-rehang & same-turn duplicate quest prevention
  const questBoardParser = new PowerLogParser();
  questBoardParser.feedText([
    "D 23:05:01.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 23:05:01.0000001 GameState.DebugPrintPower() -     GameEntity EntityID=1",
    "D 23:05:01.0000002 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:05:01.0000003 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "D 23:05:01.0000004 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 23:05:01.0000005 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 23:05:01.0000006 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]",
    "D 23:05:01.0000007 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 23:05:01.0000008 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=64 CardID=HERO_05",
    "D 23:05:01.0000009 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:05:01.0000010 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 23:05:01.0000011 GameState.DebugPrintPower() -         tag=CLASS value=HUNTER",
    "D 23:05:01.0000012 GameState.DebugPrintPower() -         tag=HEALTH value=30",
    "D 23:05:01.0000013 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:05:01.0000014 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=66 CardID=HERO_08",
    "D 23:05:01.0000015 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 23:05:01.0000016 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 23:05:01.0000017 GameState.DebugPrintPower() -         tag=CLASS value=MAGE",
    "D 23:05:01.0000018 GameState.DebugPrintPower() -         tag=HEALTH value=30",
    "D 23:05:01.0000019 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:05:01.0000020 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=201 CardID=TLC_EVENT_400",
    "D 23:05:01.0000021 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:05:01.0000022 GameState.DebugPrintPower() -         tag=CARDTYPE value=SPELL",
    "D 23:05:01.0000023 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 23:05:01.0000024 GameState.DebugPrintPower() -         tag=COST value=1",
    "D 23:05:01.0000025 GameState.DebugPrintPower() -         tag=SIDEQUEST value=1",
    "D 23:05:01.0000026 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=202 CardID=TLC_EVENT_400",
    "D 23:05:01.0000027 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:05:01.0000028 GameState.DebugPrintPower() -         tag=CARDTYPE value=SPELL",
    "D 23:05:01.0000029 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 23:05:01.0000030 GameState.DebugPrintPower() -         tag=COST value=1",
    "D 23:05:01.0000031 GameState.DebugPrintPower() -         tag=SIDEQUEST value=1",
    "D 23:05:01.0000032 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=STEP value=BEGIN_MULLIGAN",
    "D 23:05:01.0000033 GameState.DebugPrintEntityChoices() - id=1 Player=QuestTester TaskList= ChoiceType=MULLIGAN CountMin=0 CountMax=2",
    "D 23:05:01.0000034 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=围攻城门 id=201 zone=HAND zonePos=1 cardId=TLC_EVENT_400 player=1]",
    "D 23:05:01.0000035 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=围攻城门 id=202 zone=HAND zonePos=2 cardId=TLC_EVENT_400 player=1]",
    "D 23:05:01.0000036 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=STEP value=MAIN_ACTION",
    "D 23:05:01.0000037 GameState.DebugPrintPower() -     TAG_CHANGE Entity=201 tag=ZONE value=SECRET",
    "D 23:05:01.0000038 GameState.DebugPrintPower() -     TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1",
    "D 23:05:01.0000039 GameState.DebugPrintPower() -     TAG_CHANGE Entity=2 tag=RESOURCES value=3",
  ].join("\n"));
  const questBs = questBoardParser.getBoardState();
  assert.ok(
    Array.isArray(questBs.activeQuestCardIds) &&
      questBs.activeQuestCardIds.includes("TLC_EVENT_400"),
    "getBoardState().activeQuestCardIds 应收录已挂出的支线任务"
  );
  const tac8MActive = evaluateBoard(questBs, { cardIdIndex: offlineCardIdx });
  assert.strictEqual(
    tac8MActive.playSuggestion.plan.plays.filter((p) => p.cardId === "TLC_EVENT_400").length,
    0,
    "场上已挂同名支线任务《围攻城门》时绝不推荐重挂"
  );
  assert.ok(
    !tac8MActive.playSuggestion.steps.some((s) => s.includes("围攻城门")),
    "场上已挂同名支线任务时 steps 不得包含重挂建议"
  );

  const tac8MDoubleHand = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 3,
      hasActiveQuest: false,
      activeQuestCardIds: [],
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 401, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 402, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 403, cardId: "BE_572", cost: 2, cardType: "MINION" },
        { id: 404, cardId: "GAME_005", cost: 0, cardType: "SPELL", isCoinCard: true },
      ],
      handCount: 4,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(
    tac8MDoubleHand.playSuggestion.plan.plays.filter((p) => p.cardId === "TLC_EVENT_400").length,
    1,
    "手牌有两张同名支线任务时同回合至多挂 1 张，禁止同回合连挂两张"
  );

  // Zero base mana + Coin path must also forbid double sidequest via searchBestCombo
  const tac8MDoubleCoinOnly = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 0,
      hasActiveQuest: false,
      activeQuestCardIds: [],
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 401, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 402, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 404, cardId: "GAME_005", cost: 0, cardType: "SPELL", isCoinCard: true },
      ],
      handCount: 3,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8MDoubleCoinOnly.playSuggestion.plan.plays.filter((p) => p.cardId === "TLC_EVENT_400").length <= 1,
    "跳币组合搜索分支也不得同回合连挂两张同名任务/支线任务"
  );
  console.log("  [PASS] 每回合常规出牌建议 (任务优先 + 跳币节奏与克制 + 费用打满 + 优势交换 + 斩杀优先 + 同名任务防重挂)");

};
