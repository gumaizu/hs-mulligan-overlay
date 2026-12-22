"use strict";

const { assert } = require("../helpers");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");
const { buildJudgePrompt, MAX_JUDGE_PROMPT } = require("../../../src/core/judgeMode");

/** 164. 灰区取舍规则：防破坏与 Plan B 文案在自由规划与裁判 Prompt 中保底且不挤掉尾 JSON/watch_out。 */

function makeLongSnap() {
  const hand = Array.from({ length: 10 }, (_, i) => ({
    id: `h${i + 1}`,
    cardId: `CARD_${i + 1}`,
    name: `超长测试卡牌名称编号${i + 1}`,
    cost: (i % 5) + 1,
    text: "造成伤害并抽一张牌，若在本回合施放则获得护甲并强化后续法术效果。",
  }));
  return {
    active: true,
    isMyTurn: true,
    turn: 8,
    displayTurn: 8,
    mana: { avail: 8, max: 8, oppMax: 8 },
    me: { hp: 18, armor: 2, atk: 0, rem: 0, handCount: hand.length, hand, minions: [] },
    opp: { hp: 22, armor: 0, classZh: "术士", minions: [], secrets: [{ name: "未知奥秘" }] },
  };
}

function testFreePlanGreyTradeoff() {
  const p = buildFreePlanPrompt({ boardSnapshot: makeLongSnap(), deckName: "控制法" });
  assert(p.includes("【防过墙】"), "freePlan 应保留【防过墙】");
  assert(p.includes("奥秘"), "freePlan 应保留奥秘试探");
  assert(p.includes("防破坏"), "freePlan 应含 防破坏");
  assert(p.includes("Plan B"), "freePlan 应含 Plan B");
  assert(p.includes("仅输出JSON") && p.includes("watch_out"), "freePlan 应保尾 JSON 与 watch_out");
  assert(p.length <= MAX_FREE_PROMPT_CHARS, `freePlan 应守 ${MAX_FREE_PROMPT_CHARS} 字预算: ${p.length}`);

  const longLedger = "对局复盘长台账".repeat(500);
  const pTrunc = buildFreePlanPrompt({
    boardSnapshot: makeLongSnap(),
    deckName: "控制法",
    ledgerLines: longLedger,
    anchorLines: "锚点".repeat(300),
  });
  assert(pTrunc.length <= MAX_FREE_PROMPT_CHARS, `freePlan 超长截断应守预算: ${pTrunc.length}`);
  assert(pTrunc.includes("防破坏") && pTrunc.includes("Plan B"), "freePlan 超长截断应保留防破坏与 Plan B");
  assert(pTrunc.includes("仅输出JSON") && pTrunc.includes("watch_out"), "freePlan 超长截断应保尾 JSON 与 watch_out");
}

function testJudgeGreyTradeoff() {
  const p = buildJudgePrompt({
    boardSnapshot: makeLongSnap(),
    beatdownLine: "【定位】均势",
    handReadLine: "【读牌】过牌",
    intelSnippet: "【敌下回合9费】可交:扭曲虚空(8/1)",
    lineCompare: { promptBlock: "A: 出牌保节奏\nB: 解场防斩杀" },
  });
  assert(p.includes("防破坏"), "judgePrompt 应含 防破坏");
  assert(p.includes("Plan B"), "judgePrompt 应含 Plan B");
  assert(p.includes("仅输出JSON") && p.includes("watch_out"), "judgePrompt 应保尾 JSON 与 watch_out");
  assert(p.length <= MAX_JUDGE_PROMPT, `judgePrompt 应守 ${MAX_JUDGE_PROMPT} 字预算: ${p.length}`);

  const pTrunc = buildJudgePrompt({
    boardSnapshot: makeLongSnap(),
    beatdownLine: "【定位】".repeat(80),
    handReadLine: "【读牌】".repeat(80),
    intelSnippet: "【情报】".repeat(120),
    lessonLine: "【教训】".repeat(80),
    lineCompare: { promptBlock: "对比块超长文本".repeat(150) },
  });
  assert(pTrunc.length <= MAX_JUDGE_PROMPT, `judgePrompt 超长截断应守预算: ${pTrunc.length}`);
  assert(pTrunc.includes("防破坏") && pTrunc.includes("Plan B"), "judgePrompt 超长截断应保留防破坏与 Plan B");
  assert(pTrunc.includes("仅输出JSON") && pTrunc.includes("watch_out"), "judgePrompt 超长截断应保尾 JSON 与 watch_out");
}

module.exports = async function section164() {
  console.log("\n=== 164. 灰区取舍规则：防破坏与 Plan B 文案保底 ===");
  testFreePlanGreyTradeoff();
  testJudgeGreyTradeoff();
  console.log("  [PASS] freePlan/judgePrompt 保底防破坏与 Plan B 且不挤掉尾 JSON/watch_out");
};
