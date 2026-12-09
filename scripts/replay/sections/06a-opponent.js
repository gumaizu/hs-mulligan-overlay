"use strict";

const H = require("../helpers");
const { PowerLogParser, TrackerEngine, assert, buildCardIdIndex, buildDbfIdIndex, encodeSyntheticDeck, predictOpponent } = H;

module.exports = async function (ctx) {
  console.log("\n=== 6. OpponentPredictor 对手形态预测与防解牌提醒断言 ===");
  const oppRawDbfMap = {
    "200001": ["OPP_SIGN_1", "星舰组件", 2, "M", 0, 0, 0],
    "200002": ["OPP_SIGN_2", "星港", 3, "L", 0, 0, 0],
    "200003": ["OPP_SIGN_3", "埃索达", 7, "M", 0, 0, 0],
    "200004": ["OPP_BLIZZARD", "暴风雪", 6, "S", 0, 1, 0],
    "200005": ["OPP_FLAMESTRIKE", "烈焰风暴", 7, "S", 0, 1, 0],
    "200006": ["OPP_HERO", "大法师英雄卡", 8, "H", 0, 0, 0],
    "200007": ["OPP_ZILLIAX", "奇利亚斯豪华版3000型", 9, "M", 0, 0, 0],
    "200008": ["OPP_FIREBALL", "火球术", 4, "S", 0, 1, 0],
    "200009": ["OPP_ELEMENTAL", "烈焰喷涌", 1, "S", 0, 1, 0],
    "200010": ["OPP_QUEST", "测试任务", 1, "S", -1, 0, 0],
    "200011": ["OPP_CREATED", "随机衍生牌", 3, "S", 0, 0, 0],
  };
  const oppCardIdx = buildCardIdIndex(oppRawDbfMap);
  const oppDbfIdx = buildDbfIdIndex(oppRawDbfMap);

  const starshipMageA = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [200001, 2],
      [200002, 2],
      [200003, 1],
      [200004, 2], // 暴风雪 x2
      [200005, 1], // 烈焰风暴 x1
      [200006, 1], // 英雄牌 x1
      [200007, 1], // 奇利亚斯 x1
      [200010, 1], // 任务牌(应在关键牌提取中被排除)
    ]),
  });
  const starshipMageVariant = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [200001, 2],
      [200002, 2],
      [200004, 2],
      [200008, 2],
    ]),
  });
  const elementalMage = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [200001, 2],
      [200008, 2],
      [200009, 2],
    ]),
  });

  const oppCandidateDecks = [
    { 职业: "法师", 卡组原型: "星舰法", 卡组原型英文: "starship-mage", 卡组代码: starshipMageA, 总场次: 24000 },
    { 职业: "法师", 卡组原型: "星舰法", 卡组原型英文: "starship-mage", 卡组代码: starshipMageVariant, 总场次: 12000 },
    { 职业: "法师", 卡组原型: "元素法", 卡组原型英文: "elemental-mage", 卡组代码: elementalMage, 总场次: 35000 },
  ];

  // 6A. Before opponent plays cards -> waiting
  const predWaiting = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(predWaiting.status, "waiting");
  assert.strictEqual(predWaiting.best, null);
  assert.strictEqual(predWaiting.keyCards.length, 0);

  // 6B. Opponent plays 3 signature cards + 2 created cards + Coin -> predicts 星舰法 (3/3), ignores created & Coin, deduplicates secondary
  const predMatched = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [
      { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
      { cardId: "OPP_CREATED", count: 2, isCreated: true },
      { cardId: "GAME_005", count: 1, isCreated: false },
    ],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(predMatched.status, "matched");
  assert.strictEqual(predMatched.best.archetype, "星舰法");
  assert.strictEqual(predMatched.best.hits, 3);
  assert.strictEqual(predMatched.best.totalRevealed, 3, "衍生牌与幸运币不应计入 totalRevealed");
  assert.strictEqual(predMatched.best.confidence, "high");
  assert.ok(predMatched.secondary && predMatched.secondary.archetype === "元素法", "次选应跳过同原型变种并选出不同原型");
  assert.ok(predMatched.keyCards.some((k) => k.cardId === "OPP_BLIZZARD" && k.remaining === 2));
  assert.ok(predMatched.keyCards.some((k) => k.cardId === "OPP_HERO" && k.tag === "英雄"));
  assert.ok(!predMatched.keyCards.some((k) => k.cardId === "OPP_QUEST"), "任务牌不应出现在防解牌列表");
  // 6B 排序断言（D11 起：活跃行按费用升序，已出行统一沉底）
  const activeKeyCards = predMatched.keyCards.filter((k) => k.state !== "played");
  for (let i = 1; i < activeKeyCards.length; i++) {
    assert.ok(
      activeKeyCards[i - 1].numericCost <= activeKeyCards[i].numericCost,
      "活跃关键牌应按费用升序排列"
    );
  }
  const firstPlayedIdx = predMatched.keyCards.findIndex((k) => k.state === "played");
  if (firstPlayedIdx >= 0) {
    assert.ok(
      predMatched.keyCards.slice(firstPlayedIdx).every((k) => k.state === "played"),
      "已出的牌必须全部沉底，不能夹在活跃行中间"
    );
  }

  // 6B2. 真实 cardId 走 AOE 规格表：群体解牌必须带出范围与伤害，单体伤害牌不得被误标
  const aoeRawDbfMap = {
    "300001": ["CS2_032", "烈焰风暴", 7, "S", 0, 1, 0],
    "300002": ["CS2_029", "火球术", 4, "S", 0, 1, 0],
    "300003": ["EX1_407", "绝命乱斗", 5, "S", 0, 0, 0],
  };
  const aoeCardIdx = buildCardIdIndex(aoeRawDbfMap);
  const aoeDbfIdx = buildDbfIdIndex(aoeRawDbfMap);
  const aoeDeckCode = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [300001, 2],
      [300002, 2],
      [300003, 1],
    ]),
  });
  const aoePred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [{ cardId: "CS2_032", count: 1, isCreated: false }],
    decks: [
      {
        职业: "法师",
        卡组原型: "测试法",
        卡组原型英文: "aoe-test-mage",
        卡组代码: aoeDeckCode,
        总场次: 100,
      },
    ],
    cardIdIndex: aoeCardIdx,
    dbfIdIndex: aoeDbfIdx,
  });
  assert.strictEqual(aoePred.status, "matched");
  const flamestrike = aoePred.keyCards.find((k) => k.cardId === "CS2_032");
  assert.ok(flamestrike, "打出一张烈焰风暴后应仍剩 1 张");
  assert.strictEqual(flamestrike.remaining, 1);
  assert.strictEqual(flamestrike.tag, "解牌");
  assert.ok(flamestrike.aoe && flamestrike.aoe.scope === "enemy_minions");
  assert.strictEqual(flamestrike.aoe.damage, 5);
  assert.strictEqual(flamestrike.aoeLabel, "群体 5伤", "群体解牌必须带出范围与伤害");
  const brawlCard = aoePred.keyCards.find((k) => k.cardId === "EX1_407");
  assert.ok(brawlCard && brawlCard.aoeLabel === "全场 消灭", "绝命乱斗应标为全场消灭");
  const fireballCard = aoePred.keyCards.find((k) => k.cardId === "CS2_029");
  assert.ok(fireballCard, "火球术仍应作为关键牌出现");
  assert.ok(!fireballCard.aoe, "火球术是单体伤害，绝不能标成群体");
  assert.strictEqual(fireballCard.aoeLabel, "", "单体牌不得带群体标签");

  // 6C. Opponent plays 1 Blizzard -> remaining decrements 2 -> 1
  const predOneBlizzard = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [
      { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
      { cardId: "OPP_BLIZZARD", count: 1, isCreated: false },
    ],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const blizzardAfter1 = predOneBlizzard.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.ok(blizzardAfter1 && blizzardAfter1.remaining === 1, "打出一张暴风雪后剩余张数应由 2 减至 1");

  // 6D. 打完两张暴风雪 -> 保留为「已出」沉底行（D11 起不再凭空消失）
  const predTwoBlizzards = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [
      { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
      { cardId: "OPP_BLIZZARD", count: 2, isCreated: false },
    ],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const blizzardGone = predTwoBlizzards.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.ok(blizzardGone, "打光的牌应保留为「已出」沉底行，而不是凭空消失");
  assert.strictEqual(blizzardGone.state, "played", "打光的牌状态应为 played");
  assert.strictEqual(blizzardGone.left, 0);
  assert.strictEqual(blizzardGone.remaining, 0, "remaining 保持旧字段名，值等于未露面份数");

  // 6E. Integration with TrackerEngine.buildSnapshot
  const predParser = new PowerLogParser();
  predParser.feedText([
    "D 12:10:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_01fb",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_08fb",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=OPP_SIGN_1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:10:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=LocalTester TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 12:10:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
    "D 12:10:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=星舰组件 id=80 zone=HAND zonePos=1 cardId=OPP_SIGN_1 player=1]",
    "D 12:10:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=81 CardID=OPP_SIGN_1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=82 CardID=OPP_SIGN_2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=83 CardID=OPP_CREATED",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CREATOR value=81",
  ].join("\n"));
  const snapWithPred = new TrackerEngine().buildSnapshot({
    parserState: predParser.getTrackerInput(),
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
    decks: oppCandidateDecks,
  });
  assert.ok(snapWithPred.opponent.prediction && snapWithPred.opponent.prediction.status === "matched");
  assert.strictEqual(snapWithPred.opponent.prediction.best.archetype, "星舰法");
  assert.strictEqual(snapWithPred.opponent.prediction.best.totalRevealed, 2);

  Object.assign(ctx, { oppCardIdx, oppDbfIdx, oppCandidateDecks });
};
