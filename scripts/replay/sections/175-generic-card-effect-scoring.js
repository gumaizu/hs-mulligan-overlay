"use strict";
const assert = require("assert");
const { scoreCardEffects } = require("../../../src/core/turnScoring");
const { extraPlayValueBonus } = require("../../../src/core/turnSimCandidates");

module.exports = async function () {
  const healSpell = { cardId: "TEST_HEAL", name: "未知治疗法术", type: "S", cost: 3, text: "恢复12点生命值。" };
  const armorSpell = { cardId: "TEST_ARMOR", name: "未知叠甲法术", type: "S", cost: 2, text: "获得5点护甲值。" };
  const drawCard = { cardId: "TEST_DRAW", name: "未知过牌", type: "S", cost: 2, text: "抽两张牌。" };

  const fullHpSnap = { me: { hp: 30, armor: 0, hand: [{}, {}] }, opp: { hp: 20, minions: [{ atk: 4, hp: 4 }] } };
  const lowHpSnap = { me: { hp: 12, armor: 0, hand: [{}, {}] }, opp: { hp: 20, minions: [{ atk: 10, hp: 5 }] } };
  const fullHandSnap = { me: { hp: 25, armor: 0, hand: new Array(9).fill({}) }, opp: { hp: 20, minions: [] } };

  // 1) 满血纯回血法术扣分（压过法力利用率，防满血空打回血）
  assert.ok(scoreCardEffects([healSpell], fullHpSnap) < 0, "full HP pure heal should be penalized");
  // 2) 满血叠甲不受惩罚，正常加分
  assert.ok(scoreCardEffects([armorSpell], fullHpSnap) > 0, "full HP armor should score positive");
  // 3) 残血受威胁时回血高分
  assert.ok(scoreCardEffects([healSpell], lowHpSnap) >= 20, "low HP threatened heal should score high");
  // 4) 未知新卡靠文本自动识别 VALUE_CHAIN 加分，手牌快满时不加分防爆牌
  assert.strictEqual(scoreCardEffects([drawCard], fullHpSnap), 5);
  assert.strictEqual(scoreCardEffects([drawCard], fullHandSnap), 0);
  // 5) 已接入 extraPlayValueBonus 链路
  assert.ok(extraPlayValueBonus([healSpell], fullHpSnap) < 0);
  assert.ok(extraPlayValueBonus([drawCard], fullHpSnap) >= 5);

  console.log("  [175] generic-card-effect-scoring OK");
};
