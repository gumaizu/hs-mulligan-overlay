"use strict";

const { assert } = require("../helpers");
const {
  detectLethal,
  suggestBestTrades,
  MAX_LETHAL_SUMMARY_CHARS,
  MAX_TRADE_SUMMARY_CHARS,
} = require("../../../src/core/combatSolver");
const {
  buildCoachPrompt,
  NORMAL_PROMPT_BUDGET,
  MAX_PROMPT_CHARS,
} = require("../../../src/core/aiCoach");

/**
 * 36. D63 纯本地战斗硬算。
 *
 * 斩杀交给 tactical 真值 / lethalSolver，交换只给能证明赚的 1~2 条；
 * 3B/7B 收到的是结论，不再自己加身材。本段钉无墙/过墙/差一血不误报、
 * 白吃/以小换大/破盾、拒绝白送，以及出牌 Prompt 注入与 1200 预算让位。
 */

function rawMinion(id, name, atk, hp, extra = {}) {
  return { id, cardId: id, name, atk, health: hp, damage: 0, ...extra };
}

function rawBoard({
  mana = 0,
  spellPower = 0,
  hand = [],
  mine = [],
  oppHp = 30,
  oppArmor = 0,
  enemies = [],
} = {}) {
  return {
    active: true,
    isMyTurn: true,
    availableMana: mana,
    resources: 10,
    spellPower,
    friendlyHand: hand,
    friendlyMinions: mine,
    friendlyLocations: [],
    friendlyHero: {
      id: "hero",
      health: 30,
      damage: 0,
      armor: 0,
      atk: 0,
      exhausted: true,
    },
    friendlyHeroPower: null,
    opponentHero: { health: oppHp, damage: 0, armor: oppArmor },
    opponentMinions: enemies,
    opponentLocations: [],
  };
}

function snapMinion(id, name, atk, hp, extra = {}) {
  return { id, name, atk, hp, rem: 1, canHitFace: true, ...extra };
}

function snap({
  friends = [],
  enemies = [],
  tactical = { hasLethal: false, maxTotalDamage: 0, oppEffectiveHp: 30 },
  hand = [],
  mana = 0,
} = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 5,
    mana: { avail: mana, max: 10 },
    me: { hp: 30, armor: 0, atk: 0, hand, minions: friends, locations: [] },
    opp: { classZh: "猎人", hp: 30, armor: 0, minions: enemies },
    tactical,
  };
}

// ---------- ① 无墙斩杀：场攻 + 法强直伤，恰好够与差 1 血 ----------
function testNoTauntLethal() {
  const board = rawBoard({
    mana: 2,
    spellPower: 1,
    hand: [{ cardId: "CS2_024", entityName: "寒冰箭", cost: 2 }],
    mine: [rawMinion(1, "3/2", 3, 2)],
    oppHp: 7,
  });
  const hit = detectLethal(board);
  assert(hit.isLethal === true, `3场攻+寒冰箭(3+1法强)=7 应斩 7 血，实际 ${JSON.stringify(hit)}`);
  assert(hit.maxDamage === 7, `总伤应为 7，实际 ${hit.maxDamage}`);
  assert(hit.summary.includes("本回合可斩杀"), "summary 必须带必杀线前缀");
  assert(hit.summary.length <= MAX_LETHAL_SUMMARY_CHARS, `summary 应 <=45 字，实际 ${hit.summary.length}`);

  const miss = detectLethal(
    rawBoard({
      mana: 2,
      spellPower: 1,
      hand: [{ cardId: "CS2_024", entityName: "寒冰箭", cost: 2 }],
      mine: [rawMinion(1, "3/2", 3, 2)],
      oppHp: 8,
    })
  );
  assert(miss.isLethal === false, "差 1 血绝不能误报斩杀");
  assert(miss.maxDamage === 7 && miss.oppEffectiveHp === 8, "差一血仍应保留真实伤害读数");
}

// ---------- ② 有嘲讽墙：先过墙再打脸 ----------
function testTauntLethal() {
  // 一张 5/2 撞墙会耗掉当回合唯一攻击，必须另留 3/2 收脸——这正是本地硬算该算死的地方。
  const board = rawBoard({
    mine: [rawMinion(1, "5/2", 5, 2), rawMinion(2, "3/2", 3, 2)],
    enemies: [rawMinion(9, "0/2嘲讽", 0, 2, { taunt: true })],
    oppHp: 3,
  });
  const hit = detectLethal(board);
  assert(hit.isLethal === true, `5 攻清墙 + 3 攻收脸应斩 3 血，实际 ${JSON.stringify(hit)}`);
  assert(hit.summary.length <= MAX_LETHAL_SUMMARY_CHARS, "过墙 summary 也要 <=45 字");

  const blocked = detectLethal(
    rawBoard({
      mine: [rawMinion(1, "2/2", 2, 2)],
      enemies: [rawMinion(9, "0/3嘲讽", 0, 3, { taunt: true })],
      oppHp: 2,
    })
  );
  assert(blocked.isLethal === false, "墙都没清掉不得报斩杀");
}

// ---------- ③ 最优交换：白吃 / 以小换大 / 破圣盾 ----------
function testGoodTrades() {
  const white = suggestBestTrades(
    snap({
      friends: [snapMinion(1, "3/4", 3, 4)],
      enemies: [snapMinion(9, "3/2", 3, 2)],
    })
  );
  assert(white === "3/4 吃掉敌方 3/2", `白吃文案应为 3/4 吃掉敌方 3/2，实际 ${white}`);

  const smallBig = suggestBestTrades(
    snap({
      friends: [snapMinion(1, "2/4", 2, 4)],
      enemies: [snapMinion(9, "6/2嘲讽", 6, 2, { taunt: true })],
    })
  );
  assert(smallBig.includes("吃掉敌方 6/2嘲讽"), `残血高攻墙应可小换大，实际 ${smallBig}`);

  const shield = suggestBestTrades(
    snap({
      friends: [snapMinion(1, "3/6", 3, 6)],
      enemies: [snapMinion(9, "5/5圣盾", 5, 5, { shield: true })],
    })
  );
  assert(shield.includes("破") && shield.includes("圣盾"), `应推荐活着的破盾，实际 ${shield}`);
  assert(shield.length <= MAX_TRADE_SUMMARY_CHARS, `交换文案应 <=55 字，实际 ${shield.length}`);
}

// ---------- ④ 拒绝亏本白送：最多两条、斩杀时不给交换 ----------
function testBadTrades() {
  const feed = suggestBestTrades(
    snap({
      friends: [snapMinion(1, "2/3", 2, 3)],
      enemies: [snapMinion(9, "5/5", 5, 5)],
    })
  );
  assert(feed === "", `换不掉还白送不得推荐，实际 ${feed}`);

  const shieldFeed = suggestBestTrades(
    snap({
      friends: [snapMinion(1, "2/3", 2, 3)],
      enemies: [snapMinion(9, "5/5圣盾", 5, 5, { shield: true })],
    })
  );
  assert(shieldFeed === "", "破盾但自己死也不算优势交换");

  const many = suggestBestTrades(
    snap({
      friends: [
        snapMinion(1, "3/4甲", 3, 4),
        snapMinion(2, "2/3乙", 2, 3),
        snapMinion(3, "4/5丙", 4, 5),
      ],
      enemies: [
        snapMinion(9, "3/2甲", 3, 2),
        snapMinion(10, "2/1乙", 2, 1),
        snapMinion(11, "1/1丙", 1, 1),
      ],
    })
  );
  assert(many.split("；").length <= 2, "最多两条交换建议");
  assert(many.length <= MAX_TRADE_SUMMARY_CHARS, "多条时总长仍 <=55 字");

  const lethalSnap = snap({
    friends: [snapMinion(1, "5/5", 5, 5)],
    enemies: [snapMinion(9, "3/2", 3, 2)],
    tactical: {
      hasLethal: true,
      maxTotalDamage: 12,
      oppEffectiveHp: 10,
      lethalSteps: ["5/5 打脸 (5伤)"],
    },
  });
  assert(suggestBestTrades(lethalSnap) === "", "已能斩杀时不得再给交换建议");
}

// ---------- ⑤ 出牌 Prompt 注入 ----------
function testPromptInjection() {
  const lethalSnap = snap({
    tactical: {
      hasLethal: true,
      maxTotalDamage: 12,
      oppEffectiveHp: 10,
      lethalSteps: ["5/5 打脸 (5伤)"],
    },
  });
  const lethalPrompt = buildCoachPrompt({
    boardSnapshot: lethalSnap,
    tactical: lethalSnap.tactical,
    deckName: "法师",
    oppArchetype: "猎人-快攻",
  });
  assert(lethalPrompt.includes("【必杀线】"), "必杀线必须注入 Prompt");
  assert(lethalPrompt.includes("优先走斩杀路线"), "必杀线必须压过模型多余解场");
  const lethalIdx = lethalPrompt.indexOf("【必杀线】");
  const stepsIdx = lethalPrompt.indexOf("steps 每条一句");
  assert(lethalIdx >= 0 && stepsIdx > lethalIdx, "必杀线应在 steps 规则之前");
  assert(lethalPrompt.length <= 1200, `必杀线 Prompt 守 1200，实际 ${lethalPrompt.length}`);

  const tradeSnap = snap({
    friends: [snapMinion(1, "3/4", 3, 4)],
    enemies: [snapMinion(9, "3/2", 3, 2)],
  });
  const tradePrompt = buildCoachPrompt({
    boardSnapshot: tradeSnap,
    tactical: tradeSnap.tactical,
    deckName: "法师",
    oppArchetype: "猎人-快攻",
  });
  assert(tradePrompt.includes("【推荐交换】3/4 吃掉敌方 3/2"), "优势交换应注入 Prompt");
  assert(!tradePrompt.includes("【必杀线】"), "未斩杀不得注入必杀线");
  assert(tradePrompt.includes("【战术 · "), "姿态行不能被交换行挤掉");
  assert(tradePrompt.includes("steps 每条一句"), "steps 规则不能被交换行挤掉");
  assert(tradePrompt.length <= 1200, `交换 Prompt 守 1200，实际 ${tradePrompt.length}`);
}

// ---------- ⑥ 1200 预算守卫：先丢攻略，再让战斗行，姿态与 steps 永不让 ----------
function longPrompt(handCount, enemyCount = 1, friendCount = 1) {
  const hand = Array.from({ length: handCount }, (_, i) => ({
    id: 400 + i,
    cardId: `LONG_${i}`,
    name: `长牌${i + 1}`,
    cost: 1,
    type: "SPELL",
  }));
  const textIndex = new Map(
    Array.from({ length: 12 }, (_, i) => [
      `LONG_${i}`,
      `第${i}条完整法术效果说明，如果你在本回合施放过法术，便造成额外伤害并抽一张牌且法力值消耗减少一点，触发条件务必看清。`,
    ])
  );
  const friends = Array.from({ length: friendCount }, (_, i) =>
    snapMinion(1 + i, i === 0 ? "3/4" : `友怪${i}`, 3, 4, { cardId: `LONG_${i % 10}` })
  );
  const enemies = Array.from({ length: enemyCount }, (_, i) =>
    snapMinion(9 + i, i === 0 ? "3/2" : `敌怪${i}`, 3, 2, { cardId: `LONG_${i % 10}` })
  );
  const base = snap({ hand, friends, enemies });
  return buildCoachPrompt({
    boardSnapshot: base,
    tactical: base.tactical,
    deckName: "法师",
    oppArchetype: "猎人-快攻",
    playbookHint: "前期紧盯任务进度，靠低费法术与发现做完任务，后期靠奖励终结并且防好对手关键回合的群解与爆发",
    cardTextIndex: textIndex,
  });
}

function testBudgetGuard() {
  // 临界档：攻略让位后战斗行仍保留，且压回 NORMAL_PROMPT_BUDGET。
  const tight = longPrompt(7, 5, 5);
  assert(tight.length <= NORMAL_PROMPT_BUDGET, `临界长效果 + 战斗行应压回 ${NORMAL_PROMPT_BUDGET}，实际 ${tight.length}`);
  assert(tight.includes("【推荐交换】"), "战斗行优先级高于攻略");
  assert(!tight.includes("【卡组思路】"), "超预算先丢攻略");

  // 更长的牌表：连战斗行也让位，但绝不挤掉姿态与 steps（走压缩梯度）。
  const longer = longPrompt(10, 7, 4);
  assert(!longer.includes("【推荐交换】"), "连战斗行都超线时应让位");
  assert(longer.length <= MAX_PROMPT_CHARS, `既有压缩梯度仍守 ${MAX_PROMPT_CHARS}，实际 ${longer.length}`);
  assert(longer.includes("【战术 · "), "预算压缩后姿态仍在");
  assert(longer.includes("steps 每条一句"), "预算压缩后 steps 规则仍在");
}

module.exports = async function testCombatSolver() {
  console.log("\n=== 36. D63 本地必杀线与最优交换断言 ===");
  testNoTauntLethal();
  testTauntLethal();
  testGoodTrades();
  testBadTrades();
  testPromptInjection();
  testBudgetGuard();
  console.log("  [PASS] 无墙/过墙斩杀 + 差1血不误报 + 白吃小换大破盾 + 白送拒绝 + Prompt 注入与 1200 预算");
};
