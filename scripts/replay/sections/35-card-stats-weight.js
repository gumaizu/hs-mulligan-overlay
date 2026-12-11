"use strict";

const { assert } = require("../helpers");
const {
  buildDeckCardStatsIndex,
  cardStatsTieBreak,
  formatDrawnImpactTag,
  DRAW_STATS_MIN_N,
  DRAW_TIEBREAK_MIN,
  DRAW_TIEBREAK_MAX,
} = require("../../../src/core/slotAdvisor");
const { planTurnPlay, sortPlayActions } = require("../../../src/core/playAdvisor");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { enrichDiscoverCandidates } = require("../../../src/core/discoverCoach");

/**
 * 35. D62 本地 Firestone 单卡胜率增益接入。
 *
 * 数据早已在 `state.dataClient.decks` 内存里，但 playAdvisor 完全不吃统计，
 * discoverCoach 也只读了「发现胜率」没读「胜率增益」。本段钉：
 *   - 先/后手按抽到次数加权归一化，< 30 次视为无统计；
 *   - 增益只做 [-0.3, +0.4] 有界 tie-break，不越过斩杀/解场/D60 技能末位闸；
 *   - 只有 |增益| >= 2.0% 才出极短标签，并守住 1200 字预算；
 *   - 发现侧按 300 次门槛把 `(发现57%)` 升级成 `(发现57% +2.3%)`。
 */

function mkIdx(rows) {
  return new Map(rows.map((r) => [r.cardId, r]));
}

function mkBoard({ mana, hand = [], heroPower = null, oppMinions = [] } = {}) {
  return {
    availableMana: mana,
    friendlyHand: hand,
    handCount: hand.length,
    friendlyMinions: [],
    friendlyLocations: [],
    friendlyHeroPower: heroPower,
    opponentHero: { health: 30, damage: 0, armor: 0 },
    opponentMinions: oppMinions,
    activeQuestCardIds: [],
    hasActiveQuest: false,
  };
}

function minion(id, cardId, name, cost) {
  return { id, cardId, cost, cardType: "MINION", name };
}

function plays(res) {
  return (res && res.plan && res.plan.plays) || [];
}

function stat(games, wr, impact) {
  return { drawnGames: games, drawnWr: wr, drawnImpact: impact, mulliganWr: null, mulliganImpact: null };
}

// ---------- ① 归一化：先后手按抽到次数加权 + 小样本过滤 ----------
function testStatsIndex() {
  const deck = {
    "先后手留牌": {
      先手: {
        卡牌列表: [
          {
            "卡牌ID": "CORE_CS2_029",
            "抽到次数": 100,
            "抽到胜率(%)": 60,
            "抽到胜率增益(%)": 8,
            "起手胜率(%)": 55,
            "起手胜率增益(%)": 5,
            "起手出现次数": 100,
          },
          { "卡牌ID": "SMALL", "抽到次数": 10, "抽到胜率(%)": 90, "抽到胜率增益(%)": 20 },
        ],
      },
      后手: {
        卡牌列表: [
          {
            "卡牌ID": "CS2_029",
            "抽到次数": 300,
            "抽到胜率(%)": 50,
            "抽到胜率增益(%)": 4,
            "起手胜率(%)": 52,
            "起手胜率增益(%)": 2,
            "起手出现次数": 200,
          },
          { "卡牌ID": "ONLY_B", "抽到次数": 40, "抽到胜率(%)": 53, "抽到胜率增益(%)": 2.5 },
        ],
      },
    },
  };
  const idx = buildDeckCardStatsIndex(deck);
  const merged = idx.get("CS2_029");
  assert(Boolean(merged), "先后手 CORE_ 前缀应归一成同一张牌");
  assert(merged.drawnGames === 400, `抽到次数应相加为 400，实际 ${merged.drawnGames}`);
  assert(Math.abs(merged.drawnWr - 52.5) < 1e-6, `加权胜率应为 52.5，实际 ${merged.drawnWr}`);
  assert(Math.abs(merged.drawnImpact - 5) < 1e-6, `加权增益应为 +5.0，实际 ${merged.drawnImpact}`);
  assert(merged.mulliganWr === 52 && merged.mulliganImpact === 2, "起手字段取样本大的一方");
  assert(!idx.has("SMALL"), `抽到 < ${DRAW_STATS_MIN_N} 次应视为无统计`);
  assert(idx.get("ONLY_B").drawnGames === 40, "只有后手一方时也应保留");
  assert(buildDeckCardStatsIndex({}).size === 0, "空卡组安全回退为空索引");
}

// ---------- ② 有界 tie-break：限幅 + 近分选高增益 ----------
function testTieBreak() {
  assert(Math.abs(cardStatsTieBreak(stat(100, 60, 8)) - 0.32) < 1e-9, "+8pp 应得 +0.32");
  assert(cardStatsTieBreak(stat(100, 60, 50)) === DRAW_TIEBREAK_MAX, "正增益必须限幅到 +0.4");
  assert(cardStatsTieBreak(stat(100, 50, -50)) === DRAW_TIEBREAK_MIN, "负增益必须限幅到 -0.3");
  assert(cardStatsTieBreak(null) === 0, "无统计时 tie-break 为 0");

  const a = minion(1, "STAT_A", "高增益随从", 2);
  const b = minion(2, "STAT_B", "低增益随从", 2);
  const idx = mkIdx([
    { cardId: "STAT_A", name: "高增益随从", cost: 2, type: "M" },
    { cardId: "STAT_B", name: "低增益随从", cost: 2, type: "M" },
  ]);
  const cardStats = new Map([
    ["STAT_A", stat(100, 60, 8)],
    ["STAT_B", stat(100, 55, 0)],
  ]);
  const plan = planTurnPlay(mkBoard({ mana: 2, hand: [a, b] }), { cardIdIndex: idx, cardStats });
  assert(plays(plan).length === 1, "2 费只能出一张");
  assert(plays(plan)[0].cardId === "STAT_A", "同分近分应让高抽到增益的牌胜出");
}

// ---------- ③ 不破坏斩杀/解场与 D60 技能末位闸 ----------
function testGuardrails() {
  const drag = minion(1, "EDR_844", "纳拉雷克斯，龙群先锋", 7);
  const hp = { id: "hp", cardId: "HERO_05bp", name: "稳固射击", cost: 2, exhausted: false };
  const idx = mkIdx([{ cardId: "EDR_844", name: "纳拉雷克斯，龙群先锋", cost: 7, type: "M" }]);
  // 故意给英雄技能一个超高增益：D62 明确不吃技能统计，也不能把它顶到 01 位。
  const cardStats = new Map([
    ["EDR_844", stat(100, 60, 2)],
    ["HERO_05bp", stat(500, 90, 40)],
  ]);
  const plan = planTurnPlay(mkBoard({ mana: 9, hand: [drag], heroPower: hp }), {
    cardIdIndex: idx,
    cardStats,
  });
  const texts = plan.steps.join("|");
  assert(texts.includes("纳拉雷克斯") && texts.includes("英雄技能"), "随从与技能都应入选");
  assert(plan.steps[0].includes("纳拉雷克斯"), "有统计时随从仍必须排在技能前");
  assert(plan.steps[plan.steps.length - 1].includes("英雄技能"), "普通技能仍必须末位兜底");
  assert(!plan.steps[plan.steps.length - 1].includes("%抽到"), "英雄技能不得携带单卡抽到标签");

  // 解场保命：对面 1 血随从时补刀技能仍可出，统计不能把它挤掉。
  const spell = { id: 2, cardId: "CS2_023", name: "奥术智慧", cost: 2, cardType: "SPELL" };
  const solveIdx = mkIdx([{ cardId: "CS2_023", name: "奥术智慧", cost: 2, type: "S" }]);
  const oppMinions = [{ id: 9, health: 1, damage: 0 }];
  const solve = planTurnPlay(
    mkBoard({ mana: 4, hand: [spell], heroPower: hp, oppMinions }),
    {
      cardIdIndex: solveIdx,
      opponentMinions: oppMinions,
      cardStats: new Map([["CS2_023", stat(400, 70, 9)]]),
    }
  );
  assert(plays(solve).some((p) => p.isHeroPower), "补刀技能不能被抽到增益挤掉");
}

// ---------- ④ 极简标签：高增益出、低增益/小样本不出 ----------
function testTag() {
  assert(formatDrawnImpactTag(stat(100, 60, 5.67)) === "+5.7%抽到", "正增益应四舍五入到 1 位");
  assert(formatDrawnImpactTag(stat(100, 60, -3.21)) === "-3.2%抽到", "负增益带负号");
  assert(formatDrawnImpactTag(stat(100, 60, 1.9)) === "", "|增益| < 2.0% 不展示");
  assert(formatDrawnImpactTag(null) === "", "无统计不展示");

  const card = minion(1, "HIGH", "冬泉雏龙", 1);
  const idx = mkIdx([{ cardId: "HIGH", name: "冬泉雏龙", cost: 1, type: "M" }]);
  const high = planTurnPlay(mkBoard({ mana: 1, hand: [card] }), {
    cardIdIndex: idx,
    cardStats: new Map([["HIGH", stat(3000, 57.67, 5.67)]]),
  });
  assert(plays(high)[0].statNote === "+5.7%抽到", "plan item 应带极短标签");
  assert(high.steps.join("|").includes("+5.7%抽到"), "Prompt 备选动作旁应出现标签");

  const low = planTurnPlay(mkBoard({ mana: 1, hand: [card] }), {
    cardIdIndex: idx,
    cardStats: new Map([["HIGH", stat(3000, 52, 1.6)]]),
  });
  assert(!low.steps.join("|").includes("%抽到"), "低增益不得出标签");

  const small = planTurnPlay(mkBoard({ mana: 1, hand: [card] }), {
    cardIdIndex: idx,
    cardStats: new Map(),
  });
  assert(!small.steps.join("|").includes("%抽到"), "小样本被归一化挡掉，不得出标签");
}

// ---------- ⑤ 发现侧增益：300 次门槛、正负号与预算 ----------
function testDiscoverImpact() {
  const cards = [{ cardId: "DISC_1", name: "生命火花" }];
  const idx = mkIdx([{ cardId: "DISC_1", name: "生命火花", cost: 1, type: "S" }]);
  const text = new Map([["DISC_1", "造成2点伤害。"]]);
  const row = (games, wr, impact) => ({
    "卡牌ID": "DISC_1",
    "发现次数": games,
    "发现胜率(%)": wr,
    "胜率增益(%)": impact,
  });

  const pos = enrichDiscoverCandidates(cards, {
    cardIdIndex: idx,
    cardTextIndex: text,
    deck: { "发现牌胜率": [row(400, 57.4, 2.28)] },
  })[0];
  assert(pos.effect.includes("(发现57% +2.3%)"), `正增益渲染应为 (发现57% +2.3%)，实际 ${pos.effect}`);

  const neg = enrichDiscoverCandidates(cards, {
    cardIdIndex: idx,
    cardTextIndex: text,
    deck: { "发现牌胜率": [row(400, 49.2, -1.2)] },
  })[0];
  assert(neg.effect.includes("(发现49% -1.2%)"), `负增益要带负号，实际 ${neg.effect}`);

  const lowN = enrichDiscoverCandidates(cards, {
    cardIdIndex: idx,
    cardTextIndex: text,
    deck: { "发现牌胜率": [row(200, 57.4, 5)] },
  })[0];
  assert(lowN.effect.includes("(发现57%)"), "增益样本 < 300 次只出胜率");
  assert(!lowN.effect.includes("+5.0%"), "低样本不得出增益");
  assert(lowN.effect.length <= 60, `候选效果仍守 60 字，实际 ${lowN.effect.length}`);
}

// ---------- ⑥ 1200 预算守卫：标签不能挤掉姿态与 steps 规则 ----------
function testPromptBudget() {
  const card = minion(1, "HIGH", "冬泉雏龙", 1);
  const snap = {
    active: true,
    isMyTurn: true,
    turn: 2,
    displayTurn: 2,
    mana: { avail: 1, max: 2 },
    me: { hp: 30, armor: 0, hand: [card], minions: [], locations: [] },
    opp: { classZh: "猎人", hp: 28, armor: 0, minions: [] },
  };
  const tac = {
    hasLethal: false,
    playSuggestion: {
      summary: "冬泉雏龙",
      steps: ["打出 冬泉雏龙 (1费站场) +5.7%抽到"],
      alternatives: [],
    },
  };
  const prompt = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: tac,
    deckName: "法师",
    oppArchetype: "猎人-快攻",
    habitAnchor: "按计划打完低费法术再做任务",
    playbookHint: "前期紧盯任务进度，靠低费法术与发现做完任务",
  });
  assert(prompt.includes("+5.7%抽到"), "标签应随本地备选进入 Prompt");
  assert(prompt.includes("排在出牌之后"), "steps 位置硬约束不能被挤掉");
  assert(prompt.length <= 1200, `带标签的常规 Prompt 仍守 1200 字，实际 ${prompt.length}`);

  const ordered = sortPlayActions([
    { isHeroPower: true, name: "稳固射击", cost: 2 },
    { name: "冬泉雏龙", cost: 1 },
  ]);
  assert(ordered[0].name === "冬泉雏龙", "统计改动后普通技能仍不得前置");
}

module.exports = async function testCardStatsWeight() {
  console.log("\n=== 35. D62 单卡抽到/发现胜率增益接入断言 ===");
  testStatsIndex();
  testTieBreak();
  testGuardrails();
  testTag();
  testDiscoverImpact();
  testPromptBudget();
  console.log("  [PASS] 归一化与阈值 + 有界 tie-break + D60 闸不破 + 极简标签 + 发现增益 + 1200 预算");
};
