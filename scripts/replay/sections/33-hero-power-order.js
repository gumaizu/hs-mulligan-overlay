"use strict";

const { assert } = require("../helpers");

const {
  planTurnPlay,
  sortPlayActions,
  isFrontLoadedHeroPower,
  HERO_POWER_BASE_SCORE,
} = require("../../../src/core/playAdvisor");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");

/**
 * 33. D60 英雄技能末位兜底（打分 / 排序 / Prompt 约束）。
 *
 * 真机症状：教练建议 `01 英雄技能 → 02 打出 纳拉雷克斯，龙群先锋`，理由编成「先激活纳拉雷克斯」。
 * 根因两条：
 *   ① 本地 playAdvisor 的技能分 0.6 + curMana*3.0 的「打满费用」奖励会把技能当等价手牌凑进来，
 *      且没有「抽牌/配合才前置」的例外；
 *   ② aiCoach 的 steps 规则只说「非补刀别硬点技能」，没约束**位置**，7B 于是把技能排到 01 位。
 * 本段钉：基础分下调、末位兜底闸、普通技能后置 / 抽牌技能前置、以及 Prompt 的位置硬规则。
 */

const SHOOT = { id: "hp", cardId: "HERO_05bp", name: "稳固射击", cost: 2, exhausted: false };
const LIFE_TAP = { id: "hp", cardId: "HERO_06", name: "生命分流", cost: 2, exhausted: false };

function mkIdx(rows) {
  return new Map(rows.map((r) => [r.cardId, r]));
}

function mkBoard({ mana, hand = [], heroPower = null, oppHero = null, oppMinions = [] } = {}) {
  return {
    availableMana: mana,
    friendlyHand: hand,
    handCount: hand.length,
    friendlyMinions: [],
    friendlyLocations: [],
    friendlyHeroPower: heroPower,
    opponentHero: oppHero || { health: 30, damage: 0, armor: 0 },
    opponentMinions: oppMinions,
    activeQuestCardIds: [],
    hasActiveQuest: false,
  };
}

function minion(id, cardId, name, cost) {
  return { id, cardId, cost, cardType: "MINION", name };
}

function spell(id, cardId, name, cost) {
  return { id, cardId, cost, cardType: "SPELL", name };
}

// planTurnPlay 返回 `{ summary, steps, reason, plan:{ plays, useCoin, tradeSteps } }`，
// 结构化动作在 res.plan.plays；这里收一个口，免得测试里变量名混淆。
function plays(res) {
  return (res && res.plan && res.plan.plays) || [];
}

// ---------- ① 基础分下调：普通技能低于最低手牌（1.5） ----------
function testBaseScore() {
  assert(HERO_POWER_BASE_SCORE <= 0.5, `基础分应显著低于最低手牌 1.5，实际 ${HERO_POWER_BASE_SCORE}`);
  assert(HERO_POWER_BASE_SCORE < 1.5, "普通技能基础分必须低于同费手牌，否则会挤掉手牌");
}

// ---------- ② 排序：普通技能末位，抽牌/配合技能前置 ----------
function testSortPlayActions() {
  const shoot = { isHeroPower: true, name: "稳固射击", cost: 2 };
  const tap = { isHeroPower: true, name: "生命分流", cost: 2 };
  const m = { name: "纳拉雷克斯，龙群先锋", cost: 7 };
  const spellCard = { name: "横扫", cost: 3 };

  // 普通技能即便 2 费，也不能按费用升序顶到 01：
  // 同组手牌按费用升序（3 费法术 → 7 费随从），普通技能强制排在两者之后。
  const normal = sortPlayActions([shoot, m, spellCard]);
  assert(normal[0] === spellCard && normal[1] === m, "手牌同组按费用升序（法术 3 → 随从 7）");
  assert(normal[normal.length - 1] === shoot, "普通技能必须在末位，不按费用升序前置");

  // 抽牌技能（术士生命分流）要前置：先抽再花
  const withTap = sortPlayActions([shoot, tap, m]);
  assert(withTap[0] === tap, "生命分流这类抽牌技能应前置到 01");
  assert(withTap[withTap.length - 1] === shoot, "普通技能仍应在末位");

  assert(isFrontLoadedHeroPower(tap) === true, "生命分流应识别为前置技能");
  assert(isFrontLoadedHeroPower(shoot) === false, "稳固射击不是前置技能");
  assert(isFrontLoadedHeroPower(m) === false, "随从不该被判为技能");
  // 其他常见配合关键词
  assert(isFrontLoadedHeroPower({ isHeroPower: true, name: "激活" }), "法力/激活类技能也应前置");
}

// ---------- ③ 余费可同时出高费随从 + 技能：随从必须在技能之前 ----------
function testHighCostMinionBeforeHeroPower() {
  const drag = minion(1, "EDR_844", "纳拉雷克斯，龙群先锋", 7);
  const idx = mkIdx([{ cardId: "EDR_844", name: "纳拉雷克斯，龙群先锋", cost: 7, type: "M" }]);
  // 9 费：7 费随从 + 2 费技能正好打满，但技能是填费兜底，必须排第二
  const plan = planTurnPlay(mkBoard({ mana: 9, hand: [drag], heroPower: SHOOT }), {
    cardIdIndex: idx,
  });
  const texts = plan.steps.join("|");
  assert(texts.includes("纳拉雷克斯") && texts.includes("英雄技能"), "随从与技能都应入选");
  const dragPos = plan.steps.findIndex((s) => s.includes("纳拉雷克斯"));
  const hpPos = plan.steps.findIndex((s) => s.includes("英雄技能"));
  assert(dragPos >= 0 && hpPos >= 0 && dragPos < hpPos, `随从必须在技能之前，实际 ${JSON.stringify(plan.steps)}`);
  // 结构化 plan 同步保序
  const playsA = plays(plan);
  assert(playsA[0].name === "纳拉雷克斯，龙群先锋" && playsA[1].isHeroPower === true,
    `结构化 plan 也要保序，实际 ${JSON.stringify(playsA)}`);
}

// ---------- ④ 有可出手牌时优先手牌，而非盲目点技能 ----------
function testPreferCardsOverHeroPower() {
  const idx = mkIdx([
    { cardId: "CS2_029", name: "火球术", cost: 4, type: "S", isDamage: true },
    { cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
  ]);
  // 6 费：4+3 打不起，但 3 费法术 + 2 费技能 = 5 费能打满。
  // 这里只有一张能出的手牌，技能填费是合理的；关键是不能出现「只点技能不出 3 费法术」。
  const plan = planTurnPlay(
    mkBoard({ mana: 6, hand: [spell(1, "CS2_023", "奥术智慧", 3)], heroPower: SHOOT }),
    { cardIdIndex: idx }
  );
  const playsB = plays(plan);
  assert(playsB.some((p) => p.name === "奥术智慧"), "有手牌可出时必须出牌，不能只点技能");
  assert(playsB.findIndex((p) => p.name === "奥术智慧") < playsB.findIndex((p) => p.isHeroPower),
    `手牌必须在技能之前，实际 ${JSON.stringify(playsB)}`);

  // 4 费两张 2 费牌：应打两张牌打满，而不是一张牌 + 技能
  const idx2 = mkIdx([
    { cardId: "A", name: "法术甲", cost: 2, type: "S" },
    { cardId: "B", name: "法术乙", cost: 2, type: "S" },
  ]);
  const plan2 = planTurnPlay(
    mkBoard({ mana: 4, hand: [spell(1, "A", "法术甲", 2), spell(2, "B", "法术乙", 2)], heroPower: SHOOT }),
    { cardIdIndex: idx2 }
  );
  const playsC = plays(plan2);
  assert(playsC.length === 2 && playsC.every((p) => !p.isHeroPower),
    `余费有两张牌可出时不该点技能，实际 ${JSON.stringify(playsC)}`);
}

// ---------- ⑤ 末位兜底：无手牌 / 高费牌打不起时技能仍可出 ----------
function testHeroPowerFallbackWhenNoPlayableCard() {
  // 空手 2 费：只有技能可出，必须给出技能动作（末位兜底不是禁用）
  const empty = planTurnPlay(mkBoard({ mana: 2, hand: [], heroPower: SHOOT }), { cardIdIndex: new Map() });
  const playsD = plays(empty);
  assert(playsD.length === 1 && playsD[0].isHeroPower === true,
    `空手时技能应作兜底，实际 ${JSON.stringify(playsD)}`);

  // 手牌只有打不起的高费牌：技能仍兜底
  const idx = mkIdx([{ cardId: "HIGH", name: "大怪", cost: 9, type: "M" }]);
  const stuck = planTurnPlay(
    mkBoard({ mana: 2, hand: [minion(1, "HIGH", "大怪", 9)], heroPower: SHOOT }),
    { cardIdIndex: idx }
  );
  assert(plays(stuck).some((p) => p.isHeroPower), "高费牌打不起时技能应兜底");
}

// ---------- ⑥ 补刀 / 斩杀例外：高分技能不被兜底闸误杀 ----------
function testFinishException() {
  const idx = mkIdx([{ cardId: "CS2_023", name: "奥术智慧", cost: 2, type: "S" }]);
  // 4 费：2 费法术 + 2 费技能，对面 1 血随从 → 稳固射击补刀高分（4.8）应入选，
  // 证明「末位兜底闸」只压普通技能，不误杀补刀/斩杀这类真正有价值的技能。
  const plan = planTurnPlay(
    mkBoard({ mana: 4, hand: [spell(1, "CS2_023", "奥术智慧", 2)], heroPower: SHOOT,
      oppMinions: [{ id: 9, health: 1, damage: 0 }] }),
    { cardIdIndex: idx, opponentMinions: [{ id: 9, health: 1, damage: 0 }] }
  );
  assert(plays(plan).some((p) => p.isHeroPower), "能补刀时技能必须入选，兜底闸不能误杀");
}

// ---------- ⑦ aiCoach Prompt：位置硬约束存在且字数在预算内 ----------
function testPromptConstraint() {
  const snap = {
    active: true, isMyTurn: true, turn: 9, displayTurn: 9,
    mana: { avail: 9, max: 9 },
    me: { hp: 30, armor: 0, hand: [minion(1, "EDR_844", "纳拉雷克斯，龙群先锋", 7)], minions: [], locations: [] },
    opp: { classZh: "猎人", hp: 28, armor: 0, minions: [] },
  };
  const tac = {
    hasLethal: false,
    playSuggestion: { summary: "纳拉雷克斯 + 技能",
      steps: ["打出 纳拉雷克斯，龙群先锋 (7费站场)", "使用英雄技能：稳固射击 (2费)"],
      alternatives: [] },
  };
  const prompt = buildCoachPrompt({ boardSnapshot: snap, tactical: tac, deckName: "德鲁伊", oppArchetype: "猎人-快攻" });
  const line = prompt.split("\n").find((l) => l.includes("余费兜底"));
  assert(Boolean(line), "Prompt 必须含英雄技能位置硬约束");
  assert(line.includes("排在出牌之后"), "必须明确技能排在出牌之后");
  assert(line.includes("除非需要抽牌或补刀解场"), "必须保留抽牌/补刀例外");
  assert(!line.includes("先激活"), "不许出现诱导先点技能的措辞");
  assert(prompt.length <= 1200, `常规局面 Prompt 仍守 1200 预算，实际 ${prompt.length}`);
}

module.exports = async function testHeroPowerOrder() {
  console.log("\n=== 33. D60 英雄技能末位兜底（打分 / 排序 / Prompt）断言 ===");
  testBaseScore();
  testSortPlayActions();
  testHighCostMinionBeforeHeroPower();
  testPreferCardsOverHeroPower();
  testHeroPowerFallbackWhenNoPlayableCard();
  testFinishException();
  testPromptConstraint();
  console.log("  [PASS] 基础分下调 + 抽牌前置/普通后置 + 随从排在技能前 + 有牌先出牌 + 兜底不误杀 + Prompt 位置硬约束");
};
