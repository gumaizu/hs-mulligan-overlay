"use strict";

const { assert } = require("../helpers");
const { simulateTurnLines } = require("../../../src/core/turnSimulator");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { parseCoachResponse, hasConcreteStep } = require("../../../src/core/coachResponseParser");
const {
  CORE_MIN_COST,
  HERO_ONLY_PENALTY,
  PENALTY_CORE,
  buildRetentionRules,
  heroOnlyPenalty,
} = require("../../../src/core/turnOrderRules");
const { buildFallbackSteps } = require("../../../src/core/fallbackSteps");
const { planTurnPlay } = require("../../../src/core/playAdvisor");
const { CoachController } = require("../../../src/main/coachController");

/**
 * 46. D79 实战止血：同名牌独立结算 / 封堵纯英雄技能误推 / 抽象空话拦截。
 *
 *   ① 两张同名牌各自按实体扣除与结算，Prompt 显式标 ×2，组合搜索也不去重；
 *   ② 1–5 费体系牌不再被 D78 保留惩罚误伤，有适费手牌时纯点技能必输；
 *   ③ 无具体牌名的抽象空话判废，超时/判废自动切回 Line A 具体牌名序列。
 */

function mkSnap({ mana = 0, hand = [], me = [], opp = [], oppHp = 30, myHp = 30 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 5,
    mana: { avail: mana, max: 10 },
    me: { hp: myHp, armor: 0, spellPower: 0, hand, minions: me },
    opp: { hp: oppHp, armor: 0, minions: opp },
  };
}

const dualHand = [
  { id: "h1", cardId: "ANGER", name: "愤怒", cost: 2, type: "S" },
  { id: "h2", cardId: "ANGER", name: "愤怒", cost: 2, type: "S" },
];
const anger = (entityId) => ({
  name: "愤怒",
  cardId: "ANGER",
  entityId,
  cost: 2,
  type: "S",
  damage: 2,
});

module.exports = async function testCombatFixes() {
  console.log("\n[46] D79 实战止血：同名牌 / 技能空过 / 空话拦截");

  // -------------------------------------------------------------------------
  // 1) 同名牌按实体逐张结算：两张愤怒都扣费、都打脸、都离手
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 4, hand: dualHand });
    const sim = simulateTurnLines(
      snap,
      [{ id: "double", label: "双愤怒", plays: [anger("h2"), anger("h1")], attack: "trade" }],
      {}
    );
    assert(sim, "双同名牌必须能推演");
    const m = sim.lines[0].metrics;
    assert(sim.bestLine.plays.length === 2, `两条出牌都要保留，实际 ${sim.bestLine.plays.length}`);
    assert(m.manaLeft === 0, `两张 2 费牌都应扣费，实际余费 ${m.manaLeft}`);
    assert(m.oppHp === 26, `两张各打 2 点，敌血应 30→26，实际 ${m.oppHp}`);
    assert(m.handLeft === 0, `两张都应离手，实际剩 ${m.handLeft}`);
    // 实体 ID 顺带进组合搜索：planTurnPlay 不许把两张同名牌压成一张
    const board = {
      availableMana: 4,
      friendlyHand: dualHand.map((c) => ({ ...c, entityName: c.name })),
      friendlyMinions: [],
      friendlyLocations: [],
      opponentHero: { health: 30, damage: 0, armor: 0 },
      friendlyHeroPower: { name: "技能", cost: 2, exhausted: true },
    };
    const plan = planTurnPlay(board);
    const steps = (plan.steps || []).filter((s) => s.includes("愤怒"));
    assert(steps.length === 2, `组合搜索应给出两张愤怒，实际 ${steps.length}`);
  }

  // -------------------------------------------------------------------------
  // 2) Prompt 同名牌显式计数（不然 7B 常把第二张当重复项忽略）
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 4, hand: dualHand });
    const tac = {
      hasLethal: false,
      playSuggestion: { summary: "本地建议", plan: { plays: [anger("h1")] }, steps: ["打出 愤怒"], alternatives: [] },
    };
    const prompt = buildCoachPrompt({
      boardSnapshot: snap,
      tactical: tac,
      deckName: "法师",
      cardTextIndex: new Map([["ANGER", "造成2点伤害。"]]),
    });
    assert(prompt.includes("2费愤怒×2"), `Prompt 应显式写 ×2，实际未命中；片段=${prompt.slice(-260)}`);
    assert(!/2费愤怒, 2费愤怒/.test(prompt), "同名牌不要重复列两条");
  }

  // -------------------------------------------------------------------------
  // 3) D78 保留惩罚收紧：中低费体系牌不扣，≥6 费仍扣
  // -------------------------------------------------------------------------
  {
    const profile = {
      topCards: [
        { cardId: "CULT", name: "克苏恩侍从", cost: 4 },
        { cardId: "CULT2", name: "克苏恩祭司", cost: 5 },
      ],
    };
    const rules = buildRetentionRules(profile);
    assert(rules.core.size === 0, `≤${CORE_MIN_COST - 1} 费体系牌不该进核心保留名单，实际 ${rules.core.size}`);
    const high = buildRetentionRules({ topCards: [{ cardId: "BIG", name: "终结者", cost: 8 }] });
    assert(high.core.has("终结者"), "≥6 费核心仍应进保留名单");

    const low = { name: "克苏恩侍从", cardId: "CULT", cost: 4, type: "M", atk: 4, hp: 4 };
    const hp = { name: "点技能", cost: 0, type: "HP" };
    const snap = mkSnap({ mana: 10, hand: [low] });
    const sim = simulateTurnLines(snap, [
      { id: "play", label: "出牌", plays: [{ ...low }], attack: "trade" },
      { id: "hero", label: "技能", plays: [{ ...hp }], attack: "trade" },
    ], { deckProfile: profile });
    const byId = Object.fromEntries(sim.lines.map((l) => [l.id, l.score]));
    assert(byId.play > byId.hero, `正常出牌应压过纯技能：${byId.play} vs ${byId.hero}`);
    assert(sim.bestLine.plays[0].name === "克苏恩侍从", `Line A 应是出牌，实际 ${sim.bestLine.plays[0].name}`);
    assert(heroOnlyPenalty([hp], snap) === HERO_ONLY_PENALTY, "有适费手牌时纯技能应吃空过扣分");
    assert(heroOnlyPenalty([hp], mkSnap({ mana: 0, hand: [low] })) === 0, "无适费手牌不罚被迫空过");
    assert(PENALTY_CORE > 0, "高费核心惩罚仍需存在");
  }

  // -------------------------------------------------------------------------
  // 4) 抽象空话判废 + Line A 具体线兜底
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({
      mana: 4,
      hand: [{ id: "h1", cardId: "ANGER", name: "愤怒", cost: 2, type: "S" }],
      opp: [{ id: 9, name: "3/2 海盗", atk: 3, hp: 2, rem: 0 }],
    });
    const abstract = ["优先解场", "稳住血线", "合理分配费用"];
    assert(hasConcreteStep(abstract, snap) === false, "无牌名的抽象空话应判废");
    assert(hasConcreteStep(["打出 愤怒"], snap) === true, "写出真实手牌名应放行");
    assert(hasConcreteStep(["寒冰箭 解 3/2"], snap) === true, "带身材的具体交换应放行");
    assert(
      parseCoachResponse(JSON.stringify({ pick: "A", steps: abstract, reason: "" }), { boardSnapshot: snap }) === null,
      "解析器必须把纯空话判废"
    );
    assert(
      parseCoachResponse(JSON.stringify({ pick: "A", steps: ["打出 愤怒"], reason: "" }), { boardSnapshot: snap }) !== null,
      "具体牌名不该被误杀"
    );

    // 控制器：模型判废 → ready + Line A 具体牌名序列（含交换目标）
    const tactical = {
      hasLethal: false,
      playSuggestion: {
        summary: "愤怒解场",
        plan: { plays: [{ name: "愤怒", cardId: "ANGER", cost: 2, type: "S" }] },
        steps: ["打出 愤怒", "愤怒 解 3/2 海盗"],
        alternatives: [],
      },
    };
    const expected = buildFallbackSteps(
      simulateTurnLines(snap, [{ id: "A", label: "A", plays: [{ ...anger("h1") }], attack: "trade" }], {}),
      tactical
    );
    assert(expected.some((s) => s.includes("愤怒")), "兜底步骤必须含具体牌名");

    const stubClient = {
      baseUrl: "http://127.0.0.1:11434",
      model: "qwen2.5:3b",
      configure() {},
      cancelInFlight() {},
      async generateCoachAdvice() {
        return { ok: false, status: "invalid_format", latencyMs: 7, model: "qwen2.5:3b" };
      },
    };
    const cfg = { aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" };
    const configStore = { getAll: () => cfg, get: (k) => cfg[k] };
    const ctrl = new CoachController({ configStore, ollamaClient: stubClient, autoDelayMs: 1 });
    // D80：无分歧会短路，注入一份「留牌 vs 抢脸」推演让请求真的走模型（考的是判废兜底）。
    const divergentSim = {
      bestLine: { id: "A", label: "A", plays: [{ name: "愤怒", cardId: "ANGER", cost: 2 }], attack: "trade" },
      score: 40,
      summary: "解场",
      lines: [
        { id: "A", label: "A", attack: "trade", score: 40, plays: [{ name: "愤怒", cardId: "ANGER", cost: 2 }], metrics: { oppHp: 30, meHp: 30, oppBoardAtk: 0, meBoardAtk: 0, oppMinions: 0, meMinions: 0, handLeft: 2, manaLeft: 2, lethal: false } },
        { id: "B", label: "B", attack: "face", score: 35, plays: [{ name: "愤怒", cardId: "ANGER", cost: 2 }], metrics: { oppHp: 28, meHp: 30, oppBoardAtk: 3, meBoardAtk: 0, oppMinions: 1, meMinions: 0, handLeft: 2, manaLeft: 2, lethal: false } },
      ],
    };
    ctrl.onBoardUpdate({
      boardSnapshot: snap,
      tactical,
      deckName: "法师",
      oppArchetype: "猎人-快攻",
      cardTextIndex: new Map([["ANGER", "造成2点伤害。"]]),
      turnSim: divergentSim,
    });
    const state = await ctrl.requestManual();
    assert(state.status === "ready", `判废后应由 Line A 兜底成 ready，实际 ${state.status}`);
    assert(state.steps.some((s) => s.includes("愤怒")), `兜底步骤必须是具体牌名，实际 ${JSON.stringify(state.steps)}`);
    assert(state.steps.some((s) => s.includes("3/2")), `交换目标不能丢，实际 ${JSON.stringify(state.steps)}`);
    assert(state.fallback === true, "应标记为本地兜底");
    ctrl.dispose();
  }

  console.log("  [PASS] 双同名牌逐张结算与 ×2 + 中低费不误扣与技能空过扣分 + 空话判废与 Line A 具体兜底");
};
