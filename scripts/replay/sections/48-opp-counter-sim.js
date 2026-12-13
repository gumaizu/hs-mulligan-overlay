"use strict";

const { assert } = require("../helpers");
const { simulateTurnLines } = require("../../../src/core/turnSimulator");
const { simulateOppCounter, virtualAoeDamage } = require("../../../src/core/oppCounterSim");
const { buildLineComparison, MAX_BLOCK_CHARS } = require("../../../src/core/lineComparator");
const { buildJudgePrompt, MAX_JUDGE_PROMPT } = require("../../../src/core/judgeMode");
const { DEFAULT_BUCKET } = require("../../../src/core/weightStore");
const { clampWeights } = require("../../../src/core/weightLearner");

/**
 * 48. D81 纯本地 2 层反推（Expected Minimax）。
 *
 *   ① 对手下回合能反杀 → 重罚贪脸线，翻盘推解场/架墙线；
 *   ② 7 费 + D76 群解预警 → 压低铺满打空手牌线，推适度铺场留牌线；
 *   ③ 己方必杀线跳过 2 层反推（0 惩罚）；
 *   ④ counterRiskTag 透传【备选对比】与裁判 Prompt，缺省上下文安全降级。
 */

const unit = (id, name, atk, hp, extra = {}) => ({ id, name, atk, hp, rem: 1, canHitFace: true, ...extra });

function mkSnap({ mana = 0, hand = [], me = [], opp = [], oppHp = 30, myHp = 30, oppHand = 3 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 5,
    mana: { avail: mana, max: 10, oppMax: 6 },
    me: { hp: myHp, armor: 0, spellPower: 0, hand, minions: me },
    opp: { hp: oppHp, armor: 0, handCount: oppHand, minions: opp },
  };
}

const playsOf = (defs) => defs.map((d) => ({ ...d }));
const minion = (name, cost, atk, hp, extra = {}) => ({ name, cost, type: "M", atk, hp, ...extra });

module.exports = async function testOppCounterSim() {
  console.log("\n[48] D81 2 层反推：反杀 / 白吃 / AOE 清场预期");

  // -------------------------------------------------------------------------
  // 1) 反手 A：下回合被反杀 → 重罚贪脸线，翻盘架墙线
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 4, myHp: 8, opp: [unit(9, "5/5", 5, 5)] });
    const cands = [
      { id: "greedy", label: "贪脸", plays: playsOf([minion("5/5", 4, 5, 5)]), attack: "trade" },
      { id: "wall", label: "架墙", plays: playsOf([minion("3/6墙", 4, 3, 6, { taunt: true })]), attack: "trade" },
    ];
    const plain = simulateTurnLines(snap, cands, {});
    const first = plain.lines[0].id;
    assert(first === "greedy", `无对手上下文时贪脸线应领先，实际 ${first}`);

    const oppContext = { oppNextMana: 6, oppHandCount: 3, oppSpeed: "aggro", expectAoeThreat: false };
    const guarded = simulateTurnLines(snap, cands, { oppContext });
    const greedy = guarded.lines.find((l) => l.id === "greedy");
    const wall = guarded.lines.find((l) => l.id === "wall");
    assert(guarded.lines[0].id === "wall", `反推后应改推架墙线，实际 ${guarded.lines[0].id}`);
    assert(greedy.lethalRisk > 0, "贪脸线应判定被反杀风险");
    assert(greedy.counterRiskTag.includes("反杀"), `风险标签应点名反杀，实际 ${greedy.counterRiskTag}`);
    assert(wall.counterPenalty === 0, `架墙挡住后不该再罚，实际 ${wall.counterPenalty}`);
    assert(greedy.score < greedy.baseScore, "最终分应是 1 层分减去反推惩罚");

    // 直接单测：嘲讽血量能吃掉爆发时不判反杀
    const safe = simulateOppCounter(
      { meHp: 8, myMinions: [{ atk: 3, hp: 6, taunt: true }], oppMinions: [{ atk: 5, hp: 5 }], handLeft: 2, lethal: false },
      oppContext,
      DEFAULT_BUCKET
    );
    assert(safe.lethalRisk === 0, "墙后血量够就不该判反杀");
  }

  // -------------------------------------------------------------------------
  // 2) 反手 B：7 费 + 群解预警 → 压低铺满打空线
  // -------------------------------------------------------------------------
  {
    const hand = [{ name: "小怪1", cost: 2 }, { name: "小怪2", cost: 2 }, { name: "小怪3", cost: 2 }, { name: "大怪", cost: 5 }];
    const snap = mkSnap({ mana: 6, hand, opp: [] });
    const cands = [
      {
        id: "flood",
        label: "铺满",
        plays: playsOf([minion("小怪1", 2, 2, 2), minion("小怪2", 2, 2, 2), minion("小怪3", 2, 2, 2)]),
        attack: "trade",
      },
      { id: "hold", label: "留牌", plays: playsOf([minion("大怪", 5, 5, 5)]), attack: "trade" },
    ];
    const plain = simulateTurnLines(snap, cands, {});
    assert(plain.lines[0].id === "flood", `无上下文时铺满线应领先，实际 ${plain.lines[0].id}`);

    const oppContext = { oppNextMana: 7, oppHandCount: 3, oppSpeed: "control", expectAoeThreat: true };
    const guarded = simulateTurnLines(snap, cands, { oppContext });
    const flood = guarded.lines.find((l) => l.id === "flood");
    assert(guarded.lines[0].id === "hold", `群解预警后应改推留牌线，实际 ${guarded.lines[0].id}`);
    assert(flood.aoeLoss > 0, "铺满线应算出群解损失");
    assert(flood.counterRiskTag.includes("群解"), `风险标签应点名群解，实际 ${flood.counterRiskTag}`);

    // 分层权重：control + expectAoeThreat 的惩罚必须高于普通对手
    const base = simulateOppCounter(
      { meHp: 30, myMinions: [{ atk: 2, hp: 2 }, { atk: 2, hp: 2 }, { atk: 2, hp: 2 }], oppMinions: [], handLeft: 1, lethal: false },
      { oppNextMana: 7, oppHandCount: 3, oppSpeed: "tempo", expectAoeThreat: false },
      DEFAULT_BUCKET
    );
    const high = simulateOppCounter(
      { meHp: 30, myMinions: [{ atk: 2, hp: 2 }, { atk: 2, hp: 2 }, { atk: 2, hp: 2 }], oppMinions: [], handLeft: 1, lethal: false },
      oppContext,
      DEFAULT_BUCKET
    );
    assert(high.aoeLoss > base.aoeLoss, `高警戒权重应更重：${base.aoeLoss} vs ${high.aoeLoss}`);
    assert(virtualAoeDamage(3) === 0 && virtualAoeDamage(5) === 2 && virtualAoeDamage(7) === 3 && virtualAoeDamage(9) === 4, "虚拟群解按费用分档");
  }

  // -------------------------------------------------------------------------
  // 3) 必杀线跳过 2 层反推（0 惩罚）
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 4, myHp: 6, me: [unit(1, "6/6", 6, 6)], oppHp: 4, opp: [unit(9, "5/5", 5, 5)] });
    const sim = simulateTurnLines(
      snap,
      [{ id: "lethal", label: "斩杀", plays: playsOf([minion("2/2", 1, 2, 2)]), attack: "face" }],
      { oppContext: { oppNextMana: 8, oppHandCount: 5, oppSpeed: "aggro", expectAoeThreat: true } }
    );
    assert(sim.lines[0].metrics.lethal === true, "夹具应打出必杀");
    assert(sim.lines[0].counterPenalty === 0 && sim.lines[0].counterRiskTag === "", "必杀线不参与 2 层反推");
    assert(
      simulateOppCounter({ lethal: true }, { oppNextMana: 8, oppHandCount: 5 }, DEFAULT_BUCKET).counterPenalty === 0,
      "直接调用也应跳过"
    );
  }

  // -------------------------------------------------------------------------
  // 4) 标签透传【备选对比】与裁判 Prompt；缺省上下文安全降级
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 4, hand: [{ name: "愤怒", cost: 2 }], opp: [unit(9, "3/2 海盗", 3, 2)] });
    const tactical = { hasLethal: false, playSuggestion: { summary: "本地建议", plan: { plays: [{ name: "愤怒", cost: 2 }] }, steps: ["打出 愤怒"], alternatives: [] } };
    const turnSim = {
      bestLine: { id: "A", label: "A", plays: [{ name: "愤怒", cost: 2 }], attack: "trade" },
      score: 40,
      summary: "解场",
      lines: [
        { id: "A", label: "A", attack: "trade", score: 40, baseScore: 40, counterPenalty: 0, counterRiskTag: "", plays: [{ name: "愤怒", cost: 2 }], metrics: { oppHp: 30, meHp: 30, oppBoardAtk: 0, meBoardAtk: 0, oppMinions: 0, meMinions: 0, handLeft: 2, manaLeft: 2, lethal: false } },
        { id: "B", label: "B", attack: "face", score: 35, baseScore: 60, counterPenalty: 25, counterRiskTag: "下回合有被反杀风险", plays: [{ name: "愤怒", cost: 2 }], metrics: { oppHp: 28, meHp: 30, oppBoardAtk: 3, meBoardAtk: 0, oppMinions: 1, meMinions: 0, handLeft: 2, manaLeft: 2, lethal: false } },
      ],
    };
    const cmp = buildLineComparison({ boardSnapshot: snap, tactical, turnSim });
    assert(cmp.alternative, "夹具应产出备选线");
    assert(cmp.promptBlock.includes("被反杀风险"), `备选对比应带风险标签，实际 ${cmp.promptBlock}`);
    assert(cmp.promptBlock.length <= MAX_BLOCK_CHARS, `对比块守 ${MAX_BLOCK_CHARS} 字，实际 ${cmp.promptBlock.length}`);

    const judge = buildJudgePrompt({ boardSnapshot: snap, lineCompare: cmp });
    assert(judge.includes("被反杀风险"), "裁判 Prompt 应能引用风险标签");
    assert(judge.length <= MAX_JUDGE_PROMPT, `裁判 Prompt 守 ${MAX_JUDGE_PROMPT} 字，实际 ${judge.length}`);

    // 缺省上下文：整条链路不出现风险标签（安全降级）
    const bare = simulateTurnLines(snap, [{ id: "A", label: "A", plays: playsOf([minion("2/2", 1, 2, 2)]), attack: "trade" }], {});
    assert(bare.lines.every((l) => l.counterRiskTag === "" && l.counterPenalty === 0), "没有对手上下文时一律 0 惩罚");
  }

  // -------------------------------------------------------------------------
  // 5) 可学习系数受 [0.65×,1.35×] 限幅（lethalRisk 不吃系数，属铁律）
  // -------------------------------------------------------------------------
  {
    assert(DEFAULT_BUCKET.simCounterRisk === 1 && DEFAULT_BUCKET.simAoeFear === 1, "两个折算系数默认 1.0");
    const clamped = clampWeights({ ...DEFAULT_BUCKET, simCounterRisk: 9, simAoeFear: 0.01 }, DEFAULT_BUCKET);
    assert(clamped.simCounterRisk === 1.35 && clamped.simAoeFear === 0.65, "折算系数同样受硬限幅");
    const heavy = simulateOppCounter(
      { meHp: 30, myMinions: [{ atk: 2, hp: 2 }, { atk: 2, hp: 2 }], oppMinions: [], handLeft: 3, lethal: false },
      { oppNextMana: 6, oppHandCount: 2, oppSpeed: "tempo" },
      { ...DEFAULT_BUCKET, simAoeFear: 1.35 }
    );
    const light = simulateOppCounter(
      { meHp: 30, myMinions: [{ atk: 2, hp: 2 }, { atk: 2, hp: 2 }], oppMinions: [], handLeft: 3, lethal: false },
      { oppNextMana: 6, oppHandCount: 2, oppSpeed: "tempo" },
      { ...DEFAULT_BUCKET, simAoeFear: 0.65 }
    );
    assert(heavy.aoeLoss > light.aoeLoss, "simAoeFear 应线性影响群解损失");
  }

  console.log("  [PASS] 反杀重罚翻盘 + 群解压低铺满 + 必杀跳过 + 标签透传与安全降级 + 系数限幅");
};
