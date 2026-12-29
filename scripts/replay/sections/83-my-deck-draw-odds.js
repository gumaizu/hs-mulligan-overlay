"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { archetypes } = require("../../../src/core/standardDeckArchetypes");
const { decodeDeckstring } = require("../../../src/core/deckstringDecoder");
const { dbfIdByCardId } = require("../../../src/core/dbfIdMap");
const { computeDrawOdds, createMyDeckTracker } = require("../../../src/core/myDeckTracker");
const { buildTurnIntelligence, createTurnIntelligenceCache } = require("../../../src/core/turnIntelligence");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { TrackerEngine } = require("../../../src/core/trackerEngine");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const runner = require("../index");

// 83. 我方牌库剩余抽牌概率：卡组代码 / 超几何 / 动态扣减 / 自动构筑 / Prompt。
const ROOT = path.join(__dirname, "../../..");
const textIndex = new Map([
  ["BE_009", ["地狱烈焰", 3, "对所有敌人造成3点伤害。"]],
  ["CS2_182", ["冰风雪人", 4, ""]],
]);

function varint(n) {
  const out = [];
  let v = Math.floor(n);
  do {
    let b = v & 127;
    v = Math.floor(v / 128);
    out.push(b | (v ? 128 : 0));
  } while (v);
  return out;
}

/** 测试内构造合法 AAEBA... 卡组代码，不依赖外部夹具。 */
function encodeDeck(entries) {
  const ones = entries.filter((e) => e.count === 1);
  const twos = entries.filter((e) => e.count === 2);
  const many = entries.filter((e) => e.count > 2);
  const bytes = [...varint(0), ...varint(1), ...varint(1), ...varint(1), ...varint(dbfIdByCardId("BE_009"))];
  for (const section of [ones, twos]) {
    bytes.push(...varint(section.length));
    for (const e of section) bytes.push(...varint(e.dbf));
  }
  bytes.push(...varint(many.length));
  for (const e of many) bytes.push(...varint(e.dbf), ...varint(e.count));
  return Buffer.from(bytes).toString("base64");
}

function snapshot(deckCount, hand = [], played = []) {
  return {
    active: true,
    friendlyClassZh: "术士",
    player: { mode: "deck", deckCount, cards: [] },
    boardSnapshot: { me: { hand, minions: [] } },
    ledger: { myPlayed: played },
  };
}

const context = (extra = {}) => ({
  myClass: "术士",
  cardTextIndex: textIndex,
  ...extra,
});

function findCard(result, cardId) {
  return result.cards.find((c) => c.cardId === cardId) || null;
}

function testSizesAndDiscovery() {
  const budget = [
    ["src/core/dbfIdMap.js", 14500],
    ["src/core/deckstringDecoder.js", 4500],
    ["src/core/myDeckTracker.js", 9500],
    ["src/core/turnIntelligence.js", 7800],
    ["src/core/promptContextPacker.js", 13600],
    ["src/renderer/myDeckOddsView.js", 15500],
    ["src/renderer/tracker.html", 15500],
    ["src/renderer/tracker-panels.css", 15500],
    ["src/renderer/trackerRows.js", 15500],
  ];
  for (const [rel, max] of budget) {
    const bytes = fs.statSync(path.join(ROOT, rel)).size;
    assert(bytes <= max, `${rel} 应 <= ${max} B，实际 ${bytes}`);
    if (rel.endsWith(".js")) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${rel} 不应依赖 electron`);
    }
  }
  assert(runner.listSections().some((f) => f.startsWith("83-")), "第 83 节未被自动发现");
  console.log("  [PASS] 新模块体积 / 零 Electron / 自动发现");
}

function testDeckstringDecode() {
  const code = encodeDeck([
    { dbf: dbfIdByCardId("BE_009"), count: 2 },
    { dbf: dbfIdByCardId("CS2_182"), count: 1 },
  ]);
  assert(/^AAEBA/.test(code), `卡组代码前缀异常：${code}`);
  const decoded = decodeDeckstring(code);
  assert(decoded, "合法卡组代码应解码成功");
  assert.strictEqual(decoded.format, 1);
  assert(decoded.heroDbfIds.includes(dbfIdByCardId("BE_009")));
  assert.deepStrictEqual(decoded.cards, [["CS2_182", 1], ["BE_009", 2]]);
  for (const bad of ["", "AAEBA!!!", "not-a-deckstring", "AAEBAQ==", null, undefined]) {
    assert.strictEqual(decodeDeckstring(bad), null, `非法代码应返回 null：${bad}`);
  }
  console.log("  [PASS] 卡组代码解码 / 张数还原 / 非法输入安全降级");
}

function testOddsAndDeduction() {
  assert.strictEqual(computeDrawOdds(23, 2).nextDrawPct, 8.7);
  assert.strictEqual(computeDrawOdds(23, 1).nextDrawPct, 4.3);
  assert.strictEqual(computeDrawOdds(22, 1).nextDrawPct, 4.5);
  assert.strictEqual(computeDrawOdds(23, 2).draw2Pct, 17);
  assert.deepStrictEqual(computeDrawOdds(1, 1), { nextDrawPct: 100, draw2Pct: 100 });
  assert.deepStrictEqual(computeDrawOdds(0, 2), { nextDrawPct: 0, draw2Pct: 0 });

  const fillers = [];
  const seen = new Set();
  for (const deck of archetypes) {
    for (const [cardId] of deck.cards) {
      const dbf = dbfIdByCardId(cardId);
      if (dbf && cardId !== "BE_009" && !seen.has(cardId)) {
        seen.add(cardId);
        fillers.push({ cardId, dbf });
      }
      if (fillers.length >= 21) break;
    }
    if (fillers.length >= 21) break;
  }
  assert.strictEqual(fillers.length, 21, "夹具需要 21 张单卡凑满 23 张");
  const tracker = createMyDeckTracker();
  const code = encodeDeck([
    { dbf: dbfIdByCardId("BE_009"), count: 2 },
    ...fillers.map((f) => ({ dbf: f.dbf, count: 1 })),
  ]);
  assert(tracker.setDeckCode(code), "导入合法代码应成功");
  assert.strictEqual(tracker.getDeckCode(), code);

  const full = tracker.sync(snapshot(23), context());
  assert.strictEqual(full.sourceMode, "deckcode");
  assert.strictEqual(full.remainingTotal, 23);
  assert.strictEqual(findCard(full, "BE_009").remainCopies, 2);
  assert.strictEqual(findCard(full, "BE_009").nextDrawPct, 8.7);
  assert(full.keyOuts.length > 0 && full.keyOuts.length <= 3);

  // 抽走 1 张：牌库总数未变，目标牌剩 1 张。
  const drawn = tracker.sync(snapshot(23, [{ cardId: "BE_009" }]), context());
  assert.strictEqual(findCard(drawn, "BE_009").remainCopies, 1);
  assert.strictEqual(findCard(drawn, "BE_009").nextDrawPct, 4.3);

  // 再抽 1 张非目标牌 + 一张衍生牌：衍生不进构筑、不误扣。
  const later = tracker.sync(
    snapshot(22, [
      { cardId: "BE_009" },
      { cardId: fillers[0].cardId },
      { cardId: "FAKE_CREATED", name: "衍生牌", created: true },
      { cardId: "GAME_005", name: "幸运币", isCoin: true },
    ]),
    context()
  );
  assert.strictEqual(later.remainingTotal, 22);
  assert.strictEqual(findCard(later, "BE_009").remainCopies, 1);
  assert.strictEqual(findCard(later, "BE_009").nextDrawPct, 4.5);
  assert(!findCard(later, "FAKE_CREATED"), "衍生牌不得进入牌库表");
  assert(!findCard(later, "GAME_005"), "幸运币不得进入牌库表");

  tracker.reset();
  assert.strictEqual(tracker.getDeckCode(), code, "换局应保留手动粘贴的卡组代码");
  tracker.clearDeckCode();
  assert.strictEqual(tracker.getDeckCode(), "");
  console.log("  [PASS] 超几何概率 / 动态扣减 / 衍生牌不误扣 / 换局保留代码");
}

function testAutoArchetypeAndPrompt() {
  const played = archetypes.find((a) => a.id === "std09").cards.slice(0, 4).map(([cardId]) => ({ cardId, count: 2 }));
  const tracker = createMyDeckTracker();
  const board = {
    active: true, turn: 4, displayTurn: 4,
    mana: { avail: 4, max: 4, oppMax: 4 },
    me: { hp: 30, armor: 0, rem: 0, hand: [], minions: [] },
    opp: { classZh: "术士", hp: 30, armor: 0, minions: [], secretCount: 0, secretHints: [] },
  };
  const intel = buildTurnIntelligence(board, context({
    myDeckTracker: tracker,
    myPlayed: played,
    oppPlayed: played,
    cache: createTurnIntelligenceCache(),
  }));
  assert(intel.myDeck, "总线应输出 myDeck");
  assert.strictEqual(intel.myDeck.sourceMode, "archetype");
  assert.strictEqual(intel.myDeck.archetypeName, "动物园术");
  assert(intel.myDeck.cards.length > 0);
  assert(intel.myDeck.keyOuts.length > 0 && intel.myDeck.keyOuts.length <= 3);

  const packed = packEnrichedPromptBlocks(board, null, context({ turnIntelligence: intel }));
  assert(packed.text.includes("【我方牌库】"), "Prompt 应注入我方牌库行");
  assert(/余\d+张｜关键抽牌/.test(packed.text), "Prompt 应含剩余张数与关键抽牌");
  assert(packed.text.includes("%"), "Prompt 应含抽牌百分比");
  assert.strictEqual(packed.myDeck, packed.lines.find((l) => l.includes("【我方牌库】")));

  const emptyTracker = createMyDeckTracker();
  const emptyIntel = buildTurnIntelligence(board, context({ myDeckTracker: emptyTracker, cache: createTurnIntelligenceCache() }));
  assert.strictEqual(emptyIntel.myDeck.sourceMode, "revealed");
  const emptyPrompt = packEnrichedPromptBlocks(board, null, context({ turnIntelligence: emptyIntel }));
  assert(!emptyPrompt.text.includes("【我方牌库】"), "无有效卡表时整行省略");
  console.log("  [PASS] 自动构筑匹配 / 总线同帧输出 / Prompt 注入与省略");
}

function testArenaOdds() {
  const tracker = createMyDeckTracker();
  const played = archetypes.find((a) => a.id === "std09").cards.slice(0, 4)
    .map(([cardId]) => ({ cardId, count: 2 }));
  const frame = snapshot(35, [{ cardId: "CS2_182" }], played);
  frame.player.mode = "seen";
  frame.player.cards = [{ cardId: "CS2_182", remaining: 1, inDeckCount: 0 }];
  const arena = context({ isArena: true, myPlayed: played });
  const unknown = tracker.sync(frame, arena);
  assert.strictEqual(unknown.sourceMode, "unknown");
  assert.strictEqual(unknown.unknownRemaining, 35);
  assert.deepStrictEqual(unknown.cards, []);
  assert.deepStrictEqual(unknown.keyOuts, []);
  assert.strictEqual(tracker.sync(snapshot(20), context()).sourceMode, "revealed", "竞技场不能锁定标准原型");
  frame.player.cards.push({ cardId: "BE_009", inDeckCount: 35 });
  const full = tracker.sync(frame, arena);
  assert.strictEqual(full.remainingTotal, 35);
  assert.strictEqual(full.cards[0].remainCopies, 35);
  assert.strictEqual(full.keyOuts[0].nextDrawPct, 100);
  assert.strictEqual(full.unknownRemaining, 0);
  frame.player.deckCount = 0;
  assert.deepStrictEqual(tracker.sync(frame, arena).keyOuts, []);
  const code = encodeDeck([{ dbf: dbfIdByCardId("CS2_182"), count: 2 }]);
  assert(tracker.setDeckCode(code));
  const hidden = tracker.sync(snapshot(35), context({ isArena: true, myDeckCode: "" }));
  assert(!hidden.deckCode && !hidden.deckCodeValid && !hidden.cards.length);
  assert.strictEqual(tracker.sync(snapshot(30), context()).deckCode, code);
}

function testArenaPush() {
  const engine = new TrackerEngine();
  const dbf = dbfIdByCardId("CS2_182");
  const code = encodeDeck([{ dbf, count: 2 }]);
  assert(engine.setInitialDeckFromCode(code, {
    dbfIdIndex: new Map([[dbf, { cardId: "CS2_182" }]]), deckName: "标准旧牌表",
  }));
  const entities = new Map();
  for (let id = 1; id <= 36; id++) {
    entities.set(id, { id, controller: 1, initialController: 1, zone: id <= 35 ? "DECK" : "HAND",
      cardId: id <= 2 ? "BE_009" : id === 36 ? "HAND_ONLY" : "" });
  }
  const input = { phase: "IN_GAME", players: new Map(), localPlayerId: 1, entities, displayTurn: 3 };
  const updates = [];
  const state = {
    gameSeq: 1, trackerEngine: engine, cardTextIndex: textIndex, myDeckCode: code,
    deckProfile: { speed: "fast" }, selectedDeckFull: { 卡组原型: "标准旧牌表" },
    reviewHistory: { list: () => [{ id: "std" }, { id: "a", mode: "arena" }] },
    parser: { getTrackerInput: () => input, getBoardState: () => ({ active: true, turn: 3 }) },
    coachController: { getState: () => ({}), onBoardUpdate: (u) => updates.push(u) },
  };
  const push = createTrackerPush({ state, withPosture() {}, buildTacticalState: () => ({}) });
  push.flushTrackerPush();
  state.isArenaMatch = true;
  push.flushTrackerPush();
  state.isArenaMatch = false;
  push.flushTrackerPush();
  assert.strictEqual(updates.length, 3);
  const [before, arena, after] = updates;
  for (const u of [before, after]) {
    assert.strictEqual(u.trackerSnapshot.player.deckName, "标准旧牌表");
    assert.strictEqual(u.trackerSnapshot.player.mode, "deck");
    assert.strictEqual(u.turnIntelligence.myDeck.deckCode, code);
    assert.strictEqual(u.deckProfile, state.deckProfile);
    assert.strictEqual(u.reviewEntries.length, 2);
  }
  const { player, ledger, myDeck } = arena.trackerSnapshot;
  assert(arena.isArena && arena.deckProfile === null && arena.oppDeckInference === null);
  assert.deepStrictEqual(arena.reviewEntries, [{ id: "a", mode: "arena" }]);
  assert(!JSON.stringify(arena).includes(code));
  assert.strictEqual(player.deckName, "地下竞技场");
  assert(player.mode === "seen" && ledger.mode === "seen");
  assert(!player.cards.some((r) => r.cardId === "CS2_182") && !ledger.lines.text.includes("CS2_182"));
  assert.strictEqual(myDeck.sourceMode, "tracked");
  assert.strictEqual(myDeck.remainingTotal, 35);
  assert.strictEqual(myDeck.unknownRemaining, 33);
  assert.deepStrictEqual(myDeck.keyOuts.map((r) => r.cardId), ["BE_009"]);
  assert.strictEqual(myDeck.cards[0].nextDrawPct, 5.7);
  assert.strictEqual(myDeck.cards[0].draw2Pct, 11.3);
  assert.strictEqual(player.cards.find((r) => r.cardId === "BE_009").nextDrawPct, 5.7);
  assert.strictEqual(arena.turnIntelligence.oppDeck, null);
  assert.strictEqual(arena.turnIntelligence.myDeck, myDeck);
  console.log("  [PASS] 标准→竞技场→标准：35 张实体、未知牌、教练上下文隔离");
}

async function testSection83(ctx) {
  console.log("\n=== 83. 我方牌库剩余抽牌概率断言 ===");
  testSizesAndDiscovery();
  testDeckstringDecode();
  testOddsAndDeduction();
  testAutoArchetypeAndPrompt();
  testArenaOdds();
  testArenaPush();
  console.log("  [PASS] 第 83 节全部通过");
}

module.exports = testSection83;
