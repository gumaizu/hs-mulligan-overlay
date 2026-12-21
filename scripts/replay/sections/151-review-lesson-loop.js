"use strict";

const { assert } = require("../helpers");
const { buildCoachLessonLine } = require("../../../src/core/reviewDigest");
const { buildMulliganPrompt } = require("../../../src/core/planCoach");
const { MAX_JUDGE_PROMPT, buildJudgePrompt } = require("../../../src/core/judgeMode");
const { startMulligan } = require("../../../src/main/mulliganCoach");
const { planCoachRequest } = require("../../../src/main/coachDispatch");

/** 151. 赛后复盘闭环：buildCoachLessonLine → 留牌 / 裁判 Prompt 注入。 */

const mkEntry = (result, opp, lesson, verdict = "关键伏笔", deckName = "") => ({
  result,
  deckName,
  review: {
    oppArchetype: opp,
    review: { points: lesson ? [{ turn: 5, verdict, lesson }] : [] },
  },
});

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

function testLessonLine() {
  // 空 / 无效 / 无可提炼 → ""
  assert(buildCoachLessonLine([]) === "", "空数组应返回空串");
  assert(buildCoachLessonLine(null) === "", "null 应返回空串");
  assert(buildCoachLessonLine([{ result: "unknown" }, { result: "unknown", review: null }]) === "", "无复盘且 unknown 应返回空串");
  assert(buildCoachLessonLine([{ result: "win" }, { result: "loss" }]) === "", "无 lessons/verdicts/matchups 应返回空串");

  // 同对手 >= 2 局优先匹配
  const entries = [
    mkEntry("win", "任务牧", "先解场保血"),
    mkEntry("loss", "任务牧", "先解场保血"),
    mkEntry("loss", "任务牧", "留解牌", "败因"),
    mkEntry("loss", "快攻瞎", "别贪"),
    mkEntry("loss", "快攻瞎", "别贪"),
    mkEntry("loss", "快攻瞎", "别贪"),
  ];
  const line = buildCoachLessonLine(entries, { deckName: "控制法", oppArchetype: "任务牧" });
  assert(line.startsWith("【复盘提醒】"), `应带【复盘提醒】前缀，实际 ${line}`);
  assert(line.includes("对任务牧 1胜2负(33%)"), `应命中同对手子集，实际 ${line}`);
  assert(line.includes("教训：先解场保血"), `应带首条教训，实际 ${line}`);
  assert(line.length <= 64, `默认不超过 64 字，实际 ${line.length}`);
  assert(!line.includes("\n"), "必须是单行");

  // 同对手不足 2 局 → 回退同我方卡组
  const byDeck = [
    mkEntry("loss", "任务牧", "先解场保血", "关键伏笔", "控制法"),
    mkEntry("loss", "快攻瞎", "别贪", "关键伏笔", "控制法"),
    mkEntry("loss", "铺场骑", "铺场", "关键伏笔", "控制法"),
    mkEntry("loss", "任务牧", "无关教训", "关键伏笔", "快攻猎"),
    mkEntry("loss", "铺场骑", "无关教训2", "关键伏笔", "快攻猎"),
  ];
  const deckLine = buildCoachLessonLine(byDeck, { deckName: "控制法", oppArchetype: "任务牧" });
  assert(deckLine.includes("教训：先解场保血") && !deckLine.includes("无关教训"), `应回退同卡组子集，实际 ${deckLine}`);

  // 仅 topVerdicts 时的格式
  const verdictOnly = buildCoachLessonLine([{ result: "win", review: { oppArchetype: "任务牧", review: { points: [{ verdict: "关键伏笔" }] } } }], {
    oppArchetype: "任务牧",
  });
  assert(verdictOnly === "【复盘提醒】高频：关键伏笔", `仅 verdict 应输出高频文案，实际 ${verdictOnly}`);

  // 截断不超过 maxChars
  const long = buildCoachLessonLine(
    [mkEntry("loss", "任务牧", "先解场保血".repeat(20)), mkEntry("loss", "任务牧", "先解场保血")],
    { oppArchetype: "任务牧", maxChars: 16 }
  );
  assert(long.length <= 16 && long.endsWith("…"), `超长应截断至 maxChars 并补 …，实际 ${long}`);

  // 异常数据不抛错
  assert.doesNotThrow(() => {
    const weird = [null, 1, "x", { result: "unknown" }, { get review() { throw new Error("boom"); } }];
    buildCoachLessonLine(weird, { oppArchetype: "任务牧" });
  }, "异常数据不得抛错");
  assert(buildCoachLessonLine(undefined, null) === "", "undefined entries / null opts 应安全降级");
}

function testMulliganPrompt() {
  const base = buildMulliganPrompt({ cards: [], isCoin: false });
  assert(buildMulliganPrompt({ cards: [], isCoin: false, lessonLine: "" }) === base, "空 lessonLine 时 Prompt 必须完全一致");
  assert(buildMulliganPrompt({ cards: [], isCoin: false, lessonLine: "  \n\t " }) === base, "纯空白 lessonLine 不得占任何字符");

  const lesson = "【复盘提醒】对任务牧 1胜2负(33%)；教训：先解场保血";
  const withLesson = buildMulliganPrompt({ cards: [], isCoin: false, lessonLine: `  \n${lesson}\n  ` });
  assert(withLesson.includes(lesson), "带 lessonLine 时应包含该行");
  assert(withLesson.indexOf(lesson) > withLesson.indexOf("【开局】") && withLesson.indexOf(lesson) < withLesson.indexOf("【手牌】"), "应插在开局/metaLine 之后、手牌之前");
  const folded = buildMulliganPrompt({ cards: [], isCoin: false, lessonLine: "【复盘提醒】\n对任务牧  1胜2负" });
  assert(folded.includes("【复盘提醒】 对任务牧 1胜2负") && !folded.includes("【复盘提醒】\n"), "换行与多余空白应清洗成单行");
}

function testJudgePrompt() {
  const base = buildJudgePrompt({ boardSnapshot: SNAP, lineCompare: LINE_COMPARE });
  assert(buildJudgePrompt({ boardSnapshot: SNAP, lineCompare: LINE_COMPARE, lessonLine: "" }) === base, "空 lessonLine 时裁判 Prompt 必须一致");
  assert(buildJudgePrompt({ boardSnapshot: SNAP, lineCompare: LINE_COMPARE, lessonLine: " \n " }) === base, "空白 lessonLine 不得占字符");

  const lesson = "【复盘提醒】对任务牧 1胜2负(33%)；教训：先解场保血";
  const intel = "【对手情报】敌手牌3张";
  const withLesson = buildJudgePrompt({
    boardSnapshot: SNAP,
    lineCompare: LINE_COMPARE,
    intelSnippet: intel,
    lessonLine: ` ${lesson} `,
  });
  assert(withLesson.includes(lesson), "带 lessonLine 时应包含该行");
  assert(withLesson.indexOf(lesson) > withLesson.indexOf(intel), "lessonLine 应插在 intel 之后");
  assert(withLesson.includes('"watch_out"'), "尾部 JSON 指令应保留");

  const longLesson = "【复盘提醒】" + "甲".repeat(120);
  const capped = buildJudgePrompt({ boardSnapshot: SNAP, lineCompare: LINE_COMPARE, lessonLine: longLesson });
  assert(capped.length <= MAX_JUDGE_PROMPT, `裁判 Prompt 守 ${MAX_JUDGE_PROMPT} 字`);
  assert(capped.includes("…"), "超长 lessonLine 应被截断");
  assert(capped.includes("仅输出JSON"), "尾部 JSON 指令不得被截断");

  const squeezed = buildJudgePrompt({
    boardSnapshot: SNAP,
    lineCompare: LINE_COMPARE,
    intelSnippet: "【对手情报】" + "甲".repeat(900),
    lessonLine: lesson,
    maxChars: 520,
  });
  assert(squeezed.length <= 520, `超预算仍守 maxChars，实际 ${squeezed.length}`);
  assert(squeezed.includes("仅输出JSON") && squeezed.includes('"watch_out"'), "超预算时尾部 JSON 指令不得被截断");
}

async function testWiring() {
  const entries = [
    mkEntry("win", "任务牧", "先解场保血"),
    mkEntry("loss", "任务牧", "先解场保血"),
    mkEntry("loss", "任务牧", "留解牌"),
  ];
  const mkCtrl = (prompts, extra = {}) => ({
    _readConfig: () => ({ provider: { provider: "gemini", configured: true } }),
    _mulliganToken: 0,
    _mulliganInFlight: false,
    gamePlan: { applyMulligan() {}, applyLookahead() {}, snapshot: () => ({ anchor: "", triggers: [] }) },
    mulliganClient: { generateMulliganAdvice: async (p) => { prompts.push(p); return { ok: true, advice: { cards: [], anchor: "稳住", triggers: [] } }; } },
    ...extra,
  });

  // startMulligan 通过 ctrl.getReviewEntries
  const prompts = [];
  await startMulligan(mkCtrl(prompts, { getReviewEntries: () => entries }), {
    cards: [{ cardId: "ANGER", entityName: "愤怒" }],
    deckName: "控制法",
    oppArchetype: "任务牧",
  });
  assert(prompts.length === 1 && prompts[0].includes("【复盘提醒】对任务牧 1胜2负(33%)"), "startMulligan 应经 getReviewEntries 注入复盘行");

  // args.lessonLine 优先
  const prompts2 = [];
  await startMulligan(mkCtrl(prompts2, { getReviewEntries: () => entries }), {
    cards: [{ cardId: "ANGER", entityName: "愤怒" }],
    oppArchetype: "任务牧",
    lessonLine: "【复盘提醒】自定义",
  });
  assert(prompts2[0].includes("【复盘提醒】自定义") && !prompts2[0].includes("对任务牧"), "args.lessonLine 应优先于自动提炼");

  // args.reviewEntries 兜底 + getReviewEntries 抛错不阻塞
  const prompts3 = [];
  await startMulligan(
    mkCtrl(prompts3, { getReviewEntries: () => { throw new Error("boom"); } }),
    { cards: [{ cardId: "ANGER", entityName: "愤怒" }], oppArchetype: "任务牧", reviewEntries: entries }
  );
  assert(prompts3[0].includes("【复盘提醒】对任务牧"), "getReviewEntries 抛错时应回退 args.reviewEntries 且不阻塞");

  // planCoachRequest judge 模式：ctx.reviewEntries / ctx.lessonLine
  const byEntries = planCoachRequest({
    ctx: { boardSnapshot: SNAP, reviewEntries: entries, oppArchetype: "任务牧" },
    lineCompare: LINE_COMPARE,
  });
  assert(byEntries.mode === "judge" && byEntries.prompt.includes("【复盘提醒】对任务牧 1胜2负(33%)"), "judge 模式应经 ctx.reviewEntries 注入");

  const byLine = planCoachRequest({
    ctx: { boardSnapshot: SNAP, lessonLine: "【复盘提醒】直传行" },
    lineCompare: LINE_COMPARE,
  });
  assert(byLine.mode === "judge" && byLine.prompt.includes("【复盘提醒】直传行"), "judge 模式应透传 ctx.lessonLine");

  const plain = planCoachRequest({
    ctx: { boardSnapshot: SNAP, reviewEntries: [] },
    lineCompare: LINE_COMPARE,
  });
  assert(plain.mode === "judge" && !plain.prompt.includes("【复盘提醒】"), "空数据不得注入复盘行");
}

module.exports = async function testReviewLessonLoop() {
  console.log("\n=== 151. 赛后复盘闭环：lessonLine 提炼与 Prompt 注入 ===");
  testLessonLine();
  testMulliganPrompt();
  testJudgePrompt();
  await testWiring();
  console.log("  [PASS] buildCoachLessonLine 提炼/回退/截断/异常 + 留牌/裁判 Prompt 注入与空数据零开销 + 调度透传");
};
