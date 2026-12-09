"use strict";

const H = require("../helpers");
const { FIXTURES_DIR, OFFLINE_DBF_MAP, PowerLogParser, TrackerEngine, assert, buildCardIdIndex, buildDbfIdIndex, encodeSyntheticDeck, formatProbPct, fs, path, runParserFixture } = H;

module.exports = async function (ctx) {
  const { offlineCardIdx } = ctx;
  console.log("\n=== 5. TrackerEngine 极简记牌器核心断言 ===");
  const offlineDbfIdx = buildDbfIdIndex(OFFLINE_DBF_MAP);
  const trackerDeckMap = new Map([
    [100005, 2], // BE_855 x2
    [100006, 2], // TIME_702 x2
    [100007, 2], // CATA_136 x2
    [100009, 2], // TIME_701 x2
    [100010, 2], // JAIL_860 x2
  ]);
  const trackerDeckCode = encodeSyntheticDeck({ format: 2, cardsMap: trackerDeckMap });

  const trackerParser = new PowerLogParser();
  const trackerEngine = new TrackerEngine();
  assert.strictEqual(
    trackerEngine.setInitialDeckFromCode(trackerDeckCode, {
      dbfIdIndex: offlineDbfIdx,
      deckName: "测试德",
    }),
    true
  );

  const trackerLines = fs
    .readFileSync(path.join(FIXTURES_DIR, "sample_tracker_game.log"), "utf8")
    .split(/\r?\n/);
  const sendIdxT = trackerLines.findIndex((l) => l.includes("SendChoices"));
  const completeIdxT = trackerLines.findIndex((l) => l.includes("STATE value=COMPLETE"));
  assert.ok(sendIdxT > 0 && completeIdxT > sendIdxT);

  // 5A. Up to Mulligan (before shuffle-back): BE_855 should be decremented to 1
  for (let i = 0; i < sendIdxT; i++) {
    trackerParser.feedLine(trackerLines[i]);
  }
  const snapMulligan = trackerEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  const bearBeforeShuffle = snapMulligan.player.cards.find((c) => c.cardId === "BE_855");
  assert.strictEqual(bearBeforeShuffle.remaining, 1, "起手抽到 BE_855 时牌库剩余应减 1");

  // 5B. Feed rest of game up to just before STATE=COMPLETE
  for (let i = sendIdxT; i < completeIdxT; i++) {
    trackerParser.feedLine(trackerLines[i]);
  }
  const snapMid = trackerEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  assert.strictEqual(snapMid.active, true);
  assert.strictEqual(snapMid.turn, 3);
  assert.strictEqual(snapMid.displayTurn, 2, "TURN=3 应换算为第 2 回合 (Math.ceil(3/2))");

  // Verify mulligan HIDE_ENTITY restored BE_855 to 2, TIME_701 drawn -> 1, JAIL_860 flash stayed 2, JAIL_860e excluded
  const bearAfterShuffle = snapMid.player.cards.find((c) => c.cardId === "BE_855");
  const time701Row = snapMid.player.cards.find((c) => c.cardId === "TIME_701");
  const jail860Row = snapMid.player.cards.find((c) => c.cardId === "JAIL_860");
  const jailEnchant = snapMid.player.cards.find((c) => c.cardId === "JAIL_860e");
  const createdPlague = snapMid.player.cards.find((c) => c.cardId === "TTN_450t" && c.isCreated);

  assert.strictEqual(bearAfterShuffle.remaining, 2, "换牌 HIDE_ENTITY 洗回牌库应恢复 BE_855 剩余为 2");
  assert.strictEqual(time701Row.remaining, 1, "换牌重抽 TIME_701 应扣减为 1");
  assert.strictEqual(jail860Row.remaining, 2, "对战开始时牌库内闪现 JAIL_860 不应误扣减");
  assert.strictEqual(jailEnchant, undefined, "ENCHANTMENT 光环实体不应进入牌库列表");
  assert.ok(createdPlague && createdPlague.remaining === 1 && createdPlague.isCreated, "洗入牌库的衍生牌应标记 isCreated=true");

  // Verify deckCount & draw probabilities (6 original entities in DECK + 1 created TTN_450t = 7)
  assert.strictEqual(snapMid.player.deckCount, 7);
  assert.strictEqual(snapMid.player.draw1Prob, Number(((1 / 7) * 100).toFixed(1)));
  assert.strictEqual(snapMid.player.draw2Prob, Number(((2 / 7) * 100).toFixed(1)));

  // Verify Opponent playedCards & hand turn badges left-to-right
  assert.strictEqual(snapMid.opponent.playedCards.length, 1);
  assert.strictEqual(snapMid.opponent.playedCards[0].cardId, "CORE_CS2_029");
  assert.strictEqual(snapMid.opponent.playedCards[0].count, 1);
  assert.deepStrictEqual(
    snapMid.opponent.hand.map((h) => h.badge),
    ["起手", "币", "T1", "T1", "T2"],
    "对手手牌应从左到右准确标记 起手 / 币 / T1 / T2"
  );
  assert.strictEqual(snapMid.opponent.hand[3].isCreated, true, "对手衍生手牌应标记 isCreated=true");

  // 5C. Verify degraded mode without Decks.log
  const degradedEngine = new TrackerEngine();
  const snapDegraded = degradedEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  assert.strictEqual(snapDegraded.player.mode, "seen");
  assert.ok(snapDegraded.player.cards.length >= 4);

  // 5D. Verify hidden opponent starting Coin (FULL_ENTITY CardID= empty, ZONE=HAND, ZONE_POSITION=5) gets badge "币"
  const hiddenCoinParser = new PowerLogParser();
  hiddenCoinParser.feedText([
    "D 12:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=TURN value=1",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=72 CardID=",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=5",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=NEXT_STEP value=BEGIN_MULLIGAN",
  ].join("\n"));
  const snapHiddenCoin = new TrackerEngine().buildSnapshot({
    parserState: hiddenCoinParser.getTrackerInput(),
  });
  assert.strictEqual(snapHiddenCoin.opponent.hand.length, 1);
  assert.strictEqual(snapHiddenCoin.opponent.hand[0].isCoin, true, "隐藏后手幸运币(zonePos=5)应识别为 isCoin");
  assert.strictEqual(snapHiddenCoin.opponent.hand[0].badge, "币");

  // 5E. Verify STATE=COMPLETE resets tracker active=false
  for (let i = completeIdxT; i < trackerLines.length; i++) {
    trackerParser.feedLine(trackerLines[i]);
  }
  const snapEnded = trackerEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  assert.strictEqual(snapEnded.active, false);
  // 5F. 弃牌 / 爆牌盲区计数：身份未知的牌 HAND/DECK -> GRAVE 计一次；身份已知的不计（可精确扣除）
  const discardParser = new PowerLogParser();
  discardParser.feedText(
    [
      "D 12:20:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_01",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_08",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=70 CardID=",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=71 CardID=OPP_BLIZZARD",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=OPP_SIGN_1",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 12:20:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=LocalTester TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
      "D 12:20:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
      "D 12:20:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=星舰组件 id=80 zone=HAND zonePos=1 cardId=OPP_SIGN_1 player=1]",
      "D 12:20:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=1 tag=TURN value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=70 tag=ZONE value=GRAVEYARD",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=71 tag=ZONE value=GRAVEYARD",
    ].join("\n")
  );
  assert.strictEqual(
    discardParser.oppDiscardCount,
    1,
    "只有身份未知的弃牌/爆牌才计入盲区；身份已知的牌能被精确扣除，不该触发保守措辞"
  );

  // 5G. 关键牌概率（D12/D13）+ 手牌趋势（D14）+ 奥秘屏蔽（D15）
  const focusRawDbfMap = {
    "500001": ["CS2_032", "烈焰风暴", 7, "S", 0, 1, 0],
    "500002": ["CS2_029", "火球术", 4, "S", 0, 1, 0],
    "500003": ["FOCUS_MINION", "平平无奇的随从", 3, "M", 0, 0, 0],
  };
  const focusCardIdx = buildCardIdIndex(focusRawDbfMap);
  const focusDbfIdx = buildDbfIdIndex(focusRawDbfMap);
  const focusDeckCode = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [500001, 2],
      [500002, 2],
      [500003, 2],
    ]),
  });
  const focusEntities = new Map();
  focusEntities.set(1, { id: 1, cardId: "HERO_01", controller: 1, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  focusEntities.set(2, { id: 2, cardId: "HERO_08", controller: 2, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  let focusEid = 10;
  const addFocusEntity = (cardId, controller, zone, extra = {}) => {
    const id = ++focusEid;
    focusEntities.set(id, {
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
  for (let i = 0; i < 2; i++) addFocusEntity("CS2_032", 1, "DECK");
  for (let i = 0; i < 2; i++) addFocusEntity("CS2_029", 1, "DECK");
  for (let i = 0; i < 2; i++) addFocusEntity("FOCUS_MINION", 1, "DECK");
  const focusState = {
    phase: "IN_GAME",
    ignoredMode: false,
    localPlayerId: 1,
    opponentPlayerId: 2,
    friendlyClassZh: "法师",
    opponentClassZh: "法师",
    displayTurn: 1,
    turn: 1,
    oppDiscardCount: 0,
    players: new Map([
      [1, { heroEntityId: 1, isCurrentPlayer: true }],
      [2, { heroEntityId: 2, isCurrentPlayer: false }],
    ]),
    entities: focusEntities,
  };
  const focusEngine = new TrackerEngine();
  focusEngine.setInitialDeckFromCode(focusDeckCode, { dbfIdIndex: focusDbfIdx, deckName: "焦点测试" });
  const focusSnap = focusEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  const flamestrikeRow = focusSnap.player.cards.find((c) => c.cardId === "CS2_032");
  const fireballRow = focusSnap.player.cards.find((c) => c.cardId === "CS2_029");
  const minionRow = focusSnap.player.cards.find((c) => c.cardId === "FOCUS_MINION");

  // T1: AOE 规格表命中的牌自动算关键牌，概率取整
  assert.strictEqual(flamestrikeRow.isKey, true, "烈焰风暴应命中 AOE 规格表，自动算关键牌");
  assert.strictEqual(flamestrikeRow.probPct, "33", "牌库 6 张、该牌剩 2 张 -> 33%（取整）");
  // T2: 单体牌与普通随从都不是关键牌，且不带概率文本
  assert.strictEqual(fireballRow.isKey, false, "火球术是单体，不在现成两张表里");
  assert.strictEqual(fireballRow.probPct, "", "非关键牌不给概率文本");
  assert.strictEqual(minionRow.isKey, false);

  // T3: 自定义关注名单生效（即使不在现成表里）
  focusEngine.setFocusCards(["平平无奇的随从"]);
  const focusSnap2 = focusEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  const minionRow2 = focusSnap2.player.cards.find((c) => c.cardId === "FOCUS_MINION");
  assert.strictEqual(minionRow2.isKey, true, "focusCards 命中的牌应算关键牌");
  assert.strictEqual(minionRow2.probPct, "33");

  // T4: 概率文本格式
  assert.strictEqual(formatProbPct(0), "", "0 不显示");
  assert.strictEqual(formatProbPct(0.4), "<1", "不足 1% 显示 <1");
  assert.strictEqual(formatProbPct(15.4), "15", "取整");
  assert.strictEqual(formatProbPct(100), "100");

  // T5: 手牌趋势只在「对手回合结束、切回我方」时采样，最多 5 点
  const setOppHand = (n) => {
    for (const [id, e] of [...focusEntities.entries()]) {
      if (e.controller === 2 && e.zone === "HAND") focusEntities.delete(id);
    }
    for (let i = 0; i < n; i++) addFocusEntity("", 2, "HAND");
  };
  const seriesEngine = new TrackerEngine();
  seriesEngine.setInitialDeckFromCode(focusDeckCode, { dbfIdIndex: focusDbfIdx });
  for (let t = 1; t <= 7; t++) {
    focusState.displayTurn = t;
    setOppHand(2 + t);
    focusState.players.get(2).isCurrentPlayer = true;
    focusState.players.get(1).isCurrentPlayer = false;
    seriesEngine.buildSnapshot({ parserState: focusState, cardIdIndex: focusCardIdx });
    focusState.players.get(2).isCurrentPlayer = false;
    focusState.players.get(1).isCurrentPlayer = true;
    seriesEngine.buildSnapshot({ parserState: focusState, cardIdIndex: focusCardIdx });
  }
  const seriesSnap = seriesEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
  });
  assert.deepStrictEqual(
    seriesSnap.opponent.handSeries.map((s) => s.hand),
    [5, 6, 7, 8, 9],
    "7 个回合只留最近 5 点，丢的是最旧的"
  );
  assert.strictEqual(seriesSnap.opponent.handSeries[0].turn, 3);

  // T6: 对手奥秘只计数，不进「已出」也不当匹配证据
  const secretEngine = new TrackerEngine();
  secretEngine.setInitialDeckFromCode(focusDeckCode, { dbfIdIndex: focusDbfIdx });
  setOppHand(0);
  // D20 起：SECRET 区域不再等于「是奥秘」——任务/支线也占这个区域，
  // 只有 tag=SECRET value=1 才是真奥秘。
  addFocusEntity("CS2_032", 2, "SECRET", { isSecret: true });
  const secretSnap = secretEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  assert.strictEqual(secretSnap.opponent.secretCount, 1, "应记录对手奥秘数量");
  assert.strictEqual(secretSnap.opponent.playedCards.length, 0, "奥秘不得进「已出」列表");
  assert.strictEqual(
    secretSnap.opponent.prediction.status,
    "waiting",
    "奥秘不能当匹配证据（否则等于用隐藏身份作弊）"
  );

  // T7: 我方 SECRET（支线任务）不受影响，也不计入对手奥秘
  addFocusEntity("CS2_032", 1, "SECRET");
  const localSecretSnap = secretEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  assert.strictEqual(localSecretSnap.opponent.secretCount, 1, "只数对手的奥秘");
  assert.ok(
    localSecretSnap.player.cards.some((c) => c.cardId === "CS2_032"),
    "我方牌库列表不受 SECRET 区域影响"
  );

  // S1: 真奥秘与任务牌的唯一判别是 tag=SECRET（D20）
  // 夹具里 80=任务牌(END_011, SECRET=0)、90/91=对手真奥秘、92=我方奥秘；
  // 90 在本局触发（SHOW_ENTITY 揭名 + GRAVEYARD），91 一直挂着。
  const secRes = runParserFixture("sample_secret_game.log");
  const secState = secRes.parser.getTrackerInput();
  const secEnt = (id) => secState.entities.get(id);
  assert.strictEqual(secEnt(90).isSecret, true, "tag=SECRET value=1 应标记为奥秘");
  assert.strictEqual(secEnt(80).isSecret, false, "任务牌 tag=SECRET value=0，不得被当成奥秘");
  assert.strictEqual(secEnt(90).lastKnownCost, 3, "应记录 TAG_LAST_KNOWN_COST_IN_HAND");
  assert.strictEqual(secEnt(90).cardId, "CORE_LOOT_101", "触发时 SHOW_ENTITY 应吐出真实 cardId");
  assert.strictEqual(secEnt(90).secretRevealed, true, "触发后应标记已揭示");
  assert.strictEqual(secEnt(91).secretRevealed, false, "没触发的奥秘不得被标记为已揭示");

  // S2: 引擎侧只数真奥秘（任务牌占同一区域但不是奥秘）
  const secEngine = new TrackerEngine();
  const secSnap = secEngine.buildSnapshot({ parserState: secState });
  assert.strictEqual(
    secSnap.opponent.secretCount,
    1,
    "触发后只剩 1 个挂着；任务牌不得被算成奥秘（旧逻辑会数成 3）"
  );
  assert.strictEqual(secSnap.opponent.secrets.active[0].entityId, 91);
  assert.strictEqual(
    secSnap.opponent.secrets.active[0].classZh,
    "猎人",
    "双职业时用实体自己的 CLASS，不是对手主职业"
  );
  assert.strictEqual(secSnap.opponent.secrets.active[0].cost, 2);
  assert.strictEqual(secSnap.opponent.secrets.triggeredCount, 1);
  assert.strictEqual(secSnap.opponent.secrets.triggered[0].cardId, "CORE_LOOT_101");

  // S3: 触发过的奥秘不得混进「已出」——生成型奥秘不在对手构筑里，扣了就是白扣
  assert.strictEqual(
    secSnap.opponent.playedCards.some((c) => c.cardId === "CORE_LOOT_101"),
    false,
    "触发过的奥秘不得进「已出」（本局没有原型匹配，无法判定它属于构筑）"
  );

  console.log("  [PASS] 初始牌库扣减 + 换牌洗回恢复 + 衍生牌洗入 + 对手出牌与手牌回合标记(Math.ceil(turn/2)) + 降级模式 + 关键牌概率 + 手牌趋势 + 奥秘识别(真奥秘/任务牌) + 触发隔离");

};
