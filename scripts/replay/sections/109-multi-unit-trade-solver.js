"use strict";
const assert = require("assert");
const openDb = require("../../../src/core/openCardDb");
const { suggestCoordinatedTrades: S } = require("../../../src/core/multiUnitTradeSolver");
const { suggestBestTrades, MAX_TRADE_SUMMARY_CHARS } = require("../../../src/core/combatSolver");
const CARDS = {
  T_AOE2: { id: "T_AOE2", dbfId: 90001, type: "SPELL", cost: 4, name: "烈焰风暴", text: "对所有敌方随从造成2点伤害。" },
  T_AOE1: { id: "T_AOE1", dbfId: 90002, type: "SPELL", cost: 3, name: "小横扫", text: "对所有随从造成1点伤害。" },
};
function mk({ mana = 0, spellPower = 0, hand = [], friends = [], enemies = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 6,
    displayTurn: 6,
    mana: { avail: mana, max: 10 },
    me: { hp: 30, armor: 0, atk: 0, spellPower, hand, minions: friends, locations: [] },
    opp: { hp: 30, armor: 0, minions: enemies },
    tactical: { hasLethal: false, maxTotalDamage: 0, oppEffectiveHp: 30 },
  };
}
function m(id, atk, hp, extra = {}) {
  return Object.assign({ id, name: `${atk}/${hp}`, atk, hp, rem: 1, canHitFace: true }, extra);
}
function test1() {
  const state = mk({
    friends: [m(1, 4, 5), m(2, 4, 5)],
    enemies: [m(9, 3, 8, { taunt: true })],
  });
  assert.strictEqual(S(state).length, 1);
  const r = S(state)[0];
  assert(r.includes("协同解场") && r.includes("4/5、4/5") && r.includes("敌方嘲讽"), `文案异常：${r}`);
  const three = mk({
    friends: [m(1, 3, 2), m(2, 3, 2), m(3, 3, 2)],
    enemies: [m(9, 2, 8, { taunt: true })],
  });
  assert.strictEqual(S(three).length, 1, "3 个 3 攻应协同击杀 2/8 嘲讽");
}
function test2() {
  // 主力排在前面，仍必须先派最低攻 1/1 破盾，再由 4/5 补刀。
  const state = mk({
    friends: [m(1, 4, 5), m(2, 1, 1)],
    enemies: [m(9, 3, 4, { taunt: true, shield: true })],
  });
  const res = S(state);
  assert.strictEqual(res.length, 1, "破盾+补刀应给 1 条");
  const r = res[0];
  assert(r.includes("先用 1/1 破圣盾") && r.includes("再用 4/5 击杀"), `顺序错误：${r}`);
  assert(r.indexOf("1/1") < r.indexOf("4/5"), "低攻怪必须先破盾");
  assert(r.includes("敌方嘲讽"), "应标明敌方嘲讽");
  // 复生目标：8 血复生实际需 9 点伤害，4+4 不够，多补 1 次伤害才击杀
  const reborn = mk({
    friends: [m(1, 4, 5), m(2, 4, 5)],
    enemies: [m(9, 2, 8, { taunt: true, reborn: true })],
  });
  assert.strictEqual(S(reborn).length, 0, "4+4 打 8 血复生还差 1 伤，不得误报");
  const rebornOk = mk({
    friends: [m(1, 4, 5), m(2, 4, 5), m(3, 1, 1)],
    enemies: [m(9, 2, 8, { taunt: true, reborn: true })],
  });
  assert.strictEqual(S(rebornOk).length, 1, "4+4+1 应击杀 8 血复生嘲讽");
}
function aoeState({ mana = 4, spellPower = 0, shieldHp = 3 } = {}) {
  return mk({
    mana,
    spellPower,
    hand: [{ cardId: "T_AOE2", name: "烈焰风暴", cost: 4 }],
    friends: [m(1, 1, 1)],
    enemies: [
      m(9, 1, shieldHp, { shield: true }),
      m(10, 1, 3),
      m(11, 5, 4),
    ],
  });
}
function test3() {
  // 法强 +1：AOE 伤害 2+1=3，直接打死 1/3 共 1 怪；破盾后可多清 2/3 圣盾怪，共 2 怪。
  const state = aoeState({ mana: 4, spellPower: 1, shieldHp: 3 });
  const res = S(state);
  assert.strictEqual(res.length, 1, "破盾+法强 AOE 应多清 1 怪");
  const r = res[0];
  assert(r.includes("破盾AOE") && r.includes("先用 1/1 破 敌方1/3 圣盾"), `破盾顺序异常：${r}`);
  assert(r.includes("再打 烈焰风暴") && r.includes("共清 2 怪"), `AOE 文案异常：${r}`);
  assert(r.indexOf("破") < r.indexOf("再打"), "必须先破盾再打 AOE");
  // 无法强时伤害 2，圣盾怪 3 血仍不死，不误报
  assert.deepStrictEqual(S(aoeState({ mana: 4, spellPower: 0, shieldHp: 3 })), [], "无法强不该多清");
  // 无圣盾可破时，直接打 AOE 不报破盾
  const noShield = mk({
    mana: 4,
    hand: [{ cardId: "T_AOE2", cost: 4 }],
    friends: [m(1, 1, 1)],
    enemies: [m(9, 1, 3), m(10, 1, 2)],
  });
  assert.deepStrictEqual(S(noShield), [], "无圣盾不应报破盾AOE");
  // 全场 AOE 文本同样识别
  const all = mk({
    mana: 3,
    hand: [{ cardId: "T_AOE1", cost: 3 }],
    friends: [m(1, 2, 2)],
    enemies: [m(9, 1, 1, { shield: true })],
  });
  const allRes = S(all);
  assert.strictEqual(allRes.length, 1, "对所有随从的 AOE 也应识别");
  assert(allRes[0].includes("小横扫") && allRes[0].includes("共清 1 怪"));
}
function test4() {
  const poor = aoeState({ mana: 3, spellPower: 1, shieldHp: 3 });
  assert.deepStrictEqual(S(poor), [], "费用不足 4 打不出 AOE 时不得误报");
  assert.deepStrictEqual(S(aoeState({ mana: 0, spellPower: 5, shieldHp: 3 })), [], "0 费不得误报");
}
function test5() {
  const kill = mk({
    friends: [m(1, 4, 5), m(2, 4, 5)],
    enemies: [m(9, 3, 8, { taunt: true })],
  });
  const out = suggestBestTrades(kill);
  assert(out.includes("协同解场") && out.includes("敌方嘲讽"), `端到端：${out}`);
  assert(out.length <= MAX_TRADE_SUMMARY_CHARS, `超长 ${out.length}`);
  const aoe = suggestBestTrades(aoeState({ mana: 4, spellPower: 1, shieldHp: 3 }));
  assert(aoe.includes("破盾AOE") && aoe.includes("共清 2 怪"), `端到端AOE：${aoe}`);
  assert(aoe.length <= MAX_TRADE_SUMMARY_CHARS, "AOE 文案超长");
}
function test6() {
  const bad = [
    undefined,
    null,
    {},
    { me: {}, opp: {} },
    { me: { minions: [null, { atk: "x" }], hand: [null, { cardId: null }] }, opp: { minions: [null] }, mana: null },
    { friendlyMinions: [{}], opponentMinions: [{}], friendlyHand: [null] },
    { active: false, me: { minions: [m(1, 4, 5), m(2, 4, 5)] }, opp: { minions: [m(9, 3, 8, { taunt: true })] } },
  ];
  for (const s of bad) {
    let r;
    assert.doesNotThrow(() => {
      r = S(s);
    });
    assert(Array.isArray(r) && r.length === 0, `畸形输入：${JSON.stringify(s)}`);
  }
  assert.deepStrictEqual(
    S(mk({ friends: [m(1, 4, 5), m(2, 4, 5)], enemies: [m(9, 3, 8, { taunt: true })] }), { maxSuggestions: 0 }),
    [],
    "maxSuggestions=0 应返回 []"
  );
  const throwingDb = {
    getCardMeta() {
      throw new Error("boom");
    },
  };
  let safe;
  assert.doesNotThrow(() => {
    safe = S(aoeState({ mana: 4, spellPower: 1, shieldHp: 3 }), { db: throwingDb });
  });
  assert.deepStrictEqual(safe, [], "db 抛错应返回 []");
}
module.exports = async function testMultiUnitTradeSolver() {
  console.log("\n=== 109. 多单位协同解场 / 破盾+AOE 断言 ===");
  openDb.setOpenDbIndex({ _meta: { count: Object.keys(CARDS).length }, cards: CARDS });
  try {
    test1();
    test2();
    test3();
    test4();
    test5();
    test6();
  } finally {
    openDb.setOpenDbIndex(null);
  }
  console.log("  [PASS] 协同N换1 + 圣盾破盾顺序 + 法强破盾AOE + 费用不足不误报 + 端到端 + 畸形输入兜底");
};
