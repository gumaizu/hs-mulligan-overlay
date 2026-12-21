"use strict";

const { assert } = require("../helpers");
const { buildJudgePrompt } = require("../../../src/core/judgeMode");
const { resolveAdvice } = require("../../../src/main/coachDispatch");

/** 154. 裁判模式取舍句：Prompt 禁写 A/B + resolveAdvice 把 A/B 换成人话意图标签。 */

const SNAP = {
  active: true,
  isMyTurn: true,
  turn: 5,
  mana: { avail: 4, max: 4 },
  me: { hp: 30, armor: 0, hand: [{ cardId: "ANGER", name: "愤怒", cost: 2, type: "S" }], minions: [] },
  opp: { hp: 30, armor: 0, minions: [] },
};

const LINE_COMPARE = {
  primary: { id: "A", intentLabel: "解场" },
  alternative: { id: "B", intentLabel: "打脸" },
  promptBlock: "【备选对比】A=解场；B=打脸。差：B 多打 2 脸。",
};

const TURN_SIM = {
  lines: [
    { id: "A", plays: [{ name: "愤怒", type: "S" }] },
    { id: "B", plays: [{ name: "横扫", type: "S" }] },
  ],
  bestLine: { id: "A", plays: [{ name: "愤怒", type: "S" }] },
};

module.exports = async function testTradeoffNoAb() {
  // a) Prompt 协议含「禁写A/B」约束
  const prompt = buildJudgePrompt({ boardSnapshot: SNAP, lineCompare: LINE_COMPARE });
  assert(prompt.includes("禁写A/B"), "裁判 Prompt 应包含「禁写A/B」约束");

  // b) pick A：不选B → 不选打脸
  const resA = resolveAdvice({
    mode: "judge",
    advice: { pick: "A", reason: "解场", tradeoff: "取舍：不选B，因为多打2脸但留4场攻易被返场" },
    lineCompare: LINE_COMPARE,
    turnSim: TURN_SIM,
  });
  assert(
    resA && resA.tradeoff === "取舍：不选打脸，因为多打2脸但留4场攻易被返场",
    `pick A 应替换为 rejected.intentLabel，实际 ${resA && resA.tradeoff}`
  );

  // c) pick B：不选方案A → 不选解场（primary.intentLabel）
  const resB = resolveAdvice({
    mode: "judge",
    advice: { pick: "B", reason: "抢脸", tradeoff: "取舍：不选方案A，因为解场慢" },
    lineCompare: LINE_COMPARE,
    turnSim: TURN_SIM,
  });
  assert(resB && resB.tradeoff === "取舍：不选解场，因为解场慢", `pick B 应替换为 primary.intentLabel，实际 ${resB && resB.tradeoff}`);

  // d) 缺失 intentLabel 时兜底「不选另一条线」
  const noLabel = {
    primary: { id: "A" },
    alternative: { id: "B" },
    promptBlock: LINE_COMPARE.promptBlock,
  };
  const resFallback = resolveAdvice({
    mode: "judge",
    advice: { pick: "A", reason: "解场", tradeoff: "取舍：不选B，因为慢" },
    lineCompare: noLabel,
    turnSim: TURN_SIM,
  });
  assert(resFallback && resFallback.tradeoff === "取舍：不选另一条线，因为慢", `缺 intentLabel 应兜底，实际 ${resFallback && resFallback.tradeoff}`);

  // 兜底 fallbackTradeoff 也统一过 humanizeTradeoff
  const resFb = resolveAdvice({
    mode: "judge",
    advice: { pick: "A", reason: "解场" },
    lineCompare: LINE_COMPARE,
    turnSim: TURN_SIM,
    fallbackTradeoff: "取舍：不选路线B，因为多打2脸易被返场",
  });
  assert(resFb && resFb.tradeoff === "取舍：不选打脸，因为多打2脸易被返场", `fallbackTradeoff 应同样替换，实际 ${resFb && resFb.tradeoff}`);

  // e) 不含 A/B 的正常取舍句原样保留
  const normal = "取舍：不选打脸，因为留场攻易被返场";
  const resNormal = resolveAdvice({
    mode: "judge",
    advice: { pick: "A", reason: "解场", tradeoff: normal },
    lineCompare: LINE_COMPARE,
    turnSim: TURN_SIM,
  });
  assert(resNormal && resNormal.tradeoff === normal, `正常取舍句应原样保留，实际 ${resNormal && resNormal.tradeoff}`);

  console.log("  [PASS] 取舍句禁写 A/B：Prompt 约束 / A/B 替换为意图标签 / 缺标签兜底 / 正常句保留");
};
