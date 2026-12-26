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

  console.log("[test-memory-bridge] PASS: 7/7 assertions passed.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
