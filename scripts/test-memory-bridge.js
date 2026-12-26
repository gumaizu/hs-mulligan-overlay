"use strict";

const assert = require("assert");
const fs = require("fs");
const {
  DEFAULT_READER_EXE,
  heroCardIdToClass,
  probeMemory,
  readArenaMemory,
} = require("../src/main/hsMemoryBridge");
const { buildArenaDraftStripByIds } = require("../src/core/arenaDraftAdvisor");
const { toggleArenaDraftScan } = require("../src/main/arenaDraftOcr");

(async () => {
  // 1. 已编译的 64 位只读小助手存在且可执行探针
  assert.ok(fs.existsSync(DEFAULT_READER_EXE), "hs-mem-reader.exe should be compiled");
  const liveProbe = await probeMemory();
  assert.strictEqual(typeof liveProbe.ok, "boolean", "live probe must return JSON with boolean ok");

  // 2. 英雄前缀转职业
  assert.strictEqual(heroCardIdToClass("HERO_02"), "SHAMAN");
  assert.strictEqual(heroCardIdToClass("HERO_06a"), "DRUID");
  assert.strictEqual(heroCardIdToClass(""), null);

  // 3. readArenaMemory 解析与异常降级
  const memOk = await readArenaMemory({
    runner: async () => ({
      ok: true,
      heroCardId: "HERO_06",
      choices: ["WW_826", "TIME_890", "VAC_324"],
      deckCardIds: ["WW_819"],
    }),
  });
  assert.strictEqual(memOk.ok, true);
  assert.strictEqual(memOk.heroClass, "DRUID");
  assert.deepStrictEqual(memOk.choices, ["WW_826", "TIME_890", "VAC_324"]);
  const memFail = await readArenaMemory({ runner: async () => ({ ok: false, reason: "hs_not_running" }) });
  assert.strictEqual(memFail.ok, false);

  // 4. buildArenaDraftStripByIds 精确 ID 零 OCR 生成贴条（含配合加分）
  const idStrip = buildArenaDraftStripByIds(["WW_826", "TIME_890", "VAC_324"], {
    heroClass: "DRUID",
    draftedCardIds: ["WW_819"],
  });
  assert.strictEqual(idStrip.source, "memory");
  assert.strictEqual(idStrip.matchedCount, 3);
  assert.ok(idStrip.slots[0].synergyBonus > 0, "WW_826 should get synergy bonus with WW_819");

  // 5. toggleArenaDraftScan 内存优先（3选1直读，不调用 OCR）
  let ocrCalled = 0;
  const st1 = {};
  const r1 = await toggleArenaDraftScan({
    state: st1,
    syncSlotStrip: () => {},
    autoRefresh: false,
    runOcr: async () => {
      ocrCalled += 1;
      return ["", "", ""];
    },
    readMemory: async () => memOk,
  });
  assert.strictEqual(ocrCalled, 0, "OCR must be skipped when memory succeeds");
  assert.strictEqual(r1.kind, "arenaDraft");
  assert.strictEqual(r1.matchedCount, 3);

  // 6. toggleArenaDraftScan 内存满套牌直读 -> 直接出 5 张删牌推荐（零滚动、零 OCR）
  const fullDeck = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? "VAC_324" : "END_028")).concat([
    "WW_044",
    "WW_819",
    "WW_826",
    "TIME_890",
    "VAC_324",
  ]);
  const st2 = {};
  const r2 = await toggleArenaDraftScan({
    state: st2,
    syncSlotStrip: () => {},
    autoRefresh: false,
    runOcr: async () => {
      ocrCalled += 1;
      return ["", "", ""];
    },
    readMemory: async () => ({
      ok: true,
      source: "memory",
      heroClass: "SHAMAN",
      choices: [],
      deckCardIds: fullDeck,
    }),
  });
  assert.strictEqual(ocrCalled, 0, "OCR must be skipped on memory full-deck cut");
  assert.strictEqual(r2.kind, "arenaCut");
  assert.strictEqual(r2.source, "memory");
  assert.strictEqual(r2.totalCards, 35);
  assert.strictEqual(r2.cuts.length, 5);

  // 7. 内存不可用时无缝降级回 OCR
  const st3 = {};
  const r3 = await toggleArenaDraftScan({
    state: st3,
    syncSlotStrip: () => {},
    autoRefresh: false,
    runOcr: async () => {
      ocrCalled += 1;
      return ["列车机务工", "统一着装", "力敌万世"];
    },
    readMemory: async () => ({ ok: false, reason: "hs_not_running" }),
  });
  assert.strictEqual(ocrCalled, 1, "OCR fallback must run when memory is unavailable");
  assert.strictEqual(r3.matchedCount, 3);

  // 8. Phase 2：readConstructedMemory 解析选中卡组（含侧板/奇利亚斯模块）与对局玩家
  const { readConstructedMemory, readCollectionMemory } = require("../src/main/hsMemoryBridge");
  const { matchDeckByCardIds } = require("../src/core/deckDetector");
  const { createDeckSelection } = require("../src/main/deckSelection");
  const { recommendMetaDecksByCollection } = require("../src/core/collectionDeckRecommender");

  const conRes = await readConstructedMemory({
    runner: async () => ({
      ok: true,
      selectedDeckId: 42,
      selectedDeck: {
        id: 42,
        name: "星灵法",
        heroCardId: "HERO_08",
        cardIds: ["CARD_A", "CARD_A", "CARD_B"],
        sideboardCardIds: ["ETC_1", "ETC_2", "ETC_3"],
      },
      decks: [],
      players: ["Alice#1234", "Bob#5678"],
    }),
  });
  assert.strictEqual(conRes.ok, true);
  assert.strictEqual(conRes.selectedDeck.heroClass, "MAGE");
  assert.deepStrictEqual(conRes.selectedDeck.sideboardCardIds, ["ETC_1", "ETC_2", "ETC_3"]);
  assert.deepStrictEqual(conRes.players, ["Alice#1234", "Bob#5678"]);

  // 9. Phase 2：matchDeckByCardIds + applyMemoryDeckMatch 内存直读匹配天梯卡组并尊重手动覆盖
  // 构造一条最小合法 deckstring（格式=2, 1英雄 dbf=637, 2张 dbf=101, 1张 dbf=102）
  const sampleCode = "AAEBAf0EAgJlZgAA"; // synthetic or real deck tested via stubbed getCardMeta
  const mockDeck = { "卡组代码": "AAECAf0EAA==", "卡组原型": "测试法", "职业": "法师", "总场次": 500, "胜率(%)": 56.2 };
  const fakeCards = { CARD_101: { dbfId: 101 }, CARD_102: { dbfId: 102 } };
  // Use a real valid deckstring from openCardDb / deckstringDecoder
  const realCode = "AAECAf0EAQAA"; // 0 cards -> verify graceful null
  assert.strictEqual(matchDeckByCardIds(["CARD_101"], [mockDeck], { getCardMeta: (id) => fakeCards[id] }), null);

  // Build valid deckstring bytes: [0, 1, 2(std), 1(hero), 7(dbf), 1(1-copy), 101, 1(2-copy), 102, 0(n-copy)]
  const validCode = Buffer.from([0, 1, 2, 1, 7, 1, 101, 1, 102, 0]).toString("base64");
  const deckA = { "卡组代码": validCode, "卡组原型": "元素法", "职业": "法师", "总场次": 1200, "胜率(%)": 58.4 };
  const matched = matchDeckByCardIds(["CARD_101", "CARD_102", "CARD_102"], [deckA], {
    getCardMeta: (id) => fakeCards[id],
    minOverlap: 2,
  });
  assert.ok(matched && matched.deck === deckA && matched.overlap === 3 && matched.source === "memory");

  let selectedCode = "";
  const selState = {
    dataClient: { decks: [deckA], getDeckFull: async () => deckA, decksByCode: new Map([[validCode, deckA]]) },
    parser: { getState: () => ({ phase: "IDLE" }) },
    configStore: { set: (o) => { selectedCode = o.selectedDeckCode || ""; } },
    manualDeckOverrideInGame: false,
  };
  const sel = createDeckSelection({
    state: selState,
    matchDeckByCode: () => null,
    matchDeckByCardIds: (ids, decks) => matchDeckByCardIds(ids, decks, { getCardMeta: (id) => fakeCards[id], minOverlap: 2 }),
    matchDeckByClassAndHand: () => null,
    recomputeMulliganAdvice: () => {},
    pushPanelState: () => {},
  });
  const applied = await sel.applyMemoryDeckMatch({ name: "自用元素法", cardIds: ["CARD_101", "CARD_102", "CARD_102"], sideboardCardIds: ["ETC_1"] });
  assert.strictEqual(applied, true);
  assert.strictEqual(selectedCode, validCode);
  assert.strictEqual(selState.autoMatch.source, "memory");

  // 手动覆盖后自动匹配必须让路
  selState.manualDeckOverrideInGame = true;
  const blocked = await sel.applyMemoryDeckMatch({ name: "自用元素法", cardIds: ["CARD_101", "CARD_102", "CARD_102"] });
  assert.strictEqual(blocked, false);

  // 10. Phase 3：readCollectionMemory 解析账号收藏与奥术之尘
  const collRes = await readCollectionMemory({
    runner: async () => ({ ok: true, dust: 2400, totalOwned: 3, cards: { CARD_101: 1, CARD_102: 2 } }),
  });
  assert.strictEqual(collRes.ok, true);
  assert.strictEqual(collRes.dust, 2400);
  assert.strictEqual(collRes.uniqueCards, 2);

  // 11. Phase 3：recommendMetaDecksByCollection 零尘可组 / 现有尘可合 / 核心卡免尘
  const metaByDbf = {
    101: { id: "CARD_101", nameZh: "传说卡", rarity: "LEGENDARY", set: "WHIZBANGS_WORKSHOP" },
    102: { id: "CARD_102", nameZh: "蓝卡", rarity: "RARE", set: "WHIZBANGS_WORKSHOP" },
    103: { id: "CARD_103", nameZh: "核心卡", rarity: "LEGENDARY", set: "CORE" },
  };
  const codeZero = Buffer.from([0, 1, 2, 1, 7, 2, 101, 103, 1, 102, 0]).toString("base64"); // 101(1)+103(1 core)+102(2)
  const codeNeed = Buffer.from([0, 1, 2, 1, 7, 1, 101, 1, 102, 0]).toString("base64");
  const rec = recommendMetaDecksByCollection({
    ownedCards: { CARD_102: 1 }, // 缺 1张传说(1600) + 1张蓝卡(100) = 1700 尘；核心卡 103 免尘
    arcaneDust: 2000,
    decks: [
      { "卡组代码": codeZero, "卡组原型": "零核心尘法", "职业": "法师", "胜率(%)": 55.0, "总场次": 800 },
      { "卡组代码": codeNeed, "卡组原型": "测试法", "职业": "法师", "胜率(%)": 59.0, "总场次": 900 },
    ],
    resolveByDbf: (dbf) => metaByDbf[dbf] || null,
  });
  assert.strictEqual(rec.totalDecksEvaluated, 2);
  assert.strictEqual(rec.zeroDustDecks.length, 0);
  assert.strictEqual(rec.craftableDecks.length, 2);
  assert.strictEqual(rec.craftableDecks[0].dustNeeded, 1700);
  assert.strictEqual(rec.craftableDecks[0].archetype, "测试法");

  // 12. 全部拥有时进入 zeroDustDecks
  const recZero = recommendMetaDecksByCollection({
    ownedCards: { CARD_101: 1, CARD_102: 2 },
    arcaneDust: 0,
    decks: [{ "卡组代码": codeZero, "卡组原型": "零尘法", "职业": "法师", "胜率(%)": 55.0, "总场次": 800 }],
    resolveByDbf: (dbf) => metaByDbf[dbf] || null,
  });
  assert.strictEqual(recZero.zeroDustDecks.length, 1);
  assert.strictEqual(recZero.zeroDustDecks[0].dustNeeded, 0);

  // 13. 已完成弃牌的 30 张待开局界面手动按 F8 不得弹出弃牌条，也不得回退 OCR
  const readyDeck = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? "VAC_324" : "END_028"));
  let readyOcrCalled = 0;
  const stReady = {};
  const rReady = await toggleArenaDraftScan({
    state: stReady,
    syncSlotStrip: () => {},
    autoRefresh: false,
    runOcr: async () => {
      readyOcrCalled += 1;
      return ["", "", ""];
    },
    readMemory: async () => ({
      ok: true,
      source: "memory",
      heroClass: "SHAMAN",
      choices: [],
      redraftCardIds: [],
      deckCardIds: readyDeck,
    }),
  });
  assert.strictEqual(rReady, null, "F8 on finished 30-card ready screen must not show arenaCut");
  assert.strictEqual(stReady.arenaDraftStrip, undefined, "arenaDraftStrip must remain empty");
  assert.strictEqual(readyOcrCalled, 0, "OCR must not run when memory confirms ready screen");

  // 14. 竞技场对局中，禁止触发任何标准卡组自动匹配（内存 / Decks.log / 起手兜底）
  let arenaMatched = false;
  const arenaState = {
    isArenaMatch: true,
    dataClient: { decks: [deckA], getDeckFull: async () => deckA, decksByCode: new Map([[validCode, deckA]]) },
    parser: { getState: () => ({ phase: "MULLIGAN", friendlyClassZh: "法师", mulliganCards: [{ cardId: "CARD_101" }] }) },
    configStore: { set: () => { arenaMatched = true; } },
    manualDeckOverrideInGame: false,
  };
  const arenaSel = createDeckSelection({
    state: arenaState,
    matchDeckByCode: () => ({ deck: deckA, overlap: 3, total: 3 }),
    matchDeckByCardIds: () => ({ deck: deckA, overlap: 3, total: 3 }),
    matchDeckByClassAndHand: () => ({ deck: deckA, handHits: 1, handTotal: 1 }),
    recomputeMulliganAdvice: () => {},
    pushPanelState: () => {},
  });
  assert.strictEqual(await arenaSel.applyMemoryDeckMatch({ name: "元素法", cardIds: ["CARD_101"] }), false);
  assert.strictEqual(await arenaSel.applyDecksLogMatch({ code: validCode, name: "元素法" }), false);
  assert.strictEqual(await arenaSel.maybeApplyPowerFallback(0), false);
  assert.strictEqual(arenaMatched, false, "Arena match must never select a Standard deck");

  console.log("[test-memory-bridge] PASS: 14/14 assertions passed.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
