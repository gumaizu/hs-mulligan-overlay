"use strict";

const assert = require("assert");

const { createPlanReuser, stepSubject } = require("../../../src/core/planStepReuser");
const { findGuaranteedLethal, checkDiscoverCardLethal } = require("../../../src/core/lethalFinder");
const { scoreDiscoverOptions, LETHAL_SCORE } = require("../../../src/core/discoverScorer");
const {
  tick,
  makeSnap,
  frostboltSnap,
  seededReuser,
  createCoachHarness,
} = require("../helpers/coachFixtures");
const {
  FIREBALL_TEXT,
  BLANK_TEXT,
  tauntBoard,
  bypassBoard,
  spellPowerBoard,
  heroOnlyBoard,
  weaponBoard,
  heroPowerBoard,
  rushBoard,
  dormantBoard,
  normalBoard,
  notMyTurnBoard,
  discoverLethalBoard,
  discoverBypassBoard,
  singleDiscoverBoard,
  lethalCoachBoard,
  discoverCandidates,
} = require("../helpers/lethalFixtures");

/** 73. 回合内动作序列复用（planReused）+ 独立斩杀前置预检 + 发现 [可斩杀]。 */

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

  const ctx1 = { boardSnapshot: frostboltSnap() };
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
  const hit2 = r2.check({ boardSnapshot: frostboltSnap() }, ctrlStub);
  assert.strictEqual(hit2.hit, true, "事件源识别应命中");
  assert.deepStrictEqual(hit2.remainingSteps, ["打出 寒冰箭"]);

  const r3 = seededReuser(ctx0);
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

  const r4 = seededReuser(ctx0);
  const pending = r4.check({
    boardSnapshot: frostboltSnap(),
    pendingChoice: { kind: "discover" },
  });
  assert.strictEqual(pending.hit, false, "发现弹窗期间不得复用");
  assert.strictEqual(pending.reason, "pending_choice");
  assert.strictEqual(r4.cache, null);

  const r4b = seededReuser(ctx0);
  const pendingCtrl = r4b.check({ boardSnapshot: frostboltSnap() }, { _discoverState: { mode: "discover" } });
  assert.strictEqual(pendingCtrl.hit, false, "控制器发现态应让路");
  assert.strictEqual(pendingCtrl.reason, "pending_choice");

  const r5 = seededReuser(ctx0);
  const deviated = r5.check({
    boardSnapshot: makeSnap({
      mana: 3,
      hand: [{ id: 301, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
    }),
  });
  assert.strictEqual(deviated.hit, false, "打出非队首牌应判偏离");
  assert.strictEqual(deviated.reason, "deviation");
  assert.strictEqual(r5.cache, null);

  const r6 = seededReuser(ctx0);
  const switched = r6.check({ boardSnapshot: frostboltSnap({ turn: 6, displayTurn: 6 }) });
  assert.strictEqual(switched.hit, false, "切回合不得复用");
  assert.strictEqual(switched.reason, "turn_changed");

  const r7 = seededReuser(ctx0);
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

  const r9 = seededReuser(ctx0);
  const summoned = r9.check({
    boardSnapshot: frostboltSnap({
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
  const { ctrl } = createCoachHarness({ client, discoverDelayMs: 5 });
  const TAC = { hasLethal: false, playSuggestion: { summary: "火球术", steps: ["打出 火球术"], alternatives: [] } };
  const snap0 = makeSnap({ mana: 6 });
  ctrl.onBoardUpdate({ boardSnapshot: snap0, tactical: TAC });
  await tick(35);
  assert(calls.coach === 1, `首帧应正常走云端 1 次，实际 ${calls.coach}`);
  assert.deepStrictEqual(ctrl.getState().steps, ["打出 火球术", "打出 寒冰箭"], `云端多步路线应写入状态：${JSON.stringify(ctrl.getState().steps)}`);

  const snap1 = frostboltSnap();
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
  const tauntSnap = tauntBoard(4);
  const lethal = findGuaranteedLethal(tauntSnap);
  assert(lethal && lethal.lethal === true, `应先解嘲讽再直伤+场攻打脸，实际 ${JSON.stringify(lethal)}`);
  assert.strictEqual(lethal.totalDamage, 8, `甲解墙后乙2+火球6应 8 伤，实际 ${lethal.totalDamage}`);
  assert(lethal.steps.some((s) => s.includes("嘲讽墙")), `步骤应含解嘲讽：${JSON.stringify(lethal.steps)}`);
  assert(lethal.steps.includes("打出 火球术"), `步骤应含直伤：${JSON.stringify(lethal.steps)}`);
  assert(lethal.steps.some((s) => s.includes("乙 打脸")), `步骤应含场攻打脸：${JSON.stringify(lethal.steps)}`);
  assert.strictEqual(lethal.remainingMana, 0);

  assert.strictEqual(findGuaranteedLethal(tauntBoard(2)), null, "法力不足不得报斩杀");

  const bypass = findGuaranteedLethal(bypassBoard());
  assert(bypass && bypass.lethal && bypass.steps.includes("打出 火球术"), "直伤法术应可无视嘲讽斩杀");

  const sp = findGuaranteedLethal(spellPowerBoard());
  assert(sp && sp.lethal && sp.totalDamage === 4, `法强+1 寒冰箭应 4 伤，实际 ${JSON.stringify(sp)}`);

  const hero = findGuaranteedLethal(heroOnlyBoard());
  assert.strictEqual(hero, null, "无随从无手牌无技能不得报斩杀");
  const wKill = findGuaranteedLethal(weaponBoard());
  assert(wKill && wKill.lethal && wKill.steps.includes("英雄 打脸"), `英雄/武器应计入打脸，实际 ${JSON.stringify(wKill)}`);
  const hpKill = findGuaranteedLethal(heroPowerBoard());
  assert(hpKill && hpKill.lethal && hpKill.steps.includes("点英雄技能"), `伤害型英雄技能应计入，实际 ${JSON.stringify(hpKill)}`);

  assert.strictEqual(findGuaranteedLethal(rushBoard()), null, "突袭随从当回合不能打脸，不得计入斩杀");
  assert.strictEqual(findGuaranteedLethal(dormantBoard()), null, "休眠随从不得计入斩杀");
  const normal = findGuaranteedLethal(normalBoard());
  assert(normal && normal.lethal && normal.totalDamage === 5, "可打脸随从应正常计入");

  assert.strictEqual(findGuaranteedLethal(notMyTurnBoard()), null);

  const discSnap = discoverLethalBoard();
  const killCard = checkDiscoverCardLethal(discSnap, { ...FIREBALL_TEXT });
  assert(killCard && killCard.lethal && killCard.totalDamage === 10, `候选火球+场攻应 10 伤，实际 ${JSON.stringify(killCard)}`);
  const noKill = checkDiscoverCardLethal(discSnap, { ...BLANK_TEXT });
  assert.strictEqual(noKill, null, "白板候选不得误报斩杀");
  const bypassKill = checkDiscoverCardLethal(discoverBypassBoard(), { ...FIREBALL_TEXT });
  assert(bypassKill && bypassKill.lethal && bypassKill.steps.includes("打出 火球术"), `嘲讽过不去时直伤候选仍应可斩杀，实际 ${JSON.stringify(bypassKill)}`);
  console.log("  [PASS] findGuaranteedLethal：过墙+直伤+场攻 / 法强 / 武器 / 英雄技能 / 排除突袭休眠 / 法力上限");
}

async function testDiscoverLethalTag() {
  const snap = discoverLethalBoard();
  const result = scoreDiscoverOptions({ candidates: discoverCandidates(), boardSnapshot: snap });
  const opt = result.options[1];
  assert.strictEqual(result.bestIndex, 2, `可斩杀候选应置顶，实际 bestIndex=${result.bestIndex}`);
  assert.strictEqual(opt.score, LETHAL_SCORE, `可斩杀候选应 999 分，实际 ${opt.score}`);
  assert.strictEqual(opt.lethal, true, "应标记 lethal");
  assert.strictEqual(opt.lethalTag, "[可斩杀]", `应输出 [可斩杀] 标签，实际 ${opt.lethalTag}`);
  assert(opt.reason.includes("[可斩杀]"), `理由应带 [可斩杀]，实际 ${opt.reason}`);
  assert(result.options[0].lethal !== true && !result.options[0].lethalTag, "非斩杀候选不得贴标签");
  assert(result.best && result.best.name === "火球术");

  const single = scoreDiscoverOptions({
    candidates: [{ ...FIREBALL_TEXT }],
    boardSnapshot: singleDiscoverBoard(),
  });
  assert.strictEqual(single.options[0].score, LETHAL_SCORE);
  assert.strictEqual(single.options[0].reason, "直伤斩杀");
  assert.strictEqual(single.options[0].lethalTag, "[可斩杀]");

  let calls = 0;
  const { ctrl } = createCoachHarness({
    client: {
      configure() {},
      cancelInFlight() {},
      async generateCoachAdvice() {
        calls += 1;
        return { ok: false, status: "offline", latencyMs: 0, model: "qwen2.5:7b" };
      },
    },
  });
  ctrl.onBoardUpdate({ boardSnapshot: lethalCoachBoard(), tactical: { hasLethal: false, playSuggestion: null } });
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
