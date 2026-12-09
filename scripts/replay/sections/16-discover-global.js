"use strict";

const { assert, buildCardIdIndex } = require("../helpers");
const { buildDiscoverSlots, buildStripData } = require("../../../src/core/slotAdvisor");
const {
  parseDiscoverGlobalJs,
  buildDiscoverGlobalIndex,
} = require("../../../src/core/discoverGlobal");

/**
 * 16. 全局发现兜底表（D28 第四轮）—— 三层优先级：本套 → 全服 → 无统计。
 *
 * 从 15 节拆出来是因为那个文件已经贴着 20KB 上限（AGENTS.md 文件大小红线）。
 * 这里只覆盖「发现条第二行的口径选择」，解析与几何仍在 15 / 14 节。
 */

const DISCOVER_CARDS = [
  { name: "烈焰风暴", cardId: "CS2_032" },
  { name: "火球术", cardId: "CS2_029" },
  { name: "光明之泉", cardId: "EX1_001" },
];

module.exports = async function () {
  console.log("\n=== 16. 全局发现兜底表（三层优先级）断言 ===");

  const cardIdIndex = buildCardIdIndex({
    9001: ["CS2_032", "烈焰风暴", 7, "S", 0, 0, 0],
    9002: ["CS2_029", "火球术", 4, "S", 0, 1, 0],
    9003: ["EX1_001", "光明之泉", 1, "M", 0, 0, 0],
  });

  // 站点真实文件形态：window.DISCOVER_GLOBAL = [...]; 5 个字段、无增益
  const globalRows = [
    { 卡牌ID: "CS2_032", 卡牌名称: "烈焰风暴", 费用: 7, 发现次数: 900, "发现胜率(%)": 58 },
    { 卡牌ID: "CS2_029", 卡牌名称: "火球术", 费用: 4, 发现次数: 1500, "发现胜率(%)": 50 },
    { 卡牌ID: "EX1_001", 卡牌名称: "光明之泉", 费用: 1, 发现次数: 400, "发现胜率(%)": 47 },
  ];
  const parsed = parseDiscoverGlobalJs(`window.DISCOVER_GLOBAL = ${JSON.stringify(globalRows)};`);
  assert.strictEqual(parsed.length, 3, "解析 window.DISCOVER_GLOBAL 赋值");
  assert.strictEqual(parsed[0]["卡牌ID"], "CS2_032");
  assert.throws(() => parseDiscoverGlobalJs(""), /DISCOVER_GLOBAL/, "空文件要报缺赋值");
  assert.throws(() => parseDiscoverGlobalJs("window.NOPE = 1;"), /discover_global/);
  const globalIndex = buildDiscoverGlobalIndex(parsed);
  assert.strictEqual(globalIndex.size, 3);

  const deck = {
    发现牌胜率: [
      { 卡牌ID: "CS2_032", 卡牌名称: "烈焰风暴", 费用: 7, 发现次数: 1500, "发现胜率(%)": 56.4, "胜率增益(%)": 2.24 },
      { 卡牌ID: "CS2_029", 卡牌名称: "火球术", 费用: 4, 发现次数: 180, "发现胜率(%)": 48.6, "胜率增益(%)": -5.27 },
    ],
  };
  const slots = buildDiscoverSlots(DISCOVER_CARDS, { cardIdIndex, deck, discoverGlobalIndex: globalIndex });

  // ① 本套命中：本套 56% 赢过全服 58% —— 全局值绝不覆盖本套数字
  assert.strictEqual(slots[0].discoverSource, "deck");
  assert.strictEqual(slots[0].discoverLabel, "发现 56%");
  assert.strictEqual(slots[0].discoverImpact, "+2.2%");
  // ② 本套 180 次也够 100：仍走本套，不因为全服样本更大就换口径
  assert.strictEqual(slots[1].discoverSource, "deck");
  assert.strictEqual(slots[1].discoverLabel, "发现 49%");
  // ③ 本套没有、全服有 → 全服兜底，且不带增益
  assert.strictEqual(slots[2].discoverSource, "global");
  assert.strictEqual(slots[2].discoverLabel, "全服 47%");
  assert.strictEqual(slots[2].discoverWinrate, "47%");
  assert.strictEqual(slots[2].discoverImpact, "", "全局表没有增益字段，永不显示增益");
  assert.strictEqual(slots[2].discoverTone, "flat");
  assert.strictEqual(slots[2].discoverGames, 400, "样本量带全局值，便于排查");

  // ④ 两边都没有 → 全空，渲染层才会写「无统计」
  const none = buildDiscoverSlots([{ cardId: "ZZZ_999" }], {
    cardIdIndex,
    deck,
    discoverGlobalIndex: globalIndex,
  });
  assert.strictEqual(none[0].discoverSource, "");
  assert.strictEqual(none[0].discoverLabel, "");
  assert.strictEqual(none[0].discoverWinrate, "");
  assert.strictEqual(none[0].discoverImpact, "");

  // ⑤ 本套样本 99（不足 100）→ 落到全服，不能拿本套的 99 次凑数
  const thinLocal = buildDiscoverSlots([{ cardId: "CS2_032" }], {
    deck: { 发现牌胜率: [{ 卡牌ID: "CS2_032", 发现次数: 99, "发现胜率(%)": 70, "胜率增益(%)": 9 }] },
    discoverGlobalIndex: buildDiscoverGlobalIndex([
      { 卡牌ID: "CS2_032", 发现次数: 500, "发现胜率(%)": 51 },
    ]),
  });
  assert.strictEqual(thinLocal[0].discoverSource, "global");
  assert.strictEqual(thinLocal[0].discoverLabel, "全服 51%");
  assert.strictEqual(thinLocal[0].discoverGames, 500);

  // ⑥ 全局值同样要过 100 门槛：99 次不算数
  const thinGlobal = buildDiscoverSlots([{ cardId: "EX1_001" }], {
    discoverGlobalIndex: buildDiscoverGlobalIndex([
      { 卡牌ID: "EX1_001", 发现次数: 99, "发现胜率(%)": 70 },
    ]),
  });
  assert.strictEqual(thinGlobal[0].discoverSource, "");
  assert.strictEqual(thinGlobal[0].discoverLabel, "");

  // ⑦ 全局表也要剥 CORE_ + 双形态取大样本
  const coreGlobal = buildDiscoverGlobalIndex([
    { 卡牌ID: "CORE_CS2_032", 发现次数: 120, "发现胜率(%)": 30 },
    { 卡牌ID: "CS2_032", 发现次数: 900, "发现胜率(%)": 55 },
  ]);
  assert.strictEqual(coreGlobal.size, 1, "同牌双形态归一化到同一个 key");
  assert.strictEqual(coreGlobal.get("CS2_032").games, 900);
  const coreHit = buildDiscoverSlots([{ cardId: "CORE_CS2_029" }], {
    discoverGlobalIndex: buildDiscoverGlobalIndex([
      { 卡牌ID: "CS2_029", 发现次数: 800, "发现胜率(%)": 44 },
    ]),
  });
  assert.strictEqual(coreHit[0].discoverLabel, "全服 44%", "日志 CORE_ 前缀要能命中全局表");

  // ⑧ 全局表缺失 / 传 null 时行为与改造前完全一致
  const noGlobal = buildDiscoverSlots(DISCOVER_CARDS, { cardIdIndex, deck });
  assert.strictEqual(noGlobal[2].discoverSource, "");
  assert.strictEqual(noGlobal[2].discoverWinrate, "");

  // ⑨ buildStripData 要把全局索引透传下去
  const viaStrip = buildStripData({
    kind: "discover",
    discoverCards: DISCOVER_CARDS,
    cardIdIndex,
    deck,
    discoverGlobalIndex: globalIndex,
  });
  assert.strictEqual(viaStrip.slots[2].discoverLabel, "全服 47%");

  console.log(
    "  [PASS] 全局发现兜底（本套命中优先 / 本套样本不足走全服 / 全服样本不足与双无走无统计 / CORE_ 归一化与双形态取大样本 / 全局表缺失时行为不变 / buildStripData 透传）"
  );
};
