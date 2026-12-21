"use strict";

const { assert } = require("../helpers");
const {
  JUDGE_JSON_SCHEMA,
  buildJudgePrompt,
  parseJudgeResponse,
} = require("../../../src/core/judgeMode");
const { planCoachRequest, resolveAdvice } = require("../../../src/main/coachDispatch");

/** 147b. 裁判模式：对手情报单行注入 + watch_out 解析/截断 + resolveAdvice 透传。 */

const SNAP = {
  active: true,
  isMyTurn: true,
  turn: 5,
  mana: { avail: 4, max: 4 },
  me: { hp: 30, armor: 0, hand: [{ cardId: "ANGER", name: "愤怒", cost: 2, type: "S" }], minions: [] },
  opp: { hp: 30, armor: 0, minions: [] },
};

const LINE_COMPARE = {
  primary: { id: "A" },
  alternative: { id: "B" },
  promptBlock: "【备选对比】A=解场；B=抢脸。差：B 多打 6 点脸。",
};

const TURN_SIM = {
  lines: [
    { id: "A", plays: [{ name: "愤怒", type: "S" }] },
    { id: "B", plays: [{ name: "横扫", type: "S" }] },
  ],
  bestLine: { id: "A", plays: [{ name: "愤怒", type: "S" }] },
};

module.exports = async function testJudgeWatchOut() {
  // schema 可选字段，不进 required
  assert(JUDGE_JSON_SCHEMA.properties.watch_out.type === "string", "schema 应含可选 watch_out");
  assert(!JUDGE_JSON_SCHEMA.required.includes("watch_out"), "watch_out 不得进 required");

  // 1) 情报注入：非空单行拼在 handReadLine 后，空时不占行，受 maxChars 约束
  const base = buildJudgePrompt({
    boardSnapshot: SNAP,
    handReadLine: "【读牌】对手留牌偏慢",
    lineCompare: LINE_COMPARE,
  });
  const empty = buildJudgePrompt({
    boardSnapshot: SNAP,
    handReadLine: "【读牌】对手留牌偏慢",
    intelSnippet: "   ",
    lineCompare: LINE_COMPARE,
  });
  assert(base === empty, "intelSnippet 为空时不得多占行");
  assert(base.includes('"watch_out"'), "Prompt 结尾应含可选 watch_out 协议");
  const intel = "【对手情报】敌奥秘候选2(法反/冰箱)；敌手牌3张";
  const withIntel = buildJudgePrompt({
    boardSnapshot: SNAP,
    handReadLine: "【读牌】对手留牌偏慢",
    intelSnippet: `  ${intel}  `,
    lineCompare: LINE_COMPARE,
  });
  assert(withIntel.includes(intel), "非空 intelSnippet 应出现在 Prompt 中");
  assert(withIntel.indexOf(intel) > withIntel.indexOf("【读牌】"), "情报应排在 handReadLine 之后");
  const flat = buildJudgePrompt({
    boardSnapshot: SNAP,
    intelSnippet: "【对手情报】甲\n乙",
    lineCompare: LINE_COMPARE,
  });
  assert(flat.includes("【对手情报】甲 乙") && !flat.includes("甲\n乙"), "intelSnippet 应压成单行");
  const capped = buildJudgePrompt({
    boardSnapshot: SNAP,
    intelSnippet: "【对手情报】" + "甲".repeat(900),
    lineCompare: LINE_COMPARE,
    maxChars: 520,
  });
  assert(capped.length <= 520, `Prompt 应受 maxChars 约束，实际 ${capped.length}`);

  // planCoachRequest judge 分支应自动注入 overlayIntel 情报
  const planned = planCoachRequest({
    ctx: { boardSnapshot: SNAP, overlayIntel: { oppHand: { handCount: 3, summaryText: "敌手牌3张" } } },
    lineCompare: LINE_COMPARE,
  });
  assert(planned.mode === "judge", "有备选线应走裁判模式");
  assert(planned.prompt.includes("【对手情报】"), "planCoachRequest 应透传对手情报到裁判 Prompt");

  // 2) 解析：watch_out / watchOut 均支持，清洗空白并截断 <= 28，缺省 ""
  const a = parseJudgeResponse(
    '{"pick":"B","reason":"抢脸","watch_out":"  防下回合6费\\n暴风雪，别铺满  "}'
  );
  assert(a && a.watchOut === "防下回合6费 暴风雪，别铺满", "watch_out 应清洗空白并透传");
  const b = parseJudgeResponse('{"pick":"A","reason":"解场","watchOut":"防烈焰风暴"}');
  assert(b && b.watchOut === "防烈焰风暴", "应兼容 watchOut 驼峰字段");
  const long = parseJudgeResponse(JSON.stringify({ pick: "A", reason: "解场", watch_out: "警".repeat(60) }));
  assert(long && long.watchOut.length === 28 && long.watchOut.length <= 28, "watch_out 应截断到 28 字内");
  const miss = parseJudgeResponse('{"pick":"A","reason":"解场"}');
  assert(miss && miss.watchOut === "", "缺失 watch_out 应返回空串");

  // 3) resolveAdvice judge 分支透传 watchOut
  const resolved = resolveAdvice({
    mode: "judge",
    advice: { pick: "B", reason: "抢脸", tradeoff: "取舍：不选A，因为慢", watchOut: "防6费暴风雪" },
    lineCompare: LINE_COMPARE,
    turnSim: TURN_SIM,
  });
  assert(resolved && resolved.judge === true && resolved.pick === "B", "裁判分支应选 B");
  assert(resolved.watchOut === "防6费暴风雪", "resolveAdvice 应透传 watchOut");
  const noWatch = resolveAdvice({
    mode: "judge",
    advice: { pick: "A", reason: "解场" },
    lineCompare: LINE_COMPARE,
    turnSim: TURN_SIM,
  });
  assert(noWatch && noWatch.watchOut === "", "无 watchOut 时裁判分支应给空串");

  console.log("  [PASS] 裁判模式 watch_out：情报单行注入 / 解析截断 / resolveAdvice 透传");
};
