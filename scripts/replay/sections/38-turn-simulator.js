"use strict";

const { assert } = require("../helpers");
const {
  simulateTurnLines,
  simulateFromTactical,
  scoreEndOfTurn,
  cloneState,
  LETHAL_SCORE,
  MAX_SUMMARY_CHARS,
} = require("../../../src/core/turnSimulator");
const {
  buildCoachPrompt,
  NORMAL_PROMPT_BUDGET,
  MAX_PROMPT_CHARS,
} = require("../../../src/core/aiCoach");

/**
 * 38. D65 单回合局部推演引擎。
 *
 * 在内存副本里把 3~5 条「出牌 + 交换/走脸」路线各跑一遍，按回合末场面打分选最优。
 * 本段钉：斩杀压倒、法强清场高于裸打走脸、高攻残血怪交换保场高于盲走脸、
 * 异常/空候选安全回退、Prompt 注入与 1200 预算让位。
 */

function board({ mana = 0, me = [], opp = [], oppHp = 20, myHp = 30, spellPower = 0, hand = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    mana: { avail: mana, max: Math.max(mana, 10) },
    me: { hp: myHp, armor: 0, damage: 0, spellPower, minions: me, hand },
    opp: { classZh: "法师", hp: oppHp, armor: 0, damage: 0, minions: opp },
  };
}

function unit(id, name, atk, hp, extra = {}) {
  return { id, name, atk, hp, rem: 1, canHitFace: true, ...extra };
}

// ---------- ① 斩杀路线绝对压过非斩杀 ----------
function testLethalDominates() {
  const snap = board({
    mana: 2,
    oppHp: 7,
    me: [unit(1, "3/2", 3, 2)],
    opp: [],
  });
  const fire = { id: "fire", label: "火球走脸", plays: [{ name: "火球术", cardId: "CS2_029", cost: 2, type: "S", damage: 6 }] };
  const pass = { id: "pass", label: "空过", plays: [{ name: "无", cost: 0, type: "S" }] };
  const res = simulateTurnLines(snap, [pass, fire], { strategies: ["face"] });
  assert(res && res.bestLine.id === "fire", `斩杀路线应胜出，实际 ${res && res.bestLine.id}`);
  assert(res.score >= LETHAL_SCORE, `斩杀得分应 >= ${LETHAL_SCORE}，实际 ${res.score}`);
  assert(res.summary.includes("斩杀"), `摘要应写回合末斩杀，实际 ${res.summary}`);
  assert(res.summary.length <= MAX_SUMMARY_CHARS, "摘要 <=55 字");
  assert(res.oppEffectiveHp === 0, "回合末敌方有效血应为 0");
}

// ---------- ② 法强 + 伤害法术清场高于裸打走脸 ----------
function testSpellPowerClearBeatsFace() {
  const snap = board({
    mana: 6,
    me: [unit(1, "法强怪", 1, 1, { sp: 2, rem: 0 })],
    opp: [unit(2, "5/5", 5, 5), unit(3, "4/4", 4, 4)],
  });
  // 横扫(4) + 法强(2) = 6，清掉 5/5 与 4/4；裸火球(6+2=8) 打脸不清场。
  const clear = { id: "clear", plays: [{ name: "横扫", cardId: "CS2_012", cost: 3, type: "S" }] };
  const face = { id: "face", plays: [{ name: "火球术", cardId: "CS2_029", cost: 4, type: "S", damage: 6 }] };
  const res = simulateTurnLines(snap, [face, clear], { strategies: ["face"] });
  assert(res && res.bestLine.id === "clear", `法强清场应胜出，实际 ${res && res.bestLine.id}`);
  assert(res.oppEffectiveHp === 20, "清场路线不打脸，敌方仍 20 血");
}

// ---------- ③ 敌方高攻残血怪存在时，交换保场高于盲目走脸 ----------
function testTradeBeatsBlindFace() {
  const snap = board({
    mana: 0,
    me: [unit(1, "3/3", 3, 3)],
    opp: [unit(2, "5/2", 5, 2)],
  });
  const line = { id: "x", plays: [{ name: "无", cost: 0, type: "S" }] };
  const trade = simulateTurnLines(snap, [line], { strategies: ["trade"] });
  const face = simulateTurnLines(snap, [line], { strategies: ["face"] });
  assert(trade && face, "两条策略都应产出结果");
  assert(trade.score > face.score, `交换保场(${trade.score})应高于盲目走脸(${face.score})`);
  assert(trade.summary.includes("吃掉"), `交换摘要应写吃掉，实际 ${trade.summary}`);
}

// ---------- ④ 异常 / 空候选安全回退不抛错 ----------
function testSafeFallback() {
  assert(simulateTurnLines(null, []) === null, "空快照应返回 null");
  assert(simulateTurnLines(board(), []) === null, "空候选应返回 null");
  assert(simulateTurnLines(board(), null) === null, "候选非数组应返回 null");
  const weird = simulateTurnLines(board(), [{ plays: [null, {}] }], { strategies: ["face"] });
  // 全空动作会被过滤；即便保留也不该抛错
  assert(weird === null || (weird && typeof weird.score === "number"), "畸形候选不应抛错");
  const sc = scoreEndOfTurn(cloneState(board()));
  assert(Number.isFinite(sc), "空场面打分应是有限数");
  assert(simulateFromTactical(board(), null) === null, "无 tactical 应返回 null");
  assert(simulateFromTactical(board(), { playSuggestion: null }) === null, "无 playSuggestion 应返回 null");
}

// ---------- ⑤ Prompt 注入与 1200 预算守卫 ----------
function testPromptInjectionAndBudget() {
  const snap = board({
    mana: 4,
    me: [unit(1, "3/2", 3, 2)],
    hand: [{ cardId: "CS2_029", name: "火球术", cost: 4 }],
  });
  const tac = {
    hasLethal: false,
    playSuggestion: {
      summary: "火球+随从",
      steps: ["打出 火球术", "3/2 走脸"],
      plan: {
        plays: [
          { name: "火球术", cardId: "CS2_029", cost: 4, type: "S", damage: 6 },
          { name: "3/2", atk: 3, hp: 2, rem: 1, type: "M" },
        ],
      },
      alternatives: [],
    },
  };
  // 有明确 turnSim 时优先用它，证明注入点存在（不需要内部再算）。
  const sim = { summary: "推演：火球解场后随从站场，回合末敌14血", score: 42 };
  const prompt = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: tac,
    deckName: "法师",
    turnSim: sim,
  });
  assert(prompt.includes("【最优推演】"), "Prompt 应注入【最优推演】行");
  assert(prompt.includes(sim.summary), "推演摘要应出现在 Prompt 中");
  assert(prompt.length <= NORMAL_PROMPT_BUDGET, `常规 Prompt 守 1200，实际 ${prompt.length}`);
  assert(prompt.includes("steps 每条"), "steps 规则不能被挤掉");
  assert(prompt.includes("仅输出JSON"), "JSON schema 不能被挤掉");

  // 有【必杀线】时不注入推演，避免重复抢位置。
  const lethalTac = { ...tac, hasLethal: true, maxTotalDamage: 10, oppEffectiveHp: 7, lethalSteps: ["火球+场攻斩杀"] };
  const lethalPrompt = buildCoachPrompt({ boardSnapshot: snap, tactical: lethalTac, turnSim: sim });
  assert(lethalPrompt.includes("【必杀线】"), "必杀线仍应注入");
  assert(!lethalPrompt.includes("【最优推演】"), "有必杀线时推演行必须让位");

  // 超预算让位顺序：先丢攻略，推演行排在攻略之后才轮到。
  // 用长手牌 + 长效果 + 超长攻略把 Prompt 顶过 NORMAL_PROMPT_BUDGET，验证攻略先被丢、steps 规则不丢。
  const heavyIdx = new Map(
    Array.from({ length: 10 }, (_, i) => [
      "H" + i,
      `第${i}张超长手牌完整效果文本，触发战吼并发现一张牌且其法力值消耗减少两点同时对敌方随从造成伤害并抽一张牌再获得护甲。`.repeat(2),
    ])
  );
  const heavySnap = board({
    mana: 10,
    me: Array.from({ length: 7 }, (_, i) => ({ cardId: "H" + i, name: "长名随从" + i, atk: 3, hp: 3, rem: 1 })),
    opp: Array.from({ length: 7 }, (_, i) => ({ cardId: "H" + i, name: "敌方随从" + i, atk: 3, hp: 3 })),
    hand: Array.from({ length: 10 }, (_, i) => ({
      cardId: "H" + i,
      name: "超长效果牌" + "啊".repeat(40),
      cost: 1,
    })),
  });
  const sim55 = { summary: "推演：火球解场后站场，回合末敌14血", score: 42 };
  const heavy = buildCoachPrompt({
    boardSnapshot: heavySnap,
    tactical: tac,
    playbookHint: "攻略".repeat(120),
    turnSim: sim55,
    cardTextIndex: heavyIdx,
  });
  assert(!heavy.includes("【卡组思路】"), "超预算先丢攻略");
  assert(heavy.length <= MAX_PROMPT_CHARS, `压缩后 Prompt 不超 ${MAX_PROMPT_CHARS} 硬顶，实际 ${heavy.length}`);
  assert(heavy.includes("steps 每条"), "无论怎么压缩，steps 规则必须保留");
  assert(heavy.includes("仅输出JSON"), "压缩后 JSON schema 仍保留");

  // 推演摘要被防御性截断到 55 字：即便调用方传入超长摘要也不会撑爆预算。
  const hugeSim = { summary: "推演：" + "很长".repeat(300), score: 1 };
  const capped = buildCoachPrompt({ boardSnapshot: snap, tactical: tac, turnSim: hugeSim });
  const simLineText = capped.split("\n").find((l) => l.includes("【最优推演】"));
  assert(simLineText && simLineText.length <= 55 + 6, `推演行应被截断到 55 字左右，实际 ${simLineText && simLineText.length}`);
}

function testDamageResolution() {
  const { applyPlay, applyAttack } = require("../../../src/core/turnSettle");
  const { classifyCard } = require("../../gen-aoe-spec");
  const { getAoeSpec } = require("../../../src/core/aoeSpec");
  const magma = { name: "麦芽岩浆", cardId: "VAC_323", cost: 2, type: "S", damage: 1 };
  for (const cardId of ["VAC_323", "VAC_323t", "VAC_323t2"]) {
    const spec = classifyCard({ id: cardId, text: "对所有敌人造成$1点伤害。", type: "SPELL" });
    assert.strictEqual(getAoeSpec(cardId).scope, spec.scope);
    const snap = board({ mana: 2, oppHp: 1, opp: [unit(2, "墙", 5, 1, { taunt: true })] });
    const sim = simulateTurnLines(snap, [{ ...magma, cardId }], { strategies: ["face"] });
    const end = sim.lines[0].metrics;
    assert(end.lethal && !end.oppMinions && end.meHp === 30, cardId + " 应同时清墙并斩杀");
    assert(snap.opp.hp === 1 && snap.opp.minions[0].hp === 1, "不修改原始快照");
  }
  const s = cloneState(board({ mana: 6, spellPower: 1, me: [unit(1, "友方", 1, 1)],
    opp: [{ hp: 3, stealth: true }, { hp: 1, immune: true }, { hp: 1, dormant: true }] }));
  s.opp.armor = 1;
  applyPlay(s, magma);
  assert.deepStrictEqual(s.opp.minions.map(m => m.hp), [1, 1, 1]);
  assert(s.opp.hp === 19 && s.opp.armor === 0 && s.me.minions[0].hp === 1, "法强只算一次，先扣甲且不伤友军");

  const multi = cloneState(board({ mana: 2, opp: [{ hp: 1, shield: true }, { hp: 2, reborn: true }] }));
  applyPlay(multi, { cardId: "BT_514", name: "献祭光环", type: "S", cost: 2 });
  assert(multi.opp.minions.length === 1 && multi.opp.minions[0].hp === 1 && !multi.opp.minions[0].reborn,
    "两段伤害先破盾再扣血，复生只触发一次");
  const destroy = cloneState(board({ mana: 8, opp: [{ hp: 3, shield: true }] }));
  applyPlay(destroy, { name: "扭曲虚空", cardId: "EX1_312", cost: 8, type: "S" });
  assert.strictEqual(destroy.opp.minions.length, 0, "消灭穿盾");

  const fight = cloneState({ mana: { avail: 8 },
    me: { hp: 8, damage: 22, minions: [{ atk: 4, hp: 2, windfury: true }, { atk: 7, hp: 2, exhausted: true }] },
    opp: { health: 30, damage: 20, minions: [{ id: 3, taunt: true, reborn: true, hp: 1 }] } });
  applyAttack(fight, "face");
  assert(fight.me.hp === 8 && fight.opp.hp === 10 && !fight.opp.minions.length, "当前血量不再扣伤，风怒两次打完复生墙，疲惫怪不出手");
  const sp = cloneState(board({ mana: 8, me: [unit(5, "法强", 1, 1, { sp: 1 })] }));
  applyPlay(sp, { name: "地狱烈焰", cardId: "CS2_062", cost: 4, type: "S" });
  applyPlay(sp, { name: "火球术", cardId: "CS2_029", cost: 4, type: "S" });
  assert.strictEqual(sp.opp.hp, 10, "地狱烈焰打4后法强随从阵亡，火球只打6");
}

module.exports = async function testTurnSimulator() {
  console.log("\n=== 38. D65 单回合局部推演（斩杀 / 清场 / 交换 / 回退 / Prompt）断言 ===");
  testDamageResolution();
  testLethalDominates();
  testSpellPowerClearBeatsFace();
  testTradeBeatsBlindFace();
  testSafeFallback();
  testPromptInjectionAndBudget();
  console.log("  [PASS] 斩杀压倒 + 法强清场 + 交换保场 + 异常回退 + Prompt 注入与 1200 预算");
};
