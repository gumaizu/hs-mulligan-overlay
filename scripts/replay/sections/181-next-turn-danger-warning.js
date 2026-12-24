"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  inferOpponentDeck,
  computeNextTurnDanger,
} = require("../../../src/core/oppDeckInferencer");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");

/** 181. 敌下回合清场/直伤点名预警（公开信息概率 + 低置信度不瞎编 + 超预算保留），全部合成脱敏数据。 */

const ROOT = path.join(__dirname, "../../..");

function comb(n, k) {
  let r = 1n;
  for (let i = 1; i <= k; i++) r = (r * BigInt(n - k + i)) / BigInt(i);
  return r;
}

function refBothPct(k, h, d, draws) {
  const n = h + d;
  const m = Math.min(d, draws);
  const denom = comb(n, k);
  if (denom <= 0n) return null;
  const miss = d - m >= k ? comb(d - m, k) : 0n;
  const p = 1 - Number(miss) / Number(denom);
  return Math.round(p * 100);
}

function baseSnap(overOpp = {}, overMana = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 13,
    displayTurn: 7,
    mana: { avail: 7, max: 7, oppMax: 6, ...overMana },
    me: { hp: 25, armor: 0, handCount: 4, heroPower: {}, hand: [], minions: [] },
    opp: { classZh: "术士", hp: 20, armor: 0, handCount: 5, deckCount: 20, minions: [], ...overOpp },
  };
}

function testProbabilityAndFilter() {
  const cards = [
    { cardId: "SYN_AOE", name: "合成清场甲", cost: 7, remain: 2, text: "对所有敌方随从造成4点伤害。" },
    { cardId: "SYN_BURN", name: "合成直伤乙", cost: 4, remain: 2, text: "造成6点伤害。" },
    { cardId: "SYN_BIG", name: "合成高费丙", cost: 10, remain: 1, text: "造成10点伤害。" },
    { cardId: "SYN_WALL", name: "合成嘲讽丁", cost: 3, remain: 2, text: "嘲讽，战吼：抽一张牌。" },
    { cardId: "SYN_GONE", name: "合成已交戊", cost: 2, remain: 0, text: "对所有随从造成2点伤害。" },
  ];
  const opts = { nextMana: 7, oppHandCount: 5, oppDeckCount: 20 };
  const out = computeNextTurnDanger(cards, opts);
  assert.strictEqual(out.length, 2, "只保留够费、未交完的清场/直伤牌");
  assert.deepStrictEqual(out.map((x) => x.name), ["合成清场甲", "合成直伤乙"]);
  assert.strictEqual(out[0].kind, "清场");
  assert.strictEqual(out[1].kind, "直伤");
  assert.strictEqual(out[0].chancePct, 43, "k=2,H=5,D=20,抽1张：1-C(19,2)/C(25,2)=43%");
  assert.strictEqual(out[0].inHandOrDrawPct, 43);
  assert.strictEqual(out[0].inHandPct, 37);

  // 与独立组合数参考实现对拍多组公开计数与抽牌数
  for (const [k, h, d, draws] of [[1, 3, 22, 1], [2, 0, 25, 1], [2, 8, 10, 2], [1, 4, 0, 1], [3, 5, 5, 1]]) {
    const r = computeNextTurnDanger([{ name: "合成清场", cost: 2, remain: k, text: "对所有随从造成2点伤害" }], {
      nextMana: 6, oppHandCount: h, oppDeckCount: d, draws,
    })[0];
    assert(r && r.chancePct === refBothPct(k, h, d, draws), `概率偏差 k=${k},H=${h},D=${d},m=${draws}`);
  }

  // 空牌库无法再抽牌：N=4、手牌4张、k=1 必在手里 => 100%
  const emptyDeck = computeNextTurnDanger([{ name: "合成单张", cost: 1, remain: 1, text: "造成3点伤害" }], {
    nextMana: 5, oppHandCount: 4, oppDeckCount: 0,
  })[0];
  assert.strictEqual(emptyDeck.chancePct, 100);

  // 缺公开手牌或牌库数时不编百分比；由 oppMaxMana 推下回合费用
  const noCounts = computeNextTurnDanger(cards, { oppMaxMana: 6 });
  assert.strictEqual(noCounts.length, 2, "oppMaxMana=6 可推出下回合 7 费");
  assert(noCounts.every((x) => x.chancePct === null && x.inHandOrDrawPct === null), "缺公开数量不得编概率");

  // 只读公开数量，不读取任何手牌身份等隐藏信息
  const withHidden = computeNextTurnDanger(cards, {
    ...opts, oppHand: [{ cardId: "SECRET_HAND_CARD", name: "隐藏手牌身份" }], oppDeckCards: ["HIDDEN_DECK"],
  });
  assert.deepStrictEqual(withHidden, out, "不得使用隐藏手牌/牌库内容，仅用公开计数");
  console.log("  [PASS] 危险牌过滤 + 超几何在手或下回合抽到概率 + 仅公开信息边界");
}

function testNamedWarningAndGuards() {
  const dangerPool = [
    { cardId: "SYN_AOE", name: "合成清场甲", cost: 7, remain: 2, text: "对所有敌方随从造成4点伤害。" },
    { cardId: "SYN_BURN", name: "合成直伤乙", cost: 4, remain: 1, text: "造成6点伤害。" },
  ];
  const snap = baseSnap();
  const named = packEnrichedPromptBlocks(snap, null, {
    turnIntelligence: { oppDeck: { confidence: 0.82, nearTwin: false, remainingKeyCards: dangerPool } },
    oppDeckInference: { confidence: 0.99, remainingKeyCards: [{ name: "诱饵假牌", cost: 1, remain: 1, text: "造成99点伤害" }] },
  });
  assert(named.warnings.includes("敌下回合7费·防合成清场甲余2/约43%"), `应点名最高概率危险牌：${named.warnings}`);
  assert(named.memory.includes("敌下回合7费·防合成清场甲余2/约43%") && !named.memory.includes("诱饵假牌"), "总线推断优先且不泄露诱饵");
  assert(named.memory.length <= 200);

  // 低置信度：即使塞入剩余牌列表也不点名、不报概率
  const weak = packEnrichedPromptBlocks(snap, null, {
    oppDeckInference: { confidence: 0.25, nearTwin: false, remainingKeyCards: dangerPool },
  });
  assert(weak.warnings.includes("敌下回合7费·高危清场/直伤窗口"));
  assert(!weak.memory.includes("合成清场") && !weak.memory.includes("约") && !weak.warnings.join("").includes("%"));

  // 近似形态 nearTwin 可沿用推断器门槛
  const twin = packEnrichedPromptBlocks(snap, null, {
    oppDeckInference: { confidence: 0.3, nearTwin: true, remainingKeyCards: dangerPool },
  });
  assert(twin.warnings.some((w) => w.startsWith("敌下回合7费·防合成")));

  // 缺公开手牌/牌库数、或只有下回合不够费的危险牌：退回通用窗口，不编名字与百分比
  const noCounts = packEnrichedPromptBlocks(baseSnap({ handCount: null, deckCount: null }), null, {
    oppDeckInference: { confidence: 0.9, remainingKeyCards: dangerPool },
  });
  assert(noCounts.warnings.includes("敌下回合7费·高危清场/直伤窗口") && !noCounts.warnings.join("").includes("%"));
  const tooExpensive = packEnrichedPromptBlocks(snap, null, {
    oppDeckInference: {
      confidence: 0.9,
      remainingKeyCards: [{ name: "合成十费炎爆", cost: 10, remain: 2, text: "造成10点伤害" }],
    },
  });
  assert(!tooExpensive.memory.includes("合成十费炎爆") && !tooExpensive.warnings.join("").includes("%"));

  // 真实 inferOpponentDeck 结果接入（合成已交牌序列，无任何玩家标识）
  const HELLFIRE = "CORE_CS2_062";
  const inf = inferOpponentDeck({
    oppClass: "术士",
    oppPlayed: [{ cardId: "TLC_451", count: 1 }, { cardId: HELLFIRE, count: 1 }],
    oppMaxMana: 8,
    cardTextIndex: new Map([[HELLFIRE, "对所有角色造成3点伤害。"]]),
  });
  assert(inf.confidence >= 0.4 && inf.remainingKeyCards.length > 0);
  const live = packEnrichedPromptBlocks(baseSnap({ handCount: 6, deckCount: 21 }, { oppMax: 8 }), null, {
    turnIntelligence: { oppDeck: inf },
  });
  const top = computeNextTurnDanger(inf.remainingKeyCards, {
    nextMana: 9, oppHandCount: 6, oppDeckCount: 21,
  }).find((d) => Number.isFinite(d.chancePct));
  assert(top && live.warnings.includes(`敌下回合9费·防${top.name}余${top.remain}/约${top.chancePct}%`), `真实推断未接上点名预警：${live.warnings}`);

  // 脱敏：分别注入合成战网名与伪造日志路径，warning 与整段文本都不泄露
  const packOne = (name) => packEnrichedPromptBlocks(snap, null, {
    oppDeckInference: {
      confidence: 0.95,
      remainingKeyCards: [{ name, cost: 4, remain: 1, text: "对所有随从造成4点伤害" }],
    },
  });
  const dirtyBt = packOne("合成假人#123456");
  const dirtyPath = packOne("D:\\FakeHearthstone\\Logs\\Power.log");
  const allOut = dirtyBt.warnings.join("") + dirtyBt.text + dirtyPath.warnings.join("") + dirtyPath.text;
  assert(!/#\d{3,8}/.test(allOut) && !allOut.includes("FakeHearthstone") && !allOut.includes("Power.log"), "脱敏失败");
  assert(dirtyBt.warnings.join("").includes("玩家") && dirtyPath.warnings.join("").includes("[路径]"), "应替换为玩家/[路径]");
  console.log("  [PASS] 点名预警格式 + 总线优先 + 低置信/缺公开计数兜底 + 脱敏");
}

function testFreePlanPriorityAndSizes() {
  for (const f of ["src/core/oppDeckInferencer.js", "src/core/promptContextPacker.js", "src/core/freePlan.js"]) {
    const bytes = fs.statSync(path.join(ROOT, f)).size;
    assert(bytes <= 20000, `${f} 不得超过 20000B，实际 ${bytes}`);
  }
  const snap = baseSnap();
  const extraContext = {
    simResult: { lines: [{ id: "A", score: 80, plays: [] }, { id: "B", score: 50, plays: [] }] },
    turnIntelligence: {
      oppDeck: {
        confidence: 0.86,
        summary: "合成控制术 86%｜疑余关键: 合成清场甲×2(7费)",
        remainingKeyCards: [{ name: "合成清场甲", cost: 7, remain: 2, text: "对所有随从造成4点伤害" }],
      },
    },
    secretState: { secrets: [{ pool: [{ name: "法术反制", triggers: ["play_spell"] }] }] },
    burnClock: { active: true, twoTurnTotalDamage: 20, enemyEffectiveHp: 24, thisTurnMaxFace: 10, oppBoardAttack: 5, turnsToDie: 2 },
  };
  const prompt = buildFreePlanPrompt({
    boardSnapshot: snap,
    extraContext,
    ledgerLines: `【牌库】${"低优台账填充".repeat(900)}`,
    anchorLines: `【锚点】控场\n【前瞻】${"低优先瞻长说明".repeat(120)}`,
    correction: "合成纠错占位".repeat(10),
  });
  assert(prompt.length <= MAX_FREE_PROMPT_CHARS, `Prompt 超 3800 预算：${prompt.length}`);
  assert(prompt.length > 3000, "高预算压力用例应确实接近预算上限");
  const fullLines = packEnrichedPromptBlocks(snap, extraContext.simResult, extraContext).lines;
  for (const marker of ["【候选分差】", "【敌方构筑】", "【抢脸时钟】", "【敌方奥秘】"]) {
    const fullLine = fullLines.find((l) => l.includes(marker));
    assert(fullLine && prompt.includes(fullLine), `超预算须完整保留 ${marker}：${prompt.length}`);
  }
  for (const core of ["【协议】", "【手牌】", "仅输出JSON"]) assert(prompt.includes(core), `核心锚点缺失：${core}`);
  assert(!prompt.includes("低优台账填充".repeat(900)), "超长低优台账不得整段挤掉 enr 情报");
  console.log("  [PASS] freePlan 超 3800 裁剪优先保敌方构筑/奥秘/抢脸时钟/候选分差 + 三文件 <=20KB");
}

module.exports = async function section181() {
  console.log("\n=== 181. 敌下回合危险牌点名预警与超预算保留 ===");
  testProbabilityAndFilter();
  testNamedWarningAndGuards();
  testFreePlanPriorityAndSizes();
};
