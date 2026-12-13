"use strict";

const { assert } = require("../helpers");
const { planTurnPlay } = require("../../../src/core/playAdvisor");
const { simulateFromTactical, simulateTurnLines } = require("../../../src/core/turnSimulator");
const { buildFallbackSteps } = require("../../../src/core/fallbackSteps");
const {
  COIN_OPPORTUNITY_PENALTY,
  AURA_GAP_PENALTY,
  BUFF_NO_TARGET_PENALTY,
  validateManaSequence,
  coinOpportunityPenalty,
  auraWindowPenalty,
  isTempManaPlay,
} = require("../../../src/core/tempoDiscipline");

/**
 * 49. D82 幸运币 / 跳费步骤不被吞 + 机会成本 + 光环窗口期。
 *
 *   ① 后手 1 费「硬币 + 2 费随从」：steps 必须显式 01 硬币 → 02 随从；
 *   ② 1 费「硬币 + 2 费光环 + 手牌最低 6 费」：窗口期断档，重罚到不建议；
 *   ③ 手牌有 2–3 费可衔接：不误伤；
 *   ④ 缺跳费的超费序列被逐步行费拦截；缺省 cost 不当 0 费。
 */

const coin = { id: "c", cardId: "GAME_005", name: "幸运币", entityName: "幸运币", cost: 0, isCoinCard: true };
const card = (id, name, cost, extra = {}) => ({ id, cardId: `T_${id}`, name, entityName: name, cost, ...extra });

function rawBoard({ mana = 1, hand = [], heroPowerCost = 2 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 1,
    displayTurn: 1,
    availableMana: mana,
    spellPower: 0,
    friendlyHand: hand,
    friendlyMinions: [],
    friendlyLocations: [],
    friendlyHero: { health: 30, damage: 0, armor: 0 },
    opponentHero: { health: 30, damage: 0, armor: 0 },
    friendlyHeroPower: { name: "技能", cost: heroPowerCost, exhausted: true },
  };
}

function snapOf({ mana = 1, hand = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 1,
    displayTurn: 1,
    mana: { avail: mana, max: 10 },
    me: { hp: 30, armor: 0, spellPower: 0, hand, minions: [] },
    opp: { hp: 30, armor: 0, minions: [], handCount: 4 },
  };
}

module.exports = async function testCoinAndAuraWindow() {
  console.log("\n[49] D82 跳费步骤 / 机会成本 / 光环窗口期");

  // -------------------------------------------------------------------------
  // 1) 后手 1 费「硬币 + 2 费优质随从」：币必须显式成一步，且真的加上费
  // -------------------------------------------------------------------------
  {
    const hand = [coin, card("m1", "优质随从", 2, { cardType: "MINION" })];
    const board = rawBoard({ mana: 1, hand });
    const plan = planTurnPlay(board);
    assert(plan.plan.plays[0] && plan.plan.plays[0].isTempMana === true, "plan.plays 首位必须是跳费牌");
    assert(plan.steps[0].includes("幸运币"), `steps 首位应是硬币，实际 ${plan.steps[0]}`);

    const sim = simulateFromTactical(snapOf({ mana: 1, hand }), { hasLethal: false, playSuggestion: plan }, {});
    assert(sim, "硬币线应能推演");
    assert(
      sim.bestLine.plays.map((p) => p.name).join(">") === "幸运币>优质随从",
      `推演牌序应是 硬币>随从，实际 ${sim.bestLine.plays.map((p) => p.name).join(">")}`
    );
    const steps = buildFallbackSteps(sim, { hasLethal: false, playSuggestion: plan });
    assert(steps[0] === "打出 幸运币", `兜底步骤 01 必须是硬币，实际 ${steps[0]}`);
    assert(steps[1] === "打出 优质随从", `兜底步骤 02 必须是随从，实际 ${steps[1]}`);
    assert(sim.summary.includes("出场 优质随从"), "随从要真的站场（不能只扣费不出场）");
  }

  // -------------------------------------------------------------------------
  // 2) 1 费「硬币 + 2 费光环 + 手牌最低 6 费」：窗口期断档，重罚到不建议
  // -------------------------------------------------------------------------
  {
    const aura = card("a1", "加速光环", 2, { cardType: "SPELL" });
    const hand = [coin, aura, card("h1", "高费甲", 6), card("h2", "高费乙", 7)];
    const board = rawBoard({ mana: 1, hand });
    const plan = planTurnPlay(board);
    const sim = simulateFromTactical(snapOf({ mana: 1, hand }), { hasLethal: false, playSuggestion: plan }, {});
    assert(sim, "光环线仍要能推演（只是分数低）");
    assert(sim.score < 0, `1 费硬币空开光环应被扣成负分，实际 ${sim.score}`);

    const ctx = { myMinions: [], handAfter: [{ name: "高费甲", cost: 6 }, { name: "高费乙", cost: 7 }], manaLeft: 1 };
    assert(
      auraWindowPenalty([aura], ctx, null) === AURA_GAP_PENALTY,
      "空场 + 手牌最低 6 费（>1+2）应判窗口期断档"
    );
    // 硬币也救不了：光环不是随从 / 解场，交币属纯刷费
    assert(
      coinOpportunityPenalty([coin, aura], { lethal: false }) === COIN_OPPORTUNITY_PENALTY,
      "光环不是实质节奏，交币应扣机会成本"
    );
    assert(
      coinOpportunityPenalty([coin, aura], { lethal: true }) === 0,
      "必杀线豁免机会成本"
    );
  }

  // -------------------------------------------------------------------------
  // 3) 手牌有 2–3 费可衔接：光环不被误伤
  // -------------------------------------------------------------------------
  {
    const aura = card("a1", "加速光环", 2, { cardType: "SPELL" });
    const ok = { myMinions: [], handAfter: [{ name: "衔接甲", cost: 2 }], manaLeft: 1 };
    assert(auraWindowPenalty([aura], ok, null) === 0, "手牌有 2 费可衔接时不该罚");
    const withMinion = { myMinions: [{ atk: 2, hp: 2 }], handAfter: [{ cost: 6 }], manaLeft: 1 };
    assert(auraWindowPenalty([aura], withMinion, null) === 0, "场上有随从时不该罚");
    // 纯跳费牌不参与窗口期判定
    assert(auraWindowPenalty([coin], { myMinions: [], handAfter: [{ cost: 6 }], manaLeft: 0 }, null) === 0, "跳费牌本身不罚");

    // Buff 空场裸开：依赖随从的牌没人可加
    const buff = card("b1", "力量祝福", 1, { cardType: "SPELL" });
    const index = new Map([["T_b1", "使一个随从获得+3/+2。"]]);
    assert(
      auraWindowPenalty([buff], { myMinions: [], handAfter: [], manaLeft: 3 }, index) === BUFF_NO_TARGET_PENALTY,
      "空场裸开随从 Buff 应重罚"
    );
    assert(
      auraWindowPenalty([buff], { myMinions: [], playedMinion: true, handAfter: [], manaLeft: 3 }, index) === 0,
      "本回合下了怪就不算裸开"
    );
  }

  // -------------------------------------------------------------------------
  // 4) 逐步行费硬校验：缺跳费的超费序列判非法
  // -------------------------------------------------------------------------
  {
    const over = validateManaSequence([{ name: "二费牌", cost: 2 }], 1, null);
    assert(over.ok === false && over.reason === "over_budget", "1 费打 2 费应判超费");
    const withCoin = validateManaSequence([{ name: "幸运币", cost: 0 }, { name: "二费牌", cost: 2 }], 1, null);
    assert(withCoin.ok === true, "补上硬币后应合法");
    assert(validateManaSequence([{ name: "某牌" }], 5, null).reason === "unknown_cost", "缺省 cost 应判未知费用");
    assert(isTempManaPlay({ name: "幸运币", cost: 0 }, null) === true, "硬币应识别为跳费牌");

    // 端到端：整条线被拦掉（不是部分结算）
    const snap = snapOf({ mana: 1, hand: [{ name: "二费牌", cost: 2 }] });
    const sim = simulateTurnLines(snap, [{ id: "L", label: "L", plays: [{ name: "二费牌", cost: 2, type: "S" }], attack: "trade" }], {});
    assert(sim === null, "唯一一条超费线被拦后应返回 null");

    // 缺省 cost 的手牌不进方案
    const plan = planTurnPlay(rawBoard({ mana: 6, hand: [card("x1", "无价牌", undefined), card("x2", "正常牌", 2)] }));
    const names = (plan.plan.plays || []).map((p) => p.name);
    assert(!names.includes("无价牌"), `缺省 cost 的牌不得入选，实际 ${names.join(",")}`);
  }

  console.log("  [PASS] 硬币显式步骤 + 机会成本 + 光环窗口期断档与不误伤 + 逐步行费拦截 + 缺省 cost 拒绝");
};
