"use strict";

const { assert } = require("../helpers");
const {
  criticalReasons,
  isCriticalTurn,
  LOW_HP_TRIGGER,
} = require("../../../src/core/criticalTrigger");
const { validatePlan } = require("../../../src/core/planValidator");

/** 53. D87 上半：关键回合判定 + PlanValidator 合法 / 非法拦截。 */

function card(id, name, cost, type = "S", extra = {}) {
  return { id, cardId: `CARD_${id}`, name, cost, type, ...extra };
}

function minion(id, name, atk, hp, extra = {}) {
  return { id, cardId: `MIN_${id}`, name, atk, hp, rem: 1, canHitFace: true, ...extra };
}

function snap({
  mana = 5,
  myHp = 30,
  oppHp = 30,
  hand = [],
  me = [],
  opp = [],
  oppMax = 4,
  active = true,
  isMyTurn = true,
} = {}) {
  return {
    active,
    isMyTurn,
    turn: 6,
    displayTurn: 6,
    mana: { avail: mana, max: 10, oppMax },
    me: {
      hp: myHp,
      armor: 0,
      hand,
      handCount: hand.length,
      minions: me,
      heroPower: { cost: 2, ready: true },
    },
    opp: { hp: oppHp, armor: 0, minions: opp, max: oppMax },
  };
}

const play = (name, extra = {}) => ({ kind: "play", name, ...extra });
const attack = (name, target, extra = {}) => ({
  kind: "attack",
  name,
  target,
  ...extra,
});
const power = () => ({ kind: "hero_power", name: "英雄技能" });

module.exports = async function testCriticalValidator() {
  // 1) 关键回合判定：必杀 / 非我方回合永不进决胜档
  {
    const board = snap({ hand: [card(1, "愤怒", 2)] });
    assert(
      criticalReasons({ boardSnapshot: board, tactical: { hasLethal: true } }).length === 0,
      "本地必杀必须留在 D83 短路，不能升决胜档"
    );
    assert(
      criticalReasons({ boardSnapshot: snap({ isMyTurn: false }) }).length === 0,
      "非我方回合不得误触"
    );
    console.log("  [PASS] 决胜档守门：必杀 / 非我方回合不误触");
  }

  // 2) D86 触发器映射：对手到费 / 我方残血
  {
    const board = snap({ hand: [card(1, "愤怒", 2)], oppMax: 4 });
    const reasons = criticalReasons({
      boardSnapshot: board,
      gamePlan: { triggers: ["对手到5费"] },
    });
    assert(reasons.length > 0 && /触发器/.test(reasons[0]), "对手下回合到 5 费应命中触发器");

    const low = snap({ myHp: 15, hand: [card(1, "愤怒", 2)] });
    assert(
      isCriticalTurn({ boardSnapshot: low, gamePlan: { triggers: ["我方血量≤15"] } }),
      "我方血量触发器应命中"
    );
    console.log("  [PASS] D86 触发器：对手到费 / 我方残血映射");
  }

  // 3) 通用高危：低血线与大回合多牌分歧；普通局面不误触
  {
    const low = snap({ myHp: LOW_HP_TRIGGER, hand: [card(1, "愤怒", 2)] });
    assert(isCriticalTurn({ boardSnapshot: low }), "低血量应进决胜档");

    const hand = [card(1, "A", 1), card(2, "B", 2), card(3, "C", 3)];
    const big = snap({ mana: 8, hand });
    assert(
      isCriticalTurn({ boardSnapshot: big, lineCompare: { alternative: { id: "B" } } }),
      "高费多牌且存在实质分歧应进决胜档"
    );
    assert(
      !isCriticalTurn({ boardSnapshot: snap({ mana: 3, hand: [card(1, "A", 1)] }) }),
      "普通小回合不能误触"
    );
    console.log("  [PASS] 通用高危：残血 / 大回合分歧命中，普通回合不误触");
  }

  // 4) PlanValidator：合法多步序列（出牌 → 随从 → 攻击 → 技能）
  {
    const board = snap({
      mana: 8,
      hand: [card(1, "奥术智慧", 2), card(2, "水元素", 3, "M")],
      me: [minion(21, "迅猛龙先锋", 3, 2)],
    });
    const result = validatePlan({
      boardSnapshot: board,
      actions: [
        play("奥术智慧", { entityId: 1 }),
        play("水元素", { entityId: 2 }),
        attack("迅猛龙先锋", "face", { entityId: 21 }),
        power(),
      ],
    });
    assert(result.ok, `合法序列应通过，实际：${result.reason}`);
    assert(result.steps.length === 4, "合法序列应原样转成 4 步");
    assert(result.steps[0] === "打出 奥术智慧", "出牌步骤文案应为中文命令");
    assert(result.steps[2] === "迅猛龙先锋 攻击 脸", "攻击步骤应写清攻击者与目标");
    console.log("  [PASS] PlanValidator：合法序列（出牌 / 新随从 / 攻击 / 英雄技能）");
  }

  // 5) 硬拦截：不存在 / 重复出牌 / 费用不足 / 随从格子
  {
    const board = snap({
      mana: 2,
      hand: [card(1, "寒冰箭", 2), card(2, "水元素", 3, "M")],
    });
    const cases = [
      {
        actions: [play("火球术")],
        expect: "手牌中没有",
        label: "不存在的牌",
      },
      {
        actions: [play("寒冰箭"), play("寒冰箭")],
        mana: 5,
        expect: "重复出牌",
        label: "同一张实体打两次",
      },
      {
        actions: [play("水元素")],
        expect: "费用不足",
        label: "余额不够",
      },
      {
        actions: [play("水元素")],
        mana: 10,
        me: Array.from({ length: 7 }, (_, i) => minion(30 + i, `怪${i}`, 1, 1)),
        expect: "随从格子已满",
        label: "七格爆满",
      },
    ];
    for (const item of cases) {
      const check = validatePlan({
        boardSnapshot: {
          ...board,
          mana: { ...board.mana, avail: item.mana != null ? item.mana : board.mana.avail },
          me: { ...board.me, minions: item.me || [] },
        },
        actions: item.actions,
      });
      assert(!check.ok, `${item.label}必须被拦`);
      assert(check.reason.includes(item.expect), `${item.label}报错应精确：${check.reason}`);
      assert(check.steps.length === 0, "非法计划不得返回半成品步骤");
    }
    console.log("  [PASS] PlanValidator：不存在 / 重复 / 费用不足 / 七格爆满全部精确拦截");
  }

  // 6) 目标合法性：嘲讽越墙 / 潜行不可指向 / 新随从无冲锋不能打脸
  {
    const taunt = validatePlan({
      boardSnapshot: snap({
        hand: [],
        me: [minion(21, "迅猛龙先锋", 3, 2)],
        opp: [minion(41, "嘲讽卫士", 0, 5, { taunt: true })],
      }),
      actions: [attack("迅猛龙先锋", "face")],
    });
    assert(!taunt.ok && taunt.reason.includes("嘲讽随从，无法直接打脸"), `嘲讽拦截错误：${taunt.reason}`);

    const stealth = validatePlan({
      boardSnapshot: snap({
        hand: [],
        me: [minion(21, "迅猛龙先锋", 3, 2)],
        opp: [minion(42, "潜行刺客", 4, 3, { stealth: true })],
      }),
      actions: [attack("迅猛龙先锋", "潜行刺客")],
    });
    assert(!stealth.ok && stealth.reason.includes("潜行，无法被指向"), `潜行拦截错误：${stealth.reason}`);

    const fresh = validatePlan({
      boardSnapshot: snap({
        mana: 3,
        hand: [card(2, "水元素", 3, "M")],
      }),
      actions: [play("水元素"), attack("水元素", "face")],
    });
    assert(!fresh.ok && fresh.reason.includes("无冲锋，不能打脸"), `新随从打脸拦截错误：${fresh.reason}`);
    console.log("  [PASS] PlanValidator：嘲讽 / 潜行 / 新随从无冲锋全部拦截");
  }

  // 7) 硬币与合法多步计划
  {
    const board = snap({
      mana: 2,
      hand: [card(9, "幸运币", 0, "S", { isCoin: true }), card(1, "奥术智慧", 3)],
      opp: [],
    });
    const withCoin = validatePlan({
      boardSnapshot: board,
      actions: [play("奥术智慧", { useCoin: true })],
    });
    assert(withCoin.ok, `硬币补费应合法：${withCoin.reason}`);
    assert(withCoin.steps.length === 1, "硬币补费只显示目标出牌，不额外占步");

    const legal = validatePlan({
      boardSnapshot: snap({
        mana: 8,
        hand: [card(1, "奥术智慧", 2)],
        me: [minion(21, "迅猛龙先锋", 3, 2)],
      }),
      actions: [play("奥术智慧"), attack("迅猛龙先锋", "face"), power()],
    });
    assert(legal.ok, `完整合法序列应通过：${legal.reason}`);
    assert(legal.steps.join("|").includes("点英雄技能"), "英雄技能要落成中文步骤");
    console.log("  [PASS] PlanValidator：硬币补费与合法三步序列通过");
  }

  // 8) 低血量阈值必须来自台账而不是写死在控制器里
  assert(LOW_HP_TRIGGER === 12, "残血阈值变更必须同步更新决策台账");
};
