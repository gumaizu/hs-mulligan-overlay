"use strict";

// 141. unitState 单点词条/随从状态判定与三评估器复用边界回归。
const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const unitState = require("../../../src/core/unitState");
const { evaluateBurnClock } = require("../../../src/core/burnClockEvaluator");
const { assessSurvivalThreat } = require("../../../src/core/survivalGuard");
const { evaluateCandidateHorizon } = require("../../../src/core/oppClapbackEvaluator");

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;
const { hpOf, isAlive, hasShield, isActiveTaunt, attackCount, canUnitAttackNow } = unitState;

function testModuleGuards() {
  const caps = [
    ["src/core/unitState.js", 2500],
    ["src/core/burnClockEvaluator.js", 10200],
    ["src/core/survivalGuard.js", 6500],
    ["src/core/oppClapbackEvaluator.js", 9500],
  ];
  for (const [rel, cap] of caps) {
    const abs = path.join(ROOT, rel);
    const sz = fs.statSync(abs).size;
    assert(sz <= cap, `${rel} (${sz}) > ${cap}`);
    const src = fs.readFileSync(abs, "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src) && !/\bnew\s+BrowserWindow\b/.test(src), `${rel} electron`);
    if (rel !== "src/core/unitState.js") {
      assert(src.includes('require("./unitState")'), `${rel} should reuse unitState`);
    }
  }
  assert.deepStrictEqual(
    Object.keys(unitState).sort(),
    ["attackCount", "canUnitAttackNow", "hasShield", "hpOf", "isActiveTaunt", "isAlive"]
  );
}

function testUnitStateBoundaries() {
  // hpOf / isAlive
  eq(hpOf({ hp: 4 }), 4);
  eq(hpOf({ health: 6, damage: 2 }), 4);
  eq(hpOf({ health: 5, damage: 5 }), 0);
  eq(hpOf(null), 0);
  eq(hpOf({}), 0);
  eq(isAlive({ hp: 3 }), true);
  eq(isAlive({ health: 5, damage: 4 }), true);
  eq(isAlive({ hp: 0 }), false);
  eq(isAlive({ health: 3, damage: 3 }), false);
  eq(isAlive({ hp: 4, dead: true }), false);
  eq(isAlive(null), false);

  // 圣盾
  eq(hasShield({ shield: true }), true);
  eq(hasShield({ divineShield: true }), true);
  eq(hasShield({ shield: false, divineShield: 0 }), false);
  eq(hasShield(null), false);

  // 潜行嘲讽 / 休眠嘲讽 / 死亡嘲讽
  eq(isActiveTaunt({ taunt: true, hp: 5 }), true);
  eq(isActiveTaunt({ taunt: true, stealth: true, hp: 5 }), false);
  eq(isActiveTaunt({ taunt: true, dormant: true, hp: 5 }), false);
  eq(isActiveTaunt({ taunt: true, stealth: true, dormant: true, hp: 5 }), false);
  eq(isActiveTaunt({ taunt: true, hp: 0 }), false);
  eq(isActiveTaunt({ taunt: true, dead: true, hp: 5 }), false);
  eq(isActiveTaunt({ hp: 5 }), false);

  // 超级风怒 / 风怒 / 普通
  eq(attackCount({ megaWindfury: true }), 4);
  eq(attackCount({ windfury: 3 }), 4);
  eq(attackCount({ windfury: 4 }), 4);
  eq(attackCount({ windfury: true }), 2);
  eq(attackCount({ windfury: 1 }), 2);
  eq(attackCount({ windfury: 0 }), 1);
  eq(attackCount({}), 1);
  eq(attackCount(null), 1);

  // 冰冻 / 禁攻 / 休眠 / 疲惫 / canAttack===false / 0攻
  eq(canUnitAttackNow({ atk: 3, hp: 3 }), true);
  eq(canUnitAttackNow({ attack: 2, health: 3, damage: 1 }), true);
  eq(canUnitAttackNow({ atk: 0, hp: 3 }), false);
  eq(canUnitAttackNow({ atk: -1, hp: 3 }), false);
  eq(canUnitAttackNow({ atk: 3, hp: 3, frozen: true }), false);
  eq(canUnitAttackNow({ atk: 3, hp: 3, dormant: true }), false);
  eq(canUnitAttackNow({ atk: 3, hp: 3, cantAttack: true }), false);
  eq(canUnitAttackNow({ atk: 3, hp: 3, exhausted: true }), false);
  eq(canUnitAttackNow({ atk: 3, hp: 3, canAttack: false }), false);
  eq(canUnitAttackNow({ atk: 3, hp: 0 }), false);
}

function testEvaluatorConsistency() {
  // survivalGuard: 敌方超级风怒 x4 生效，冰冻/禁攻/休眠为 0；我方潜行嘲讽/休眠嘲讽不挡刀，圣盾嘲讽吸收 hp+minHit
  const svHidden = assessSurvivalThreat({
    me: {
      hp: 12,
      armor: 0,
      minions: [
        { taunt: true, hp: 6, stealth: true },
        { taunt: true, hp: 6, dormant: true },
      ],
    },
    opp: {
      hp: 30,
      minions: [
        { atk: 3, hp: 4, megaWindfury: true },
        { atk: 8, hp: 8, frozen: true },
        { atk: 8, hp: 8, cantAttack: true },
        { atk: 8, hp: 8, dormant: true },
      ],
    },
  });
  eq(svHidden.incomingDamage, 12);
  eq(svHidden.tauntAbsorb, 0);
  eq(svHidden.isThreatened, true);

  const svShield = assessSurvivalThreat({
    me: { hp: 12, armor: 0, minions: [{ taunt: true, hp: 2, divineShield: true }] },
    opp: { hp: 30, minions: [{ atk: 3, hp: 4, megaWindfury: true }] },
  });
  eq(svShield.tauntAbsorb, 5);
  eq(svShield.isThreatened, false);

  // burnClock: 我方超级风怒无视敌方潜行嘲讽/休眠嘲讽，我方冰冻/禁攻/疲惫不计打脸；敌方禁攻不计场攻
  const bc = evaluateBurnClock({
    active: true,
    isMyTurn: true,
    mana: { avail: 4, max: 4 },
    me: {
      hp: 20,
      armor: 0,
      hand: [{ name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }],
      minions: [
        { atk: 2, hp: 3, megaWindfury: true },
        { atk: 5, hp: 5, frozen: true },
        { atk: 5, hp: 5, cantAttack: true },
        { atk: 5, hp: 5, exhausted: true },
      ],
    },
    opp: {
      hp: 14,
      armor: 0,
      minions: [
        { atk: 4, hp: 5, taunt: true, stealth: true, cantAttack: true },
        { atk: 4, hp: 5, taunt: true, dormant: true },
      ],
    },
  });
  eq(bc.oppBoardAttack, 0);
  eq(bc.thisTurnMaxFace, 14);
  eq(bc.active, true);

  // oppClapbackEvaluator: 圣盾随从在非消灭型 AOE 下豁免脆弱计数
  const aoeCtx = {
    oppNextMana: 7,
    oppDeckInference: { remainingKeyCards: [{ name: "烈焰风暴", cardId: "CS2_032", cost: 7, remain: 1 }] },
    cardTextIndex: new Map([["CS2_032", "对所有敌方随从造成4点伤害。"]]),
  };
  const shielded = evaluateCandidateHorizon(
    {
      active: true,
      mana: { avail: 5, max: 5, oppMax: 6 },
      me: { hp: 30, minions: [{ atk: 2, hp: 2, divineShield: true }, { atk: 2, hp: 2 }] },
      opp: { hp: 20, minions: [] },
    },
    { id: "hold", plays: [], metrics: { meHp: 30, oppMinions: 0, oppBoardAtk: 0, meMinions: 2, meBoardAtk: 4, lethal: false } },
    aoeCtx
  );
  eq(shielded.aoeDiscount, 0);
}

module.exports = async function section141() {
  console.log("\n=== 141. unitState 词条状态单点收口与边界回归 ===");
  testModuleGuards();
  testUnitStateBoundaries();
  testEvaluatorConsistency();
  console.log("  [PASS] unitState + 三评估器复用回归通过");
};
