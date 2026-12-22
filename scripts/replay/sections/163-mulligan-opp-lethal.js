"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const { buildMulliganPrompt, MAX_MULLIGAN_PROMPT_CHARS } = require("../../../src/core/planCoach");
const { buildCoachLessonLine } = require("../../../src/core/reviewDigest");
const { startMulligan } = require("../../../src/main/mulliganCoach");

/** 163. 起手留牌：历史意外斩杀回流 + 对手职业视角（只用公开信息，不假设对手手牌）。 */

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;

function mkLoss(over = {}) {
  return {
    id: "g1",
    result: "loss",
    deckName: "控制法",
    review: {
      result: "loss",
      oppClassZh: "法师",
      oppArchetype: "节奏法",
      oppLethalTrace: [
        { turn: 6, myHpBefore: 24, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: ["火球术", "寒冰箭"] },
      ],
      review: { points: [] },
      ...over,
    },
  };
}

const mkCtrl = (prompts, extra = {}) => ({
  _readConfig: () => ({ provider: { provider: "gemini", configured: true } }),
  _mulliganToken: 0,
  _mulliganInFlight: false,
  gamePlan: { applyMulligan() {}, applyLookahead() {}, snapshot: () => ({ anchor: "", triggers: [] }) },
  mulliganClient: {
    generateMulliganAdvice: async (p) => {
      prompts.push(p);
      return { ok: true, advice: { cards: [], anchor: "稳住", triggers: [] } };
    },
  },
  ...extra,
});

const CARDS = [{ cardId: "ANGER", entityName: "愤怒" }];

function testGuards() {
  const size = (p) => fs.statSync(path.join(ROOT, p)).size;
  assert(size("src/main/mulliganCoach.js") <= 20000, "mulliganCoach <= 20KB");
  assert(size("src/core/planCoach.js") <= 20000, "planCoach <= 20KB");
  assert(size("scripts/replay/sections/163-mulligan-opp-lethal.js") <= 20000, "163 <= 20KB");
  const mc = fs.readFileSync(path.join(ROOT, "src/main/mulliganCoach.js"), "utf8");
  const pc = fs.readFileSync(path.join(ROOT, "src/core/planCoach.js"), "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(mc) && !/require\(\s*["']electron["']\s*\)/.test(pc), "零 electron");
  assert(mc.includes("buildOppLethalWatchLine(entries"), "mulliganCoach 应调用 buildOppLethalWatchLine");
  assert(mc.includes("oppLethalLine }"), "mulliganCoach 应透传 oppLethalLine");
}

function testPrompt() {
  const base = buildMulliganPrompt({ cards: CARDS, isCoin: false });
  eq(buildMulliganPrompt({ cards: CARDS, isCoin: false, oppLethalLine: "" }), base, "空 oppLethalLine 时 Prompt 完全一致");
  eq(buildMulliganPrompt({ cards: CARDS, isCoin: false, oppLethalLine: " \n\t " }), base, "空白 oppLethalLine 不占字符");
  assert(!base.includes("【防意外斩杀】"), "无回流时不得出现【防意外斩杀】");
  assert(!base.includes("结合对手职业常见赢法"), "无回流时不插入对手职业半句，旧行为不变");

  const line = "【防意外斩杀】对节奏法2局2次被T6空场直伤(火球术/寒冰箭)，watch_out优先写防直伤/留12血";
  const lesson = "【复盘提醒】对节奏法 0胜2负(0%)；教训：留解牌";
  const p = buildMulliganPrompt({
    cards: CARDS,
    isCoin: true,
    opponentClassZh: "法师",
    lessonLine: lesson,
    oppLethalLine: ` \n${line}\n `,
  });
  assert(p.includes(line), "应包含意外斩杀回流行");
  eq(p.indexOf(line), p.indexOf(lesson) + lesson.length + 1, "应紧跟 lessonLine 之后");
  assert(p.indexOf(line) < p.indexOf("【手牌】"), "应插在手牌之前");
  assert(
    p.includes("结合对手职业常见赢法权衡留稳/留反制；若有【防意外斩杀】留意防对应回合爆发。"),
    "留牌指令应补对手职业/防斩杀半句"
  );
  assert(p.length <= MAX_MULLIGAN_PROMPT_CHARS, `守 ${MAX_MULLIGAN_PROMPT_CHARS} 字预算`);
  const folded = buildMulliganPrompt({ cards: CARDS, oppLethalLine: "【防意外斩杀】\n对节奏法  2局2次" });
  assert(folded.includes("【防意外斩杀】 对节奏法 2局2次") && !folded.includes("【防意外斩杀】\n"), "换行空白应清洗成单行");
}

async function testWiring() {
  const sameClass = [
    mkLoss(),
    mkLoss({
      oppLethalTrace: [{ turn: 6, myHpBefore: 18, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: ["火球术", "寒冰箭"] }],
    }),
  ];
  const otherClass = [
    mkLoss({
      oppClassZh: "恶魔猎手",
      oppArchetype: "快攻瞎",
      oppLethalTrace: [{ turn: 5, myHpBefore: 12, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: ["眼棱"] }],
    }),
    mkLoss({
      oppClassZh: "恶魔猎手",
      oppArchetype: "快攻瞎",
      oppLethalTrace: [{ turn: 5, myHpBefore: 12, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: ["眼棱"] }],
    }),
  ];

  // 1) 同职业意外斩杀历史 → 注入
  const p1 = [];
  await startMulligan(mkCtrl(p1, { getReviewEntries: () => sameClass }), {
    cards: CARDS,
    deckName: "控制法",
    oppClassZh: "法师",
    oppArchetype: "节奏法",
  });
  assert(p1.length === 1 && p1[0].includes("【防意外斩杀】对节奏法"), `同职业应注入: ${p1[0]}`);
  assert(
    p1[0].includes("2局2次") && p1[0].includes("结合对手职业常见赢法权衡留稳/留反制"),
    "应带聚合次数与对手职业视角半句"
  );

  // 生产字段名 opponentClassZh 也应命中
  const p1b = [];
  await startMulligan(mkCtrl(p1b, { getReviewEntries: () => sameClass }), {
    cards: CARDS,
    deckName: "控制法",
    opponentClassZh: "法师",
    oppArchetype: "节奏法",
  });
  assert(p1b[0].includes("【防意外斩杀】对节奏法"), "opponentClassZh 字段也应命中同职业");

  // 2) 异职业不串
  const p2 = [];
  await startMulligan(mkCtrl(p2, { getReviewEntries: () => otherClass }), {
    cards: CARDS,
    deckName: "控制法",
    oppClassZh: "法师",
    oppArchetype: "节奏法",
  });
  assert(!p2[0].includes("【防意外斩杀】"), `异职业不得串入: ${p2[0]}`);
  assert(!p2[0].includes("结合对手职业常见赢法"), "异职业无命中时不插入对手职业半句");
  eq(
    p2[0],
    buildMulliganPrompt({
      cards: CARDS,
      deckName: "控制法",
      oppClassZh: "法师",
      oppArchetype: "节奏法",
      lessonLine: buildCoachLessonLine(otherClass, { deckName: "控制法", oppArchetype: "节奏法" }),
    }),
    "异职业无命中时仅保留原复盘行，Prompt 与旧版一致"
  );

  // 3) 无 entries
  const p3 = [];
  await startMulligan(mkCtrl(p3), { cards: CARDS, deckName: "控制法", oppArchetype: "节奏法" });
  assert(!p3[0].includes("【防意外斩杀】"), "无 entries 不得出现该行");
  eq(p3[0], buildMulliganPrompt({ cards: CARDS, deckName: "控制法", oppArchetype: "节奏法" }), "无 entries 旧行为不变");

  // 4) 有 entries 但无命中
  const noHit = [
    mkLoss({ oppLethalTrace: [{ turn: 6, myHpBefore: 10, myHpAfter: 4, oppVisibleAtk: 6, oppPlays: [] }] }),
  ];
  const p4 = [];
  await startMulligan(mkCtrl(p4, { getReviewEntries: () => noHit }), {
    cards: CARDS,
    deckName: "控制法",
    oppClassZh: "法师",
    oppArchetype: "节奏法",
  });
  assert(!p4[0].includes("【防意外斩杀】"), "无命中不得出现该行");

  // 5) args.reviewEntries 兜底 + getReviewEntries 抛错不阻塞
  const p5 = [];
  await startMulligan(
    mkCtrl(p5, {
      getReviewEntries: () => {
        throw new Error("boom");
      },
    }),
    {
      cards: CARDS,
      deckName: "控制法",
      oppClassZh: "法师",
      oppArchetype: "节奏法",
      reviewEntries: sameClass,
    }
  );
  assert(p5[0].includes("【防意外斩杀】"), "getReviewEntries 抛错时应回退 args.reviewEntries");

  // 6) 显式 lessonLine 时仍计算意外斩杀行
  const p6 = [];
  await startMulligan(mkCtrl(p6, { getReviewEntries: () => sameClass }), {
    cards: CARDS,
    deckName: "控制法",
    oppClassZh: "法师",
    oppArchetype: "节奏法",
    lessonLine: "【复盘提醒】自定义",
  });
  assert(p6[0].includes("【复盘提醒】自定义") && p6[0].includes("【防意外斩杀】"), "显式 lessonLine 不应丢掉意外斩杀行");
}

module.exports = async function section163() {
  console.log("\n=== 163. 起手留牌：历史意外斩杀回流 + 对手职业视角 ===");
  testGuards();
  testPrompt();
  await testWiring();
  console.log("  [PASS] 同职业注入 / 异职业不串 / 无 entries 与无命中零污染 / 预算与零 electron");
};
