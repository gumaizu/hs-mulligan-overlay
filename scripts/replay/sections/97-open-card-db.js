"use strict";

// 97. 洁净室开放卡牌库：过滤 / 字段裁剪 / 查询接口 / 缺失降级 / 真实数据校验。
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const openDb = require("../../../src/core/openCardDb");
const runner = require("../index");

const ROOT = path.join(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/sync-hearthstonejson.mjs");
const CORE = path.join(ROOT, "src/core/openCardDb.js");
const DATA = path.join(ROOT, "data/cards-open.json");
const BAD_SETS = ["BATTLEGROUNDS", "MERCENARIES", "LETTUCE", "TB", "MISSIONS", "CREDITS", "CHEAT", "HERO_SKINS", "SLUSH"];

function sampleRaw() {
  return [
    {
      id: "CS2_029", dbfId: 315, name: "火球术", type: "SPELL", cardClass: "MAGE", set: "CORE", cost: 4,
      text: "造成6点伤害。", flavor: "经典法术。", artist: "Someone", referencedTags: ["REQ_MINION_TARGET"],
      playRequirements: { REQ_TARGET_TO_PLAY: 1 }, collectible: true, images: { png: "x" },
    },
    {
      id: "CS2_142", dbfId: 672, name: "狗头人地卜师", type: "MINION", cardClass: "NEUTRAL", set: "CORE",
      cost: 2, attack: 2, health: 2, spellDamage: 1, mechanics: ["BATTLECRY"], referencedTags: ["TAG_ONE_MINION_COST"], collectible: true,
    },
    {
      id: "TEST_DUAL", dbfId: 900001, name: "双种族随从", type: "MINION", set: "TEST", cost: 3,
      attack: 3, health: 4, races: ["DRAGON", "MURLOC"], mechanics: [], collectible: true,
    },
    { id: "TEST_TARGET", dbfId: 900002, name: "指向随从法术", type: "SPELL", set: "TEST", cost: 1, playRequirements: { REQ_MINION_TARGET: 1, REQ_TARGET_TO_PLAY: 1 } },
    { id: "TEST_REFONLY", dbfId: 900003, name: "引用标签样本", type: "SPELL", set: "TEST", cost: 2, referencedTags: ["REQ_MINION_TARGET", "FREEZE"], playRequirements: { REQ_TARGET_TO_PLAY: 1 } },
    { id: "TEST_HERO", dbfId: 900004, name: "测试英雄", type: "HERO", set: "TEST" },
    { id: "TEST_HP", dbfId: 900005, name: "测试技能", type: "HERO_POWER", set: "TEST", cost: 2 },
    { id: "TEST_LOC", dbfId: 900006, name: "测试地标", type: "LOCATION", set: "TEST", cost: 3 },
    { id: "TEST_WEAPON", dbfId: 900007, name: "测试武器", type: "WEAPON", set: "TEST", attack: 2, durability: 3 },
    ...BAD_SETS.map((set, i) => ({ id: `FILT_${i}`, dbfId: 900100 + i, name: "过滤样本", type: i === 7 ? "HERO" : "MINION", set })),
    { id: "ENCH_001", dbfId: 900110, name: "附魔", type: "ENCHANTMENT", set: "TEST" },
    { id: "BGS_001", dbfId: 900111, name: "战棋法术", type: "BATTLEGROUND_SPELL", set: "TEST", cost: 1 },
  ];
}

async function testCompileAndQuery() {
  const { compileOpenCardIndex, extractBuild, cleanCardText } = await import(pathToFileURL(SCRIPT).href);
  assert.strictEqual(cleanCardText("<b>战吼：</b>[x]造成$3点伤害。\n<i>抽一张牌</i>"), "战吼：造成3点伤害。 抽一张牌");
  assert(Array.from(cleanCardText("字".repeat(120))).length <= 80, "text clip 80");
  assert.strictEqual(cleanCardText(" <b></b> $ "), "");
  const out = compileOpenCardIndex(sampleRaw(), "33.2.2", "2026-12-17T00:00:00.000Z");
  assert.strictEqual(out._meta.source, "HearthstoneJSON");
  assert.strictEqual(out._meta.license, "CC0-1.0");
  assert.strictEqual(out._meta.build, "33.2.2");
  assert.strictEqual(out._meta.updatedAt, "2026-12-17T00:00:00.000Z");
  assert.strictEqual(out._meta.count, 9);
  assert.strictEqual(Object.keys(out.cards).length, 9);
  BAD_SETS.forEach((_, i) => assert(!(`FILT_${i}` in out.cards), `FILT_${i} 应被过滤`));
  assert(!("ENCH_001" in out.cards) && !("BGS_001" in out.cards), "非构筑 type 应被过滤");
  assert.strictEqual(extractBuild("https://api.hearthstonejson.com/v1/260747/zhCN/cards.json"), "260747");
  assert.strictEqual(extractBuild("https://api.hearthstonejson.com/v1/latest/zhCN/cards.json"), null);

  // 字段裁剪：冗余字段剥离，空数组/空字段不保留，非空值保留。
  const fb = out.cards.CS2_029;
  for (const k of ["flavor", "artist", "referencedTags", "images"]) assert(!(k in fb), `不应保留 ${k}`);
  assert.strictEqual(fb.text, "造成6点伤害。");
  assert.deepStrictEqual(Object.keys(fb).sort(), ["cardClass", "collectible", "cost", "dbfId", "id", "name", "playRequirements", "set", "text", "type"]);
  assert(!("mechanics" in out.cards.TEST_DUAL) && !("races" in out.cards.TEST_REFONLY), "空数组应被剥离");

  openDb.setOpenDbIndex(out);
  assert.strictEqual(openDb.getOpenDbMeta().build, "33.2.2");
  assert.strictEqual(openDb.getOpenDbMeta().count, 9);
  assert.strictEqual(openDb.getCardMeta("CS2_029").name, "火球术");
  assert.strictEqual(openDb.getCardMeta("NO_SUCH"), null);
  assert.strictEqual(openDb.getCardByDbfId(672).id, "CS2_142");
  assert.strictEqual(openDb.getCardByDbfId("900001").id, "TEST_DUAL");
  assert.strictEqual(openDb.getCardByDbfId(123456), null);
  assert.deepStrictEqual(openDb.getCardRaces("TEST_DUAL"), ["DRAGON", "MURLOC"]);
  assert.deepStrictEqual(openDb.getCardRaces("CS2_029"), []);
  assert.strictEqual(openDb.getStaticSpellPower("CS2_142"), 1);
  assert.strictEqual(openDb.getStaticSpellPower("CS2_029"), 0);
  assert.strictEqual(openDb.hasMechanic("CS2_142", "BATTLECRY"), true);
  assert.strictEqual(openDb.hasMechanic("CS2_142", "FREEZE"), false);
  // referencedTags 绝不混入 mechanics。
  assert.strictEqual(openDb.hasMechanic("TEST_REFONLY", "FREEZE"), false);
  assert.strictEqual(openDb.hasMechanic("TEST_REFONLY", "REQ_MINION_TARGET"), false);
  assert.strictEqual(openDb.isMinionOnlyTarget("TEST_TARGET"), true);
  assert.strictEqual(openDb.isMinionOnlyTarget("TEST_REFONLY"), false);
  assert.strictEqual(openDb.isMinionOnlyTarget("CS2_029"), false);
  assert.strictEqual(openDb.isMinionOnlyTarget("CS2_142"), false);
  assert.strictEqual(openDb.isMinionOnlyTarget("NO_SUCH"), false);
  openDb.setOpenDbIndex(null);
}

async function testMissingAndCorruptFile() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-open-db-"));
  try {
    openDb.setOpenDbIndex(null);
    openDb.setOpenDbFile(path.join(tmp, "missing.json"));
    assert.strictEqual(openDb.getOpenDbMeta().count, 0);
    assert.strictEqual(openDb.getOpenDbMeta().license, "");
    assert.strictEqual(openDb.getCardMeta("CS2_029"), null);
    assert.strictEqual(openDb.getCardByDbfId(315), null);
    assert.deepStrictEqual(openDb.getCardRaces("CS2_029"), []);
    assert.strictEqual(openDb.getStaticSpellPower("CS2_142"), 0);
    assert.strictEqual(openDb.hasMechanic("CS2_142", "BATTERY"), false);
    assert.strictEqual(openDb.isMinionOnlyTarget("TEST_TARGET"), false);

    const broken = path.join(tmp, "broken.json");
    fs.writeFileSync(broken, "{not valid json", "utf8");
    openDb.setOpenDbFile(broken);
    assert.strictEqual(openDb.getOpenDbMeta().count, 0);
    assert.strictEqual(openDb.getCardMeta("CS2_029"), null);
  } finally {
    openDb.setOpenDbFile(null);
    openDb.setOpenDbIndex(null);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  }
}

async function testRealDataIfPresent() {
  if (!fs.existsSync(DATA)) return;
  openDb.setOpenDbFile(null);
  openDb.setOpenDbIndex(null);
  const meta = openDb.getOpenDbMeta();
  assert.strictEqual(meta.license, "CC0-1.0");
  assert(meta.count > 2000, `开放卡牌数应 >2000，实际 ${meta.count}`);
  const fb = openDb.getCardMeta("CS2_029") || openDb.getCardMeta("CORE_CS2_029");
  assert(fb && fb.type === "SPELL", "应能查到基础法术牌（火球术）");
  assert.strictEqual(openDb.getCardByDbfId(fb.dbfId).id, fb.id, "dbfId 反查应命中");
}

module.exports = async function section97() {
  assert(runner.listSections().some((f) => f.startsWith("97-")), "第 97 节未被自动发现");
  for (const [file, max] of [[SCRIPT, 5000], [CORE, 4500], [__filename, 9000]]) {
    const bytes = fs.statSync(file).size;
    assert(bytes <= max, `${path.basename(file)} 应 <= ${max} B，实际 ${bytes}`);
  }
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(CORE, "utf8")), "openCardDb 不应依赖 electron");
  await testCompileAndQuery();
  await testMissingAndCorruptFile();
  await testRealDataIfPresent();
  console.log("  [97] open-card-db OK");
};
