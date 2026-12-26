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
const {
  getArenaComboMeta,
  scoreDraftSynergy,
  setArenaComboFile,
} = require("../src/core/arenaComboDb");
const { toggleArenaDraftScan, parseArenaLogDraft } = require("../src/main/arenaDraftOcr");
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
assert.strictEqual(strip.slots[1].synergyBonus, 0);

// 8. 配合库加载、加分与缺失文件降级
const comboMeta = getArenaComboMeta();
assert.strictEqual(comboMeta.counts && comboMeta.counts.classes, 11, "arena-combos.json should have 11 classes");
assert.strictEqual(comboMeta.counts && comboMeta.counts.totalPairs, 1100, "arena-combos.json should have 1100 pairs");
const synDruid = scoreDraftSynergy("WW_826", ["WW_819"], "DRUID");
assert.ok(synDruid.bonus > 0 && synDruid.bonus <= 15, `expected positive capped bonus, got ${synDruid.bonus}`);
assert.strictEqual(synDruid.hits[0].partner, "WW_819");
setArenaComboFile("__nonexistent_combo_file__.json");
assert.strictEqual(scoreDraftSynergy("WW_826", ["WW_819"], "DRUID").bonus, 0);
setArenaComboFile(null);
assert.ok(scoreDraftSynergy("WW_826", ["WW_819"], "DRUID").bonus > 0);

// 9. 选牌条配合加分翻盘推荐（无已选牌时保持原推荐，有已选牌时反超）
const baseStrip = buildArenaDraftStrip(["沙漠巢母", "昨日之影", "扭曲虚空"]);
assert.strictEqual(baseStrip.bestIndex, 1, "without drafted cards, higher base score should win");
const synStrip = buildArenaDraftStrip(["沙漠巢母", "昨日之影", "扭曲虚空"], {
  draftedCardIds: ["WW_819"],
  heroClass: "DRUID",
});
assert.strictEqual(synStrip.bestIndex, 0, "synergy bonus should flip bestIndex to 沙漠巢母");
assert.strictEqual(synStrip.slots[0].recommend, true);
assert.strictEqual(synStrip.slots[1].recommend, false);
assert.ok(synStrip.slots[0].synergyBonus > 0);
assert.strictEqual(synStrip.slots[0].delta, `配+${synStrip.slots[0].synergyBonus}`);
assert.strictEqual(synStrip.slots[0].deltaTone, "up");
assert.ok(synStrip.slots[0].ref.includes("配戏水雏龙"), `unexpected ref: ${synStrip.slots[0].ref}`);

// 10. Arena.log 解析（识别职业与已选牌，新选英雄自动重置）
const sampleArenaLog = [
  "D 12:00:01.000 Client chooses: 巫妖王 (HERO_11)",
  "D 12:00:05.000 Client chooses: 鲜血邪魔 (BE_283)",
  "D 12:01:00.000 Client chooses: 玛法里奥 (HERO_06)",
  "D 12:01:08.000 Client chooses: 戏水雏龙 (WW_819)",
  "D 12:01:12.000 DraftManager.OnChosen(): hero=HERO_06 premium=NORMAL",
  "D 12:01:20.000 DraftManager.OnChosen(): card=WW_826 premium=NORMAL",
].join("\n");
const parsedDraft = parseArenaLogDraft(sampleArenaLog);
assert.strictEqual(parsedDraft.heroClass, "DRUID");
assert.deepStrictEqual(parsedDraft.draftedCardIds, ["WW_826"]);

// 11. Alt+R 切换逻辑（透传 draftContext 并在二次按下时收起）
(async () => {
  const fakeState = {};
  let syncCalls = 0;
  const res1 = await toggleArenaDraftScan({
    state: fakeState,
    syncSlotStrip: () => {
      syncCalls += 1;
    },
    runOcr: async () => ["沙漠巢母", "昨日之影", "扭曲虚空"],
    draftContext: { heroClass: "DRUID", draftedCardIds: ["WW_819"] },
  });
  assert.ok(res1 && fakeState.arenaDraftStrip && fakeState.arenaDraftStrip.bestIndex === 0);
  assert.ok(fakeState.arenaDraftStrip.slots[0].synergyBonus > 0);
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

  // 12. 竞技场起手留牌贴条兜底（标准模式保持“无数据”，竞技场显示留/酌情/换 + 评级）
  const { buildMulliganSlots } = require("../src/core/slotAdvisor");
  const sampleOpening = [
    { slot: 1, cardId: "WW_819", name: "戏水雏龙", cost: 2, verdict: { code: "unknown", label: "无数据", tone: "unknown" } },
    { slot: 2, cardId: "TIME_890", name: "圣者麦迪文", cost: 10, verdict: { code: "unknown", label: "无数据", tone: "unknown" } },
    { slot: 3, cardId: "WW_826", name: "沙漠巢母", cost: 7, verdict: { code: "unknown", label: "无数据", tone: "unknown" } },
  ];
  const stdSlots = buildMulliganSlots(sampleOpening, { isArena: false });
  assert.strictEqual(stdSlots[0].badge, "无数据");
  const arenaSlots = buildMulliganSlots(sampleOpening, { isArena: true });
  assert.strictEqual(arenaSlots[0].badge, "留", "2费高分戏水雏龙应推荐留");
  assert.strictEqual(arenaSlots[0].tone, "keep");
  assert.ok(arenaSlots[0].delta.startsWith("S "), `unexpected delta: ${arenaSlots[0].delta}`);
  assert.strictEqual(arenaSlots[1].badge, "酌情", "10费满分圣者麦迪文应标酌情");
  assert.strictEqual(arenaSlots[1].delta, "S 100");
  assert.strictEqual(arenaSlots[2].badge, "换", "7费非90+牌应推荐换");

  // 13. 弯曲法术牌名失真时通过下方效果框文字双通道兜底匹配
  const spellUniform = matchArenaCardByOcrText(": 4上\n将一个随从随机变形成为一个法力值消耗增加（1）点的随从，然后召唤一个它的复制。");
  assert.ok(spellUniform && spellUniform.card.id === "VAC_324" && spellUniform.card.name === "统一着装", "garbled spell title should match 统一着装 via description");
  const spellMight = matchArenaCardByOcrText("一力芒万世\n消灭所有攻击力小于或等于4的随从。过载：（2）。");
  assert.ok(spellMight && spellMight.card.id === "END_028" && spellMight.card.name === "力敌万世", "garbled spell title should match 力敌万世 via description");
  const spellPartial = matchArenaCardByOcrText("力小于 1 从。过");
  assert.ok(spellPartial && spellPartial.card.id === "END_028" && spellPartial.card.name === "力敌万世", "partial description OCR should still match 力敌万世");
  const minionFull = matchArenaCardByOcrText("列车机务工\n亡语：获取一张淤泥桶。有毒废弃物：请妥善处理。");
  assert.ok(minionFull && minionFull.card.id === "WW_044" && minionFull.confidence === 1, "clean first-line title should still match with confidence 1");

  // 14. 选牌开启后下一选自动刷新（不需再按两次 F8，切后台暂停，二次按 F8 停表）
  const autoState = {};
  let autoSync = 0;
  let round = 0;
  const mockRounds = [
    ["列车机务工", "统一着装", "力敌万世"],
    ["", "", ""], // 模拟翻牌动画瞬间空白：应保留旧条不闪烁
    ["圣者麦迪文", "扭曲虚空", "废物清理工"],
  ];
  await toggleArenaDraftScan({
    state: autoState,
    syncSlotStrip: () => {
      autoSync += 1;
    },
    runOcr: async () => mockRounds[Math.min(round++, mockRounds.length - 1)],
    readMemory: async () => ({ ok: false }),
    isForeground: () => true,
    pollMs: 40,
    logCheckMs: 25,
  });
  assert.strictEqual(autoState.arenaDraftStrip.slots[0].name, "列车机务工");
  await new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(autoState.arenaDraftStrip.slots[0].name, "圣者麦迪文", "next pick should auto-refresh without pressing F8");
  assert.strictEqual(autoSync, 2, "blank transition frame should not cause extra redraw");
  await toggleArenaDraftScan({ state: autoState, syncSlotStrip: () => {} });
  assert.strictEqual(autoState.arenaDraftStrip, null);
  assert.strictEqual(autoState._arenaDraftWatchTimer, null);

  // 15. 战败重选「弃掉5张牌」删牌推荐（按 F8 无 3 选 1 候选时自动扫右侧套牌栏，低分优先弃并保护有配合牌）
  const { matchArenaDeckListByOcrLines, buildArenaCutStrip } = require("../src/core/arenaDraftAdvisor");
  const sidebarSample = [
    "1 奇迹推销员",
    "1 混乱触须",
    "新! 1 闪电反射",
    "2 巫毒图腾",
    "2 干鳞警官",
    "4 统一着装",
    "10 圣者麦迪文",
  ].join("\n");
  const parsedDeckIds = matchArenaDeckListByOcrLines(sidebarSample);
  assert.ok(parsedDeckIds.length >= 6, `expected >=6 parsed sidebar cards, got ${parsedDeckIds.length}`);
  const cutStrip = buildArenaCutStrip(parsedDeckIds, { heroClass: "SHAMAN", cutCount: 5 });
  assert.strictEqual(cutStrip.kind, "arenaCut");
  assert.strictEqual(cutStrip.cuts.length, 5);
  assert.ok(cutStrip.cuts[0].keepScore <= cutStrip.cuts[4].keepScore, "cuts must be sorted weakest first");
  assert.ok(!cutStrip.cuts.some((c) => c.name === "圣者麦迪文"), "S-tier Medivh must not be recommended to cut");

  const cutState = {};
  let deckPage = 0;
  const deckPages = [
    sidebarSample,
    ["5 破地钻机", "5 雷电崩鸣", "6 失控龙蛙", "6 始源领主", "6 火元素"].join("\n"),
  ];
  const cutRes = await toggleArenaDraftScan({
    state: cutState,
    syncSlotStrip: () => {},
    runOcr: async () => ["", "", ""],
    runDeckOcr: async () => deckPages[Math.min(deckPage++, deckPages.length - 1)],
    isForeground: () => true,
    pollMs: 40,
  });
  assert.ok(cutRes && cutRes.kind === "arenaCut" && cutRes.cuts.length === 5, "F8 on discard screen should auto-show 5 cut picks");
  const initialCount = cutState.arenaDraftStrip.uniqueCount;
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(cutState.arenaDraftStrip.uniqueCount > initialCount, "scrolling right sidebar should auto-merge more cards into cut ranking");
  await toggleArenaDraftScan({ state: cutState, syncSlotStrip: () => {} });

  console.log("[test-arena-tier] PASS: 15/15 assertions passed.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
