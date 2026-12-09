"use strict";

const H = require("../helpers");
const { TrackerEngine, assert, buildCardIdIndex, buildDbfIdIndex, encodeSyntheticDeck, predictOpponent } = H;

module.exports = async function (ctx) {
  const { oppCardIdx, oppDbfIdx, oppCandidateDecks } = ctx;
  // 6F. 三态语义（D7）：明牌在手不得被当成「已出」而整行消失
  const baseEvidence = [
    { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
    { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
    { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
  ];
  const inHandPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [...baseEvidence, { cardId: "OPP_FLAMESTRIKE", count: 1, isCreated: false }],
    oppConsumedMap: new Map(),
    oppKnownHandMap: new Map([["OPP_FLAMESTRIKE", 1]]),
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const flamestrikeInHand = inHandPred.keyCards.find((k) => k.cardId === "OPP_FLAMESTRIKE");
  assert.ok(flamestrikeInHand, "明牌在手的烈焰风暴必须留在列表里，不能因为 remaining=0 被跳过");
  assert.strictEqual(flamestrikeInHand.state, "inHand");
  assert.strictEqual(flamestrikeInHand.inHand, 1);
  assert.strictEqual(flamestrikeInHand.left, 0, "构筑只有 1 张且已明牌在手 -> 牌库剩余 0");

  // 6F2. 打出去的那张才是「已出」，并且沉底
  const consumedPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [...baseEvidence, { cardId: "OPP_FLAMESTRIKE", count: 1, isCreated: false }],
    oppConsumedMap: new Map([["OPP_FLAMESTRIKE", 1]]),
    oppKnownHandMap: new Map(),
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const flamestrikePlayed = consumedPred.keyCards.find((k) => k.cardId === "OPP_FLAMESTRIKE");
  assert.ok(flamestrikePlayed && flamestrikePlayed.state === "played", "打出去的牌应标为 played");
  assert.strictEqual(flamestrikePlayed.consumed, 1);
  assert.strictEqual(consumedPred.keyCards[consumedPred.keyCards.length - 1].state, "played", "已出必须沉底");

  // 6F3. 一张打过、一张在手：left 必须是 0，不能被算成还剩 1
  const splitPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [...baseEvidence, { cardId: "OPP_BLIZZARD", count: 2, isCreated: false }],
    oppConsumedMap: new Map([["OPP_BLIZZARD", 1]]),
    oppKnownHandMap: new Map([["OPP_BLIZZARD", 1]]),
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const blizzardSplit = splitPred.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.strictEqual(blizzardSplit.state, "inHand");
  assert.strictEqual(blizzardSplit.inHand, 1);
  assert.strictEqual(blizzardSplit.consumed, 1);
  assert.strictEqual(blizzardSplit.left, 0, "打过 1 张 + 在手 1 张 -> 未露面 0，不是 1");

  // 6F4. 弃牌/爆牌盲区 -> 整表降级成上限（D9）
  const upperPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: baseEvidence,
    oppConsumedMap: new Map(),
    oppKnownHandMap: new Map(),
    discardCount: 1,
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(upperPred.best.upperBound, true, "观测到弃牌/爆牌后，数量只能当上限");
  assert.strictEqual(upperPred.best.lowConfidence, false, "高置信度下仍要如实标记低置信与否");

  // 6F5. 低置信度 -> lowConfidence + upperBound 同时成立
  const lowEvidence = [{ cardId: "OPP_SIGN_1", count: 1, isCreated: false }];
  for (let i = 0; i < 9; i++) {
    lowEvidence.push({ cardId: `ZZZ_UNKNOWN_${i}`, count: 1, isCreated: false });
  }
  const lowPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: lowEvidence,
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(lowPred.best.confidence, "low");
  assert.strictEqual(lowPred.best.lowConfidence, true);
  assert.strictEqual(lowPred.best.upperBound, true);

  // 6F6. 原型抖动锁定（D10）：差 1 不换，差 2 且 ≥3 才换
  const lockRawDbfMap = {
    "400001": ["LOCK_A", "锁定甲", 2, "S", 0, 1, 0],
    "400002": ["LOCK_B", "锁定乙", 3, "S", 0, 1, 0],
    "400003": ["LOCK_C", "锁定丙", 4, "S", 0, 1, 0],
    "400004": ["LOCK_D", "锁定丁", 5, "S", 0, 1, 0],
  };
  const lockCardIdx = buildCardIdIndex(lockRawDbfMap);
  const lockDbfIdx = buildDbfIdIndex(lockRawDbfMap);
  const lockDecks = [
    {
      职业: "法师",
      卡组原型: "锁定原型",
      卡组原型英文: "locked",
      卡组代码: encodeSyntheticDeck({ format: 2, hero: 637, cardsMap: new Map([[400001, 2], [400002, 1]]) }),
      总场次: 1000,
    },
    {
      职业: "法师",
      卡组原型: "竞争原型",
      卡组原型英文: "rival",
      卡组代码: encodeSyntheticDeck({ format: 2, hero: 637, cardsMap: new Map([[400001, 2], [400003, 2]]) }),
      总场次: 900,
    },
    {
      职业: "法师",
      卡组原型: "竞争原型5",
      卡组原型英文: "rival5",
      卡组代码: encodeSyntheticDeck({ format: 2, hero: 637, cardsMap: new Map([[400001, 2], [400003, 2], [400004, 1]]) }),
      总场次: 800,
    },
  ];
  const lockEvidence4 = [
    { cardId: "LOCK_A", count: 2, isCreated: false },
    { cardId: "LOCK_B", count: 1, isCreated: false },
    { cardId: "LOCK_C", count: 2, isCreated: false },
  ];
  const heldLock = { archetype: "锁定原型", deckCode: lockDecks[0]["卡组代码"], hits: 3 };
  const lockHoldPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: lockEvidence4,
    decks: lockDecks,
    cardIdIndex: lockCardIdx,
    dbfIdIndex: lockDbfIdx,
    locked: heldLock,
  });
  assert.strictEqual(lockHoldPred.best.archetype, "锁定原型", "新原型只高出 1 时不得换（否则 T3-T5 会反复抖）");
  assert.strictEqual(lockHoldPred.lockNext.archetype, "锁定原型");

  const lockEvidence5 = [...lockEvidence4, { cardId: "LOCK_D", count: 1, isCreated: false }];
  const lockSwitchPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: lockEvidence5,
    decks: lockDecks,
    cardIdIndex: lockCardIdx,
    dbfIdIndex: lockDbfIdx,
    locked: heldLock,
  });
  assert.strictEqual(lockSwitchPred.best.archetype, "竞争原型5", "高出 2 且 ≥3 时应允许换");
  assert.strictEqual(lockSwitchPred.lockNext.archetype, "竞争原型5");

  // 6G. 未露面池与衍生牌：身份未知的手牌 + 牌库，衍生牌不参与扣减
  const poolEntities = new Map();
  let poolEid = 100;
  const addPoolEntity = (cardId, controller, zone, extra = {}) => {
    const id = ++poolEid;
    poolEntities.set(id, {
      id,
      cardId,
      controller,
      initialController: controller,
      cardType: cardId ? "SPELL" : "",
      zone,
      zonePos: 1,
      isCreated: false,
      isCoinCard: false,
      drawnTurn: 1,
      drawnInMulligan: false,
      entityName: "",
      ...extra,
    });
    return id;
  };
  poolEntities.set(1, { id: 1, cardId: "HERO_01", controller: 1, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  poolEntities.set(2, { id: 2, cardId: "HERO_08", controller: 2, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  addPoolEntity("GAME_005", 2, "HAND", { isCoinCard: true });
  addPoolEntity("OPP_BLIZZARD", 2, "HAND");
  for (let i = 0; i < 3; i++) addPoolEntity("", 2, "HAND");
  for (let i = 0; i < 20; i++) addPoolEntity("", 2, "DECK");
  addPoolEntity("OPP_SIGN_1", 2, "PLAY");
  const poolState = {
    phase: "IN_GAME",
    ignoredMode: false,
    localPlayerId: 1,
    opponentPlayerId: 2,
    friendlyClassZh: "法师",
    opponentClassZh: "法师",
    displayTurn: 3,
    turn: 5,
    oppDiscardCount: 0,
    players: new Map([
      [1, { heroEntityId: 1 }],
      [2, { heroEntityId: 2 }],
    ]),
    entities: poolEntities,
  };
  const poolSnap = new TrackerEngine().buildSnapshot({
    parserState: poolState,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
    decks: oppCandidateDecks,
  });
  assert.strictEqual(poolSnap.opponent.handCount, 5, "手牌 5 张（含 1 币 1 明牌 3 未知）");
  assert.strictEqual(poolSnap.opponent.knownHandCount, 1, "明牌只算身份已知的那 1 张");
  assert.strictEqual(poolSnap.opponent.unknownHandCount, 3, "幸运币不计入未露面池");
  assert.strictEqual(poolSnap.opponent.deckCount, 20);
  assert.deepStrictEqual(
    poolSnap.opponent.unseenPool,
    { total: 23, hand: 3, deck: 20 },
    "未露面 = 未知手牌 3 + 牌库 20"
  );
  const poolBlizzard = poolSnap.opponent.prediction.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.strictEqual(poolBlizzard.state, "inHand");
  assert.strictEqual(poolBlizzard.left, 1, "构筑 2 张、明牌在手 1 张 -> 未露面 1");

  // 6G2. 衍生牌（isCreated）不占构筑名额，不得再扣一次
  addPoolEntity("OPP_BLIZZARD", 2, "HAND", { isCreated: true });
  const poolSnap2 = new TrackerEngine().buildSnapshot({
    parserState: poolState,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
    decks: oppCandidateDecks,
  });
  const poolBlizzard2 = poolSnap2.opponent.prediction.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.strictEqual(poolBlizzard2.left, 1, "衍生牌不在 30 张构筑里，不能参与扣减");
  assert.strictEqual(poolSnap2.opponent.knownHandCount, 1, "衍生牌不算构筑内的明牌");

  // S4/S5: 触发过的奥秘按「是否在这套构筑里」决定扣不扣（D19）
  // 生成型奥秘不在 30 张构筑里，扣了就是白扣；构筑里的奥秘不扣则威胁区永远显示未露面。
  const secretRawMap = {
    "200001": ["OPP_SIGN_1", "星舰组件", 2, "M", 0, 0, 0],
    "200002": ["OPP_SIGN_2", "星港", 3, "L", 0, 0, 0],
    "200003": ["OPP_SIGN_3", "埃索达", 7, "M", 0, 0, 0],
    "200021": ["OPP_SECRET_A", "测试奥秘甲", 4, "S", 0, 0, 0],
    "200022": ["OPP_SECRET_B", "测试奥秘乙", 4, "S", 0, 0, 0],
  };
  const secretCardIdx = buildCardIdIndex(secretRawMap);
  const secretDbfIdx = buildDbfIdIndex(secretRawMap);
  const secretDeck = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [200001, 2],
      [200002, 2],
      [200003, 2],
      [200021, 1], // 构筑里的奥秘
    ]),
  });
  const secretDecks = [
    { 职业: "法师", 卡组原型: "奥秘法", 卡组原型英文: "secret-mage", 卡组代码: secretDeck, 总场次: 9000 },
  ];
  const secretEvidence = [
    { cardId: "OPP_SIGN_1", count: 2, isCreated: false },
    { cardId: "OPP_SIGN_2", count: 2, isCreated: false },
    { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
  ];
  const baseSecretArgs = {
    oppClassZh: "法师",
    oppPlayedCards: secretEvidence,
    decks: secretDecks,
    cardIdIndex: secretCardIdx,
    dbfIdIndex: secretDbfIdx,
  };

  const beforeTrigger = predictOpponent(baseSecretArgs);
  const secretA = beforeTrigger.keyCards.find((k) => k.cardId === "OPP_SECRET_A");
  assert.ok(secretA, "构筑里的奥秘应进入威胁区");
  assert.strictEqual(secretA.left, 1, "触发前应剩 1 张");
  assert.deepStrictEqual(beforeTrigger.triggeredInDeck, [], "没有触发记录时不应有任何扣减");

  // S5: 构筑里的奥秘触发 -> 扣 1，并回传 triggeredInDeck 供「已出」并表
  const inDeckTrigger = predictOpponent({
    ...baseSecretArgs,
    triggeredSecretCounts: new Map([["OPP_SECRET_A", 1]]),
  });
  const secretAAfter = inDeckTrigger.keyCards.find((k) => k.cardId === "OPP_SECRET_A");
  assert.strictEqual(secretAAfter.left, 0, "构筑里的奥秘触发后必须扣减");
  assert.strictEqual(secretAAfter.state, "played");
  assert.deepStrictEqual(
    inDeckTrigger.triggeredInDeck,
    [{ cardId: "OPP_SECRET_A", count: 1 }],
    "命中构筑的触发奥秘要回传，否则底部「已出」计数会和威胁区对不上"
  );

  // S4: 生成型奥秘（不在构筑里）触发 -> 一张都不许扣
  const generatedTrigger = predictOpponent({
    ...baseSecretArgs,
    triggeredSecretCounts: new Map([["OPP_SECRET_B", 1]]),
  });
  const secretAAfter2 = generatedTrigger.keyCards.find((k) => k.cardId === "OPP_SECRET_A");
  assert.strictEqual(secretAAfter2.left, 1, "生成型奥秘不在 30 张构筑里，不得扣减构筑牌");
  assert.deepStrictEqual(generatedTrigger.triggeredInDeck, [], "未命中构筑的触发不并进「已出」");

  console.log("  [PASS] 对手形态预测 + 衍生牌排除 + 同原型次选去重 + 防解牌剩余递减/归零沉底 + 三态(在手/未露面/已出) + 上限降级 + 原型锁定 + 未露面池 + 触发奥秘只扣构筑牌 + TrackerEngine 集成");

};
