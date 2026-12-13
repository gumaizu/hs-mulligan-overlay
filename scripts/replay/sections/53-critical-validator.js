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

  // 9) 地标启用 & 占格（kind:"location" / "play"兼容 / 文本指令 / 新地标 / 7格上限）
  {
    const loc = (id, name, extra = {}) => ({ id, name, charges: 2, ready: true, cooldown: 0, ...extra });
    const bLoc = snap({
      mana: 0,
      me: [],
      opp: [],
    });
    bLoc.me.locations = [loc(61, "森林地标")];
    for (const act of [
      [{ kind: "location", name: "森林地标", entityId: 61 }],
      [play("森林地标", { entityId: 61 })],
      ["点地标 森林地标"],
    ]) {
      const r = validatePlan({ boardSnapshot: bLoc, actions: act });
      assert(r.ok && r.steps[0] === "启用地标 森林地标", `地标启用应通过：${r.reason}`);
    }
    const repeatLoc = validatePlan({
      boardSnapshot: bLoc,
      actions: [{ kind: "location", name: "森林地标" }, { kind: "location", name: "森林地标" }],
    });
    assert(!repeatLoc.ok && repeatLoc.reason.includes("重复启用地标"), `重复启用应拦：${repeatLoc.reason}`);
    for (const bad of [
      { extra: { ready: false, cooldown: 1 }, expect: "冷却中" },
      { extra: { charges: 0 }, expect: "耐久已耗尽" },
    ]) {
      const sb = snap({ mana: 0 });
      sb.me.locations = [loc(62, "冷却地标", bad.extra)];
      const r = validatePlan({ boardSnapshot: sb, actions: [{ kind: "location", name: "冷却地标" }] });
      assert(!r.ok && r.reason.includes(bad.expect), `地标异常应拦：${r.reason}`);
    }
    const playAndUse = validatePlan({
      boardSnapshot: snap({ mana: 3, hand: [card(63, "新地标", 3, "L")] }),
      actions: [play("新地标"), { kind: "location", name: "新地标" }],
    });
    assert(playAndUse.ok && playAndUse.steps[1] === "启用地标 新地标", `打出并启用地标应通过：${playAndUse.reason}`);

    const sixPlusLoc = snap({
      mana: 5,
      hand: [card(64, "水元素", 3, "M")],
      me: Array.from({ length: 6 }, (_, i) => minion(70 + i, `怪${i}`, 1, 1)),
    });
    sixPlusLoc.me.locations = [loc(65, "占地地标")];
    const fullErr = validatePlan({ boardSnapshot: sixPlusLoc, actions: [play("水元素")] });
    assert(!fullErr.ok && fullErr.reason.includes("随从格子已满"), `6随从+1地标应判满格：${fullErr.reason}`);
    console.log("  [PASS] PlanValidator：地标启用 / 冷却耐久 / 现下现用 / 7格占格");
  }

  // 10) 休眠随从 & 潜行/免疫嘲讽（不挡打脸，自身不可指）
  {
    const bypass = validatePlan({
      boardSnapshot: snap({
        me: [minion(21, "迅猛龙先锋", 3, 2)],
        opp: [
          minion(41, "休眠嘲讽", 4, 5, { taunt: true, dormant: true }),
          minion(42, "潜行嘲讽", 4, 5, { taunt: true, stealth: true }),
          minion(43, "免疫嘲讽", 4, 5, { taunt: true, immune: true }),
        ],
      }),
      actions: [attack("迅猛龙先锋", "face")],
    });
    assert(bypass.ok, `休眠/潜行/免疫嘲讽不得挡打脸：${bypass.reason}`);

    for (const [targetName, extra, expect] of [
      ["休眠怪", { dormant: true }, "休眠"],
      ["免疫怪", { immune: true }, "免疫"],
    ]) {
      const r = validatePlan({
        boardSnapshot: snap({ me: [minion(21, "迅猛龙先锋", 3, 2)], opp: [minion(44, targetName, 2, 2, extra)] }),
        actions: [attack("迅猛龙先锋", targetName)],
      });
      assert(!r.ok && r.reason.includes(expect), `${targetName}应被拦：${r.reason}`);
    }
    for (const [mName, extra] of [
      ["己方休眠", { dormant: true }],
      ["己方冰冻", { frozen: true }],
      ["己方禁攻", { cantAttack: true }],
    ]) {
      const r = validatePlan({
        boardSnapshot: snap({ me: [minion(22, mName, 3, 3, extra)] }),
        actions: [attack(mName, "face")],
      });
      assert(!r.ok && r.reason.includes("无法攻击"), `${mName}攻击应被拦：${r.reason}`);
    }
    console.log("  [PASS] PlanValidator：休眠 / 免疫 / 潜行嘲讽穿透与自身禁攻拦截");
  }

  // 11) 英雄攻击 / 超级风怒 / 0攻Buff / 魔免分场景 / targetId & 实体id冲锋
  {
    const heroArmed = snap({ mana: 0 });
    heroArmed.me.atk = 3;
    heroArmed.me.weapon = { name: "炽炎战斧", atk: 3, durability: 2 };
    assert(validatePlan({ boardSnapshot: heroArmed, actions: [attack("我方英雄", "face")] }).ok, "英雄持武器应能打脸");

    const equipThenHit = snap({ mana: 2, hand: [card(81, "炽炎战斧", 2, "W", { atk: 3 })] });
    assert(
      validatePlan({ boardSnapshot: equipThenHit, actions: [play("炽炎战斧"), attack("英雄", "face")] }).ok,
      "先挂武器再英雄打脸应通过"
    );
    const heroZero = snap({ mana: 0 });
    heroZero.me.atk = 0;
    heroZero.me.weapon = null;
    assert(
      !validatePlan({ boardSnapshot: heroZero, actions: [attack("我方英雄", "face")] }).ok,
      "0攻无武器英雄攻击应被拦"
    );

    const megaBoard = snap({ me: [minion(82, "泰坦风怒", 4, 8, { megaWindfury: true, rem: 4 })] });
    assert(
      validatePlan({ boardSnapshot: megaBoard, actions: Array.from({ length: 4 }, () => attack("泰坦风怒", "face")) }).ok,
      "超级风怒应允许攻击4次"
    );
    assert(
      !validatePlan({ boardSnapshot: megaBoard, actions: Array.from({ length: 5 }, () => attack("泰坦风怒", "face")) }).ok,
      "超级风怒第5次应被拦"
    );

    const zeroBuff = snap({
      mana: 1,
      hand: [card(83, "叫嚣buff", 1, "S")],
      me: [minion(84, "末日蛋", 0, 2, { rem: 0 })],
    });
    assert(
      validatePlan({ boardSnapshot: zeroBuff, actions: [play("叫嚣buff"), attack("末日蛋", "face")] }).ok,
      "0攻随从贴Buff后应允许攻击"
    );

    const elusiveBoard = snap({
      mana: 10,
      hand: [
        card(85, "火球术", 4, "S"),
        { id: 86, cardId: "CS2_032", name: "烈焰风暴", cost: 7, type: "S" },
        card(87, "战吼怪", 2, "M"),
      ],
      me: [minion(88, "打手", 3, 3)],
      opp: [minion(89, "精灵龙", 3, 2, { elusive: true })],
    });
    assert(
      validatePlan({ boardSnapshot: elusiveBoard, actions: [attack("打手", "", { targetId: 89 })] }).ok,
      "仅传targetId物理攻击魔免随从应通过"
    );
    assert(
      validatePlan({ boardSnapshot: elusiveBoard, actions: [play("烈焰风暴"), play("战吼怪", { targetId: 89 })] }).ok,
      "AOE法术与战吼随从不得被魔免误杀"
    );
    for (const badAct of [play("火球术", { targetId: 89 }), { kind: "hero_power", name: "英雄技能", targetId: 89 }]) {
      const r = validatePlan({ boardSnapshot: elusiveBoard, actions: [badAct] });
      assert(!r.ok && r.reason.includes("魔免"), `单体法术/技能指魔免应拦：${r.reason}`);
    }

    const rushById = validatePlan({
      boardSnapshot: snap({ mana: 2, hand: [card(90, "小野猪", 1, "M", { charge: true })] }),
      actions: [play("小野猪", { entityId: 90 }), attack("", "face", { entityId: 90 })],
    });
    assert(rushById.ok, `新上场冲锋随从按entityId攻击应通过：${rushById.reason}`);
    console.log("  [PASS] PlanValidator：英雄攻击 / 超级风怒 / 0攻Buff / 魔免 / targetId");
  }

  // 12) 锻造 & 可交易
  {
    const forgeBoard = snap({ mana: 7, hand: [card(91, "锻造巨斧", 5, "W")] });
    const forgeOk = validatePlan({
      boardSnapshot: forgeBoard,
      actions: [{ kind: "forge", name: "锻造巨斧" }, play("锻造巨斧")],
    });
    assert(forgeOk.ok && forgeOk.steps[0] === "锻造 锻造巨斧", `锻造后同回合打出应通过：${forgeOk.reason}`);
    const forgeTwice = validatePlan({
      boardSnapshot: forgeBoard,
      actions: ["锻造 锻造巨斧", "锻造 锻造巨斧"],
    });
    assert(!forgeTwice.ok && forgeTwice.reason.includes("重复锻造"), `重复锻造应拦：${forgeTwice.reason}`);

    const tradeBoard = snap({
      mana: 1,
      hand: [card(92, "毒蛇", 4, "M")],
      me: Array.from({ length: 7 }, (_, i) => minion(95 + i, `满场${i}`, 1, 1)),
    });
    tradeBoard.me.deckCount = 5;
    assert(
      validatePlan({ boardSnapshot: tradeBoard, actions: [{ kind: "trade", name: "毒蛇" }] }).ok,
      "满场7格时交易随从应通过"
    );
    const tradeThenPlay = validatePlan({
      boardSnapshot: snap({ mana: 10, hand: [card(92, "毒蛇", 4, "M")] }),
      actions: ["交易 毒蛇", play("毒蛇")],
    });
    assert(!tradeThenPlay.ok && tradeThenPlay.reason.includes("已在本次计划中使用"), "交易后不得再打出同一张牌");
    tradeBoard.me.deckCount = 0;
    const emptyDeck = validatePlan({ boardSnapshot: tradeBoard, actions: [{ kind: "trade", name: "毒蛇" }] });
    assert(!emptyDeck.ok && emptyDeck.reason.includes("牌库已空"), "牌库为0时交易应拦");
    console.log("  [PASS] PlanValidator：锻造与可交易（含满场与空牌库）");
  }

  // 13) 0费 / 动态减费 / 激活跳费 / 伺机待发减费链
  {
    const zeroMana = snap({
      mana: 0,
      hand: [
        card(101, "背刺", 0, "S"),
        card(102, "减费巨人", 0, "M", { base: { cost: 4 } }),
      ],
    });
    assert(
      validatePlan({ boardSnapshot: zeroMana, actions: [play("背刺"), play("减费巨人")] }).ok,
      "0费剩余法力应能打出0费与动态减为0费牌"
    );

    const rampChain = snap({
      mana: 3,
      hand: [
        { id: 103, cardId: "EX1_169", name: "激活", cost: 0, type: "S" },
        { id: 104, cardId: "EX1_145", name: "伺机待发", cost: 0, type: "S" },
        card(105, "绝命乱斗", 5, "S"),
        card(106, "奥术智慧", 2, "S"),
      ],
    });
    assert(
      validatePlan({
        boardSnapshot: rampChain,
        actions: [play("激活"), play("伺机待发"), play("绝命乱斗")],
      }).ok,
      "激活+伺机待发应允许3费回合打出5费法术"
    );
    const prepConsumed = validatePlan({
      boardSnapshot: snap({
        mana: 3,
        hand: [
          { id: 104, cardId: "EX1_145", name: "伺机待发", cost: 0, type: "S" },
          card(107, "镜像", 1, "S"),
          card(105, "绝命乱斗", 5, "S"),
        ],
      }),
      actions: [play("伺机待发"), play("镜像"), play("绝命乱斗")],
    });
    assert(!prepConsumed.ok && prepConsumed.reason.includes("费用不足"), "伺机待发减费被首个法术后消耗，后续法术应恢复原费");
    console.log("  [PASS] PlanValidator：0费 / 动态减费 / 激活 / 伺机待发链");
  }
};
