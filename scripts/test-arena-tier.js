"use strict";

const assert = require("assert");
const {
  getArenaTier,
  getArenaTierByName,
  getArenaTierMeta,
  formatArenaHint,
  setArenaTierFile,
} = require("../src/core/arenaTierDb");
const { createSceneSync } = require("../src/main/logSyncGate");
const { buildMulliganPrompt } = require("../src/core/planCoach");
const { buildDiscoverPrompt } = require("../src/core/discoverCoach");
const { renderCardRows } = require("../src/renderer/trackerRows");

// 1. 真实数据加载与按 ID / 中文名查询
const meta = getArenaTierMeta();
assert.ok(meta.counts && meta.counts.scored > 1000, "real arena-tier-scores.json should load >1000 cards");
const medivh = getArenaTier("TIME_890");
assert.strictEqual(medivh && medivh.tier, "S");
assert.strictEqual(medivh && medivh.score, 100);
assert.strictEqual(getArenaTierByName("圣者麦迪文").id, "TIME_890");
const yogg = getArenaTierByName("尤格-萨隆的监狱");
assert.ok(yogg && yogg.tier === "S" && yogg.score >= 82, "Yogg prison should stay S-tier");
const hint = formatArenaHint("TIME_890");
assert.ok(hint.includes("竞技场S 100分") && hint.includes("6胜选"), `unexpected hint: ${hint}`);

// 2. LoadingScreen.log 竞技场对局识别
const sync = createSceneSync();
sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=HUB currMode=DRAFT");
assert.strictEqual(sync.isArenaMatch(), false);
sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=DRAFT currMode=GAMEPLAY");
assert.strictEqual(sync.isArenaMatch(), true);
sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=GAMEPLAY currMode=DRAFT");
assert.strictEqual(sync.isArenaMatch(), false);
sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=TOURNAMENT currMode=GAMEPLAY");
assert.strictEqual(sync.isArenaMatch(), false);

// 3. 起手留牌 Prompt：仅 isArena=true 注入竞技场标签，标准模式零变化
const mStd = buildMulliganPrompt({ cards: [{ cardId: "TIME_890", entityName: "圣者麦迪文" }], isArena: false });
const mArena = buildMulliganPrompt({ cards: [{ cardId: "TIME_890", entityName: "圣者麦迪文" }], isArena: true });
assert.ok(!mStd.includes("竞技场S"), "standard mulligan prompt must not contain arena tag");
assert.ok(mArena.includes("地下竞技场") && mArena.includes("竞技场S 100分"), "arena mulligan prompt must include tier");

// 4. 发现三选一 Prompt：仅 isArena=true 注入竞技场评分
const sampleCands = [
  { cardId: "TIME_890", name: "圣者麦迪文", cost: 10, costLabel: "10费", typeLabel: "随从", effect: "战吼" },
  { cardId: yogg.id, name: yogg.name, cost: 7, costLabel: "7费", typeLabel: "地标", effect: "施放法术" },
];
const dStd = buildDiscoverPrompt({ candidates: sampleCands, isArena: false });
const dArena = buildDiscoverPrompt({ candidates: sampleCands, isArena: true });
assert.ok(!dStd.includes("竞技场S"), "standard discover prompt must not contain arena tag");
assert.ok(dArena.includes("[竞技场S 100分"), "arena discover prompt must include tier");

// 5. 记牌器行渲染：有 arenaTier 才吐徽标
const htmlStd = renderCardRows([{ cardId: "TIME_890", name: "圣者麦迪文", cost: 10, remaining: 1, artUrl: "" }], true);
const htmlArena = renderCardRows(
  [{ cardId: "TIME_890", name: "圣者麦迪文", cost: 10, remaining: 1, artUrl: "", arenaTier: "S", arenaScore: 100 }],
  true
);
assert.ok(!htmlStd.includes("row-arena-tier"), "standard row must not render arena badge");
assert.ok(htmlArena.includes("row-arena-tier tier-S") && htmlArena.includes("S 100"), "arena row must render S 100 badge");

// 6. 缺失文件安全降级
setArenaTierFile("__nonexistent_arena_file__.json");
assert.strictEqual(getArenaTier("TIME_890"), null);
setArenaTierFile(null);
assert.strictEqual(getArenaTier("TIME_890").tier, "S");

// 7. 选牌 OCR 模糊匹配与 3 选 1 推荐
const { matchArenaCardByOcrText, buildArenaDraftStrip } = require("../src/core/arenaDraftAdvisor");
const { toggleArenaDraftScan } = require("../src/main/arenaDraftOcr");
const fuzzyYogg = matchArenaCardByOcrText("7 尤格萨隆的监狱");
assert.ok(fuzzyYogg && fuzzyYogg.card.name === "尤格-萨隆的监狱", "fuzzy OCR should match Yogg prison");
const fuzzyTypo = matchArenaCardByOcrText("废物清埋工");
assert.ok(fuzzyTypo && fuzzyTypo.card.name === "废物清理工", "1-char OCR typo should still match");

const strip = buildArenaDraftStrip(["废物清理工", "圣者麦迪文", "扭曲虚空"]);
assert.strictEqual(strip.kind, "arenaDraft");
assert.strictEqual(strip.matchedCount, 3);
assert.strictEqual(strip.bestIndex, 1);
assert.strictEqual(strip.slots[1].recommend, true);
assert.strictEqual(strip.slots[1].badge, "S 100");
assert.strictEqual(strip.slots[0].recommend, false);

// 8. Alt+R 切换逻辑（首次识别贴条，再次按下收起）
(async () => {
  const fakeState = {};
  let syncCalls = 0;
  const res1 = await toggleArenaDraftScan({
    state: fakeState,
    syncSlotStrip: () => {
      syncCalls += 1;
    },
    runOcr: async () => ["废物清理工", "圣者麦迪文", "扭曲虚空"],
  });
  assert.ok(res1 && fakeState.arenaDraftStrip && fakeState.arenaDraftStrip.bestIndex === 1);
  assert.strictEqual(syncCalls, 1);
  const res2 = await toggleArenaDraftScan({
    state: fakeState,
    syncSlotStrip: () => {
      syncCalls += 1;
    },
    runOcr: async () => ["", "", ""],
  });
  assert.strictEqual(res2, null);
  assert.strictEqual(fakeState.arenaDraftStrip, null);
  assert.strictEqual(syncCalls, 2);
  console.log("[test-arena-tier] PASS: 8/8 assertions passed.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
