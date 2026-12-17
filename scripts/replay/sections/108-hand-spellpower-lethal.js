"use strict";

// 108. 手牌法强随从+幸运币+直伤法术动态斩杀。
const assert = require("assert"), fs = require("fs"), path = require("path");
const openDb = require("../../../src/core/openCardDb");
const { detectHandSpellPowerLethal: D } = require("../../../src/core/handSpellPowerLethal");
const { detectLethal } = require("../../../src/core/combatSolver");
const CARDS = {
  T_SP1: { id: "T_SP1", type: "MINION", cost: 2, name: "狗头人地卜师", text: "法术伤害+1" },
  T_DMG4: { id: "T_DMG4", type: "SPELL", cost: 4, name: "火球术", text: "造成4点伤害。" },
  T_DMG3: { id: "T_DMG3", type: "SPELL", cost: 3, name: "寒冰箭", text: "造成3点伤害。" },
  T_TAUNT: { id: "T_TAUNT", type: "MINION", cost: 2, name: "墙", text: "嘲讽" },
  T_TAUNT_TXT: { id: "T_TAUNT_TXT", type: "MINION", cost: 2, name: "文字墙", text: "嘲讽，无法攻击。" },
  T_RANDOM: { id: "T_RANDOM", type: "SPELL", cost: 1, name: "奥术飞弹", text: "造成3点伤害，随机分配到所有敌人身上。" },
  T_MINION_ONLY: { id: "T_MINION_ONLY", type: "SPELL", cost: 1, name: "惩击", text: "对一个随从造成2点伤害。" },
};

function mk(me, opp) {
  return {
    mana: { avail: me.mana == null ? 0 : me.mana, max: 10 },
    me: Object.assign({ hp: 30, armor: 0, atk: 0, spellPower: 0, minions: [], hand: [], heroPower: null, canHeroAttack: false }, me),
    opp: Object.assign({ hp: 30, armor: 0, minions: [] }, opp),
  };
}

function test1() {
  const r = D(mk({ mana: 6, hand: [{ cardId: "T_SP1", cost: 2 }, { cardId: "T_DMG4", cost: 4 }] }, { hp: 5 }));
  assert.strictEqual(r.hasLethal, true);
  assert.strictEqual(r.totalDamage, 5);
  assert.strictEqual(r.enemyEhp, 5);
  assert.strictEqual(r.spellPowerGain, 1);
  assert.deepStrictEqual(r.steps, ["狗头人地卜师", "火球术"]);
  assert(r.summary.includes("手牌法强斩杀") && r.summary.includes("先下法强(+1)"));
  assert.strictEqual(D(mk({ mana: 4, hand: [{ cardId: "T_DMG4", cost: 4 }] }, { hp: 5 })).hasLethal, false);
}

function test2() {
  const hand = [{ cardId: "GAME_005", name: "幸运币", cost: 0, isCoin: true }, { cardId: "T_SP1", cost: 2 }, { cardId: "T_DMG4", cost: 4 }];
  const r = D(mk({ mana: 5, hand }, { hp: 5 }));
  assert.strictEqual(r.hasLethal, true);
  assert.deepStrictEqual(r.steps, ["幸运币", "狗头人地卜师", "火球术"]);
  assert(r.summary.includes("幸运币 -> 狗头人地卜师 -> 火球术"));
  assert.strictEqual(D(mk({ mana: 5, hand: hand.slice(1) }, { hp: 5 })).hasLethal, false);
}

function test3() {
  const minions = Array.from({ length: 7 }, () => ({ cardId: "DUMMY", atk: 0, hp: 1, rem: 1 }));
  const r = D(mk({ mana: 5, minions, hand: [{ cardId: "T_SP1", cost: 2 }, { cardId: "T_DMG3", cost: 3 }] }, { hp: 5 }));
  assert.strictEqual(r.hasLethal, false);
  assert.strictEqual(r.totalDamage, 3);
  assert(!r.steps.includes("狗头人地卜师"));
}

function test4() {
  const board = [{ cardId: "BIG", atk: 5, hp: 5, rem: 1 }];
  const hand = [{ cardId: "T_SP1", cost: 2 }, { cardId: "T_DMG3", cost: 3 }];
  const tm = { cardId: "T_TAUNT", atk: 1, hp: 3, rem: 1 };
  assert.strictEqual(D(mk({ mana: 5, minions: board, hand }, { hp: 6, minions: [tm] })).hasLethal, false);
  assert.strictEqual(D(mk({ mana: 5, minions: board, hand }, { hp: 6, minions: [{ cardId: "T_TAUNT_TXT", atk: 1, hp: 3 }] })).hasLethal, false);
  const pure = D(mk({ mana: 5, minions: board, hand }, { hp: 4, minions: [tm] }));
  assert.strictEqual(pure.hasLethal, true);
  assert.strictEqual(pure.totalDamage, 4);
  assert.strictEqual(D(mk({ mana: 5, minions: board, hand }, { hp: 9 })).totalDamage, 9);
}

function test5() {
  const s = mk({ mana: 6, hand: [{ cardId: "T_SP1", cost: 2 }, { cardId: "T_DMG4", cost: 4 }] }, { hp: 5 });
  const r = detectLethal(s);
  assert.strictEqual(r.isLethal, true);
  assert.strictEqual(r.source, "hand_spellpower");
  assert.deepStrictEqual(r.steps, ["狗头人地卜师", "火球术"]);
  assert(r.summary.includes("手牌法强斩杀"));
  const t = detectLethal(s, { tactical: { hasLethal: false, maxTotalDamage: 0, oppEffectiveHp: 5 } });
  assert.strictEqual(t.isLethal, true);
  assert.strictEqual(t.source, "hand_spellpower");
}

function test6() {
  for (const s of [null, undefined, {}, { me: {}, opp: {} }, { me: { hand: "x" }, opp: { hp: 5 } }]) {
    const r = D(s);
    assert.strictEqual(r.hasLethal, false);
    assert(Array.isArray(r.steps) && typeof r.summary === "string");
  }
  assert.strictEqual(D(mk({}, { hp: 0 })).hasLethal, false);
  assert.strictEqual(D(mk({}, { hp: -3, armor: 2 })).hasLethal, false);
  const weird = mk({ mana: 10, hand: [null, 42, "x", { cardId: "NO_META", type: "S" }, { cardId: "T_SP1", type: "M" }] }, { hp: 10, minions: [null, 7, { hp: 0, taunt: true }] });
  assert.strictEqual(D(weird).hasLethal, false);
  const ex = D(mk({ mana: 2, hand: [{ cardId: "T_RANDOM", cost: 1 }, { cardId: "T_MINION_ONLY", cost: 1 }] }, { hp: 3 }));
  assert.strictEqual(ex.hasLethal, false);
  assert.strictEqual(ex.totalDamage, 0);
  const hp = D(mk({ mana: 2, hand: [], heroPower: { cardId: "CS2_034", name: "火焰冲击", cost: 2, ready: true } }, { hp: 1 }));
  assert.strictEqual(hp.hasLethal, true);
}

module.exports = async function section108() {
  openDb.setOpenDbIndex({ _meta: { count: Object.keys(CARDS).length }, cards: CARDS });
  try {
    test1(); test2(); test3(); test4(); test5(); test6();
  } finally {
    openDb.setOpenDbIndex(null);
  }
  const mod = path.join(__dirname, "../../../src/core/handSpellPowerLethal.js");
  assert(fs.statSync(mod).size <= 6500);
  assert(fs.statSync(__filename).size <= 7000);
  console.log("  [108] hand-spellpower-lethal OK");
};
