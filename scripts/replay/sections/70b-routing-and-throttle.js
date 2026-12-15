"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const { criticalReasons } = require("../../../src/core/criticalTrigger");
const { buildFreePlanPrompt } = require("../../../src/core/freePlan");
const { buildCombatStateDigest, isPureAttackTransition } = require("../../../src/core/combatThrottle");
const { CoachController } = require("../../../src/main/coachController");

function testRoutingAndFreePlanPrompt() {
  const baseSnap = (avail, oppMax, hand) => ({
    active: true,
    isMyTurn: true,
    mana: { avail, max: avail, oppMax },
    me: { hp: 24, armor: 0, minions: [], hand },
    opp: { hp: 23, armor: 0, minions: [] },
  });
  const plan = { triggers: ["对手到4-5费防AOE扫场"] };
  assert(criticalReasons({ boardSnapshot: baseSnap(4, 3, [{ cost: 2 }]), gamePlan: plan }).length > 0, "4-5费区间触发器应命中 oppNextMana=4");
  assert(criticalReasons({ boardSnapshot: baseSnap(4, 4, [{ cost: 2 }]), gamePlan: plan }).length > 0, "4-5费区间触发器应命中 oppNextMana=5");
  assert.strictEqual(criticalReasons({ boardSnapshot: baseSnap(4, 2, [{ cost: 2 }]), gamePlan: plan }).length, 0, "oppNextMana=3 不应误触 4-5费");

  const rBig = criticalReasons({
    boardSnapshot: baseSnap(7, 7, [
      { id: 1, name: "A", cost: 2 },
      { id: 2, name: "B", cost: 3 },
      { id: 3, name: "C", cost: 1 },
      { id: 4, name: "D", cost: 4 },
    ]),
  });
  assert(rBig.some((r) => r.includes("大回合分歧")), "7费4张可打应无 alt 也进 free_plan");

  const rHero = criticalReasons({
    boardSnapshot: baseSnap(7, 7, [
      { id: 1, name: "灭世者死亡之翼", cardId: "CATA_190h", cost: 2, type: "H" },
      { id: 2, name: "B", cost: 5, type: "M" },
    ]),
  });
  assert(rHero.some((r) => r.includes("大回合分歧")), "含可打英雄牌应进 free_plan");

  const p = buildFreePlanPrompt({
    boardSnapshot: baseSnap(6, 6, [{ id: 1, cardId: "CATA_497", name: "奥卓克希昂", cost: 6, type: "M" }]),
    cardTextIndex: new Map([["CATA_497", "战吼：兆示。"]]),
  });
  assert(p.includes("先拍兆示(放左侧)再打脸") && p.includes("勿连撞自杀"), "freePlan 必须包含 2 句微操约束");
  assert(fs.statSync(path.join(process.cwd(), "src/core/freePlan.js")).size <= 18500, "freePlan.js 必须 <= 18500 B");
  console.log("  [PASS] criticalTrigger 4-5费与大回合路由 + freePlan 微操约束与体积红线");
}

async function testPureAttackThrottle() {
  const prevProv = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.COACH_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";

  let cloudCalls = 0;
  const fakeCloud = {
    configure() {},
    cancelInFlight() {},
    async generateFreePlan() {
      cloudCalls += 1;
      return {
        ok: true,
        status: "ready",
        engine: "gemini",
        latencyMs: 50,
        model: "test",
        advice: { steps: [{ kind: "play", name: "莫卓克", entityId: 20 }], reason: "正常推进" },
      };
    },
    async generateCoachAdvice() {
      cloudCalls += 1;
      return {
        ok: true,
        status: "ready",
        engine: "gemini",
        latencyMs: 50,
        model: "test",
        advice: { pick: "A", steps: ["打出 莫卓克"], reason: "正常推进" },
      };
    },
  };
  const cfg = { aiCoachEnabled: true, aiCoachAutoTrigger: true, aiCoachModel: "test" };
  const ctrl = new CoachController({
    configStore: { getAll: () => cfg, get: (k) => cfg[k] },
    cloudClient: fakeCloud,
    autoDelayMs: 10,
    midturnDelayMs: 10,
  });
  try {
    const handBase = [
      { id: 20, cardId: "CATA_570", name: "莫卓克", cost: 5, type: "M", atk: 5, hp: 5 },
      { id: 21, cardId: "CORE_KAR_061", name: "馆长", cost: 5, type: "M", atk: 4, hp: 6, taunt: true },
      { id: 22, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S", text: "抽两张牌。" },
      { id: 23, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" },
    ];
    const ct = new Map([["CS2_023", "抽两张牌。"]]);
    const mkSnap = (oppHp, rem1, oppMinions, handExtra = []) => ({
      active: true,
      isMyTurn: true,
      turn: 19,
      displayTurn: 10,
      mana: { avail: 8, max: 10, oppMax: 9 },
      me: {
        hp: 24,
        armor: 0,
        atk: 0,
        rem: 0,
        heroPower: { cardId: "JAIL_800hp2", name: "兹伊的力量", cost: 0, scriptDataNum1: 2 },
        minions: [{ id: 10, name: "奥拉基尔", cardId: "CATA_153", atk: 10, hp: 8, rem: rem1, canAttack: rem1 > 0 }],
        hand: [...handBase, ...handExtra],
      },
      opp: { hp: oppHp, armor: 0, handCount: 5, minions: oppMinions },
    });
    const mkCtx = (snap, hasLethal = false) => ({
      boardSnapshot: snap,
      cardTextIndex: ct,
      tactical: {
        active: true,
        isMyTurn: true,
        hasLethal,
        playSuggestion: {
          summary: "莫卓克",
          plan: { plays: [handBase[0]] },
          alternatives: [
            { label: "A", summary: "莫卓克", plan: { plays: [handBase[0]] } },
            { label: "B", summary: "馆长", plan: { plays: [handBase[1]] } },
          ],
        },
      },
      deckName: "Zee萨",
      oppArchetype: "哈罗德克苏恩术",
    });

    const s0 = mkSnap(27, 2, [{ id: 30, cardId: "JAIL_890", name: "被俘的纳斯雷兹姆", atk: 6, hp: 12, taunt: true }]);
    ctrl.onBoardUpdate(mkCtx(s0));
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(cloudCalls, 1, "首次进入回合应请求 1 次云端");

    // 纯攻击：随从掉 1 次 rem、敌嘲讽扣血但未死未出新怪
    const s1 = mkSnap(27, 1, [{ id: 30, cardId: "JAIL_890", name: "被俘的纳斯雷兹姆", atk: 6, hp: 2, taunt: true }]);
    assert(isPureAttackTransition(buildCombatStateDigest(s0), buildCombatStateDigest(s1)));
    ctrl.onBoardUpdate(mkCtx(s1));
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(cloudCalls, 1, "纯攻击动作必须跳过重发云端");

    // 亡语冒出新嘲讽 → 立即放行重算
    const s2 = mkSnap(27, 0, [{ id: 31, cardId: "VOID_TAUNT", name: "虚空行者", atk: 1, hp: 3, taunt: true }]);
    ctrl.onBoardUpdate(mkCtx(s2));
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(cloudCalls, 2, "敌方新增嘲讽随从必须触发重算");
    console.log("  [PASS] 纯攻击动作云端节流 + 新增威胁立即放行");
  } finally {
    ctrl.dispose();
    if (prevProv === undefined) delete process.env.COACH_PROVIDER;
    else process.env.COACH_PROVIDER = prevProv;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}

async function run() {
  console.log("\n[70b] 路由纠偏 / freePlan微操与体积 / 纯攻击云端节流");
  testRoutingAndFreePlanPrompt();
  await testPureAttackThrottle();
}

module.exports = run;
