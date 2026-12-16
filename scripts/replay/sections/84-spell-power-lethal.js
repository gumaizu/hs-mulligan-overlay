"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { extractSpellDamage, extractDirectSpellDamage } = require("../../../src/core/cardNormalize");
const { findGuaranteedLethal, checkDiscoverCardLethal } = require("../../../src/core/lethalFinder");
const runner = require("../index");

// 84. 场上/手牌法强随从组合斩杀：法强与直伤提取 / 子集组合 / 空位与法力约束 / 步骤顺序。
const ROOT = path.join(__dirname, "../../..");
const CORE_DIR = path.join(ROOT, "src/core");
const textIndex = new Map([
  ["CS2_029", ["火球术", 4, "造成6点伤害。"]],
  ["CS2_024", ["寒冰箭", 2, "造成3点伤害，并使其冻结。"]],
  ["EX1_277", ["奥术弹幕", 3, "造成3点伤害，随机分配到所有敌人身上。"]],
  ["EX1_012", ["血法师萨尔诺斯", 2, "法术伤害+1"]],
  ["CS2_142", ["狗头人地卜师", 2, "法术伤害+1"]],
  ["CORE_EX1_012", ["血法师萨尔诺斯", 2, "法术伤害+1"]],
]);

function snap(over = {}) {
  const base = {
    active: true, isMyTurn: true, turn: 8, displayTurn: 8,
    mana: { avail: 6, max: 6, oppMax: 6 },
    me: { hp: 25, armor: 0, atk: 0, rem: 0, spellPower: 0, hand: [], minions: [], weapon: null, heroPower: null },
    opp: { hp: 10, armor: 0, minions: [], weapon: null },
  };
  return {
    ...base, ...over,
    mana: { ...base.mana, ...(over.mana || {}) },
    me: { ...base.me, ...(over.me || {}) },
    opp: { ...base.opp, ...(over.opp || {}) },
  };
}

function testSizesAndDiscovery() {
  const budget = [
    ["cardNormalize.js", 10500], ["lethalFinder.js", 14500], ["burnClockEvaluator.js", 10200],
    ["turnIntelligence.js", 7800], ["turnSimCandidates.js", 15500], ["promptContextPacker.js", 13600],
  ];
  for (const [file, max] of budget) {
    const p = path.join(CORE_DIR, file);
    const bytes = fs.statSync(p).size;
    assert(bytes <= max, `${file} 应 <= ${max} B，实际 ${bytes}`);
    const src = fs.readFileSync(p, "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${file} 不应依赖 electron`);
  }
  assert(runner.listSections().some((f) => f.startsWith("84-")), "第 84 节未被自动发现");
  console.log("  [PASS] 相关模块体积 / 零 Electron / 自动发现");
}

function testExtraction() {
  assert.strictEqual(extractSpellDamage({ spellDamage: 2 }), 2);
  assert.strictEqual(extractSpellDamage({ spellPower: 1 }), 1);
  assert.strictEqual(extractSpellDamage({ tags: { SPELLPOWER: 3 } }), 3);
  assert.strictEqual(extractSpellDamage({ spellDamage: 0, spellPower: -2, text: "法术伤害+2" }), 2);
  assert.strictEqual(extractSpellDamage({ cardId: "CORE_EX1_012", type: "M" }, textIndex), 1);
  assert.strictEqual(extractSpellDamage({ text: "<b>法术伤害+2</b>" }), 2);
  assert.strictEqual(extractSpellDamage({ text: "Spell Damage +1" }), 1);
  assert.strictEqual(extractSpellDamage({ name: "血法师萨尔诺斯" }), 1);
  assert.strictEqual(extractSpellDamage({ name: "冰风雪人", text: "" }), 0);
  assert.strictEqual(extractSpellDamage(null), 0);

  const fire = extractDirectSpellDamage({ cardId: "CORE_CS2_029", type: "S" }, textIndex);
  assert.deepStrictEqual(fire, { baseDamage: 6, damage: 6, canFace: true, randomSplit: false, needsEmptyBoard: false, isAoeDamage: false, aoeDamage: 0, isRandomSplitDamage: false });
  const ice = extractDirectSpellDamage({ cardId: "CS2_024", type: "SPELL" }, textIndex);
  assert.strictEqual(ice.baseDamage, 3);
  assert.strictEqual(ice.canFace, true);
  const missiles = extractDirectSpellDamage({ cardId: "CORE_EX1_277", type: "S" }, textIndex);
  assert.strictEqual(missiles.baseDamage, 3);
  assert.strictEqual(missiles.randomSplit, true);
  assert.strictEqual(missiles.needsEmptyBoard, true);
  assert.strictEqual(missiles.canFace, true);
  const living = extractDirectSpellDamage({ name: "活体烈焰", type: "S", text: "造成3点伤害，随机分配到所有敌人身上。" });
  assert.strictEqual(living.baseDamage, 3);
  assert.strictEqual(living.randomSplit, true);
  const firstFlame = extractDirectSpellDamage({ name: "初火", type: "S", text: "造成2点伤害。随机分配到所有敌人身上。" });
  assert.strictEqual(firstFlame.baseDamage, 2);
  assert.strictEqual(firstFlame.randomSplit, true);
  const en = extractDirectSpellDamage({ type: "S", text: "Deal 5 damage." });
  assert.strictEqual(en.baseDamage, 5);
  assert.strictEqual(en.canFace, true);
  const aoe = extractDirectSpellDamage({ type: "S", text: "对所有敌人造成3点伤害。" });
  assert.strictEqual(aoe.baseDamage, 3);
  assert.strictEqual(aoe.canFace, true);
  const minions = extractDirectSpellDamage({ type: "S", text: "对所有随从造成2点伤害。" });
  assert.strictEqual(minions.baseDamage, 2);
  assert.strictEqual(minions.canFace, false);
  const single = extractDirectSpellDamage({ type: "S", text: "对一个随从造成3点伤害。" });
  assert.strictEqual(single.canFace, false);
  assert.strictEqual(extractDirectSpellDamage({ type: "M", text: "造成6点伤害。" }).baseDamage, 0);
  assert.strictEqual(extractDirectSpellDamage({ cardId: "CS2_029", type: "S" }).baseDamage, 6);
  assert.strictEqual(extractDirectSpellDamage(null).baseDamage, 0);
  console.log("  [PASS] 法强与直伤提取 / CORE_ 前缀 / 随机分配与目标限制");
}

function testBoardSpellPower() {
  const fromText = snap({
    mana: { avail: 5 },
    me: {
      hand: [{ name: "火球术", cardId: "CORE_CS2_029", type: "S", cost: 4 }],
      minions: [{ name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", atk: 1, hp: 1, rem: 0 }],
    },
    opp: { hp: 7 },
  });
  const r1 = findGuaranteedLethal(fromText, { cardTextIndex: textIndex });
  assert(r1 && r1.lethal === true, "场上法强应计入火球术伤害");
  assert.strictEqual(r1.totalDamage, 7);
  assert.strictEqual(r1.spellPower, 1);
  assert.deepStrictEqual(r1.steps, ["打出 火球术"]);

  const snapSp = snap({
    mana: { avail: 4 },
    me: {
      spellPower: 2,
      hand: [{ name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }],
      minions: [{ name: "狗头人地卜师", cardId: "CS2_142", atk: 0, hp: 2, rem: 0 }],
    },
    opp: { hp: 8 },
  });
  const r2 = findGuaranteedLethal(snapSp, { cardTextIndex: textIndex });
  assert(r2 && r2.lethal === true, "快照法强与场上法强取最大值");
  assert.strictEqual(r2.totalDamage, 8);
  assert.strictEqual(r2.spellPower, 2);
  console.log("  [PASS] 场上法强汇总 / 快照法强取最大");
}

function testHandSpellMinionCombos() {
  const combo = snap({
    mana: { avail: 6 },
    me: {
      hand: [
        { name: "火球术", cardId: "CORE_CS2_029", type: "S", cost: 4 },
        { name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", type: "MINION", cost: 2 },
      ],
    },
    opp: { hp: 7 },
  });
  const r3 = findGuaranteedLethal(combo, { cardTextIndex: textIndex });
  assert(r3 && r3.lethal === true, "手牌法强随从 + 伤害法术应组合斩杀");
  assert.strictEqual(r3.totalDamage, 7);
  assert.strictEqual(r3.remainingMana, 0);
  assert.strictEqual(r3.spellPower, 1);
  assert.deepStrictEqual(r3.spellMinions, ["血法师萨尔诺斯"]);
  assert.deepStrictEqual(r3.steps, ["打出 血法师萨尔诺斯", "打出 火球术"]);
  assert(r3.steps.indexOf("打出 血法师萨尔诺斯") < r3.steps.indexOf("打出 火球术"), "法强随从必须排在伤害法术之前");

  const combo2 = snap({
    mana: { avail: 8 },
    me: {
      hand: [
        { name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", type: "MINION", cost: 2 },
        { name: "狗头人地卜师", cardId: "CS2_142", type: "MINION", cost: 2 },
        { name: "火球术", cardId: "CS2_029", type: "S", cost: 4 },
      ],
    },
    opp: { hp: 8 },
  });
  const r4 = findGuaranteedLethal(combo2, { cardTextIndex: textIndex });
  assert(r4 && r4.lethal === true, "双法强随从应组合斩杀");
  assert.strictEqual(r4.totalDamage, 8);
  assert.strictEqual(r4.spellPower, 2);
  assert.strictEqual(r4.spellMinions.length, 2);
  assert.strictEqual(r4.steps.length, 3);
  assert.strictEqual(r4.steps[2], "打出 火球术");

  const tight = snap({
    mana: { avail: 5 },
    me: {
      hand: [
        { name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", type: "MINION", cost: 2 },
        { name: "火球术", cardId: "CS2_029", type: "S", cost: 4 },
      ],
    },
    opp: { hp: 7 },
  });
  assert.strictEqual(findGuaranteedLethal(tight, { cardTextIndex: textIndex }), null, "法力不足不可同时拍法强与法术");
  console.log("  [PASS] 手牌法强随从子集搜索 / 法力扣除 / 步骤严格前置");
}

function testSlotsAndHeroPower() {
  const seven = Array.from({ length: 7 }, (_, i) => ({ name: `占位${i}`, atk: 0, hp: 1, rem: 0 }));
  const full = snap({
    mana: { avail: 6 },
    me: {
      hand: [
        { name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", type: "MINION", cost: 2 },
        { name: "火球术", cardId: "CS2_029", type: "S", cost: 4 },
      ],
      minions: seven,
    },
    opp: { hp: 7 },
  });
  assert.strictEqual(findGuaranteedLethal(full, { cardTextIndex: textIndex }), null, "满场 7 随从不可再拍法强随从");
  const six = snap({
    mana: { avail: 6 },
    me: {
      hand: [
        { name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", type: "MINION", cost: 2 },
        { name: "火球术", cardId: "CS2_029", type: "S", cost: 4 },
      ],
      minions: seven.slice(0, 6),
    },
    opp: { hp: 7 },
  });
  const r5 = findGuaranteedLethal(six, { cardTextIndex: textIndex });
  assert(r5 && r5.lethal === true && r5.totalDamage === 7, "6 随从应可拍 1 个法强随从");

  const hero = snap({
    mana: { avail: 2 },
    me: { heroPower: { cardId: "CS2_034", cost: 2, ready: true } },
    opp: { hp: 1 },
  });
  const r6 = findGuaranteedLethal(hero, { cardTextIndex: textIndex });
  assert(r6 && r6.lethal === true && r6.totalDamage === 1, "英雄技能应计入斩杀");
  assert(r6.steps.includes("点英雄技能"));
  console.log("  [PASS] 空位 7 上限 / 英雄技能补刀");
}

function testTauntAndRandomSplit() {
  const tauntBlock = snap({
    mana: { avail: 0 },
    me: { minions: [{ name: "步兵", atk: 5, hp: 5, rem: 1 }] },
    opp: { hp: 6, minions: [{ name: "石墙", atk: 0, hp: 8, taunt: true }] },
  });
  assert.strictEqual(findGuaranteedLethal(tauntBlock, { cardTextIndex: textIndex }), null, "嘲讽墙不可越过且场攻不足");

  const bypass = snap({
    mana: { avail: 4 },
    me: {
      hand: [{ name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }],
      minions: [{ name: "步兵", atk: 5, hp: 5, rem: 1 }],
    },
    opp: { hp: 6, minions: [{ name: "石墙", atk: 0, hp: 8, taunt: true }] },
  });
  const r7 = findGuaranteedLethal(bypass, { cardTextIndex: textIndex });
  assert(r7 && r7.lethal === true && r7.totalDamage === 6, "直伤法术应绕过嘲讽斩杀");
  assert.deepStrictEqual(r7.steps, ["打出 火球术"]);

  const missiles = snap({
    mana: { avail: 3 },
    me: { hand: [{ name: "奥术弹幕", cardId: "CORE_EX1_277", type: "S", cost: 3 }] },
    opp: { hp: 3, minions: [{ name: "小怪", atk: 0, hp: 2 }] },
  });
  assert.strictEqual(findGuaranteedLethal(missiles, { cardTextIndex: textIndex }), null, "敌方有随从时随机分配不可保证全打脸");
  const missilesEmpty = snap({
    mana: { avail: 3 },
    me: { hand: [{ name: "奥术弹幕", cardId: "CORE_EX1_277", type: "S", cost: 3 }] },
    opp: { hp: 3, minions: [] },
  });
  const r8 = findGuaranteedLethal(missilesEmpty, { cardTextIndex: textIndex });
  assert(r8 && r8.lethal === true && r8.totalDamage === 3, "敌方空场时随机分配可全打脸");
  assert.deepStrictEqual(r8.steps, ["打出 奥术弹幕"]);
  console.log("  [PASS] 嘲讽墙绕过 / 随机分配法术空场约束");
}

function testDiscoverCard() {
  const disc = snap({
    mana: { avail: 4 },
    me: { minions: [{ name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", atk: 0, hp: 1, rem: 0 }] },
    opp: { hp: 7 },
  });
  const d1 = checkDiscoverCardLethal(disc, { cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }, { cardTextIndex: textIndex });
  assert(d1 && d1.lethal === true && d1.totalDamage === 7, "发现牌应计入场上法强");
  assert(d1.steps.includes("打出 火球术"));
  const d2 = checkDiscoverCardLethal(
    snap({ mana: { avail: 3 }, opp: { hp: 3, minions: [{ name: "小怪", atk: 0, hp: 2 }] } }),
    { name: "奥术弹幕", cardId: "CORE_EX1_277", cost: 3, type: "S" },
    { cardTextIndex: textIndex }
  );
  assert.strictEqual(d2, null, "发现随机分配法术在敌方有随从时不可判定斩杀");
  console.log("  [PASS] 发现牌斩杀路径 / 法强与随机分配限制");
}

module.exports = async function testSpellPowerLethal() {
  console.log("\n=== 84. 法强随从组合斩杀断言 ===");
  testSizesAndDiscovery();
  testExtraction();
  testBoardSpellPower();
  testHandSpellMinionCombos();
  testSlotsAndHeroPower();
  testTauntAndRandomSplit();
  testDiscoverCard();
  console.log("  [PASS] 法强随从组合斩杀全部通过");
};
