"use strict";

// 145. 收紧 local_short：剧毒/节奏盘面禁止 0 模型短路，必杀/空场/简单交换仍保留短路。
const assert = require("assert");
const { shortCircuitReason, shouldGuardContestedBoard } = require("../../../src/core/judgeMode");
const runner = require("../index");

const eq = assert.strictEqual;
const snapOf = (myMinions, oppMinions, extra = {}) => ({
  active: true,
  isMyTurn: true,
  mana: { avail: 4, max: 4 },
  me: { hp: 30, hand: [{ cardId: "A", cost: 2 }], minions: myMinions },
  opp: { hp: 30, minions: oppMinions },
  ...extra,
});
const m = (id, atk, hp, x = {}) => ({ entityId: id, attack: atk, health: hp, damage: 0, ...x });

module.exports = async function section145() {
  assert(runner.listSections().some((f) => f.startsWith("145-")), "第 145 节未发现");
  const noDiv = { alternative: null };

  // 剧毒随从：任意一边存在剧毒/venomous 且双方都有随从 -> 不走 no_divergence 短路
  const poisonOpp = snapOf([m(1, 5, 5)], [m(2, 1, 1, { poisonous: true })]);
  eq(shouldGuardContestedBoard({ boardSnapshot: poisonOpp }), true);
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: poisonOpp }), "");

  const venomMe = snapOf([m(1, 1, 2, { venomous: true })], [m(2, 6, 6)]);
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: venomMe }), "");

  // 必杀仍然优先短路，不被剧毒拦截
  eq(shortCircuitReason({ tactical: { hasLethal: true }, lineCompare: noDiv, boardSnapshot: poisonOpp }), "lethal");

  // 节奏盘面：>=2 vs >=2 且我方有可动随从 + 对方有嘲讽/圣盾 -> 不走短路
  const tauntBoard = snapOf([m(1, 3, 3), m(2, 2, 2)], [m(3, 2, 4, { taunt: true }), m(4, 3, 2)]);
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: tauntBoard }), "");

  // 节奏盘面：>=2 vs >=2 且总随从 >= 5（无嘲讽/圣盾） -> 不走短路
  const tempoBoard = snapOf([m(1, 2, 2), m(2, 3, 3), m(3, 1, 1)], [m(4, 2, 3), m(5, 4, 4)]);
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: tempoBoard }), "");

  // 全部冻住/疲劳不可攻击时允许短路
  const exhausted = snapOf(
    [m(1, 2, 2, { exhausted: true }), m(2, 3, 3, { frozen: true })],
    [m(3, 2, 4, { taunt: true }), m(4, 3, 2)]
  );
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: exhausted }), "no_divergence");

  // 简单 1v1 白板 / 单边有怪 / 空场仍保留短路
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: snapOf([m(1, 3, 3)], [m(2, 2, 2)]) }), "no_divergence");
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: snapOf([], [m(2, 1, 1, { poisonous: true })]) }), "no_divergence");
  eq(shortCircuitReason({ lineCompare: noDiv, boardSnapshot: snapOf([], []) }), "no_divergence");

  console.log("  [PASS] 145 judgeMode local_short 剧毒/节奏防短路守卫通过");
};
