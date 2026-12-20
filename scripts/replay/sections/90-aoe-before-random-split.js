"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const { evaluateBoard, buildBoardSnapshot } = require("../../../src/core/tacticalEngine");
const { simulateTurnLines, simulateFromTactical } = require("../../../src/core/turnSimulator");
const { buildFallbackSteps } = require("../../../src/core/fallbackSteps");
const { buildOrderContext, orderPlays } = require("../../../src/core/turnOrderRules");
const {
  orderRaceSynergyPlays, extraPlayValueBonus,
} = require("../../../src/core/turnSimCandidates");
const { extractDirectSpellDamage } = require("../../../src/core/cardNormalize");
const { signatureOf } = require("../../../src/core/lineComparator");
const { stepSubject } = require("../../../src/core/planStepReuser");
const runner = require("../index");

/** 90. AOE 清场先于随机分配伤害 + 清场后释放随从打脸。 */

const ROOT = path.join(__dirname, "../../..");
const TI = new Map([
  ["EX1_277", "造成$3点伤害，随机分配到所有敌人身上。"],
  ["TIME_855", "对一个敌人造成$3点伤害，并随机对两个其他敌人造成$2点伤害。"],
  ["CS2_028", "对所有敌方随从造成$2点伤害，并使其<b>冻结</b>。"],
  ["CS2_032", "对所有敌方随从造成$4点伤害。"],
  ["CS2_025", "对所有敌方随从造成$1点伤害。"],
  ["CATA_489", "<b>裂变</b> 造成$4点伤害。对所有敌人造成$2点伤害。@造成$4点伤害。对所有敌人造成$2点伤害。"],
  ["CATA_489t", "<b>已裂变</b> 造成$4点伤害。"],
  ["CATA_489t2", "<b>已裂变</b> 对所有敌人造成$2点伤害。"],
  ["CFM_623", "随机对敌人发射三枚飞弹，每枚飞弹造成$3点伤害。"],
  ["CFM_065", "对所有随从造成$2点伤害。"],
  ["CS2_062", "对所有角色造成$3点伤害。"],
  ["CS2_029", "造成$6点伤害。"],
  ["CS2_142", "法术伤害+1"],
  ["CS2_023", "冻结任何受到该随从伤害的角色。"],
  ["GIL_531", "嘲讽，战吼：随机将一张萨满祭司法术牌置入你的手牌。"],
  ["CS2_182", ""],
]);

function testSizes() {
  const budget = [
    ["src/core/cardNormalize.js", 10500],
    ["src/core/turnOrderRules.js", 15500],
    ["src/core/turnSimCandidates.js", 15500],
    ["src/core/fallbackSteps.js", 15500],
    ["scripts/replay/sections/90-aoe-before-random-split.js", 15500],
  ];
  for (const [rel, max] of budget) {
    const p = path.join(ROOT, rel);
    const bytes = fs.statSync(p).size;
    assert(bytes <= max, `${rel} 应 <= ${max} B，实际 ${bytes}`);
    const src = fs.readFileSync(p, "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${rel} 不应依赖 electron`);
  }
  assert(runner.listSections().some((f) => f.startsWith("90-")), "第 90 节未被自动发现");
  console.log("  [PASS] 体积 / 零 Electron / 自动发现");
}

function testClassification() {
  const dd = (id, type = "S") => extractDirectSpellDamage({ cardId: id, type }, TI);
  const barrage = dd("TIME_855");
  assert.strictEqual(barrage.baseDamage, 3);
  assert.strictEqual(barrage.isAoeDamage, true, "奥术弹幕应标记为确定性 AOE");
  assert.strictEqual(barrage.aoeDamage, 2);
  assert.strictEqual(barrage.isRandomSplitDamage, false, "奥术弹幕不是随机分配伤害");
  assert.strictEqual(barrage.randomSplit, false);
  assert.strictEqual(barrage.canFace, true);

  const missiles = dd("CORE_EX1_277");
  assert.strictEqual(missiles.baseDamage, 3);
  assert.strictEqual(missiles.isAoeDamage, false);
  assert.strictEqual(missiles.isRandomSplitDamage, true, "奥术飞弹应标记为随机分配");
  assert.strictEqual(missiles.randomSplit, true);
  assert.strictEqual(missiles.needsEmptyBoard, true);
  assert.strictEqual(extractDirectSpellDamage({ cardId: "EX1_277", name: "奥术飞弹", type: "S" }, null).randomSplit, true);

  const blizzard = dd("CS2_028");
  assert.deepStrictEqual([blizzard.baseDamage, blizzard.isAoeDamage, blizzard.aoeDamage, blizzard.canFace], [2, true, 2, false]);
  const flamestrike = dd("CS2_032");
  assert.deepStrictEqual([flamestrike.isAoeDamage, flamestrike.aoeDamage, flamestrike.canFace], [true, 4, false]);
  const arcaneExplosion = dd("CS2_025");
  assert.deepStrictEqual([arcaneExplosion.isAoeDamage, arcaneExplosion.aoeDamage], [true, 1]);

  const flow = dd("CATA_489");
  assert.deepStrictEqual([flow.baseDamage, flow.aoeDamage, flow.isAoeDamage, flow.isRandomSplitDamage, flow.fission], [4, 2, true, false, true]);
  const flowCopy = dd("CATA_489t");
  assert.strictEqual(flowCopy.isAoeDamage, false, "仅直伤段的裂变复制体不应标 AOE");
  const flowCopyAoe = dd("CATA_489t2");
  assert.deepStrictEqual([flowCopyAoe.isAoeDamage, flowCopyAoe.aoeDamage], [true, 2]);

  const rocket = dd("CFM_623");
  assert.strictEqual(rocket.isRandomSplitDamage, true, "强能奥术飞弹属随机分配");
  assert.strictEqual(dd("CFM_065").isAoeDamage, true, "火山药水属 AOE");
  assert.strictEqual(dd("CS2_062").isAoeDamage, true, "地狱烈焰属 AOE");

  const fire = dd("CS2_029");
  assert.deepStrictEqual([fire.isAoeDamage, fire.isRandomSplitDamage], [false, false], "火球术既非 AOE 也非随机分配");
  console.log("  [PASS] AOE / 随机分配伤害分类（弹幕/飞弹/暴风雪/烈焰风暴/涌流等）");
}

function rawBoard({ mana = 4, hand = [], oppMinions = [], myMinions = [water()] } = {}) {
  return {
    active: true, isMyTurn: true, availableMana: mana, spellPower: 0,
    friendlyHero: { id: 64, cardType: "HERO", health: 30, damage: 0, armor: 0, atk: 0 },
    opponentHero: { id: 66, cardType: "HERO", health: 20, damage: 0, armor: 0, atk: 0 },
    friendlyMinions: myMinions, opponentMinions: oppMinions, friendlyHand: hand, handCount: hand.length,
  };
}
const minion = (id, cardId, name, atk, hp, extra = {}) => ({
  id, cardId, entityName: name, cardType: "MINION", atk, health: hp, damage: 0, ...extra,
});
const spell = (id, cardId, name, cost) => ({
  id, cardId, entityName: name, name, cost, cardType: "SPELL",
});
const water = () => minion(101, "CS2_023", "水元素", 3, 6);
const apprentice = () => minion(201, "GIL_531", "女巫的学徒", 0, 1, { taunt: true });
const missiles = () => spell(301, "EX1_277", "奥术飞弹", 1);
const barrage = () => spell(302, "TIME_855", "奥术弹幕", 3);
const kobold = () => minion(303, "CS2_142", "狗头人地卜师", 2, 2, { cost: 2 });

function runScenario(raw) {
  const tac = evaluateBoard(raw, { cardTextIndex: TI });
  const snap = buildBoardSnapshot(raw, { cardTextIndex: TI });
  const sim = simulateFromTactical(snap, tac, { cardTextIndex: TI });
  const steps = buildFallbackSteps(sim, tac);
  return { tac, snap, sim, steps };
}

function testOrderAndScoring() {
  const raw = rawBoard({ mana: 6, hand: [kobold(), missiles(), barrage()], oppMinions: [apprentice()] });
  const snap = buildBoardSnapshot(raw, { cardTextIndex: TI });
  const ctx = buildOrderContext(snap, { cardTextIndex: TI });
  const p = (name, cardId, cost, type, text, extra = {}) => ({ name, cardId, cost, type, text, ...extra });
  const oldOrder = [
    p("奥术飞弹", "EX1_277", 1, "S", TI.get("EX1_277")),
    p("奥术弹幕", "TIME_855", 3, "S", TI.get("TIME_855")),
    p("狗头人地卜师", "CS2_142", 2, "M", TI.get("CS2_142"), { spellPower: 0 }),
  ];
  const ordered = orderPlays(oldOrder, ctx);
  assert.deepStrictEqual(
    ordered.map((x) => x.name),
    ["狗头人地卜师", "奥术弹幕", "奥术飞弹"],
    `顺序应为 法强随从 → AOE → 随机分配，实际 ${ordered.map((x) => x.name).join(" → ")}`
  );

  const oldBonus = extraPlayValueBonus([
    p("奥术飞弹", "EX1_277", 1, "S", TI.get("EX1_277")),
    p("奥术弹幕", "TIME_855", 3, "S", TI.get("TIME_855")),
  ], snap, { cardTextIndex: TI });
  const newBonus = extraPlayValueBonus([
    p("奥术弹幕", "TIME_855", 3, "S", TI.get("TIME_855")),
    p("奥术飞弹", "EX1_277", 1, "S", TI.get("EX1_277")),
  ], snap, { cardTextIndex: TI });
  assert(oldBonus < 0 && newBonus > 0, `旧序应重罚、正确序应加分：old=${oldBonus}, new=${newBonus}`);
  assert(newBonus - oldBonus >= 90, "旧序纠正幅度应足够压倒其他微差");
  const taunt3 = minion(205, "CS2_182", "森金持盾卫士", 1, 3, { taunt: true });
  const rawSp = rawBoard({ mana: 6, hand: [kobold(), missiles(), barrage()], oppMinions: [taunt3] });
  const snapSp = buildBoardSnapshot(rawSp, { cardTextIndex: TI });
  const ctxSp = buildOrderContext(snapSp, { cardTextIndex: TI });
  const listSp = [
    p("奥术飞弹", "EX1_277", 1, "S", TI.get("EX1_277")),
    p("奥术弹幕", "TIME_855", 3, "S", TI.get("TIME_855")),
    p("狗头人地卜师", "CS2_142", 2, "M", TI.get("CS2_142"), { spellPower: 0 }),
  ];
  const ordSp = orderRaceSynergyPlays(orderPlays(listSp, ctxSp), TI);
  assert.deepStrictEqual(ordSp.map((x) => x.name), ["狗头人地卜师", "奥术弹幕", "奥术飞弹"]);
  const info = ordSp[0]._aoeOrder;
  assert(info && info.cleared.includes("森金持盾卫士"), "计入法强后 3 血嘲讽应被弹幕清掉");
  assert.strictEqual(info.remainingTaunts, 0);
  assert.strictEqual(info.aoeIndex, 1);
  assert.strictEqual(info.randIndex, 2);
  const withInfo = extraPlayValueBonus(ordSp.slice(1), snapSp, { cardTextIndex: TI });
  assert(withInfo > newBonus, `AOE 清场释放水元素打脸应额外加分：withInfo=${withInfo}, base=${newBonus}`);
  console.log("  [PASS] 法强随从最先 + AOE 先于随机分配 + 旧序重罚 / 清场释放加分");
}

function testOriginalScreenshot() {
  const raw = rawBoard({ hand: [missiles(), barrage()], oppMinions: [apprentice()] });
  const { tac, sim, steps } = runScenario(raw);
  assert(sim && sim.bestLine, "原截图场景应能推演");
  const names = sim.bestLine.plays.map((p) => p.name);
  assert.deepStrictEqual(names, ["奥术弹幕", "奥术飞弹"], `最优路线应为 弹幕→飞弹，实际 ${names.join(" → ")}`);
  const info = sim.bestLine.plays[0]._aoeOrder;
  assert(info && info.cleared.includes("女巫的学徒") && info.remainingTaunts === 0, "弹幕应清掉 0/1 嘲讽");
  assert(info.aoeIndex < info.randIndex, "AOE 下标必须早于随机分配");

  const iAoe = steps.indexOf("打出 奥术弹幕");
  const iRand = steps.indexOf("打出 奥术飞弹");
  const iFace = steps.indexOf("水元素 打脸");
  assert(iAoe >= 0 && iRand >= 0, `缺少出牌步骤：${JSON.stringify(steps)}`);
  assert(iAoe < iRand, `AOE 必须先于随机飞弹：${JSON.stringify(steps)}`);
  assert(iFace >= 0, `水元素应直接打脸：${JSON.stringify(steps)}`);
  assert(!steps.some((s) => /白吃|吃掉|撞/.test(s)), `水元素不应再白吃已死嘲讽：${JSON.stringify(steps)}`);
  assert(iAoe < iFace, `打脸应在 AOE 之后：${JSON.stringify(steps)}`);

  // 首帧硬算与缓存复用读取同一顺序；云端签名按牌名多重集，与顺序纠正后一致。
  assert.deepStrictEqual(buildFallbackSteps(sim, tac), steps, "重复计算步骤应完全一致");
  assert.deepStrictEqual(stepSubject(steps[0]), { kind: "play", name: "奥术弹幕" });
  const sig = signatureOf(sim.lines[0]);
  assert.strictEqual(sig, signatureOf({ attack: sim.lines[0].attack, plays: [{ name: "奥术飞弹" }, { name: "奥术弹幕" }] }),
    "云端对比签名应与纠正后的牌序一致");

  // 旧序候选（先飞弹后弹幕）也必须被强制重排为 AOE 在前。
  const snap = buildBoardSnapshot(raw, { cardTextIndex: TI });
  const mkPlay = (c) => ({ name: c.name, cardId: c.cardId, cost: c.cost, type: "S", text: TI.get(c.cardId) });
  const simOld = simulateTurnLines(snap, [
    { id: "old", label: "旧序", plays: [mkPlay(missiles()), mkPlay(barrage())], attack: "trade" },
  ], { cardTextIndex: TI });
  assert.deepStrictEqual(simOld.bestLine.plays.map((p) => p.name), ["奥术弹幕", "奥术飞弹"], "旧序候选应被纠正");
  assert.strictEqual(simOld.bestLine.plays[0]._aoeOrder.aoeIndex, 0);
  console.log("  [PASS] 原截图场景：弹幕 → 飞弹 → 水元素打脸，不再白吃");
}

function testSpellPowerScenario() {
  const raw = rawBoard({ mana: 6, hand: [kobold(), missiles(), barrage()], oppMinions: [apprentice()] });
  const { sim, steps } = runScenario(raw);
  assert.deepStrictEqual(sim.bestLine.plays.map((p) => p.name), ["狗头人地卜师", "奥术弹幕", "奥术飞弹"]);
  const iSp = steps.indexOf("打出 狗头人地卜师");
  const iAoe = steps.indexOf("打出 奥术弹幕");
  const iRand = steps.indexOf("打出 奥术飞弹");
  assert(iSp >= 0 && iAoe > iSp && iRand > iAoe, `应满足 法强随从 → AOE → 随机：${JSON.stringify(steps)}`);
  assert(steps.includes("水元素 打脸") && !steps.some((s) => /白吃/.test(s)), `清场后应打脸：${JSON.stringify(steps)}`);
  console.log("  [PASS] 叠加法强随从：拍法强随从 → 打出 AOE → 打出随机分配伤害法术");
}

function testFallbackCases() {
  // ① 高血量嘲讽：AOE 清不掉但水元素可白吃 → 保留先白吃、后随机飞弹，不越墙打脸。
  const taunt3 = minion(202, "CS2_182", "森金持盾卫士", 1, 3, { taunt: true });
  const high = runScenario(rawBoard({ hand: [missiles(), barrage()], oppMinions: [taunt3] }));
  assert.deepStrictEqual(high.sim.bestLine.plays.map((p) => p.name), ["奥术弹幕", "奥术飞弹"]);
  const highInfo = high.sim.bestLine.plays[0]._aoeOrder;
  assert(highInfo.cleared.length === 0 && highInfo.remainingTaunts === 1, "3 血嘲讽不应被 2 伤弹幕清掉");
  const iEat = high.steps.findIndex((s) => s.includes("白吃"));
  const iMissile = high.steps.indexOf("打出 奥术飞弹");
  assert(iEat >= 0 && iMissile > iEat, `AOE 清不掉时应先白吃后飞弹：${JSON.stringify(high.steps)}`);
  assert(!high.steps.some((s) => /打脸/.test(s)), `嘲讽仍存活不得越墙打脸：${JSON.stringify(high.steps)}`);

  // ② 圣盾嘲讽：AOE 仅破盾不算击杀，嘲讽仍存活 → 不白吃转打脸。
  const shieldTaunt = minion(203, "CS2_182", "圣盾嘲讽", 0, 1, { taunt: true, divineShield: true });
  const shield = runScenario(rawBoard({ hand: [missiles(), barrage()], oppMinions: [shieldTaunt] }));
  const shInfo = shield.sim.bestLine.plays[0]._aoeOrder;
  assert(shInfo.cleared.length === 0 && shInfo.remainingTaunts === 1, "圣盾仅破盾，不得算作击杀");
  assert(!shield.steps.some((s) => /打脸/.test(s)), `圣盾嘲讽存活时不得越墙打脸：${JSON.stringify(shield.steps)}`);

  // ③ 无 AOE：只能先白吃破墙、再打随机飞弹。
  const none = runScenario(rawBoard({ hand: [missiles()], oppMinions: [apprentice()] }));
  const noInfo = none.sim.bestLine.plays[0]._aoeOrder;
  assert(noInfo.hasAoe === false && noInfo.hasRand === true);
  const nEat = none.steps.findIndex((s) => s.includes("白吃"));
  const nMissile = none.steps.indexOf("打出 奥术飞弹");
  assert(nEat >= 0 && nMissile > nEat, `无 AOE 时应先白吃后飞弹：${JSON.stringify(none.steps)}`);
  console.log("  [PASS] 回退场景：高血量/圣盾/无 AOE 保留先白吃后飞弹，嘲讽存活不越墙");
}

module.exports = async function testAoeBeforeRandomSplit() {
  console.log("\n[90] AOE 清场先于随机分配伤害 + 清场后释放随从打脸");
  testSizes();
  testClassification();
  testOrderAndScoring();
  testOriginalScreenshot();
  testSpellPowerScenario();
  testFallbackCases();
};
