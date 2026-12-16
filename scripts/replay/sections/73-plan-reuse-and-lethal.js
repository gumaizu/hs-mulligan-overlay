"use strict";

const assert = require("assert");

const { createPlanReuser, stepSubject } = require("../../../src/core/planStepReuser");
const { findGuaranteedLethal, checkDiscoverCardLethal } = require("../../../src/core/lethalFinder");
const { scoreDiscoverOptions, LETHAL_SCORE } = require("../../../src/core/discoverScorer");
const { CoachController } = require("../../../src/main/coachController");

/** 73. 回合内动作序列复用（planReused）+ 独立斩杀前置预检 + 发现 [可斩杀]。 */

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function makeSnap({ turn = 5, displayTurn = 5, mana = 5, hand = null, minions = [], oppHp = 30, oppMinions = [], heroPower = null, spellPower = 0 } = {}) {
  const cards = hand || [
    { id: 301, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" },
    { id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
  ];
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn,
    mana: { avail: mana, max: 10 },
    me: {
      hp: 20,
      armor: 0,
      spellPower,
      handCount: cards.length,
      hand: cards,
      minions,
      locations: [],
      heroPower,
    },
    opp: { classZh: "法师", hp: oppHp, armor: 0, handCount: 5, minions: oppMinions },
  };
}

function testReuserPure() {
  assert.strictEqual(stepSubject("打出 火球术").kind, "play");
  assert.strictEqual(stepSubject("打出 火球术(4费)").name, "火球术");
  assert.strictEqual(stepSubject("点英雄技能").kind, "hp");
  assert.strictEqual(stepSubject("用 甲 攻击 嘲讽墙").kind, "attack");

  const ctx0 = { boardSnapshot: makeSnap({ mana: 6 }) };
  const reuser = createPlanReuser();
  const cache = reuser.remember({
    turn: 5,
    signature: "sig-t5",
    steps: ["打出 火球术", "打出 寒冰箭", "用 甲 攻击 嘲讽墙"],
    source: "local_baseline",
    ctx: ctx0,
  });
  assert(cache && cache.turn === 5 && cache.signature === "sig-t5", "缓存应保留 turn/signature");
  assert.strictEqual(cache.remainingSteps.length, 3, "多步路线应写入完整队列");
  assert.strictEqual(cache.source, "local_baseline");
  const many = createPlanReuser().remember({ turn: 5, steps: ["打出 1", "打出 2", "打出 3", "打出 4", "打出 5", "打出 6", "打出 7"], ctx: ctx0 });
  assert.strictEqual(many.remainingSteps.length, 6, "队列长度应封顶 6 步");

  const ctx1 = {
    boardSnapshot: makeSnap({
      mana: 2,
      hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }],
    }),
  };
  const hit = reuser.check(ctx1);
  assert.strictEqual(hit.hit, true, `执行队首后应命中复用，实际 ${JSON.stringify(hit)}`);
  assert.strictEqual(hit.planReused, true, "命中必须标记 planReused: true");
  assert.strictEqual(hit.executedStep, "打出 火球术");
  assert.deepStrictEqual(hit.remainingSteps, ["打出 寒冰箭", "用 甲 攻击 嘲讽墙"]);
  assert.deepStrictEqual(reuser.cache.remainingSteps, ["打出 寒冰箭", "用 甲 攻击 嘲讽墙"]);
  assert.strictEqual(reuser.cache.source, "local_baseline");

  const r2 = createPlanReuser();
  const ctrlStub = { _turnPlays: [] };
  r2.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "free_plan", ctx: ctx0, ctrl: ctrlStub });
  ctrlStub._turnPlays.push({ name: "火球术" });
  const hit2 = r2.check(
    { boardSnapshot: makeSnap({ mana: 2, hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }] }) },
    ctrlStub
  );
  assert.strictEqual(hit2.hit, true, "事件源识别应命中");
  assert.deepStrictEqual(hit2.remainingSteps, ["打出 寒冰箭"]);

  const r3 = createPlanReuser();
  r3.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "local_baseline", ctx: ctx0 });
  const drew = r3.check({
    boardSnapshot: makeSnap({
      mana: 2,
      hand: [
        { id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
        { id: 303, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
      ],
    }),
  });
  assert.strictEqual(drew.hit, false, "抽牌后不得复用");
  assert.strictEqual(drew.reason, "hand_grew");
  assert.strictEqual(r3.cache, null, "抽牌应清空缓存");

  const r4 = createPlanReuser();
  r4.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "local_baseline", ctx: ctx0 });
  const pending = r4.check({
    boardSnapshot: makeSnap({ mana: 2, hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }] }),
    pendingChoice: { kind: "discover" },
  });
  assert.strictEqual(pending.hit, false, "发现弹窗期间不得复用");
  assert.strictEqual(pending.reason, "pending_choice");
  assert.strictEqual(r4.cache, null);

  const r4b = createPlanReuser();
  r4b.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "local_baseline", ctx: ctx0 });
  const pendingCtrl = r4b.check(
    { boardSnapshot: makeSnap({ mana: 2, hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }] }) },
    { _discoverState: { mode: "discover" } }
  );
  assert.strictEqual(pendingCtrl.hit, false, "控制器发现态应让路");
  assert.strictEqual(pendingCtrl.reason, "pending_choice");

  const r5 = createPlanReuser();
  r5.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "local_baseline", ctx: ctx0 });
  const deviated = r5.check({
    boardSnapshot: makeSnap({
      mana: 3,
      hand: [{ id: 301, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
    }),
  });
  assert.strictEqual(deviated.hit, false, "打出非队首牌应判偏离");
  assert.strictEqual(deviated.reason, "deviation");
  assert.strictEqual(r5.cache, null);

  const r6 = createPlanReuser();
  r6.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "local_baseline", ctx: ctx0 });
  const switched = r6.check({
    boardSnapshot: makeSnap({ turn: 6, displayTurn: 6, mana: 2, hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }] }),
  });
  assert.strictEqual(switched.hit, false, "切回合不得复用");
  assert.strictEqual(switched.reason, "turn_changed");

  const r7 = createPlanReuser();
  r7.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "local_baseline", ctx: ctx0 });
  const generated = r7.check({
    boardSnapshot: makeSnap({
      mana: 2,
      hand: [
        { id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
        { id: 304, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
      ],
    }),
  });
  assert.strictEqual(generated.hit, false, "生成新牌应失效");

  const r9 = createPlanReuser();
  r9.remember({ turn: 5, steps: ["打出 火球术", "打出 寒冰箭"], source: "local_baseline", ctx: ctx0 });
  const summoned = r9.check({
    boardSnapshot: makeSnap({
      mana: 2,
      hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }],
      minions: [
        { id: 91, name: "衍生物甲", atk: 1, hp: 1 },
        { id: 92, name: "衍生物乙", atk: 1, hp: 1 },
      ],
    }),
  });
  assert.strictEqual(summoned.hit, false, "随机召唤应失效");
  assert.strictEqual(summoned.reason, "summoned");
  assert.strictEqual(r9.cache, null);

  const r8 = createPlanReuser();
  assert.strictEqual(r8.remember({ turn: 5, steps: ["打出 火球术"], ctx: ctx0 }), null, "单步路线没有可复用剩余步骤");
  assert.strictEqual(r8.cache, null);
  console.log("  [PASS] planStepReuser：队首弹出复用 / 抽牌 / 发现 / 偏离 / 切回合 / 随机召唤 全失效");
}

async function testControllerPlanReused() {
  const calls = { coach: 0 };
  const client = {
    baseUrl: "",
    model: "qwen2.5:7b",
    configure() {},
    cancelInFlight() {},
    async generateCoachAdvice() {
      calls.coach += 1;
      return {
        ok: true,
        status: "ready",
        advice: { pick: "A", steps: ["打出 火球术", "打出 寒冰箭"], reason: "两牌打满" },
        latencyMs: 10,
        model: "qwen2.5:7b",
      };
    },
  };
  const emitted = [];
  const ctrl = new CoachController({
    configStore: { getAll: () => ({}) },
    ollamaClient: client,
    onStateChange: (s) => emitted.push(s),
    autoDelayMs: 5,
    handDelayMs: 10,
    discoverDelayMs: 5,
  });
  const TAC = { hasLethal: false, playSuggestion: { summary: "火球术", steps: ["打出 火球术"], alternatives: [] } };
  const snap0 = makeSnap({ mana: 6 });
  ctrl.onBoardUpdate({ boardSnapshot: snap0, tactical: TAC });
  await tick(35);
  assert(calls.coach === 1, `首帧应正常走云端 1 次，实际 ${calls.coach}`);
  assert.deepStrictEqual(ctrl.getState().steps, ["打出 火球术", "打出 寒冰箭"], `云端多步路线应写入状态：${JSON.stringify(ctrl.getState().steps)}`);

  const snap1 = makeSnap({
    mana: 2,
    hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }],
  });
  const beforeCalls = calls.coach;
  ctrl.onBoardUpdate({ boardSnapshot: snap1, tactical: TAC });
  const st = ctrl.getState();
  assert(calls.coach === beforeCalls, `复用命中不得重复请求云端，实际 ${calls.coach}`);
  assert.strictEqual(st.planReused, true, `状态应带 planReused: true，实际 ${JSON.stringify(st)}`);
  assert.deepStrictEqual(st.steps, ["打出 寒冰箭"], `应复用剩余队列，实际 ${JSON.stringify(st.steps)}`);
  assert.strictEqual(st.status, "ready");
  await tick(25);
  assert(calls.coach === beforeCalls, "复用命中后防抖也不得补发请求");

  const snap2 = makeSnap({
    mana: 2,
    hand: [
      { id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
      { id: 303, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
    ],
  });
  ctrl.onBoardUpdate({ boardSnapshot: snap2, tactical: TAC });
  await tick(35);
  assert(calls.coach === beforeCalls + 1, `抽牌后应失效重算并请求云端，实际 ${calls.coach}`);
  assert(!ctrl.getState().planReused, "重算结果不得残留 planReused");
  ctrl.dispose();
  console.log("  [PASS] 控制器端到端：第1步后 planReused 复用剩余步骤（0 重复请求）/ 抽牌立即失效重算");
}

function testLethalFinder() {
  const tauntSnap = makeSnap({
    oppHp: 8,
    mana: 4,
    hand: [{ id: 401, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
    minions: [
      { id: 1, name: "甲", atk: 3, hp: 2, rem: 1, canHitFace: true },
      { id: 2, name: "乙", atk: 2, hp: 2, rem: 1, canHitFace: true },
    ],
    oppMinions: [{ id: 9, name: "嘲讽墙", atk: 0, hp: 3, taunt: true }],
  });
  const lethal = findGuaranteedLethal(tauntSnap);
  assert(lethal && lethal.lethal === true, `应先解嘲讽再直伤+场攻打脸，实际 ${JSON.stringify(lethal)}`);
  assert.strictEqual(lethal.totalDamage, 8, `甲解墙后乙2+火球6应 8 伤，实际 ${lethal.totalDamage}`);
  assert(lethal.steps.some((s) => s.includes("嘲讽墙")), `步骤应含解嘲讽：${JSON.stringify(lethal.steps)}`);
  assert(lethal.steps.includes("打出 火球术"), `步骤应含直伤：${JSON.stringify(lethal.steps)}`);
  assert(lethal.steps.some((s) => s.includes("乙 打脸")), `步骤应含场攻打脸：${JSON.stringify(lethal.steps)}`);
  assert.strictEqual(lethal.remainingMana, 0);

  const poor = makeSnap({
    oppHp: 8,
    mana: 2,
    hand: [{ id: 401, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
    minions: [
      { id: 1, name: "甲", atk: 3, hp: 2, rem: 1, canHitFace: true },
      { id: 2, name: "乙", atk: 2, hp: 2, rem: 1, canHitFace: true },
    ],
    oppMinions: [{ id: 9, name: "嘲讽墙", atk: 0, hp: 3, taunt: true }],
  });
  assert.strictEqual(findGuaranteedLethal(poor), null, "法力不足不得报斩杀");

  const bypass = findGuaranteedLethal(
    makeSnap({
      oppHp: 6,
      mana: 4,
      hand: [{ id: 401, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
      oppMinions: [{ id: 9, name: "巨墙", atk: 0, hp: 10, taunt: true }],
    })
  );
  assert(bypass && bypass.lethal && bypass.steps.includes("打出 火球术"), "直伤法术应可无视嘲讽斩杀");

  const sp = findGuaranteedLethal(
    makeSnap({
      oppHp: 4,
      mana: 2,
      hand: [{ id: 402, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }],
      minions: [{ id: 3, name: "狗头人", atk: 1, hp: 2, sp: 1, rem: 0 }],
    })
  );
  assert(sp && sp.lethal && sp.totalDamage === 4, `法强+1 寒冰箭应 4 伤，实际 ${JSON.stringify(sp)}`);

  const hero = findGuaranteedLethal(makeSnap({ oppHp: 3, mana: 0, hand: [], minions: [], oppMinions: [] }));
  assert.strictEqual(hero, null, "无随从无手牌无技能不得报斩杀");
  const weaponSnap = makeSnap({ oppHp: 3, mana: 0, hand: [], oppMinions: [] });
  weaponSnap.me.atk = 3;
  weaponSnap.me.rem = 1;
  weaponSnap.me.weapon = { atk: 2, durability: 1 };
  const wKill = findGuaranteedLethal(weaponSnap);
  assert(wKill && wKill.lethal && wKill.steps.includes("英雄 打脸"), `英雄/武器应计入打脸，实际 ${JSON.stringify(wKill)}`);
  const hpSnap = makeSnap({
    oppHp: 1,
    mana: 2,
    hand: [],
    oppMinions: [],
    heroPower: { cardId: "HERO_08bp", name: "火焰冲击", cost: 2, ready: true },
  });
  const hpKill = findGuaranteedLethal(hpSnap);
  assert(hpKill && hpKill.lethal && hpKill.steps.includes("点英雄技能"), `伤害型英雄技能应计入，实际 ${JSON.stringify(hpKill)}`);

  const rush = findGuaranteedLethal(
    makeSnap({
      oppHp: 5,
      mana: 0,
      hand: [],
      minions: [{ id: 4, name: "突袭兵", atk: 5, hp: 2, rem: 1, rush: true, canHitFace: false }],
      oppMinions: [],
    })
  );
  assert.strictEqual(rush, null, "突袭随从当回合不能打脸，不得计入斩杀");
  const dormant = findGuaranteedLethal(
    makeSnap({
      oppHp: 5,
      mana: 0,
      hand: [],
      minions: [{ id: 5, name: "休眠怪", atk: 5, hp: 2, rem: 1, dormant: true, canHitFace: true }],
      oppMinions: [],
    })
  );
  assert.strictEqual(dormant, null, "休眠随从不得计入斩杀");
  const normal = findGuaranteedLethal(
    makeSnap({
      oppHp: 5,
      mana: 0,
      hand: [],
      minions: [{ id: 6, name: "正常兵", atk: 5, hp: 2, rem: 1, canHitFace: true }],
      oppMinions: [],
    })
  );
  assert(normal && normal.lethal && normal.totalDamage === 5, "可打脸随从应正常计入");

  const notMine = makeSnap({ oppHp: 1, mana: 0, hand: [] });
  notMine.isMyTurn = false;
  assert.strictEqual(findGuaranteedLethal(notMine), null);

  const discSnap = makeSnap({
    oppHp: 9,
    mana: 4,
    hand: [],
    minions: [{ id: 7, name: "甲", atk: 4, hp: 3, rem: 1, canHitFace: true }],
    oppMinions: [],
  });
  const killCard = checkDiscoverCardLethal(discSnap, { cardId: "CS2_029", name: "火球术", cost: 4, type: "S", text: "造成6点伤害。" });
  assert(killCard && killCard.lethal && killCard.totalDamage === 10, `候选火球+场攻应 10 伤，实际 ${JSON.stringify(killCard)}`);
  const noKill = checkDiscoverCardLethal(discSnap, { cardId: "X_BLANK", name: "白板", cost: 2, type: "M", text: "" });
  assert.strictEqual(noKill, null, "白板候选不得误报斩杀");
  const bypassSnap = makeSnap({
    oppHp: 6,
    mana: 4,
    hand: [],
    minions: [{ id: 8, name: "小兵", atk: 1, hp: 1, rem: 1, canHitFace: true }],
    oppMinions: [{ id: 9, name: "巨墙", atk: 0, hp: 10, taunt: true }],
  });
  const bypassKill = checkDiscoverCardLethal(bypassSnap, { cardId: "CS2_029", name: "火球术", cost: 4, type: "S", text: "造成6点伤害。" });
  assert(bypassKill && bypassKill.lethal && bypassKill.steps.includes("打出 火球术"), `嘲讽过不去时直伤候选仍应可斩杀，实际 ${JSON.stringify(bypassKill)}`);
  console.log("  [PASS] findGuaranteedLethal：过墙+直伤+场攻 / 法强 / 武器 / 英雄技能 / 排除突袭休眠 / 法力上限");
}

async function testDiscoverLethalTag() {
  const snap = makeSnap({
    oppHp: 9,
    mana: 4,
    hand: [],
    minions: [{ id: 7, name: "甲", atk: 4, hp: 3, rem: 1, canHitFace: true }],
    oppMinions: [],
  });
  const result = scoreDiscoverOptions({
    candidates: [
      { cardId: "X_AOE", name: "群解", cost: 4, type: "S", text: "对所有敌方随从造成4点伤害。" },
      { cardId: "CS2_029", name: "火球术", cost: 4, type: "S", text: "造成6点伤害。" },
      { cardId: "X_BLANK", name: "白板", cost: 2, type: "M", text: "" },
    ],
    boardSnapshot: snap,
  });
  const opt = result.options[1];
  assert.strictEqual(result.bestIndex, 2, `可斩杀候选应置顶，实际 bestIndex=${result.bestIndex}`);
  assert.strictEqual(opt.score, LETHAL_SCORE, `可斩杀候选应 999 分，实际 ${opt.score}`);
  assert.strictEqual(opt.lethal, true, "应标记 lethal");
  assert.strictEqual(opt.lethalTag, "[可斩杀]", `应输出 [可斩杀] 标签，实际 ${opt.lethalTag}`);
  assert(opt.reason.includes("[可斩杀]"), `理由应带 [可斩杀]，实际 ${opt.reason}`);
  assert(result.options[0].lethal !== true && !result.options[0].lethalTag, "非斩杀候选不得贴标签");
  assert(result.best && result.best.name === "火球术");

  const single = scoreDiscoverOptions({
    candidates: [{ cardId: "CS2_029", name: "火球术", cost: 4, type: "S", text: "造成6点伤害。" }],
    boardSnapshot: makeSnap({ oppHp: 5, mana: 5, hand: [], oppMinions: [] }),
  });
  assert.strictEqual(single.options[0].score, LETHAL_SCORE);
  assert.strictEqual(single.options[0].reason, "直伤斩杀");
  assert.strictEqual(single.options[0].lethalTag, "[可斩杀]");

  let calls = 0;
  const emitted = [];
  const ctrl = new CoachController({
    configStore: { getAll: () => ({}) },
    ollamaClient: {
      configure() {},
      cancelInFlight() {},
      async generateCoachAdvice() {
        calls += 1;
        return { ok: false, status: "offline", latencyMs: 0, model: "qwen2.5:7b" };
      },
    },
    onStateChange: (s) => emitted.push(s),
    autoDelayMs: 5,
    handDelayMs: 10,
  });
  const lethalSnap = makeSnap({
    turn: 7,
    displayTurn: 7,
    oppHp: 6,
    mana: 4,
    hand: [{ id: 501, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
    minions: [{ id: 601, name: "甲", atk: 3, hp: 2, rem: 1, canHitFace: true }],
    oppMinions: [{ id: 701, name: "墙", atk: 0, hp: 3, taunt: true }],
  });
  ctrl.onBoardUpdate({ boardSnapshot: lethalSnap, tactical: { hasLethal: false, playSuggestion: null } });
  await tick(30);
  const st = ctrl.getState();
  assert.strictEqual(calls, 0, `确定性斩杀不得再发云端请求，实际 ${calls}`);
  assert.strictEqual(st.source, "lethal_precheck", `来源应为 lethal_precheck，实际 ${st.source}`);
  assert.strictEqual(st.lethal, true);
  assert(st.steps.includes("打出 火球术"), `斩杀步骤应含火球术：${JSON.stringify(st.steps)}`);
  assert(st.steps.some((s) => s.includes("墙")), `斩杀步骤应含解嘲讽：${JSON.stringify(st.steps)}`);
  ctrl.dispose();
  console.log("  [PASS] discoverScorer：可斩杀候选置顶 999 + [可斩杀]；控制器首帧锁死斩杀跳过云端");
}

async function run() {
  console.log("\n[73] 回合内动作序列复用（planReused）+ 独立斩杀前置预检");
  testReuserPure();
  await testControllerPlanReused();
  testLethalFinder();
  await testDiscoverLethalTag();
}

module.exports = run;
