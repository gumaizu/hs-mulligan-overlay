"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const {
  detectUnexpectedLethal,
  collectUnexpectedLethals,
  buildOppLethalWatchLine,
} = require("../../../src/core/reviewDigest");
const {
  createHindsightCollector,
  runPostGameHindsightReview,
} = require("../../../src/core/postGameHindsightReview");
const { buildLookaheadPrompt, MAX_LOOKAHEAD_PROMPT_CHARS } = require("../../../src/core/planCoach");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");

/** 162. 赛后复盘回流：意外斩杀捕获 → 同对手聚合 → lookahead / freePlan watch_out 提示。 */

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
        { turn: 4, myHpBefore: 26, myHpAfter: 24, oppVisibleAtk: 2, oppPlays: [] },
        { turn: 6, myHpBefore: 24, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: ["火球术", "寒冰箭"] },
      ],
      review: { points: [] },
      ...over,
    },
  };
}

const SNAP = {
  active: true,
  isMyTurn: true,
  turn: 6,
  displayTurn: 6,
  mana: { avail: 5, max: 10, oppMax: 4 },
  me: { hp: 20, armor: 0, hand: [{ cardId: "A", name: "火球术", cost: 4 }], handCount: 1, minions: [], heroPower: { cost: 2, ready: true } },
  opp: { hp: 20, armor: 0, minions: [], classZh: "法师", max: 4 },
};

function testGuards() {
  const size = (p) => fs.statSync(path.join(ROOT, p)).size;
  assert(size("src/core/reviewDigest.js") <= 20000, "reviewDigest <= 20KB");
  assert(size("src/core/planCoach.js") <= 20000, "planCoach <= 20KB");
  assert(size("src/core/postGameHindsightReview.js") <= 20000, "postGameHindsightReview <= 20KB");
  assert(size("src/core/freePlan.js") <= 20000, "freePlan <= 20KB");
  assert(size("src/main/freePlanCoach.js") <= 10955, "freePlanCoach <= 10955B");
  assert(size("src/main/trackerPush.js") <= 12000, "trackerPush <= 12000B");
  for (const f of ["src/core/reviewDigest.js", "src/core/planCoach.js", "src/core/postGameHindsightReview.js", "src/core/freePlan.js"]) {
    assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(path.join(ROOT, f), "utf8")), `${f} 零 electron`);
  }
  const tp = fs.readFileSync(path.join(ROOT, "src/main/trackerPush.js"), "utf8");
  const fp = fs.readFileSync(path.join(ROOT, "src/main/freePlanCoach.js"), "utf8");
  const mc = fs.readFileSync(path.join(ROOT, "src/main/mulliganCoach.js"), "utf8");
  assert(tp.includes("reviewEntries: state.reviewHistory ? state.reviewHistory.list() : null"), "trackerPush 透传 reviewEntries");
  assert(fp.includes("reviewEntries: ctx.reviewEntries || null"), "freePlanCoach 透传 reviewEntries");
  assert(mc.includes("reviewEntries: ctx.reviewEntries || null"), "mulliganCoach 前瞻透传 reviewEntries");
  assert(MAX_LOOKAHEAD_PROMPT_CHARS === 820, `前瞻预算应为 820，实际 ${MAX_LOOKAHEAD_PROMPT_CHARS}`);
  const bw = fs.readFileSync(path.join(ROOT, "src/main/blunderWiring.js"), "utf8");
  assert(bw.includes("oppLethalTrace: game.oppLethalTrace || []"), "emergencyReview 应透传 oppLethalTrace");
  const pe = fs.readFileSync(path.join(ROOT, "src/main/parserEvents.js"), "utf8");
  assert(pe.includes("db: state.dataClient || null"), "choice:start 应透传 db");
}

async function testCollectorTrace() {
  const h = createHindsightCollector();
  const base = { active: true, phase: "IN_GAME" };
  h.recordSnapshot(
    {
      ...base,
      displayTurn: 4,
      boardSnapshot: {
        active: true,
        displayTurn: 4,
        me: { hp: 26, armor: 0, minions: [] },
        opp: { hp: 20, armor: 0, minions: [{ atk: 2, hp: 2 }] },
      },
      opponent: { playedCards: [] },
    },
    null
  );
  h.recordSnapshot(
    {
      ...base,
      displayTurn: 6,
      boardSnapshot: {
        active: true,
        displayTurn: 6,
        me: { hp: 0, armor: 0, minions: [] },
        opp: { hp: 20, armor: 0, minions: [] },
      },
      opponent: { playedCards: [{ cardId: "CS2_029", name: "火球术" }, { cardId: "CS2_024", name: "寒冰箭" }] },
    },
    null
  );
  const game = h.buildGame(
    { result: "loss", fingerprint: "trace-1", turns: 6 },
    { oppArchetype: "节奏法", oppClassZh: "法师", myDeckName: "控制法" }
  );
  assert(Array.isArray(game.oppLethalTrace) && game.oppLethalTrace.length >= 1, "buildGame 应落 oppLethalTrace");
  const last = game.oppLethalTrace[game.oppLethalTrace.length - 1];
  eq(last.turn, 6);
  eq(last.myHpBefore, 26);
  eq(last.myHpAfter, 0);
  eq(last.oppVisibleAtk, 2);
  assert(last.oppPlays.includes("火球术") && last.oppPlays.includes("寒冰箭"), `oppPlays 应带斩杀牌: ${last.oppPlays}`);

  const rv = await runPostGameHindsightReview({ game, cloudClient: null, autoCapture: false });
  eq(rv.status, "not_configured");
  assert(Array.isArray(rv.oppLethalTrace) && rv.oppLethalTrace.length === game.oppLethalTrace.length, "复盘结果应带 oppLethalTrace 供落库");
}

function testDetect() {
  const r = detectUnexpectedLethal(mkLoss());
  assert(r && r.turn === 6 && r.drop === 24 && r.visibleAtk === 0 && r.kind === "空场直伤", `trace 空场直伤: ${JSON.stringify(r)}`);
  assert(r.cards.includes("火球术") && r.cards.includes("寒冰箭"), `cards: ${r.cards}`);

  const burst = mkLoss({
    oppLethalTrace: [{ turn: 6, myHpBefore: 20, myHpAfter: 0, oppVisibleAtk: 5, oppPlays: ["库卡隆精英"] }],
  });
  const b = detectUnexpectedLethal(burst);
  assert(b && b.kind === "隐藏爆发" && b.drop === 20 && b.visibleAtk === 5, `隐藏爆发: ${JSON.stringify(b)}`);

  const fair = mkLoss({
    oppLethalTrace: [{ turn: 6, myHpBefore: 10, myHpAfter: 4, oppVisibleAtk: 6, oppPlays: [] }],
  });
  eq(detectUnexpectedLethal(fair), null, "降幅未超明面场攻不算意外");

  const win = { ...mkLoss(), result: "win", review: { ...mkLoss().review, result: "win" } };
  eq(detectUnexpectedLethal(win), null, "胜局不捕获");

  // 旧记录无 oppLethalTrace：退化走 turningPoints
  const old = {
    result: "loss",
    review: {
      oppArchetype: "节奏法",
      oppClassZh: "法师",
      turningPoints: [
        { turn: 4, myHp: 24, oppAtk: 3, oppPlays: [] },
        { turn: 6, myHp: 0, oppAtk: 0, oppPlays: ["炎爆术"] },
      ],
      review: { points: [] },
    },
  };
  const of = detectUnexpectedLethal(old);
  assert(of && of.turn === 6 && of.kind === "隐藏爆发" && of.cards.includes("炎爆术"), `退化 turningPoints: ${JSON.stringify(of)}`);

  // 旧记录文本兜底
  const txt = {
    result: "loss",
    review: {
      oppArchetype: "节奏法",
      review: { points: [{ turn: 7, verdict: "关键伏笔", reason: "没防住对手空场直伤连招", lesson: "留足血量" }] },
    },
  };
  const tf = detectUnexpectedLethal(txt);
  assert(tf && tf.turn === 7 && tf.kind === "空场直伤", `文本兜底: ${JSON.stringify(tf)}`);
  const okVerdict = {
    result: "loss",
    review: { oppArchetype: "节奏法", review: { points: [{ turn: 7, verdict: "合理", reason: "被对手空场直伤斩杀", lesson: "" }] } },
  };
  eq(detectUnexpectedLethal(okVerdict), null, "合理评语不算失误");
  assert.doesNotThrow(() => detectUnexpectedLethal({ get review() { throw new Error("boom"); } }));
  eq(detectUnexpectedLethal(null), null);
}

function testAggregate() {
  const other = {
    id: "g2",
    result: "loss",
    deckName: "控制法",
    review: {
      oppArchetype: "快攻瞎",
      oppClassZh: "恶魔猎手",
      oppLethalTrace: [{ turn: 5, myHpBefore: 12, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: ["眼棱"] }],
      review: { points: [] },
    },
  };
  const entries = [mkLoss(), mkLoss({ oppLethalTrace: [{ turn: 6, myHpBefore: 18, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: ["火球术", "寒冰箭"] }] }), other];
  const agg = collectUnexpectedLethals(entries, { oppArchetype: "节奏法", oppClassZh: "法师", myDeckName: "控制法" });
  assert(agg.games === 2 && agg.hits === 2, `同对手聚合: ${JSON.stringify(agg)}`);
  assert(agg.cards.length <= 2 && agg.cards.includes("火球术") && agg.cards.includes("寒冰箭"), `高频牌 <=2: ${agg.cards}`);
  eq(agg.turn, 6);
  eq(agg.kind, "空场直伤");

  const dh = collectUnexpectedLethals(entries, { oppArchetype: "快攻瞎", oppClassZh: "恶魔猎手" });
  assert(dh.games === 1 && dh.hits === 1 && dh.cards.includes("眼棱"), "异对手不串");
  const none = collectUnexpectedLethals(entries, { oppArchetype: "控制牧", oppClassZh: "牧师" });
  eq(none.hits, 0, "无样本对手 hits=0");

  const line = buildOppLethalWatchLine(entries, { oppArchetype: "节奏法", oppClassZh: "法师" });
  assert(line.startsWith("【防意外斩杀】") && line.includes("2局2次") && line.includes("T6空场直伤"), `回流行: ${line}`);
  assert(line.includes("watch_out") && line.includes("留") && line.includes("血"), `watch_out 指令: ${line}`);
  assert(line.length <= 64 && !line.includes("\n"), `<=64 单行: ${line.length}`);
  const short = buildOppLethalWatchLine(entries, { oppArchetype: "节奏法", maxChars: 20 });
  assert(short.length <= 20 && short.endsWith("…"), `maxChars 截断: ${short}`);
  eq(buildOppLethalWatchLine(entries, { oppArchetype: "控制牧", oppClassZh: "牧师" }), "");
  eq(buildOppLethalWatchLine([], {}), "");
  eq(buildOppLethalWatchLine(null, null), "");
}

function testPrompts() {
  const entries = [mkLoss(), mkLoss()];
  const opts = {
    boardSnapshot: SNAP,
    ledgerLines: "【牌库】剩8：火球术x1",
    plan: { anchor: "抢血", triggers: ["对手到5费"] },
    deckName: "控制法",
    oppArchetype: "节奏法",
  };
  const base = buildLookaheadPrompt(opts);
  eq(buildLookaheadPrompt({ ...opts, reviewEntries: [] }), base, "空 reviewEntries 前瞻 Prompt 不变");
  eq(buildLookaheadPrompt({ ...opts, reviewEntries: null }), base, "null reviewEntries 前瞻 Prompt 不变");

  const p = buildLookaheadPrompt({ ...opts, reviewEntries: entries });
  assert(p.includes("【防意外斩杀】") && p.includes("节奏法"), "前瞻 Prompt 应带防意外斩杀行");
  assert(p.includes("有【防意外斩杀】优先写进 watch_out"), "前瞻 watch_out 指令应引导优先写防斩杀");
  assert(p.length <= MAX_LOOKAHEAD_PROMPT_CHARS, `前瞻 Prompt 超预算: ${p.length}`);
  const pOver = buildLookaheadPrompt({ ...opts, ledgerLines: "【牌库】" + "牌".repeat(900), reviewEntries: entries });
  assert(pOver.length <= MAX_LOOKAHEAD_PROMPT_CHARS, `超预算仍 <= 上限: ${pOver.length}`);
  assert(pOver.includes("只输出JSON") && pOver.includes('"watch_out":"下回合防什么'), "超预算必须保完整 JSON 尾行");
  assert(pOver.includes("【防意外斩杀】"), "超预算仍应保高优先级回流行");
  assert(pOver.includes("【当前锚点】抢血") && pOver.includes("【当前触发器】对手到5费"), "超预算仍应保锚点与关键触发器");
  assert(pOver.includes("【局面】"), "超预算仍应保局面行");

  const fb = buildFreePlanPrompt({ boardSnapshot: SNAP, deckName: "控制法", oppArchetype: "节奏法" });
  eq(buildFreePlanPrompt({ boardSnapshot: SNAP, deckName: "控制法", oppArchetype: "节奏法", reviewEntries: [] }), fb, "空 reviewEntries 自由规划 Prompt 不变");
  const fp = buildFreePlanPrompt({ boardSnapshot: SNAP, deckName: "控制法", oppArchetype: "节奏法", reviewEntries: entries });
  assert(fp.includes("【防意外斩杀】") && fp.includes("节奏法"), "自由规划 Prompt 应带防意外斩杀行");
  assert(fp.includes("仅输出JSON") && fp.length <= MAX_FREE_PROMPT_CHARS, `自由规划 Prompt 超预算/缺协议: ${fp.length}`);
  const fpOver = buildFreePlanPrompt({
    boardSnapshot: SNAP,
    ledgerLines: "【牌库】" + "牌".repeat(3000),
    deckName: "控制法",
    oppArchetype: "节奏法",
    reviewEntries: entries,
  });
  assert(fpOver.length <= MAX_FREE_PROMPT_CHARS, `自由规划超预算仍守上限: ${fpOver.length}`);
  assert(fpOver.includes("仅输出JSON") && fpOver.includes('"watch_out"'), "自由规划超预算保完整 JSON 尾行");
  for (const key of ["【协议】", "【牌序】", "【防过墙】", "【防意外斩杀】", "【手牌】", "【我方场】", "【敌方场】", "【局面】"]) {
    assert(fpOver.includes(key), `自由规划超预算不得丢失 ${key}`);
  }

  // 高复杂度：满手牌/满场 + 超长台账/背景 + 纠错，锚点/协议/场面 0 丢失
  const textIdx = new Map();
  for (let i = 0; i < 10; i++) textIdx.set("C" + i, "较长的卡牌效果说明文本，用于模拟高复杂度手牌与场面下的预算压力。".repeat(2));
  for (let i = 0; i < 7; i++) {
    textIdx.set("M" + i, "随从效果说明，嘲讽或战吼之类。".repeat(2));
    textIdx.set("O" + i, "敌方随从效果说明文本。".repeat(2));
  }
  const heavySnap = {
    ...SNAP,
    mana: { avail: 8, max: 10, oppMax: 8 },
    me: {
      ...SNAP.me,
      hand: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, cardId: "C" + i, name: "长名测试卡牌" + i, cost: i % 7, type: "M" })),
      handCount: 10,
      minions: Array.from({ length: 7 }, (_, i) => ({ id: 100 + i, cardId: "M" + i, name: "我方随从" + i, atk: 3, hp: 4, rem: 1 })),
      heroPower: { cost: 2, ready: true, name: "火焰冲击" },
    },
    opp: {
      ...SNAP.opp,
      minions: Array.from({ length: 7 }, (_, i) => ({ id: 200 + i, cardId: "O" + i, name: "敌方随从" + i, atk: 3, hp: 4 })),
      handCount: 6,
      max: 8,
    },
  };
  const fpHeavy = buildFreePlanPrompt({
    boardSnapshot: heavySnap,
    cardTextIndex: textIdx,
    ledgerLines: "【牌库】" + "牌".repeat(3000),
    anchorLines: "【锚点】抢血\n【前瞻】下回合解场",
    deckName: "控制法",
    oppArchetype: "节奏法",
    reviewEntries: entries,
    correction: "第2步费用不足：剩余2费无法打出3费牌",
  });
  assert(fpHeavy.length <= MAX_FREE_PROMPT_CHARS, `高复杂度自由规划超预算: ${fpHeavy.length}`);
  for (const key of ["仅输出JSON", "【协议】", "【牌序】", "【防过墙】", "【防意外斩杀】", "【手牌】", "【我方场】", "【敌方场】", "【局面】"]) {
    assert(fpHeavy.includes(key), `高复杂度自由规划不得丢失 ${key}`);
  }
  assert(fpHeavy.includes("【手牌】") && fpHeavy.includes("id=1"), "高复杂度自由规划手牌实体 id 不得丢失");
}

module.exports = async function section162() {
  console.log("\n=== 162. 赛后复盘回流（意外斩杀 → watch_out）===");
  testGuards();
  await testCollectorTrace();
  testDetect();
  testAggregate();
  testPrompts();
  console.log("  [PASS] 全量 trace + 退化 + 同对手聚合 + lookahead/freePlan 保尾注入");
};
