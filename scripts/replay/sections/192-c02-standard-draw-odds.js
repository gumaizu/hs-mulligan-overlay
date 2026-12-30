"use strict";

// 192. C02 回归：标准模式抽牌概率、牌库剩余数量、缓存失效与 ID 归一化。
const assert = require("assert");
const { archetypes } = require("../../../src/core/standardDeckArchetypes");
const { dbfIdByCardId } = require("../../../src/core/dbfIdMap");
const { TrackerEngine } = require("../../../src/core/trackerEngine");
const { createMyDeckTracker } = require("../../../src/core/myDeckTracker");
const { buildTurnIntelligence, createTurnIntelligenceCache } = require("../../../src/core/turnIntelligence");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { analyzeDrawOutsAndFatigue } = require("../../../src/core/drawOutsAdvisor");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const { renderCardRows } = require("../../../src/renderer/trackerRows");

const TI = new Map([
  ["BE_009", ["地狱烈焰", 3, "对所有敌人造成3点伤害。"]],
  ["CS2_029", ["火球术", 4, "造成6点伤害。"]],
  ["CS2_182", ["冰风雪人", 4, ""]],
  ["BOMB_001", ["炸弹", 5, "抽到时施放，对你造成5点伤害。"]],
]);

function varint(n) {
  const out = [];
  let v = Math.floor(n);
  do { const b = v & 127; v = Math.floor(v / 128); out.push(b | (v ? 128 : 0)); } while (v);
  return out;
}

function encodeDeck(entries) {
  const ones = entries.filter((e) => e.count === 1), twos = entries.filter((e) => e.count === 2), many = entries.filter((e) => e.count > 2);
  const bytes = [...varint(0), ...varint(1), ...varint(1), ...varint(1), ...varint(dbfIdByCardId("BE_009"))];
  for (const sec of [ones, twos]) { bytes.push(...varint(sec.length)); for (const e of sec) bytes.push(...varint(e.dbf)); }
  bytes.push(...varint(many.length));
  for (const e of many) bytes.push(...varint(e.dbf), ...varint(e.count));
  return Buffer.from(bytes).toString("base64");
}

const FILLERS = (() => {
  const out = [], seen = new Set(["BE_009", "CS2_029"]);
  for (const deck of archetypes) {
    for (const [cardId] of deck.cards) {
      const dbf = dbfIdByCardId(cardId);
      if (dbf && !seen.has(cardId)) { seen.add(cardId); out.push({ cardId, dbf }); }
      if (out.length >= 21) return out;
    }
  }
  return out;
})();

const STD_ENTRIES = [{ dbf: dbfIdByCardId("BE_009"), cardId: "BE_009", count: 2 }, ...FILLERS.map((f) => ({ dbf: f.dbf, cardId: f.cardId, count: 1 }))];
const STD_DECK23 = [{ cardId: "BE_009" }, { cardId: "BE_009" }, ...FILLERS.map((f) => ({ cardId: f.cardId }))];
const findBE = (list) => list.find((c) => c.cardId === "BE_009");

function makeInput(deckList, handList = [], turn = 4, oppDeckCount = 20) {
  const entities = new Map();
  let id = 10;
  const add = (controller, zone, cardId, isCreated = false) => {
    entities.set(id, { id, controller, initialController: controller, zone, cardId: cardId || "", isCreated });
    id++;
  };
  for (const x of deckList) add(1, "DECK", x.cardId, Boolean(x.isCreated));
  for (const x of handList) add(1, "HAND", x.cardId, Boolean(x.isCreated));
  for (let i = 0; i < oppDeckCount; i++) add(2, "DECK", "");
  return { phase: "IN_GAME", friendlyClassZh: "术士", opponentClassZh: "法师", players: new Map(), localPlayerId: 1, entities, turn, displayTurn: turn };
}

const makeBoard = (hand = [], turn = 4, mana = 4) => ({
  active: true, phase: "IN_GAME", turn, displayTurn: turn, isMyTurn: true,
  availableMana: mana, resources: mana, opponentResources: mana, handCount: hand.length,
  friendlyHero: { id: 64, cardId: "HERO_07", health: 30, damage: 0, armor: 0 },
  opponentHero: { id: 66, cardId: "HERO_08", health: 30, damage: 0, armor: 0 },
  friendlyMinions: [], opponentMinions: [],
  friendlyHand: hand.map((c, i) => ({ id: 100 + i, cardId: c.cardId, cost: c.cost ?? 3, name: c.name || c.cardId })),
});

const snapBoard = (deckCount, oppDeckCount) => ({
  active: true, isMyTurn: true, turn: 4, displayTurn: 4, mana: { avail: 4, max: 4, oppMax: 4 },
  me: { hp: 30, armor: 0, ...(deckCount !== undefined ? { deckCount } : {}), hand: [], minions: [] },
  opp: { hp: 30, armor: 0, ...(oppDeckCount !== undefined ? { deckCount: oppDeckCount } : {}), minions: [] },
});

function createHarness({ loadInitialDeck = true, myDeckCode = "AUTO" } = {}) {
  const code = encodeDeck(STD_ENTRIES);
  const dbfIdIndex = new Map(STD_ENTRIES.map((e) => [e.dbf, { cardId: e.cardId }]));
  const cardIdIndex = new Map([["BE_009", { cardId: "BE_009", name: "地狱烈焰", cost: 3 }], ["BOMB_001", { cardId: "BOMB_001", name: "炸弹", cost: 5 }], ...STD_ENTRIES.map((e) => [e.cardId, { cardId: e.cardId, name: e.cardId, cost: 2 }])]);
  const engine = new TrackerEngine();
  if (loadInitialDeck) engine.setInitialDeckFromCode(code, { dbfIdIndex, deckName: "标准测试术" });
  let input = null, board = null;
  const pushed = [];
  const state = {
    gameSeq: 1, isArenaMatch: false, trackerEngine: engine,
    dataClient: { cardIdIndex, dbfIdIndex, decks: [] }, cardTextIndex: TI,
    myDeckCode: myDeckCode === "AUTO" ? code : myDeckCode,
    selectedDeckFull: { 卡组代码: code, 卡组原型: "标准测试术", 职业: "术士" },
    configStore: { getAll: () => ({ showPlayerTracker: true, showOpponentTracker: true }) },
    parser: { getTrackerInput: () => input, getBoardState: () => board },
    coachController: { getState: () => ({ status: "idle" }), onBoardUpdate() {} },
    windowManager: { sendTracker: (ch, p) => { if (ch === "tracker:state") pushed.push(p); }, sendTrackerSide() {} },
  };
  const pusher = createTrackerPush({ state, CLASS_COLORS: {}, buildTacticalState: () => ({ active: true, isMyTurn: true, hasLethal: false }), withPosture: (t) => t });
  return { code, state, run(nextInput, nextBoard) { input = nextInput; board = nextBoard; pusher.flushTrackerPush(); return pushed[pushed.length - 1]; } };
}

function testStandard23AndModes() {
  // 1a. 标准 23/2（Decks.log + myDeckCode）
  const snap = createHarness().run(makeInput(STD_DECK23), makeBoard());
  assert.strictEqual(snap.isArena, false);
  assert.strictEqual(snap.myDeck.sourceMode, "deckcode");
  assert.strictEqual(snap.myDeck.remainingTotal, 23, "标准模式 remainingTotal 应为 23");
  assert.deepStrictEqual([findBE(snap.myDeck.cards).remainCopies, findBE(snap.myDeck.cards).nextDrawPct, findBE(snap.myDeck.cards).draw2Pct], [2, 8.7, 17]);
  const row = findBE(snap.player.cards);
  assert.deepStrictEqual([row.nextDrawPct, row.draw2Pct], [8.7, 17]);
  assert(renderCardRows([row], true).includes(">8.7%</span>"));
  const packed = packEnrichedPromptBlocks(snap.boardSnapshot, null, { turnIntelligence: snap.turnIntelligence, cardTextIndex: TI });
  assert(packed.myDeck.includes("余23张") && packed.myDeck.includes("8.7%"));
  const outs = analyzeDrawOutsAndFatigue(snap.boardSnapshot, { myDeck: snap.myDeck, cardTextIndex: TI });
  assert.deepStrictEqual([outs.deckRemaining, outs.fatigueWarning], [23, ""]);

  // 1b. Decks.log 自动识别（无手动 myDeckCode）
  const autoSnap = createHarness({ loadInitialDeck: true, myDeckCode: "" }).run(makeInput(STD_DECK23), makeBoard());
  assert.deepStrictEqual([autoSnap.myDeck.sourceMode, autoSnap.myDeck.remainingTotal, findBE(autoSnap.myDeck.cards).nextDrawPct, findBE(autoSnap.player.cards).nextDrawPct], ["tracked", 23, 8.7, 8.7]);

  // 1c. 标准 seen 模式（无 Decks.log + 有 myDeckCode）：抽 1 张不误清零
  const seenSnap = createHarness({ loadInitialDeck: false, myDeckCode: "AUTO" }).run(
    makeInput(Array.from({ length: 22 }, () => ({ cardId: "" })), [{ cardId: "BE_009" }]),
    makeBoard([{ cardId: "BE_009", name: "地狱烈焰", cost: 3 }])
  );
  assert.deepStrictEqual([seenSnap.player.mode, seenSnap.myDeck.sourceMode, seenSnap.myDeck.remainingTotal, findBE(seenSnap.myDeck.cards).remainCopies, findBE(seenSnap.myDeck.cards).nextDrawPct], ["seen", "deckcode", 22, 1, 4.5]);

  // 1d. 本地 archetype 优先级保留
  const zooPlayed = archetypes.find((a) => a.id === "std09").cards.slice(0, 4).map(([cardId]) => ({ cardId, count: 2 }));
  const archIntel = buildTurnIntelligence(makeBoard(), {
    trackerSnapshot: { active: true, friendlyClassZh: "术士", player: { mode: "seen", deckCount: 20, cards: [] }, ledger: { deckTotal: 20, myPlayed: zooPlayed } },
    myClass: "术士", cardTextIndex: TI, myDeckTracker: createMyDeckTracker(), cache: createTurnIntelligenceCache(),
  });
  assert.deepStrictEqual([archIntel.myDeck.sourceMode, archIntel.myDeck.archetypeName, archIntel.myDeck.remainingTotal], ["archetype", "动物园术", 20]);
  console.log("  [PASS] C02-1：标准 23/2、Decks.log 自动识别、seen 不误清零、archetype 优先级");
}

function testCoreAndLegacyNormalization() {
  const code = encodeDeck([{ dbf: dbfIdByCardId("CS2_029"), count: 2 }, ...FILLERS.map((f) => ({ dbf: f.dbf, count: 1 }))]);
  const pushCustom = (deckCount, cards) => {
    const pushed = [];
    const frame = {
      active: true, friendlyClassZh: "法师", opponentClassZh: "战士",
      player: { mode: "deck", deckCount, cards },
      opponent: { classZh: "战士", playedCards: [], secrets: { active: [], triggered: [] } },
      ledger: { mode: "deck", deckTotal: deckCount, myPlayed: [] },
      boardSnapshot: snapBoard(deckCount),
    };
    const state = {
      gameSeq: 1, myDeckCode: code, cardTextIndex: TI,
      parser: { getTrackerInput: () => ({ phase: "IN_GAME", friendlyClassZh: "法师" }), getBoardState: () => ({}) },
      trackerEngine: { buildSnapshot: () => frame },
      windowManager: { sendTracker: (ch, p) => { if (ch === "tracker:state") pushed.push(p); }, sendTrackerSide() {} },
    };
    createTrackerPush({ state, CLASS_COLORS: {}, buildTacticalState: () => ({}), withPosture() {} }).flushTrackerPush();
    return pushed[0];
  };

  for (const variant of ["CORE_CS2_029", "LEGACY_CS2_029"]) {
    const res = pushCustom(23, [{ cardId: variant, remaining: 2, isCreated: false }]);
    assert.deepStrictEqual([res.player.cards[0].nextDrawPct, res.player.cards[0].draw2Pct], [8.7, 17]);
  }
  // CORE_ + 普通 + 衍生 + 已耗尽 LEGACY_ 共存：聚合不覆盖、单行不串概率、衍生/0张不写概率
  const mixed = pushCustom(24, [
    { cardId: "CORE_CS2_029", remaining: 1, isCreated: false },
    { cardId: "CS2_029", remaining: 1, isCreated: false },
    { cardId: "CS2_029", remaining: 1, isCreated: true },
    { cardId: "LEGACY_CS2_029", remaining: 0, isCreated: false },
  ]);
  const fireMd = mixed.myDeck.cards.find((c) => c.cardId === "CS2_029");
  assert.deepStrictEqual([fireMd.remainCopies, fireMd.nextDrawPct], [2, 8.3]);
  assert.deepStrictEqual(mixed.player.cards.map((r) => r.nextDrawPct), [4.2, 4.2, undefined, undefined]);
  console.log("  [PASS] C02-2：CORE_/LEGACY_/普通 ID 归一化防覆盖、防重复计数、防衍生污染");
}

function testRealZeroVsUnknownDeckCount() {
  const h = createHarness();
  const zeroSnap = h.run(makeInput([], [], 12), makeBoard([], 12, 10));
  assert.strictEqual(zeroSnap.myDeck.remainingTotal, 0);
  const zeroOuts = analyzeDrawOutsAndFatigue(zeroSnap.boardSnapshot, { myDeck: zeroSnap.myDeck, cardTextIndex: TI });
  assert(zeroOuts.fatigueWarning.includes("我方牌库剩0张进疲劳"));

  const unknownBoard = snapBoard(undefined, 20);
  const unknownIntel = buildTurnIntelligence(unknownBoard, {
    trackerSnapshot: { active: true, player: { mode: "seen", cards: [] }, ledger: { myPlayed: [] } },
    myDeckCode: h.code, cardTextIndex: TI, myDeckTracker: createMyDeckTracker(), cache: createTurnIntelligenceCache(),
  });
  assert.strictEqual(unknownIntel.myDeck.remainingTotal, null);
  assert.strictEqual(analyzeDrawOutsAndFatigue(unknownBoard, { myDeck: unknownIntel.myDeck, cardTextIndex: TI }).fatigueWarning, "");
  console.log("  [PASS] C02-3：真实空库保留疲劳提示 / 未知数量不误报疲劳");
}

function testArena35AndRoundTripSwitch() {
  const arenaDeck35 = [{ cardId: "BE_009" }, { cardId: "BE_009" }, ...Array.from({ length: 33 }, () => ({ cardId: "" }))];
  const arenaBoard = makeBoard([{ cardId: "HAND_ONLY", cost: 2 }], 3, 3);
  const arenaIn = makeInput(arenaDeck35, [{ cardId: "HAND_ONLY" }], 3);
  const h = createHarness();
  assert.strictEqual(h.run(makeInput(STD_DECK23), makeBoard()).myDeck.remainingTotal, 23);

  h.state.gameSeq = 2; h.state.isArenaMatch = true;
  const arenaSnap = h.run(arenaIn, arenaBoard);
  assert.deepStrictEqual([arenaSnap.isArena, arenaSnap.turnIntelligence.oppDeck, arenaSnap.myDeck.sourceMode, arenaSnap.myDeck.deckCode, arenaSnap.myDeck.remainingTotal, arenaSnap.myDeck.unknownRemaining], [true, null, "tracked", "", 35, 33]);
  assert.deepStrictEqual([arenaSnap.myDeck.cards[0].nextDrawPct, arenaSnap.myDeck.cards[0].draw2Pct, findBE(arenaSnap.player.cards).nextDrawPct], [5.7, 11.3, 5.7]);
  assert(!JSON.stringify(arenaSnap.myDeck).includes(h.code));

  for (const seq of [3, 3]) {
    h.state.gameSeq = seq; h.state.isArenaMatch = false;
    const back = h.run(makeInput(STD_DECK23), makeBoard());
    assert.deepStrictEqual([back.myDeck.deckCode, back.myDeck.remainingTotal, findBE(back.myDeck.cards).nextDrawPct], [h.code, 23, 8.7]);
    h.state.isArenaMatch = true;
    const backArena = h.run(arenaIn, arenaBoard);
    assert.deepStrictEqual([backArena.myDeck.remainingTotal, backArena.myDeck.cards[0].nextDrawPct], [35, 5.7]);
  }
  console.log("  [PASS] C02-4：竞技场 35/2 不回归 + 跨局/同局 标准<->竞技场 来回切换与隔离");
}

function testShuffleAndCacheInvalidation() {
  const h = createHarness();
  const baseBoard = makeBoard();
  assert.strictEqual(h.run(makeInput(STD_DECK23), baseBoard).turnIntelligence.meta.cacheHit, false);
  assert.strictEqual(h.run(makeInput(STD_DECK23), baseBoard).turnIntelligence.meta.cacheHit, true);

  // 洗入 1 张衍生炸弹（23 -> 24），盘面其他字段不变 -> 缓存失效
  const sh = h.run(makeInput([...STD_DECK23, { cardId: "BOMB_001", isCreated: true }]), baseBoard);
  assert.deepStrictEqual([sh.turnIntelligence.meta.cacheHit, sh.myDeck.remainingTotal, findBE(sh.myDeck.cards).nextDrawPct, findBE(sh.player.cards).nextDrawPct], [false, 24, 8.3, 8.3]);

  // 总数不变（23）但副本分布变化 -> 缓存失效
  const cache = createTurnIntelligenceCache(), tracker = createMyDeckTracker(), sb = snapBoard(23);
  const distCall = (cards) => buildTurnIntelligence(sb, {
    trackerSnapshot: { active: true, player: { mode: "deck", deckCount: 23, cards }, ledger: { deckTotal: 23, myPlayed: [] } },
    myDeckCode: h.code, cardTextIndex: TI, myDeckTracker: tracker, cache,
  });
  assert.strictEqual(findBE(distCall([{ cardId: "BE_009", remaining: 2, isCreated: false }, { cardId: FILLERS[0].cardId, remaining: 1, isCreated: false }]).myDeck.cards).nextDrawPct, 8.7);
  const d2 = distCall([{ cardId: "BE_009", remaining: 1, isCreated: false }, { cardId: FILLERS[0].cardId, remaining: 1, isCreated: false }, { cardId: "BOMB_001", remaining: 1, isCreated: true }]);
  assert.deepStrictEqual([d2.meta.cacheHit, findBE(d2.myDeck.cards).remainCopies, findBE(d2.myDeck.cards).nextDrawPct], [false, 1, 4.3]);

  // revealed 扣减路径（ledger.myPlayed）与衍生过滤标记变化 -> 缓存失效
  const seenCache = createTurnIntelligenceCache(), seenTracker = createMyDeckTracker();
  const seenCall = (myPlayed) => buildTurnIntelligence(sb, {
    trackerSnapshot: { active: true, player: { mode: "seen", deckCount: 23, cards: [] }, ledger: { deckTotal: 23, myPlayed } },
    myDeckCode: h.code, cardTextIndex: TI, myDeckTracker: seenTracker, cache: seenCache,
  });
  assert.strictEqual(findBE(seenCall([]).myDeck.cards).remainCopies, 2);
  const r2 = seenCall([{ cardId: "BE_009", count: 1 }]);
  assert.deepStrictEqual([r2.meta.cacheHit, findBE(r2.myDeck.cards).remainCopies], [false, 1]);
  const r3 = seenCall([{ cardId: "BE_009", count: 1, created: true }]);
  assert.deepStrictEqual([r3.meta.cacheHit, findBE(r3.myDeck.cards).remainCopies], [false, 2]);
  console.log("  [PASS] C02-5：洗入卡牌 / 总数不变分布变化 / revealed 与衍生标记缓存失效");
}

function testNormalDrawSequence() {
  const h = createHarness();
  const s1 = h.run(makeInput(STD_DECK23), makeBoard());
  assert.deepStrictEqual([s1.myDeck.remainingTotal, findBE(s1.myDeck.cards).nextDrawPct], [23, 8.7]);

  const deck22 = STD_DECK23.slice(1), hand1 = [{ cardId: "BE_009", name: "地狱烈焰", cost: 3 }];
  const s2 = h.run(makeInput(deck22, hand1), makeBoard(hand1));
  assert.deepStrictEqual([s2.myDeck.remainingTotal, findBE(s2.myDeck.cards).remainCopies, findBE(s2.myDeck.cards).nextDrawPct], [22, 1, 4.5]);
  assert(renderCardRows([findBE(s2.player.cards)], true).includes(">4.5%</span>"));

  const deck21 = deck22.slice(0, -1), other = deck22[deck22.length - 1];
  const hand2 = [...hand1, { cardId: other.cardId, name: other.cardId, cost: 2 }];
  const s3 = h.run(makeInput(deck21, hand2, 5), makeBoard(hand2, 5, 5));
  assert.deepStrictEqual([s3.myDeck.remainingTotal, findBE(s3.myDeck.cards).remainCopies, findBE(s3.myDeck.cards).nextDrawPct], [21, 1, 4.8]);
  assert(renderCardRows([findBE(s3.player.cards)], true).includes(">4.8%</span>"));
  console.log("  [PASS] C02-6：正常抽牌序列 23/2(8.7%) -> 22/1(4.5%) -> 21/1(4.8%)");
}

async function testFreePlanFallbackPath() {
  const h = createHarness();
  const hand = [{ cardId: "CS2_182", name: "冰风雪人", cost: 4 }];
  const snap = h.run(makeInput(STD_DECK23, hand, 6), makeBoard(hand, 6, 6));
  const strIndex = new Map([["BE_009", "对所有敌人造成3点伤害。"], ["CS2_182", ""]]);
  let capturedPrompt = "";
  const ctrl = {
    _runToken: 1, _emitState() {},
    gamePlan: { snapshot: () => ({ triggers: ["对手到7费"] }) },
    cloudClient: { async generateFreePlan(p) { capturedPrompt = p; return { status: "cancelled" }; } },
  };
  await maybeRunFreePlan({
    ctrl,
    ctx: { boardSnapshot: snap.boardSnapshot, trackerSnapshot: snap, tactical: { hasLethal: false }, cardTextIndex: strIndex, turnIntelligence: null },
    cfg: { model: "test", provider: { provider: "gemini", configured: true } },
    plan: { mode: "full" }, runToken: 1, silent: true,
  });
  assert(capturedPrompt.includes("【我方牌库】余23张") && capturedPrompt.includes("8.7%"), `兜底 Prompt 异常: ${capturedPrompt.slice(0, 200)}`);
  console.log("  [PASS] C02-7：freePlanCoach 兜底路径直接消费 trackerSnapshot 输出正确概率");
}

module.exports = async function section192() {
  console.log("\n=== 192. C02 标准模式抽牌概率与牌库剩余数量回归 ===");
  testStandard23AndModes();
  testCoreAndLegacyNormalization();
  testRealZeroVsUnknownDeckCount();
  testArena35AndRoundTripSwitch();
  testShuffleAndCacheInvalidation();
  testNormalDrawSequence();
  await testFreePlanFallbackPath();
  console.log("  [PASS] 第 192 节全部通过");
};
