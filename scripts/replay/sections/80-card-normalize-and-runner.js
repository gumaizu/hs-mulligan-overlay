"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const {
  sanitizeText, stripCorePrefix, extractCardRace, resolveCardBasic,
} = require("../../../src/core/cardNormalize");
const { sanitizePromptText } = require("../../../src/core/promptContextPacker");
const runner = require("../index");

// 80. 阶段一：统一卡牌归一化基础库 + replay 自动发现（无需手改 runner 即可生效）。
const CORE_DIR = path.join(__dirname, "../../../src/core");
const INDEX_FILE = path.join(__dirname, "../index.js");
const SELF_FILE = __filename;

function testCardNormalize() {
  assert.strictEqual(stripCorePrefix("CORE_BE_861"), "BE_861");
  assert.strictEqual(stripCorePrefix("core-be_861"), "BE_861");
  assert.strictEqual(stripCorePrefix(" CORE_BE_861_2026 "), "BE_861");
  assert.strictEqual(stripCorePrefix("BE_861"), "BE_861");
  assert.strictEqual(stripCorePrefix(null), "");
  assert.strictEqual(stripCorePrefix(""), "");

  // 种族严格枚举：只认标准大写/中文/数字枚举，绝不模糊包含匹配
  assert.strictEqual(extractCardRace({ race: "beast" }), "BEAST");
  assert.strictEqual(extractCardRace({ races: ["ELEMENTAL", "BEAST"] }), "ELEMENTAL");
  assert.strictEqual(extractCardRace({ cardRace: "MURLOC" }), "MURLOC");
  assert.strictEqual(extractCardRace({ CARDRACE: "DRAGON" }), "DRAGON");
  assert.strictEqual(extractCardRace({ tags: { CARDRACE: " beast " } }), "BEAST");
  assert.strictEqual(extractCardRace({ tags: { race: "元素" } }), "ELEMENTAL");
  assert.strictEqual(extractCardRace({ race: "BEAST", tags: { CARDRACE: "ELEMENTAL" } }), "BEAST");
  assert.strictEqual(extractCardRace({ race: 20 }), "BEAST");
  assert.strictEqual(extractCardRace({ race: 18 }), "ELEMENTAL");
  assert.strictEqual(extractCardRace({ race: "野兽" }), "BEAST");
  assert.strictEqual(extractCardRace({ cardId: "WC_042" }), "ELEMENTAL");
  assert.strictEqual(extractCardRace({ race: "BEASTLY" }), "");
  assert.strictEqual(extractCardRace({ race: "ELEMENTALIST" }), "");
  assert.strictEqual(extractCardRace({ race: [] }), "");
  assert.strictEqual(extractCardRace(null), "");
  assert.strictEqual(extractCardRace("BEAST"), "");

  // 卡牌基础信息：token 兜底（含 standardTokenFallback）→ cardTextIndex 补齐
  const token = resolveCardBasic("CORE_BE_013T3", null);
  assert.strictEqual(token.cardId, "BE_013T3");
  assert.strictEqual(token.name, "克苏恩的凝视");
  assert.strictEqual(token.cost, 0);
  assert.strictEqual(token.type, "S");
  assert(token.text.includes("吸血"), `token 文本缺失：${token.text}`);
  const byIndex = resolveCardBasic("CORE_CS2_029", new Map([["CS2_029", "造成6点伤害。"]]));
  assert.strictEqual(byIndex.text, "造成6点伤害。");
  assert.strictEqual(byIndex.cardId, "CS2_029");
  assert.strictEqual(byIndex.name, "");
  assert.strictEqual(byIndex.cost, null);
  const byArray = resolveCardBasic("CS2_029", new Map([["CS2_029", ["火球术", 4, "造成6点伤害。"]]]));
  assert.strictEqual(byArray.name, "火球术");
  assert.strictEqual(byArray.cost, 4);
  const byObject = resolveCardBasic("CS2_029", { CS2_029: { name: "火球术", cost: 4, text: "造成6点伤害。" } });
  assert.strictEqual(byObject.text, "造成6点伤害。", `对象索引文本失败：${JSON.stringify(byObject)}`);
  assert.strictEqual(byObject.cost, 4, "对象索引费用失败");
  const empty = resolveCardBasic(null, null);
  assert.strictEqual(empty.cardId, "");
  assert.strictEqual(empty.name, "");
  assert.strictEqual(empty.cost, null);
  assert.strictEqual(empty.text, "");

  // 脱敏规则单点：BattleTag + 本地路径，空值安全；promptContextPacker 转接同一实现
  const dirty = "对手 暗影#5891 C:/Logs/a.log /Users/me/x";
  assert.strictEqual(sanitizeText(dirty), "对手 玩家 [路径] [路径]");
  assert.strictEqual(sanitizePromptText(dirty), "对手 玩家 [路径] [路径]");
  assert.strictEqual(sanitizeText(null), "");
  assert.strictEqual(sanitizeText("C:\\Battle.net\\Logs\\Power.log"), "[路径]");
  assert(!/#\d{3,8}/.test(sanitizeText("暗影#5891")), "BattleTag 未清除");
  console.log("  [PASS] cardNormalize：前缀变体 / 严格种族枚举 / 牌名费用文本兜底 / 脱敏单点");
}

function testReuse() {
  const size = (p) => fs.statSync(p).size;
  assert(size(path.join(CORE_DIR, "cardNormalize.js")) <= 10500, "cardNormalize.js 应 <= 10500 B");
  assert(size(INDEX_FILE) <= 4500, "index.js 应 <= 4500 B");
  assert(size(SELF_FILE) <= 20000, "第 80 节应 <= 20000 B");
  for (const file of ["standardDeathrattleEffects.js", "oppDeckInferencer.js", "secretTracker.js"]) {
    const src = fs.readFileSync(path.join(CORE_DIR, file), "utf8");
    assert(src.includes('require("./cardNormalize")'), `${file} 未复用 cardNormalize`);
    assert(!src.includes("replace(/^CORE_/"), `${file} 仍有重复前缀处理`);
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${file} 不应依赖 electron`);
  }
  console.log("  [PASS] 三个最近模块统一复用 cardNormalize，无重复前缀实现");
}

function testAutoDiscovery() {
  const files = runner.listSections();
  assert(Array.isArray(files) && files.length >= 80, `自动发现节数应 >= 80，实际 ${files.length}`);
  assert(files.includes("80-card-normalize-and-runner.js"), "第 80 节未被自动发现（runner 仍需手改？）");
  for (const helper of ["18b-ai-coach-hand.js", "18c-ai-coach-state.js", "18d-ai-coach-assembled.js"]) {
    assert(!files.includes(helper), `${helper} 是子模块，不应独立执行`);
  }
  for (let i = 0; i < files.length; i++) {
    assert(Number.isFinite(runner.numOf(files[i])), `无法解析节号：${files[i]}`);
    if (i) {
      assert(runner.byOrder(files[i - 1], files[i]) < 0, `顺序错误：${files[i - 1]} → ${files[i]}`);
      assert(runner.numOf(files[i]) >= runner.numOf(files[i - 1]), `数字前缀回退：${files[i]}`);
    }
  }
  assert.strictEqual(runner.selectSections(files, []).length, files.length, "无参应全量运行");
  assert.deepStrictEqual(runner.selectSections(files, ["79"]), ["79-clapback-and-deathrattle-eval.js"], "按编号过滤失败");
  const byWord = runner.selectSections(files, ["--filter=card-normalize"]);
  assert(byWord.includes("80-card-normalize-and-runner.js"), "按关键词过滤失败");
  assert.strictEqual(runner.selectSections(files, ["9999"]).length, 0, "不存在的节号应无匹配");
  console.log(`  [PASS] 自动发现 ${files.length} 节且顺序严格递增（编号/关键词过滤可用）`);
}

module.exports = async function testCardNormalizeAndRunner() {
  console.log("\n=== 80. 统一卡牌归一化基础库 + replay 测试自动发现（阶段一）断言 ===");
  testCardNormalize();
  testReuse();
  testAutoDiscovery();
  console.log("  [PASS] 统一基础库 / 复用消除 / 自动发现与过滤 全部通过");
};
