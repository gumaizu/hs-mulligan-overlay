"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const {
  extractSpellDamage, extractDirectSpellDamage,
  hasFissionKeyword, isFissionCopyCard, summarizeFissionCards,
} = require("../../../src/core/cardNormalize");
const { findGuaranteedLethal } = require("../../../src/core/lethalFinder");
const { evaluateBurnClock } = require("../../../src/core/burnClockEvaluator");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { createMyDeckTracker } = require("../../../src/core/myDeckTracker");
const { dbfIdByCardId } = require("../../../src/core/dbfIdMap");
const runner = require("../index");

// 88. 新词条「裂变」：标签/文本识别、直伤与法强提取、7 费确定斩杀与步骤顺序、
// 两回合抢脸复制体伤害（手牌上限 10）、Prompt 新词条合并行、记牌器复制体防误扣。
const ROOT = path.join(__dirname, "../../..");
const CORE = path.join(ROOT, "src/core");
const TI = new Map([
  ["CS2_029", ["火球术", 4, "造成6点伤害。"]],
  ["CATA_489", ["奥术涌流", 4, "<b>裂变</b> 造成$4点伤害。对所有敌人造成$2点伤害。@造成$4点伤害。对所有敌人造成$2点伤害。"]],
  ["CATA_489t", ["奥术涌流", 4, "<b>已裂变</b> 造成$4点伤害。"]],
  ["CATA_489t2", ["奥术涌流", 4, "<b>已裂变</b> 对所有敌人造成$2点伤害。"]],
  ["CATA_134", ["荒林怪圈", 4, "<b>裂变</b> 召唤两个2/2的树人。使你的随从获得“亡语：召唤一个2/2的树人。”@召唤两个2/2的树人。"]],
  ["CATA_485", ["激寒急流", 1, "造成$2点伤害。随机对一个敌方随从造成$1点伤害。"]],
  ["CATA_EVENT_401", ["坑道地卜师", 3, "<b>预备</b>。<b>法术伤害+1</b>"]],
  ["CORE_EX1_012", ["血法师萨尔诺斯", 2, "<b>法术伤害+1</b>"]],
]);

function snap(over = {}) {
  const b = {
    active: true, isMyTurn: true, turn: 7, displayTurn: 7, mana: { avail: 7, max: 7, oppMax: 7 },
    me: { hp: 24, armor: 0, atk: 0, rem: 0, spellPower: 0, hand: [], minions: [], weapon: null, heroPower: null },
    opp: { hp: 12, armor: 0, minions: [], weapon: null },
  };
  return { ...b, ...over, mana: { ...b.mana, ...(over.mana || {}) }, me: { ...b.me, ...(over.me || {}) }, opp: { ...b.opp, ...(over.opp || {}) } };
}

const bloodMage = () => ({ name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", atk: 1, hp: 1, rem: 0 });
const flow = (cost = 4) => ({ name: "奥术涌流", cardId: "CATA_489", type: "S", cost });
const sleet = () => ({ name: "激寒急流", cardId: "CATA_485", type: "S", cost: 1 });

function testSizes() {
  const budget = [
    ["src/core/cardNormalize.js", 10500], ["src/core/lethalFinder.js", 14500], ["src/core/burnClockEvaluator.js", 10200],
    ["src/core/promptContextPacker.js", 13600], ["src/core/myDeckTracker.js", 9200], ["scripts/replay/sections/88-fission-keyword-and-lethal.js", 15500],
  ];
  for (const [rel, max] of budget) {
    const p = path.join(ROOT, rel), bytes = fs.statSync(p).size;
    assert(bytes <= max, `${rel} <= ${max} B, actual ${bytes}`);
    if (rel.endsWith(".js")) {
      assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(p, "utf8")), `${rel} no electron`);
    }
  }
  assert(runner.listSections().some((f) => f.startsWith("88-")), "88 not discovered");
  console.log("  [PASS] size / electron / discovery");
}

function testKeywordAndExtraction() {
  assert.strictEqual(hasFissionKeyword({ cardId: "CATA_489" }, TI), true);
  assert.strictEqual(hasFissionKeyword({ tags: [[4239, 1]] }), true);
  assert.strictEqual(hasFissionKeyword({ tags: { 4239: 1 } }), true);
  assert.strictEqual(hasFissionKeyword({ fission: true }), true);
  assert.strictEqual(hasFissionKeyword({ cardId: "CS2_029" }, TI), false);
  assert.strictEqual(hasFissionKeyword({ cardId: "CATA_489t" }, TI), false, "copy text starts with 已裂变 not 裂变");
  assert.strictEqual(hasFissionKeyword(null), false);

  assert.strictEqual(isFissionCopyCard({ cardId: "CATA_489t" }, TI), true);
  assert.strictEqual(isFissionCopyCard({ cardId: "CATA_489t2" }, TI), true);
  assert.strictEqual(isFissionCopyCard({ tags: [[4240, 1]] }), true);
  assert.strictEqual(isFissionCopyCard({ text: "<b>已裂变</b> 造成4点伤害。" }), true);
  assert.strictEqual(isFissionCopyCard({ cardId: "CATA_489", fissionCopy: true }), true);
  assert.strictEqual(isFissionCopyCard({ cardId: "CATA_489" }, TI), false);
  assert.strictEqual(isFissionCopyCard({ cardId: "CS2_029" }, TI), false);

  const d = extractDirectSpellDamage({ cardId: "CATA_489", type: "S" }, TI);
  assert.deepStrictEqual([d.baseDamage, d.damage, d.canFace, d.fission, d.splitCount, d.splitCost, d.fissionCopyDamage], [4, 6, true, true, 2, 4, 6]);
  assert.deepStrictEqual(d.fissionCopyDamages, [4, 2]);
  const discounted = extractDirectSpellDamage({ cardId: "CATA_489", type: "S", cost: 3 }, TI);
  assert.strictEqual(discounted.splitCost, 3, "splitCost follows current card cost");
  const t = extractDirectSpellDamage({ cardId: "CATA_489t", type: "S" }, TI);
  assert.deepStrictEqual([t.baseDamage, t.damage, t.canFace, t.fission, t.fissionCopy], [4, 4, true, true, true]);
  const t2 = extractDirectSpellDamage({ cardId: "CATA_489t2", type: "S" }, TI);
  assert.deepStrictEqual([t2.baseDamage, t2.damage, t2.canFace, t2.fissionCopy], [2, 2, true, true]);
  const fire = extractDirectSpellDamage({ cardId: "CORE_CS2_029", type: "S" }, TI);
  assert.deepStrictEqual(fire, { baseDamage: 6, damage: 6, canFace: true, randomSplit: false, needsEmptyBoard: false, isAoeDamage: false, aoeDamage: 0, isRandomSplitDamage: false });

  assert.strictEqual(extractSpellDamage({ name: "裂变法强", type: "M", text: "<b>裂变</b>。<b>法术伤害+1</b>" }), 1);
  assert.strictEqual(extractSpellDamage({ cardId: "CORE_EX1_012", type: "M" }, TI), 1);

  const sum = summarizeFissionCards(snap({
    me: {
      hand: [flow(), { name: "奥术涌流", cardId: "CATA_489t", type: "S", cost: 4 }, { name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }],
      minions: [{ name: "荒林怪圈", cardId: "CATA_134", type: "S", cost: 4 }],
    },
  }), TI);
  assert.deepStrictEqual([sum.count, sum.copyCount, sum.hand.length, sum.board.length], [3, 1, 2, 1]);
  assert.strictEqual(sum.hand[0].copy, false);
  assert.strictEqual(sum.hand[1].copy, true);
  assert.strictEqual(sum.board[0].copy, false);
  const none = summarizeFissionCards(snap({ me: { hand: [{ name: "火球术", cardId: "CS2_029", cost: 4 }] } }), TI);
  assert.deepStrictEqual([none.count, none.copyCount], [0, 0]);
  console.log("  [PASS] fission keyword / copy tag / damage & spell power extraction");
}

function testLethalAndOrder() {
  // 7 费：场上法强+1，折扣后的奥术涌流(3) + 激寒急流(1)。旧逻辑只算 7+3=10，漏算复制体。
  const seven = snap({
    mana: { avail: 7, max: 7 },
    me: { hand: [flow(3), sleet()], minions: [bloodMage()] },
    opp: { hp: 12 },
  });
  const r = findGuaranteedLethal(seven, { cardTextIndex: TI });
  assert(r && r.lethal === true, "7 mana fission lethal missed");
  assert.strictEqual(r.totalDamage, 15, `expected 15 actual ${r.totalDamage}`);
  assert.strictEqual(r.remainingMana, 0);
  assert.strictEqual(r.steps[0], "打出 奥术涌流");
  assert(r.steps.includes("打出 奥术涌流(已裂变)"), `copy step missing: ${JSON.stringify(r.steps)}`);
  assert(r.steps.includes("打出 激寒急流"));
  assert(r.steps.indexOf("打出 奥术涌流") < r.steps.indexOf("打出 奥术涌流(已裂变)"), "must trigger fission before copy spell");

  const plain4 = snap({ mana: { avail: 4, max: 4 }, me: { hand: [flow(4)] }, opp: { hp: 6 } });
  const r4 = findGuaranteedLethal(plain4, { cardTextIndex: TI });
  assert(r4 && r4.lethal === true && r4.totalDamage === 6, "4 mana combined fission still 6");

  // 手牌上限 10：满手时只能再容纳 1 张复制体。
  const fullHand = [flow(3), ...Array.from({ length: 9 }, (_, i) => ({ name: `占位${i}`, cardId: `X_${i}`, type: "M", cost: 9 }))];
  const full = snap({ mana: { avail: 9, max: 9 }, me: { hand: fullHand, minions: [bloodMage()] }, opp: { hp: 15 } });
  assert.strictEqual(findGuaranteedLethal(full, { cardTextIndex: TI }), null, "hand cap 10 limits copies");
  const room = snap({ mana: { avail: 9, max: 9 }, me: { hand: [flow(3)], minions: [bloodMage()] }, opp: { hp: 15 } });
  const rr = findGuaranteedLethal(room, { cardTextIndex: TI });
  assert(rr && rr.lethal === true && rr.totalDamage === 15, `roomy hand should reach 15 actual ${rr && rr.totalDamage}`);

  // 已有真实复制体在手时不重复生成合成复制体动作。
  const withCopies = snap({
    mana: { avail: 8, max: 8 },
    me: { hand: [flow(3), { name: "奥术涌流", cardId: "CATA_489t", type: "S", cost: 3 }], minions: [bloodMage()] },
    opp: { hp: 12 },
  });
  const rc = findGuaranteedLethal(withCopies, { cardTextIndex: TI });
  assert(rc && rc.lethal === true, "real copies in hand should still count");
  assert.strictEqual(rc.steps.filter((s) => s.includes("已裂变")).length, 1, `no duplicate synthetic copy: ${JSON.stringify(rc.steps)}`);
  console.log("  [PASS] 7-mana lethal / step order / hand cap / real copies");
}

function testBurnClock() {
  const one = snap({
    turn: 6, mana: { avail: 4, max: 4, oppMax: 4 },
    me: { hp: 26, hand: [flow(3)], minions: [bloodMage()] },
    opp: { hp: 24 },
  });
  const bc = evaluateBurnClock(one, { cardTextIndex: TI });
  assert.strictEqual(bc.twoTurnTotalDamage, 15, `fission copies should add two-turn damage: ${bc.twoTurnTotalDamage}`);
  assert.strictEqual(bc.thisTurnMaxFace, 7);
  assert.deepStrictEqual([bc.burnHandCount, bc.burnHandBase], [1, 6]);

  const fullHand = [flow(3), ...Array.from({ length: 9 }, (_, i) => ({ name: `占位${i}`, cardId: `X_${i}`, type: "M", cost: 9 }))];
  const capped = snap({
    turn: 6, mana: { avail: 4, max: 4, oppMax: 4 },
    me: { hp: 26, hand: fullHand, minions: [bloodMage()] },
    opp: { hp: 24 },
  });
  const bcFull = evaluateBurnClock(capped, { cardTextIndex: TI });
  assert.strictEqual(bcFull.twoTurnTotalDamage, 12, `hand cap should limit copies: ${bcFull.twoTurnTotalDamage}`);
  assert(bcFull.twoTurnTotalDamage < bc.twoTurnTotalDamage);
  console.log("  [PASS] burn clock copy damage / hand cap 10");
}

function testPromptAndTracker() {
  const onlyFission = snap({ me: { hand: [flow(4)] } });
  const b1 = packEnrichedPromptBlocks(onlyFission, null, { cardTextIndex: TI });
  assert(b1.prepare.startsWith("【新词条】裂变："), `fission line: ${b1.prepare}`);
  assert(b1.prepare.includes("奥术涌流") && b1.prepare.includes("当前1张"));
  assert(b1.lines.includes(b1.prepare) && b1.text.includes("【新词条】裂变："));

  const both = snap({ me: { hand: [flow(4), { name: "坑道地卜师", cardId: "CATA_EVENT_401", type: "M", cost: 3 }] } });
  const b2 = packEnrichedPromptBlocks(both, null, { cardTextIndex: TI });
  assert(b2.prepare.startsWith("【新词条】预备："), `merged line: ${b2.prepare}`);
  assert(b2.prepare.includes("｜裂变："), "both keywords should be merged with ｜");
  assert.strictEqual(b2.prepare.split("【新词条】").length - 1, 1, "single merged keyword line");
  assert.strictEqual(b2.text.split("【新词条】").length - 1, 1);

  const dirty = snap({ me: { hand: [{ name: "奥术#5822", cardId: "CATA_489", type: "S", cost: 4 }] } });
  const b3 = packEnrichedPromptBlocks(dirty, null, { cardTextIndex: TI });
  assert(b3.prepare.includes("玩家") && !b3.prepare.includes("5822"), "fission line must sanitize");

  const plain = snap({ me: { hand: [{ name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }] } });
  const b4 = packEnrichedPromptBlocks(plain, null, { cardTextIndex: TI });
  assert.strictEqual(b4.prepare, "");
  assert(!b4.text.includes("【新词条】"));

  function varint(n) {
    const out = [];
    let v = Math.floor(n);
    do { let b = v & 127; v = Math.floor(v / 128); out.push(b | (v ? 128 : 0)); } while (v);
    return out;
  }
  function encodeDeck(entries) {
    const ones = entries.filter((e) => e.count === 1), twos = entries.filter((e) => e.count === 2), many = entries.filter((e) => e.count > 2);
    const bytes = [...varint(0), ...varint(1), ...varint(1), ...varint(1), ...varint(dbfIdByCardId("BE_009"))];
    for (const sec of [ones, twos]) { bytes.push(...varint(sec.length)); for (const e of sec) bytes.push(...varint(e.dbf)); }
    bytes.push(...varint(many.length));
    for (const e of many) bytes.push(...varint(e.dbf), ...varint(e.count));
    return Buffer.from(bytes).toString("base64");
  }
  const code = encodeDeck([{ dbf: dbfIdByCardId("CATA_489"), count: 2 }, { dbf: dbfIdByCardId("BE_009"), count: 1 }]);
  const tracker = createMyDeckTracker();
  assert(tracker.setDeckCode(code), "deck code should decode");
  const ctx = { cardTextIndex: TI };
  const deckSnap = (hand, cards = []) => ({ active: true, player: { deckCount: 24, cards }, boardSnapshot: { me: { hand, minions: [] } }, ledger: { myPlayed: [] } });
  const remainOf = (res) => (res.cards.find((c) => c.cardId === "CATA_489") || { remainCopies: 0 }).remainCopies;

  assert.strictEqual(remainOf(tracker.sync(deckSnap([]), ctx)), 2);
  const copies = tracker.sync(deckSnap([
    { cardId: "CATA_489", name: "奥术涌流" },
    { cardId: "CATA_489t", name: "奥术涌流" },
    { cardId: "CATA_489t2", name: "奥术涌流" },
  ]), ctx);
  assert.strictEqual(remainOf(copies), 1, "fission copies must not deduct extra deck copies");
  assert(!copies.cards.some((c) => /^CATA_489t/.test(c.cardId)), "copies must not enter deck list");

  const marked = tracker.sync(deckSnap([{ cardId: "CATA_489", name: "奥术涌流", fissionCopy: true }]), ctx);
  assert.strictEqual(remainOf(marked), 2, "fission derivative marker without created:true must not deduct");

  const rows = tracker.sync(deckSnap([{ cardId: "CATA_489", name: "奥术涌流" }], [
    { cardId: "CATA_489", inDeckCount: 1 },
    { cardId: "CATA_489", inDeckCount: 0, fissionCopy: true },
  ]), ctx);
  assert.strictEqual(remainOf(rows), 1, "fission copy row must not overwrite original remaining count");

  const over = tracker.sync(deckSnap([{ cardId: "CATA_489", name: "奥术涌流", count: 5 }]), ctx);
  assert.strictEqual(remainOf(over), 0, "excess copies over deck list limit must not go negative");
  console.log("  [PASS] prompt keyword line / myDeckTracker fission copy guard");
}

module.exports = async function testFissionKeywordAndLethal() {
  console.log("\n=== 88. 裂变词条识别 / 裂变斩杀与步骤顺序 / Prompt 与记牌器防误扣断言 ===");
  testSizes();
  testKeywordAndExtraction();
  testLethalAndOrder();
  testBurnClock();
  testPromptAndTracker();
  console.log("  [PASS] 88 done");
};
