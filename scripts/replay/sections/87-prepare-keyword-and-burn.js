"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { extractSpellDamage, extractDirectSpellDamage, hasPrepareKeyword, summarizePrepareCards } = require("../../../src/core/cardNormalize");
const { findGuaranteedLethal } = require("../../../src/core/lethalFinder");
const { evaluateBurnClock, applyBurnClockAdjustments } = require("../../../src/core/burnClockEvaluator");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const runner = require("../index");

const ROOT = path.join(__dirname, "../../..");
const TI = new Map([
  ["CS2_029", ["火球术", 4, "造成6点伤害。"]],
  ["CS2_024", ["寒冰箭", 2, "造成3点伤害，并使其冻结。"]],
  ["CATA_EVENT_401", ["坑道地卜师", 3, "<b>预备</b>。<b>法术伤害+1</b>"]],
  ["CATA_485", ["激寒急流", 1, "造成$2点伤害。随机对一个敌方随从造成$1点伤害。"]],
  ["CORE_SW_108", ["初始之火", 1, "对一个随从造成$2点伤害。将“传承之火”置入你的手牌。"]],
  ["SW_108t", ["传承之火", 1, "对一个随从造成$2点伤害。"]],
  ["CATA_489", ["奥术涌流", 4, "<b>裂变</b> 造成$4点伤害。对所有敌人造成$2点伤害。@造成$4点伤害。对所有敌人造成$2点伤害。"]],
  ["CATA_584", ["喷发火山", 3, "造成3点伤害，随机分配到所有敌人身上。如果你在本回合中使用过火焰法术牌，再造成3点。"]],
  ["FIR_910", ["灼烧之风", 3, "造成$3点伤害。随机弃掉一张火焰法术牌以再造成$3点。"]],
  ["END_022", ["时光扭曲先知", 1, "受伤时拥有 <b>法术伤害+2</b>。"]],
  ["JAIL_735", ["紫罗兰条令", 7, "<b>预备</b>。召唤一个随从。@<i>（已经就绪！）</i>"]],
  ["JAIL_321", ["机灵的即兴舞者", 5, "<b>预备</b>。战吼：施放过法术则施放奥秘。"]],
  ["CAP_407", ["通缉海报", 2, "发现一张随从牌，使其获得预备。"]],
  ["JAIL_453", ["狱中老鸟", 5, "当你在本牌在你手中时预备，本牌的法力值消耗也会等量减少。"]],
]);

function snap(over = {}) {
  const b = {
    active: true, isMyTurn: true, turn: 5, displayTurn: 5, mana: { avail: 8, max: 8, oppMax: 5 },
    me: { hp: 26, armor: 0, atk: 0, rem: 0, spellPower: 0, hand: [], minions: [], weapon: null, heroPower: null },
    opp: { hp: 10, armor: 0, minions: [], weapon: null },
  };
  return { ...b, ...over, mana: { ...b.mana, ...(over.mana || {}) }, me: { ...b.me, ...(over.me || {}) }, opp: { ...b.opp, ...(over.opp || {}) } };
}

function testSizes() {
  const budget = [
    ["src/core/cardNormalize.js", 10500], ["src/core/lethalFinder.js", 14500],
    ["src/core/burnClockEvaluator.js", 10200], ["src/core/promptContextPacker.js", 13600],
    ["src/main/blunderWiring.js", 15500],
  ];
  for (const [rel, max] of budget) {
    const p = path.join(ROOT, rel), bytes = fs.statSync(p).size;
    assert(bytes <= max, `${rel} <= ${max} B, actual ${bytes}`);
    assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(p, "utf8")), `${rel} no electron`);
  }
  assert(runner.listSections().some((f) => f.startsWith("87-")), "87 not discovered");
  console.log("  [PASS] size/electron/discovery");
}

function testPrepareAndExtract() {
  const prep = (card) => hasPrepareKeyword(card, TI);
  assert.strictEqual(prep({ cardId: "CATA_EVENT_401" }), true);
  assert.strictEqual(prep({ cardId: "JAIL_735" }), true);
  assert.strictEqual(prep({ cardId: "JAIL_321" }), true);
  assert.strictEqual(hasPrepareKeyword({ tags: [[1743, 1]] }), true);
  assert.strictEqual(hasPrepareKeyword({ tags: { 1743: 1 } }), true);
  assert.strictEqual(prep({ cardId: "CAP_407" }), false, "grant prepare is not self prepare");
  assert.strictEqual(prep({ cardId: "JAIL_453" }), false, "prepare trigger is not self prepare");
  assert.strictEqual(prep({ cardId: "CS2_029" }), false);
  assert.strictEqual(hasPrepareKeyword(null), false);

  assert.strictEqual(extractSpellDamage({ cardId: "CATA_EVENT_401", type: "M" }, TI), 1);
  assert.strictEqual(extractSpellDamage({ cardId: "CORE_CATA_EVENT_401", type: "M" }, TI), 1);
  assert.strictEqual(extractSpellDamage({ sp: 1 }), 1);
  assert.strictEqual(extractSpellDamage({ cardId: "END_022", type: "M" }, TI), 0);
  assert.strictEqual(extractSpellDamage({ cardId: "END_022", type: "M", damage: 1 }, TI), 2);
  assert.strictEqual(extractSpellDamage({ cardId: "END_022", type: "M", maxHp: 3, hp: 1 }, TI), 2);

  const dd = (id) => extractDirectSpellDamage({ cardId: id, type: "S" }, TI);
  assert.deepStrictEqual(dd("CORE_CS2_029"), { baseDamage: 6, damage: 6, canFace: true, randomSplit: false, needsEmptyBoard: false, isAoeDamage: false, aoeDamage: 0, isRandomSplitDamage: false });
  const sleet = dd("CATA_485");
  assert.deepStrictEqual([sleet.baseDamage, sleet.damage, sleet.canFace, sleet.randomSplit], [2, 2, true, false]);
  const second = dd("SW_108t");
  assert.deepStrictEqual([second.baseDamage, second.canFace], [2, false]);
  const firstFlame = dd("CORE_SW_108");
  assert.deepStrictEqual([firstFlame.baseDamage, firstFlame.canFace], [2, false]);
  const flow = dd("CATA_489");
  assert.deepStrictEqual([flow.baseDamage, flow.damage, flow.canFace], [4, 6, true]);
  const volcano = dd("CATA_584");
  assert.deepStrictEqual([volcano.baseDamage, volcano.bonusDamage, volcano.randomSplit, volcano.needsEmptyBoard], [3, 3, true, true]);
  const scorch = dd("FIR_910");
  assert.deepStrictEqual([scorch.baseDamage, scorch.bonusDamage], [3, 3]);

  const s = snap({
    me: {
      hand: [
        { cardId: "CATA_EVENT_401", name: "坑道地卜师", cost: 3 },
        { cardId: "CS2_029", name: "火球术", cost: 4 },
        { cardId: "JAIL_735", name: "紫罗兰条令", cost: 2, base: { cost: 7 } },
      ],
      minions: [{ cardId: "JAIL_321", name: "机灵的即兴舞者", cost: 5 }],
    },
  });
  const sum = summarizePrepareCards(s, TI);
  assert.strictEqual(sum.count, 3);
  assert.strictEqual(sum.ready, true);
  assert.strictEqual(sum.hand.length, 2);
  assert.strictEqual(sum.board.length, 1);
  assert.strictEqual(sum.hand.find((x) => x.cardId === "JAIL_735").ready, true);
  assert.strictEqual(sum.hand.find((x) => x.cardId === "CATA_EVENT_401").ready, false);
  const none = summarizePrepareCards(snap({ me: { hand: [{ cardId: "CS2_029", name: "火球术", cost: 4 }] } }), TI);
  assert.deepStrictEqual([none.count, none.ready], [0, false]);
  console.log("  [PASS] prepare & extraction");
}

function testLethal() {
  const combo = snap({
    mana: { avail: 8 },
    me: {
      hand: [
        { name: "坑道地卜师", cardId: "CATA_EVENT_401", type: "M", cost: 3 },
        { name: "激寒急流", cardId: "CATA_485", type: "S", cost: 1 },
        { name: "奥术涌流", cardId: "CATA_489", type: "S", cost: 4 },
      ],
    },
    opp: { hp: 10 },
  });
  const r = findGuaranteedLethal(combo, { cardTextIndex: TI });
  assert(r && r.lethal === true, "prepare sp minion + new burn spells lethal");
  assert.strictEqual(r.spellPower, 1);
  assert.strictEqual(r.totalDamage, 10);
  assert.strictEqual(r.steps[0], "打出 坑道地卜师");
  assert(r.steps.includes("打出 激寒急流") && r.steps.includes("打出 奥术涌流"));

  const second = snap({ mana: { avail: 2 }, me: { hand: [{ name: "传承之火", cardId: "SW_108t", type: "S", cost: 1 }] }, opp: { hp: 2 } });
  assert.strictEqual(findGuaranteedLethal(second, { cardTextIndex: TI }), null, "minion-only cannot face lethal");
  const sleet = snap({ mana: { avail: 1 }, me: { hand: [{ name: "激寒急流", cardId: "CATA_485", type: "S", cost: 1 }] }, opp: { hp: 2, minions: [{ name: "小怪", atk: 1, hp: 1 }] } });
  const rs = findGuaranteedLethal(sleet, { cardTextIndex: TI });
  assert(rs && rs.lethal === true && rs.totalDamage === 2, "sleet main damage can go face");
  const flow = snap({ mana: { avail: 4 }, me: { hand: [{ name: "奥术涌流", cardId: "CATA_489", type: "S", cost: 4 }] }, opp: { hp: 6 } });
  const rf = findGuaranteedLethal(flow, { cardTextIndex: TI });
  assert(rf && rf.lethal === true && rf.totalDamage === 6, "arcane flow 4+2 counted");
  console.log("  [PASS] lethal");
}

function testPrompt() {
  const withPrep = snap({ me: { hand: [{ cardId: "CATA_EVENT_401", name: "坑道地卜师", type: "M", cost: 3 }, { cardId: "CS2_029", name: "火球术", type: "S", cost: 4 }] } });
  const b1 = packEnrichedPromptBlocks(withPrep, null, { cardTextIndex: TI });
  assert(b1.prepare.startsWith("【新词条】预备："), `prepare line: ${b1.prepare}`);
  assert(b1.prepare.includes("坑道地卜师") && b1.prepare.includes("(未就绪)") && b1.prepare.includes("当前1张"));
  assert(b1.lines.includes(b1.prepare) && b1.text.includes("【新词条】预备："));
  const ready = snap({ me: { hand: [{ cardId: "JAIL_735", name: "紫罗兰条令", type: "S", cost: 2, base: { cost: 7 } }] } });
  const b2 = packEnrichedPromptBlocks(ready, null, { cardTextIndex: TI });
  assert(b2.prepare.includes("紫罗兰条令") && b2.prepare.includes("(已就绪)"));
  const dirty = snap({ me: { hand: [{ cardId: "CATA_EVENT_401", name: "坑道#5822", type: "M", cost: 3 }] } });
  const b3 = packEnrichedPromptBlocks(dirty, null, { cardTextIndex: TI });
  assert(b3.prepare.includes("玩家") && !b3.prepare.includes("5822"), "prepare line must sanitize");
  const plain = snap({ me: { hand: [{ cardId: "CS2_029", name: "火球术", type: "S", cost: 4 }] } });
  const b4 = packEnrichedPromptBlocks(plain, null, { cardTextIndex: TI });
  assert.strictEqual(b4.prepare, "");
  assert(!b4.text.includes("【新词条】"));
  console.log("  [PASS] prompt");
}

function testProtect() {
  const hand = [{ name: "火球术", cardId: "CORE_CS2_029", type: "SPELL", cost: 4 }, { name: "寒冰箭", cardId: "CS2_024", type: "SPELL", cost: 2 }];
  const s = snap({
    turn: 5, mana: { avail: 4, max: 5, oppMax: 5 },
    me: { hp: 26, spellPower: 0, heroPower: null, hand, minions: [] },
    opp: { hp: 24, armor: 0, minions: [{ name: "小随从", atk: 2, hp: 2 }], weapon: null },
  });
  const bc = evaluateBurnClock(s, { cardTextIndex: TI, myDeck: { archetypeName: "打脸法" } });
  assert.strictEqual(bc.active, false);
  assert.strictEqual(bc.reason, "两回合伤害不够");
  assert.strictEqual(bc.protectMode, true);
  assert(bc.turnsToDie >= 3);
  const input = [
    { id: "waste", score: 70, plays: [{ name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }], metrics: { oppHp: 24, oppMinions: 0 } },
    { id: "face", score: 50, plays: [{ name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }], metrics: { oppHp: 17 } },
    { id: "board", score: 60, plays: [{ name: "步兵", cardId: "CS2_001", type: "M", cost: 1, atk: 2, hp: 2 }], metrics: { oppHp: 24 } },
  ];
  const out = applyBurnClockAdjustments(input, s, bc);
  const waste = out.find((c) => c.id === "waste");
  assert.deepStrictEqual([waste.burnDelta, waste.burnTag, waste.score], [-16, "直伤护脸", 54]);
  assert.strictEqual(out.find((c) => c.id === "face").burnDelta, 0);
  assert.strictEqual(out.find((c) => c.id === "board").burnDelta, 0);
  assert.strictEqual(input[0].score, 70);

  const mk = (over) => snap({
    turn: 5, mana: { avail: 4, max: 5, oppMax: 5 },
    me: { hp: 26, spellPower: 0, hand, minions: [] },
    opp: { hp: 24, armor: 0, minions: [{ name: "小随从", atk: 2, hp: 2 }], weapon: null },
    ...over,
  });
  const taunt = mk({ opp: { hp: 24, armor: 0, minions: [{ name: "嘲讽墙", atk: 2, hp: 4, taunt: true }], weapon: null } });
  const bcT = evaluateBurnClock(taunt, { cardTextIndex: TI, myDeck: { archetypeName: "打脸法" } });
  assert.strictEqual(applyBurnClockAdjustments([input[0]], taunt, bcT)[0].burnDelta, 0, "taunt target no penalty");
  const dying = mk({ me: { hp: 3, spellPower: 0, hand, minions: [] } });
  const bcD = evaluateBurnClock(dying, { cardTextIndex: TI, myDeck: { archetypeName: "打脸法" } });
  assert.deepStrictEqual([bcD.turnsToDie, bcD.protectMode], [2, false]);
  assert.strictEqual(applyBurnClockAdjustments([input[0]], dying, bcD)[0].burnDelta, 0);
  const oneSpell = mk({ me: { hp: 26, spellPower: 0, hand: [hand[0]], minions: [] } });
  const bcO = evaluateBurnClock(oneSpell, { cardTextIndex: TI, myDeck: { archetypeName: "控制牧" } });
  assert.strictEqual(bcO.protectMode, false);
  assert.strictEqual(applyBurnClockAdjustments([input[0]], oneSpell, bcO)[0].burnDelta, 0);
  console.log("  [PASS] protect");
}

function mkSnap(turn, myHp, oppHp, played = []) {
  return {
    active: true, phase: "IN_GAME", displayTurn: turn,
    boardSnapshot: {
      active: true, displayTurn: turn, isMyTurn: turn % 2 === 1, mana: { avail: 2, max: 2 },
      me: { hp: myHp, armor: 0, minions: [], hand: [] }, opp: { hp: oppHp, armor: 0, minions: [] },
    },
    opponent: { playedCards: played.map((n, i) => ({ cardId: `O_${n}_${i}`, name: n, cost: 3 })), prediction: { best: { archetype: "快攻猎" } } },
  };
}

async function runLossCase(tmp, turns, myHp, oppHp, played, label) {
  let calls = 0;
  const cloud = { configured: true, async generatePostGameReview() { calls += 1; return { ok: true, status: "ready", advice: { summary: "复盘OK", points: [] } }; } };
  const logs = [];
  const state = { cloudClient: cloud, selectedDeckFull: { 卡组原型: "打脸法" }, lastOppArchetype: "快攻猎", cardTextIndex: TI, gameSeq: 1 };
  const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: (m) => logs.push(m) });
  for (let t = 5; t < 5 + turns; t++) {
    loop.onTrackerSnapshot(mkSnap(t, myHp, oppHp, played), { hasLethal: false, lethalSteps: [], playSuggestion: null });
    loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn: t, isCoinCard: false });
  }
  loop.onGameEnd({ result: "loss", turns, fingerprint: `seed:${label}` });
  await new Promise((r) => setTimeout(r, 20));
  return { calls, logs, state };
}

async function testLossReview() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-prep-87-"));
  try {
    const r1 = await runLossCase(tmp, 6, 18, 12, ["血沼迅猛龙", "杀戮命令"], "loss-postgame-1");
    assert(r1.logs.some((l) => l.includes("[blunder] end") && l.includes("status=review:loss_postgame_review")), `status missing: ${r1.logs.join(" | ")}`);
    assert.strictEqual(r1.calls, 1, "loss>=5 without strict blunder must allow cloud review");
    assert.strictEqual(r1.state.lastPostGameReview.reviewReason, "loss_postgame_review");
    assert(r1.logs.some((l) => l.includes("[hindsight]") && l.includes("reason=loss_postgame_review")));
    const r2 = await runLossCase(tmp, 4, 20, 28, [], "short-loss-1");
    assert(r2.logs.some((l) => l.includes("[blunder] end") && l.includes("status=skip:no_strict_blunder")), `short loss status: ${r2.logs.join(" | ")}`);
    assert.strictEqual(r2.calls, 0, "loss<5 without blunder must skip cloud review");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = async function testPrepareKeywordAndBurn() {
  console.log("\n=== 87. 预备词条与新卡直伤法强 / 中期护脸 / 败局保底复盘断言 ===");
  testSizes();
  testPrepareAndExtract();
  testLethal();
  testPrompt();
  testProtect();
  await testLossReview();
  console.log("  [PASS] 87 done");
};
