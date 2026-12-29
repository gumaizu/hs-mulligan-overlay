"use strict";

const { assert } = require("../helpers");
const { analyzeOpponentThreats } = require("../../../src/core/oppThreatProfile");
const { analyzeOppPerspective, buildOppPerspectiveLine } = require("../../../src/core/oppPerspective");
const { planCoachRequest, buildCoachSignals, packIntelLines, MODE_JUDGE, MODE_FULL, MODE_SHORT } = require("../../../src/main/coachDispatch");
const { MAX_JUDGE_PROMPT, buildJudgePrompt } = require("../../../src/core/judgeMode");

/** 160. 对手视角深度增强：未交关键牌具体化 · 敌推断斩杀上限 · 敌推断 Outs 率 · 敌唯一检索。 */

const META = {
  AOE_FIRE: { name: "烈焰风暴", type: "SPELL", cost: 7, text: "对所有敌人造成4点伤害。" },
  AOE_CLEAR: { name: "扭曲虚空", type: "SPELL", cost: 8, text: "消灭所有随从。" },
  REMOVE: { name: "变形术", type: "SPELL", cost: 4, text: "消灭一个随从。" },
  FREEZE: { name: "冰霜新星", type: "SPELL", cost: 3, text: "冻结所有敌方随从。" },
  FIREBALL: { name: "火球术", type: "SPELL", cost: 4, text: "造成6点伤害。" },
  HEAL: { name: "治疗之触", type: "SPELL", cost: 3, text: "恢复8点生命。" },
  PYRO: { name: "炎爆术", type: "SPELL", cost: 10, text: "造成10点伤害。" },
  CHARGE: { name: "库卡隆精英", type: "MINION", cost: 4, attack: 4, mechanics: ["CHARGE"], text: "冲锋。" },
  DUP: { name: "双效法术", type: "SPELL", cost: 5, text: "对所有敌人造成4点伤害并消灭一个随从。" },
  TUTOR: { name: "学徒笔记", type: "SPELL", cost: 2, text: "抽一张法术牌。" },
  VANILLA: { name: "白板随从", type: "MINION", cost: 3, attack: 2, text: "白板。" },
};
const cards = {};
for (const [id, m] of Object.entries(META)) cards[id] = { text: m.text };
const db = { getCardMeta: (id) => META[id] || null, cards };

function snap(over = {}) {
  const base = {
    active: true,
    isMyTurn: true,
    turn: 6,
    mana: { avail: 6, max: 6 },
    me: { hp: 30, armor: 0, atk: 0, rem: 0, spellPower: 0, hand: [], minions: [], weapon: null, heroPower: null },
    opp: { hp: 30, armor: 0, minions: [], deckCount: 14, handCount: 4 },
  };
  return {
    ...base,
    ...over,
    mana: { ...base.mana, ...(over.mana || {}) },
    me: { ...base.me, ...(over.me || {}) },
    opp: { ...base.opp, ...(over.opp || {}) },
  };
}

function testJudgeLine() {
  // a) 超费过滤 + 去重 + 最多 3 张 + 优先级 aoe > removal > freeze > burn > heal
  const inf = {
    remainingKeyCards: [
      { cardId: "PYRO", name: "炎爆术", cost: 10, remain: 1 },
      { cardId: "AOE_FIRE", name: "烈焰风暴", cost: 7, remain: 1 },
      { cardId: "DUP", name: "双效法术", cost: 5, remain: 1 },
      { cardId: "REMOVE", name: "变形术", cost: 4, remain: 2 },
      { cardId: "FREEZE", name: "冰霜新星", cost: 3, remain: 1 },
      { cardId: "FIREBALL", name: "火球术", cost: 4, remain: 1 },
      { cardId: "HEAL", name: "治疗之触", cost: 3, remain: 1 },
      { cardId: "VANILLA", name: "白板随从", cost: 3, remain: 2 },
    ],
  };
  const r = analyzeOpponentThreats(inf, { nextMana: 7, db });
  assert(r.summary.includes("敌下回合(7费)未交"), `a) 原 summary 字段应保留: ${r.summary}`);
  assert(Array.isArray(r.threats) && r.byType && r.byType.aoe, "a) 原 threats/byType 字段应保留");
  assert(
    r.judgeLine === "【敌下回合7费】可交:烈焰风暴(7/1)、双效法术(5/1)、变形术(4/2)",
    `a) judgeLine 去重/优先级/上限异常: ${r.judgeLine}`
  );
  // 优先级 freeze > burn > heal
  const p = analyzeOpponentThreats(
    {
      remainingKeyCards: [
        { cardId: "HEAL", name: "治疗之触", cost: 3, remain: 1 },
        { cardId: "FIREBALL", name: "火球术", cost: 4, remain: 1 },
        { cardId: "FREEZE", name: "冰霜新星", cost: 3, remain: 1 },
        { cardId: "REMOVE", name: "变形术", cost: 4, remain: 2 },
      ],
    },
    { nextMana: 4, db }
  );
  assert(
    p.judgeLine === "【敌下回合4费】可交:变形术(4/2)、冰霜新星(3/1)、火球术(4/1)",
    `a) 优先级异常: ${p.judgeLine}`
  );

  // b) 无 nextMana → 【敌未交】；空结果 → ""
  const noMana = analyzeOpponentThreats(
    { remainingKeyCards: [{ cardId: "AOE_FIRE", name: "烈焰风暴", cost: 7, remain: 1 }, { cardId: "REMOVE", name: "变形术", cost: 4, remain: 2 }] },
    { db }
  );
  assert(noMana.judgeLine === "【敌未交】可交:烈焰风暴(7/1)、变形术(4/2)", `b) 无 nextMana 文案异常: ${noMana.judgeLine}`);
  const empty = analyzeOpponentThreats({ remainingKeyCards: [{ cardId: "VANILLA", name: "白板随从", cost: 3, remain: 2 }] }, { nextMana: 7, db });
  assert(empty.judgeLine === "", `b) 无匹配应返回空串: ${empty.judgeLine}`);

  // c) 单行 <= 65 字，超长截断末尾
  const long = analyzeOpponentThreats(
    {
      remainingKeyCards: [
        { cardId: "AOE_FIRE", name: "非常非常长的群解法术卡牌名称", cost: 7, remain: 1 },
        { cardId: "REMOVE", name: "非常非常长的单体变形术名称", cost: 4, remain: 2 },
        { cardId: "FIREBALL", name: "非常非常长的直伤火球术名称", cost: 4, remain: 1 },
      ],
    },
    { nextMana: 7, db }
  );
  assert(long.judgeLine.length <= 65 && long.judgeLine.endsWith("…"), `c) 截断异常: ${long.judgeLine}`);
}

function testPerspectiveLethal() {
  // a) 推断斩杀触发：明面 6 + 推断直伤 6 = 12 >= 我 11 - 4
  const inf = { remainingKeyCards: [{ cardId: "FIREBALL", name: "火球术", cost: 4, remain: 1 }, { cardId: "VANILLA", name: "白板随从", cost: 3, remain: 3 }] };
  const s = snap({ me: { hp: 11 }, opp: { minions: [{ atk: 6, hp: 5 }] } });
  const r = analyzeOppPerspective(s, { oppInference: inf, oppNextMana: 7, db });
  assert(r.lethalLine === "【敌推断斩杀】明面6+推断直伤6=12≥我11(怕火球术)", `a) 推断斩杀文案异常: ${r.lethalLine}`);

  // a2) 推断总量不足我方血甲（但在警戒窗口内）时不得写 ≥，改报差多少
  const nearSnap = snap({ me: { hp: 11 }, opp: { minions: [{ atk: 2, hp: 5 }] } });
  const near = analyzeOppPerspective(nearSnap, { oppInference: inf, oppNextMana: 7, db }).lethalLine;
  assert(near === "【敌推断斩杀】明面2+推断直伤6=8差3我11(怕火球术)", `a2) 不足血甲文案异常: ${near}`);
  assert(!near.includes("≥"), `a2) 未达血甲不得写 ≥: ${near}`);

  // b) 安全回合零注入；嘲讽缓冲后不够斩杀也零注入
  const safeSnap = snap({ me: { hp: 30 }, opp: { minions: [{ atk: 2, hp: 5 }] } });
  assert(analyzeOppPerspective(safeSnap, { oppInference: inf, oppNextMana: 7, db }).lethalLine === "", "b) 安全回合不应产出推断斩杀");
  const tauntSnap = snap({ me: { hp: 11, minions: [{ atk: 1, hp: 5, taunt: true }] }, opp: { minions: [{ atk: 6, hp: 5 }] } });
  assert(analyzeOppPerspective(tauntSnap, { oppInference: inf, oppNextMana: 7, db }).lethalLine === "", "b) 嘲讽缓冲后不应误报推断斩杀");
  assert(buildOppPerspectiveLine(safeSnap, { oppInference: { remainingKeyCards: [{ cardId: "VANILLA", name: "白板随从", cost: 3, remain: 2 }] }, oppNextMana: 7, db }) === "", "b) 无任何命中应返回空串");
  assert(buildOppPerspectiveLine(snap(), { oppInference: { remainingKeyCards: [] }, oppNextMana: 7, db }) === "", "b) 空推断池应返回空串");

  // c) 推断 Outs 命中率（deckCount=14, handCount>=5 加手牌多）
  const outsPool = [
    { cardId: "AOE_FIRE", name: "烈焰风暴", cost: 7, remain: 2 },
    { cardId: "REMOVE", name: "变形术", cost: 4, remain: 1 },
    { cardId: "VANILLA", name: "白板随从", cost: 3, remain: 11 },
  ];
  const outsSnap = snap({ me: { hp: 30 }, opp: { deckCount: 14, handCount: 5, minions: [] } });
  const outs = analyzeOppPerspective(outsSnap, { oppInference: { remainingKeyCards: outsPool }, oppNextMana: 7, db });
  assert(outs.lethalLine === "", `c) 安全血线不应产出斩杀: ${outs.lethalLine}`);
  assert(outs.outsLine === "【敌推断Outs】余14|AOE2张(14%)·直伤2张(14%)·手牌多", `c) Outs 文案异常: ${outs.outsLine}`);
  const outsNoHand = analyzeOppPerspective(snap({ me: { hp: 30 }, opp: { deckCount: 0, handCount: 3, minions: [] } }), {
    oppInference: { remainingKeyCards: outsPool },
    oppNextMana: 7,
    db,
  });
  assert(outsNoHand.outsLine === "【敌推断Outs】余14|AOE2张(14%)·直伤2张(14%)", `c) 缺 deckCount 应用推断池余量: ${outsNoHand.outsLine}`);
}

function testPerspectiveTutorAndTruncate() {
  // a) 唯一检索命中
  const inf = {
    remainingKeyCards: [
      { cardId: "TUTOR", name: "学徒笔记", cost: 2, remain: 1 },
      { cardId: "FIREBALL", name: "火球术", cost: 4, remain: 1 },
      { cardId: "VANILLA", name: "白板随从", cost: 3, remain: 3 },
    ],
  };
  const s = snap({ me: { hp: 11 }, opp: { minions: [{ atk: 6, hp: 5 }], deckCount: 5, handCount: 4 } });
  const r = analyzeOppPerspective(s, { oppInference: inf, oppNextMana: 7, db });
  assert(r.tutorLine === "【敌检索】学徒笔记若开必抽火球术", `a) 唯一检索文案异常: ${r.tutorLine}`);

  // 优先级 a > c > b，总长 <= maxChars，maxChars 截断
  const line = buildOppPerspectiveLine(s, { oppInference: inf, oppNextMana: 7, db });
  assert(line.includes("【敌推断斩杀】") && line.includes("【敌检索】") && line.includes("【敌推断Outs】"), `a) 应汇总三项: ${line}`);
  assert(line.indexOf("【敌推断斩杀】") < line.indexOf("【敌检索】") && line.indexOf("【敌检索】") < line.indexOf("【敌推断Outs】"), `a) 优先级顺序异常: ${line}`);
  const clipped = buildOppPerspectiveLine(s, { oppInference: inf, oppNextMana: 7, db, maxChars: 20 });
  assert(clipped.length === 20 && clipped.endsWith("…"), `a) maxChars 截断异常: ${clipped}`);

  // b) 多目标 / 同种多张 → 检索静默
  const multi = analyzeOppPerspective(snap({ me: { hp: 30 } }), {
    oppInference: {
      remainingKeyCards: [
        { cardId: "TUTOR", name: "学徒笔记", cost: 2, remain: 1 },
        { cardId: "FIREBALL", name: "火球术", cost: 4, remain: 1 },
        { cardId: "AOE_CLEAR", name: "扭曲虚空", cost: 8, remain: 1 },
        { cardId: "VANILLA", name: "白板随从", cost: 3, remain: 2 },
      ],
    },
    oppNextMana: 7,
    db,
  });
  assert(multi.tutorLine === "", `b) 多目标应静默: ${multi.tutorLine}`);
  const twoCopies = analyzeOppPerspective(snap({ me: { hp: 30 } }), {
    oppInference: {
      remainingKeyCards: [
        { cardId: "TUTOR", name: "学徒笔记", cost: 2, remain: 1 },
        { cardId: "FIREBALL", name: "火球术", cost: 4, remain: 2 },
        { cardId: "VANILLA", name: "白板随从", cost: 3, remain: 2 },
      ],
    },
    oppNextMana: 7,
    db,
  });
  assert(twoCopies.tutorLine === "", `b) 同种多张应静默: ${twoCopies.tutorLine}`);
}

function testWiring() {
  assert(MAX_JUDGE_PROMPT === 780, `d) MAX_JUDGE_PROMPT 应为 780，实际 ${MAX_JUDGE_PROMPT}`);
  const pool = [
    { cardId: "AOE_FIRE", name: "烈焰风暴", cost: 7, remain: 1 },
    { cardId: "REMOVE", name: "变形术", cost: 4, remain: 2 },
    { cardId: "FIREBALL", name: "火球术", cost: 4, remain: 1 },
    { cardId: "VANILLA", name: "白板随从", cost: 3, remain: 10 },
  ];
  const s = snap({ me: { hp: 11 }, opp: { minions: [{ atk: 6, hp: 5 }], deckCount: 14, handCount: 4 } });
  const oppPlan = "【敌下回合7费】可交:烈焰风暴(7/1)、变形术(4/2)、火球术(4/1)";
  const oppPersp = "【敌推断斩杀】明面6+推断直伤6=12≥我11(怕火球术)；【敌推断Outs】余14|AOE1张(7%)·直伤2张(14%)";
  const lineCompare = { primary: { id: "A" }, alternative: { id: "B" }, promptBlock: "【备选对比】A=打脸；B=解场。" };
  const ctx = { boardSnapshot: s, tactical: { hasLethal: false }, oppDeckInference: { remainingKeyCards: pool }, db };

  const judged = planCoachRequest({ ctx, lineCompare });
  assert(judged.mode === MODE_JUDGE && judged.judge === true, `d) 应走 judge，实际 ${judged.mode}`);
  assert(judged.prompt.includes(oppPlan), "d) judge 应注入 oppPlanLine");
  assert(judged.prompt.includes(oppPersp), "d) judge 应注入 oppPerspLine");
  assert(judged.prompt.includes("推断上限") && judged.prompt.includes("watch_out"), "d) judge 尾部指令应区分明面/推断");
  assert(judged.prompt.length <= MAX_JUDGE_PROMPT, `d) judge Prompt 超预算: ${judged.prompt.length}/${MAX_JUDGE_PROMPT}`);

  // d2) 尾指令压到 <=250 字；真实规模超预算时优先裁情报，保【局面】/对比块/尾 JSON 指令
  const tail = judged.prompt.split("\n").pop();
  assert(tail.length <= 250, `d2) 裁判尾指令应 <=250 字，实际 ${tail.length}`);
  assert(tail.includes("禁写A/B") && tail.includes("推断上限") && tail.includes("watch_out"), "d2) 尾指令关键约束缺失");
  const heavy = buildJudgePrompt({
    boardSnapshot: s,
    beatdownLine: "【定位】抢血",
    handReadLine: "【读牌】对面手牌偏解",
    intelSnippet: "【对手情报】" + "甲".repeat(400),
    lessonLine: "【复盘提醒】教训：防横扫",
    lineCompare: { promptBlock: "【备选对比】A=解场；B=打脸。差：B 多打 6 点脸。" },
  });
  assert(heavy.length <= MAX_JUDGE_PROMPT, `d2) 超预算压缩后仍须 <=${MAX_JUDGE_PROMPT}: ${heavy.length}`);
  assert(heavy.includes("【局面】法力 6/6") && heavy.includes("【备选对比】") && heavy.includes('"watch_out"'), "d2) 超预算不得截掉【局面】/对比块/尾指令");
  assert(
    heavy.includes("【对手情报】" + "甲".repeat(400)),
    "d2) 780 预算下 intel 核心应完整保留"
  );
  assert(heavy.includes("【定位】") && heavy.includes("【读牌】") && heavy.includes("【复盘提醒】"), "d2) 定位/读牌/教训在预算内应保留");

  const full = planCoachRequest({ ctx });
  assert(full.mode === MODE_FULL, `d) 应走 full，实际 ${full.mode}`);
  assert(full.prompt.includes(oppPlan) && full.prompt.includes(oppPersp), "d) full 应注入 oppPlanLine 与 oppPerspLine");

  // packIntelLines 预算 280
  const a = "甲".repeat(120);
  const b = "乙".repeat(120);
  const c = "丙".repeat(120);
  const kept = packIntelLines([a, b], 280, "；");
  assert(kept === `${a}；${b}`, "d) 280 预算应容纳 241 字两行");
  const cut = packIntelLines([a, b, c], 280, "；");
  assert(cut === `${a}；${b}` && cut.length <= 280, `d) 超 280 应截断后排: ${cut.length}`);
}

function testArenaDispatch() {
  const boardSnapshot = snap({
    mana: { oppMax: 4 },
    me: { hp: 6, hand: [{ name: "测试随从", cost: 2 }] },
    opp: { classZh: "法师", archetype: "标准快照", minions: [{ atk: 7, hp: 2 }] },
  });
  const lineCompare = { primary: { id: "A" }, alternative: { id: "B" }, promptBlock: "【备选对比】A打脸 B交换" };
  const turnSim = { lines: [], score: 1, summary: "模拟站场" };
  const samples = [];
  const prefs = { recordTurn: (item) => samples.push(item) };
  const opponent = { hand: [{ turnsInHand: 8 }, { turnsInHand: 6 }] };
  const base = {
    boardSnapshot, tactical: { hasLethal: false }, trackerSnapshot: { opponent },
    db, deckName: "标准任务法", deckProfile: { speed: "aggro" }, oppArchetype: "控制法",
    playbookHint: "标准攻略", lessonLine: "标准教训",
    reviewEntries: [
      { mode: "standard", review: { points: [{ lesson: "标准复盘" }] } },
      { mode: "arena", result: "loss", oppClassZh: "法师",
        review: { oppArchetype: "标准复盘原型", points: [{ lesson: "少铺一张" }] } },
    ],
    oppDeckInference: { remainingKeyCards: [{ cardId: "REMOVE", name: "变形术", cost: 4, remain: 1 }] },
  };
  const standard = buildCoachSignals(base);
  assert(standard.beatdown.mySpeed === "aggro" && standard.oppContext.oppSpeed === "control");
  assert(standard.handReadLine.includes("攒组合技"));
  const normal = planCoachRequest({ ctx: base, turnSim, lineCompare, prefs });
  assert(normal.prompt.includes("标准教训") && normal.prompt.includes("变形术"));
  assert(samples.length === 1 && samples[0].archetype === "控制法" && samples[0].speed === "aggro");

  for (const explicit of [true, false]) {
    const ctx = {
      ...base, isArena: explicit, trackerSnapshot: { isArena: !explicit, opponent },
      turnIntelligence: { get oppDeck() { throw new Error("不读对方构筑推断"); } },
    };
    for (const key of ["oppArchetype", "deckName", "deckProfile", "oppDeckProfile", "oppKeyCards",
      "oppDeckInference", "keyCards", "playbookHint", "lessonLine"]) {
      Object.defineProperty(ctx, key, { get() { throw new Error("竞技场读取了 " + key); } });
    }
    const signals = buildCoachSignals(ctx);
    assert.strictEqual(signals.oppContext.oppSpeed, "");
    assert(!signals.oppContext.removalCopies && !signals.oppContext.aoeCopies);
    assert(signals.beatdownLine && signals.handReadLine.includes("随时返场"));
    const args = { ctx, turnSim, prefs, ...signals, anchorLines: "标准攻略" };
    const full = planCoachRequest(args);
    const judge = planCoachRequest({ ...args, lineCompare });
    assert(full.mode === MODE_FULL && full.prompt.includes("【最优推演】模拟站场"));
    assert(judge.mode === MODE_JUDGE && judge.prompt.includes("少铺一张") && judge.prompt.includes("A打脸 B交换"));
    assert(judge.prompt.length <= MAX_JUDGE_PROMPT);
    for (const { prompt } of [full, judge]) {
      assert(prompt.includes("【地下竞技场】") && prompt.includes("5费(法师)，留意扫场"));
      assert(prompt.includes("【防斩杀】") && prompt.length <= 1200);
      assert(!/标准|控制法|变形术|组合技|【敌推断|缺核心/.test(prompt));
    }
    const local = planCoachRequest({ ...args, turnSim: { lines: [], bestLine: { plays: [{ name: "测试随从" }] } } });
    assert(local.mode === MODE_SHORT && local.steps.includes("打出 测试随从"));
    assert.strictEqual(samples.length, 1);
  }
}

module.exports = async function testOppPerspective() {
  testJudgeLine();
  testPerspectiveLethal();
  testPerspectiveTutorAndTruncate();
  testWiring();
  testArenaDispatch();
  console.log("  [PASS] 对手视角：未交关键牌具体化 · 推断斩杀上限 · 推断Outs率 · 唯一检索 · judge/full 注入");
};
