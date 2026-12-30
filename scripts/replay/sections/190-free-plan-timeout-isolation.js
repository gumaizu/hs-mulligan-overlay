"use strict";

/**
 * 190. C06 回归：自由计划失败/超时状态仅归属当前请求，不跨回合残留或被迟到响应污染。
 *
 * 覆盖：
 *   1) 同一 CoachController 上，T7 触发 free_plan 超时后保留本回合真实超时提示，
 *      T8 未触发 free_plan 时不再继承 T7 timeout，正常走 D83 云端建议；
 *   2) T7 迟到响应（timeout / ready）在 T8 进行中或完成后才返回，不写回失败态、
 *      不覆盖 T8 状态/缓存，也不污染后续 T9；
 *   3) 保留正常 free_plan 结果、无本地步骤时的 offline 超时提示、非超时失败降级 D83、
 *      重试超时隔离、同回合变盘重算不复用旧超时、reset() 清理；
 *   4) 保留竞技场隔离（isArena=true 时 Prompt 仍剔除标准对手原型/对局推断/meta），
 *      且竞技场 T7 超时不污染 T8。
 */

const { assert } = require("../helpers");
const { CoachController } = require("../../../src/main/coachController");

const FAKE_GEMINI_KEY = "AIzaSyTestKeyForC06RegressionCheck12345";

async function withGeminiEnv(fn) {
  const saved = {
    COACH_PROVIDER: process.env.COACH_PROVIDER,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    COACH_BASE_URL: process.env.COACH_BASE_URL,
    HS_EDITION: process.env.HS_EDITION,
  };
  process.env.COACH_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  delete process.env.COACH_BASE_URL;
  process.env.HS_EDITION = "pro";
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeTurnSim(cardName, cost, myHp, oppHp) {
  const lineA = {
    id: "A",
    plays: [{ name: cardName, cost, type: "S" }],
    attack: "face",
    steps: [`打出 ${cardName}`, "随从 -> 敌方英雄"],
    score: 20,
    metrics: { oppHp: oppHp - 5, meHp: myHp, oppBoardAtk: 4, meBoardAtk: 4, handCount: 1, mana: 3 },
  };
  const lineB = {
    id: "B",
    plays: [{ name: cardName, cost, type: "S" }],
    attack: "trade",
    steps: [`打出 ${cardName}`, "随从 -> 敌方嘲讽"],
    score: 19,
    metrics: { oppHp, meHp: myHp, oppBoardAtk: 0, meBoardAtk: 0, handCount: 1, mana: 3 },
  };
  return { bestLine: lineA, lines: [lineA, lineB] };
}

function makeCriticalT7Ctx({
  manaAvail = 7,
  hand = [
    { id: 101, cardId: "CS2_023", name: "奥术智慧", cost: 2, type: "S" },
    { id: 102, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" },
  ],
  includeLocalSteps = true,
  isArena = false,
  oppArchetype = "快攻猎",
  metaMatch = { winrate: 54.2, sample: 1200 },
  turnIntelligence = null,
} = {}) {
  const boardSnapshot = {
    active: true,
    isMyTurn: true,
    turn: 7,
    displayTurn: 7,
    mana: { avail: manaAvail, max: 7, oppMax: 6 },
    me: {
      hp: 12,
      armor: 0,
      atk: 0,
      rem: 0,
      hand,
      handCount: hand.length,
      minions: [{ id: 201, name: "雪人", atk: 4, hp: 5, rem: 1 }],
      heroPower: { name: "火焰冲击", cost: 2, ready: true },
    },
    opp: {
      hp: 26,
      armor: 0,
      handCount: 4,
      classZh: "猎人",
      minions: [{ id: 301, name: "草原狮", atk: 4, hp: 4 }],
    },
  };
  return {
    boardSnapshot,
    isArena,
    deckName: "控制法",
    oppArchetype,
    metaMatch,
    turnIntelligence,
    tactical: {
      active: true,
      isMyTurn: true,
      hasLethal: false,
      playSuggestion: includeLocalSteps ? { steps: ["打出 奥术智慧"] } : { steps: [] },
    },
    turnSim: includeLocalSteps ? makeTurnSim("奥术智慧", 2, 12, 26) : { bestLine: null, lines: [] },
  };
}

function makeNonCriticalCtx({ turn = 8, cardId = 401, cardName = "冰箭术", cost = 2, isArena = false } = {}) {
  const hand = [
    { id: cardId, cardId: `CARD_${cardId}`, name: cardName, cost, type: "S" },
    { id: cardId + 1, cardId: `CARD_${cardId + 1}`, name: "炎爆术", cost: 10, type: "S" },
  ];
  const boardSnapshot = {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    mana: { avail: 8, max: 8, oppMax: 7 },
    me: {
      hp: 24,
      armor: 0,
      atk: 0,
      rem: 0,
      hand,
      handCount: hand.length,
      minions: [{ id: 202, name: "水元素", atk: 3, hp: 6, rem: 1 }],
      heroPower: { name: "火焰冲击", cost: 2, ready: true },
    },
    opp: {
      hp: 28,
      armor: 0,
      handCount: 3,
      classZh: "猎人",
      minions: [{ id: 302, name: "暴怒狼人", atk: 4, hp: 3 }],
    },
  };
  return {
    boardSnapshot,
    isArena,
    deckName: "控制法",
    oppArchetype: isArena ? "标准快攻猎" : "快攻猎",
    tactical: {
      active: true,
      isMyTurn: true,
      hasLethal: false,
      playSuggestion: { steps: [`打出 ${cardName}`] },
    },
    turnSim: makeTurnSim(cardName, cost, 24, 28),
  };
}

function createController({ onFreePlan, onAdvice }) {
  const freePlanCalls = [];
  const adviceCalls = [];
  const freePlanLogs = [];
  const coachLogs = [];
  const emitted = [];
  const ctrl = new CoachController({
    configStore: {
      getAll: () => ({
        aiCoachEnabled: true,
        aiCoachAutoTrigger: true,
        aiCoachModel: "local-fallback",
      }),
    },
    ollamaClient: { configure() {}, cancelInFlight() {} },
    cloudClient: {
      configure() {},
      cancelInFlight() {},
      async generateFreePlan(prompt, opts) {
        freePlanCalls.push({ prompt, opts });
        return onFreePlan(prompt, opts, freePlanCalls.length);
      },
      async generateCoachAdvice(prompt, parseCtx, opts) {
        adviceCalls.push({ prompt, parseCtx, opts });
        return onAdvice(prompt, parseCtx, opts, adviceCalls.length);
      },
    },
    telemetry: {
      logFreePlan: (p) => freePlanLogs.push(p),
      logCoach: (p) => coachLogs.push(p),
    },
    onStateChange: (s) => emitted.push(s),
    userDataDir: "",
  });
  return { ctrl, freePlanCalls, adviceCalls, freePlanLogs, coachLogs, emitted };
}

const okJudgeAdvice = (pick = "B", reason = "T8正常云端裁判") => ({
  ok: true,
  status: "ready",
  engine: "gemini",
  latencyMs: 650,
  model: "gemini-4-hydrogen",
  advice: { pick, reason, tradeoff: "解场稳血" },
});

module.exports = async function testFreePlanTimeoutIsolation() {
  await withGeminiEnv(async () => {
    // 1) 核心复现：同一控制器 T7 自由计划超时 -> T8 未触发自由计划不得继承 timeout
    {
      const h = createController({
        onFreePlan: async () => ({
          ok: false,
          status: "timeout",
          latencyMs: 20000,
          model: "gemini-4-hydrogen",
        }),
        onAdvice: async () => okJudgeAdvice("B", "T8云端解场"),
      });

      h.ctrl._latestCtx = makeCriticalT7Ctx();
      const s7 = await h.ctrl._execute();
      assert.strictEqual(h.freePlanCalls.length, 1, "T7 应触发 1 次 free_plan");
      assert.strictEqual(h.adviceCalls.length, 0, "T7 free_plan 超时后不应再串行调 D83");
      assert.strictEqual(s7.status, "ready", "T7 有本地步骤时应落 ready 保底");
      assert.strictEqual(s7.reason, "本地保底 · 云端超时", "T7 必须保留真实超时提示");
      assert.strictEqual(s7.verdict, "timeout", "T7 必须标 verdict=timeout");
      assert.strictEqual(s7.latencyMs, 20000, "T7 应保留本次超时耗时");

      h.ctrl._latestCtx = makeNonCriticalCtx({ turn: 8 });
      const s8 = await h.ctrl._execute();
      assert.strictEqual(h.freePlanCalls.length, 1, "T8 非关键回合不应触发 free_plan");
      assert.strictEqual(h.adviceCalls.length, 1, "T8 不应被 T7 超时短路，应正常调用 D83");
      assert.strictEqual(s8.status, "ready", "T8 应返回 ready");
      assert.strictEqual(s8.source, "cloud", "T8 应落正常云端结果");
      assert.notStrictEqual(s8.verdict, "timeout", "T8 不得继承 T7 的 timeout verdict");
      assert.notStrictEqual(s8.reason, "本地保底 · 云端超时", "T8 不得继承 T7 的超时提示");
      assert.strictEqual(s8.reason, "T8云端解场", "T8 应展示本回合 D83 理由");
      assert.strictEqual(h.ctrl._lastFreePlanFailReason, "", "T8 完成后不应残留旧失败原因");
      console.log("  [PASS] C06-1：T7 超时保留本回合提示，T8 未触发自由计划不再继承 timeout");
    }

    // 2) T7 迟到响应（timeout / ready）在 T8 完成后或进行中返回，均不得重新污染 T8 / T9
    {
      const t7LateTimeout = deferred();
      const h = createController({
        onFreePlan: async () => t7LateTimeout.promise,
        onAdvice: async (_p, _ctx, _o, idx) => okJudgeAdvice("B", `D83建议#${idx}`),
      });

      h.ctrl._latestCtx = makeCriticalT7Ctx();
      const t7Task = h.ctrl._execute();
      assert.strictEqual(h.freePlanCalls.length, 1, "T7 free_plan 应已发出");

      h.ctrl._latestCtx = makeNonCriticalCtx({ turn: 8, cardId: 411, cardName: "寒冰箭" });
      const s8 = await h.ctrl._execute();
      assert.strictEqual(s8.source, "cloud", "T8 应正常拿到 D83 云端建议");
      assert.strictEqual(s8.reason, "D83建议#1", "T8 状态应为本回合建议");

      // T7 迟到超时响应在 T8 之后到达
      t7LateTimeout.resolve({
        ok: false,
        status: "timeout",
        latencyMs: 19800,
        model: "gemini-4-hydrogen",
      });
      await t7Task;

      const afterLate = h.ctrl.getState();
      assert.strictEqual(afterLate.reason, "D83建议#1", "T7 迟到超时不得覆盖 T8 状态");
      assert.notStrictEqual(afterLate.verdict, "timeout", "T7 迟到超时不得污染 T8 verdict");
      assert.strictEqual(h.ctrl._lastFreePlanFailReason, "", "T7 迟到超时不得回写失败原因");
      assert(
        h.freePlanLogs.some((l) => l.turn === 7 && l.fallbackReason === "stale"),
        "T7 迟到超时应记录 stale"
      );

      // T9 再跑也不受 T7 迟到响应影响
      h.ctrl._latestCtx = makeNonCriticalCtx({ turn: 9, cardId: 421, cardName: "奥术飞弹" });
      const s9 = await h.ctrl._execute();
      assert.strictEqual(h.adviceCalls.length, 2, "T9 应正常调 D83");
      assert.strictEqual(s9.reason, "D83建议#2", "T9 不得受 T7 迟到超时污染");
      assert.notStrictEqual(s9.verdict, "timeout", "T9 verdict 不得为 timeout");

      // 2b) T7 迟到超时在 T8 D83 进行中返回 + T7 迟到成功响应也不覆写新回合
      const t7InFlight = deferred();
      const t8AdviceDeferred = deferred();
      const h2 = createController({
        onFreePlan: async () => t7InFlight.promise,
        onAdvice: async () => t8AdviceDeferred.promise,
      });
      h2.ctrl._latestCtx = makeCriticalT7Ctx();
      const p7 = h2.ctrl._execute();
      h2.ctrl._latestCtx = makeNonCriticalCtx({ turn: 8, cardId: 431, cardName: "变形术" });
      const p8 = h2.ctrl._execute();
      t7InFlight.resolve({ ok: false, status: "timeout", latencyMs: 18500, model: "gemini-4-hydrogen" });
      await p7;
      assert.strictEqual(h2.ctrl._lastFreePlanFailReason, "", "T8 进行中 T7 迟到超时不得写失败原因");
      t8AdviceDeferred.resolve(okJudgeAdvice("B", "T8进行中完成"));
      const s8b = await p8;
      assert.strictEqual(s8b.reason, "T8进行中完成", "T8 完成后应保持自身建议");
      assert.strictEqual(s8b.source, "cloud", "T8 来源应为 cloud");

      const t7LateOk = deferred();
      const h3 = createController({
        onFreePlan: async () => t7LateOk.promise,
        onAdvice: async () => okJudgeAdvice("B", "T8已提交"),
      });
      h3.ctrl._latestCtx = makeCriticalT7Ctx();
      const p7Ok = h3.ctrl._execute();
      h3.ctrl._latestCtx = makeNonCriticalCtx({ turn: 8, cardId: 441, cardName: "烈焰风暴" });
      await h3.ctrl._execute();
      t7LateOk.resolve({
        ok: true,
        status: "ready",
        latencyMs: 1200,
        model: "gemini-4-hydrogen",
        advice: { steps: [{ kind: "play", name: "奥术智慧", entityId: 101 }], reason: "T7迟到成功" },
      });
      await p7Ok;
      assert.strictEqual(h3.ctrl.getState().reason, "T8已提交", "T7 迟到成功响应不得覆盖 T8");
      console.log("  [PASS] C06-2：T7 迟到超时/成功响应在 T8 进行中或完成后均不污染 T8/T9");
    }

    // 3) 正常自由计划、非超时降级 D83、重试超时、同回合变盘重算、reset()
    {
      // 3a 正常自由计划
      const hOk = createController({
        onFreePlan: async () => ({
          ok: true,
          status: "ready",
          latencyMs: 900,
          model: "gemini-4-hydrogen",
          advice: { steps: [{ kind: "play", name: "奥术智慧", entityId: 101 }], reason: "T7正常自由规划" },
        }),
        onAdvice: async () => okJudgeAdvice("B", "不应走到D83"),
      });
      hOk.ctrl._latestCtx = makeCriticalT7Ctx();
      const sOk = await hOk.ctrl._execute();
      assert.strictEqual(sOk.freePlan, true, "正常自由计划应标记 freePlan=true");
      assert.strictEqual(sOk.pick, "C", "正常自由计划 pick 应为 C");
      assert.strictEqual(sOk.reason, "T7正常自由规划", "正常自由计划理由应保留");
      assert.strictEqual(hOk.adviceCalls.length, 0, "正常自由计划不应再调 D83");

      // 3b 非超时失败（offline）原路降级 D83
      const hOff = createController({
        onFreePlan: async () => ({ ok: false, status: "offline", error: "503", latencyMs: 300 }),
        onAdvice: async () => okJudgeAdvice("B", "offline降级D83成功"),
      });
      hOff.ctrl._latestCtx = makeCriticalT7Ctx();
      const sOff = await hOff.ctrl._execute();
      assert.strictEqual(hOff.adviceCalls.length, 1, "free_plan 非超时失败必须继续降级 D83");
      assert.strictEqual(sOff.reason, "offline降级D83成功", "降级 D83 结果应正常提交");
      assert.strictEqual(hOff.ctrl._lastFreePlanFailReason, "", "降级后不应残留失败原因");

      // 3c 重试阶段超时：T7 报超时，T8 不继承；且同回合变盘重算也不继承旧超时
      const hRetry = createController({
        onFreePlan: async (_p, _o, idx) =>
          idx === 1
            ? {
                ok: true,
                status: "ready",
                latencyMs: 500,
                model: "gemini-4-hydrogen",
                advice: { steps: [{ kind: "play", name: "不存在的牌", entityId: 999 }], reason: "非法" },
              }
            : { ok: false, status: "timeout", latencyMs: 12000, model: "gemini-4-hydrogen" },
        onAdvice: async (_p, _c, _o, idx) => okJudgeAdvice("B", `降级建议#${idx}`),
      });
      hRetry.ctrl._latestCtx = makeCriticalT7Ctx();
      const s7Retry = await hRetry.ctrl._execute();
      assert.strictEqual(hRetry.freePlanCalls.length, 2, "首次非法应触发 1 次重试");
      assert.strictEqual(s7Retry.verdict, "timeout", "重试超时时 T7 应保留超时提示");
      assert.strictEqual(hRetry.adviceCalls.length, 0, "重试超时时 T7 不应再串行调 D83");
      assert.strictEqual(hRetry.ctrl._lastFreePlanFailReason, "", "T7 消费重试超时后不应残留失败原因");
      assert.strictEqual(hRetry.ctrl._lastFreePlanFailToken, 0, "T7 消费重试超时后不应残留失败令牌");

      // 同回合变盘（T7 已用过 free_plan，_freePlanTurn===7 提前返回 false）
      hRetry.ctrl._latestCtx = makeCriticalT7Ctx({
        manaAvail: 5,
        hand: [{ id: 102, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
      });
      const s7Mid = await hRetry.ctrl._execute();
      assert.strictEqual(hRetry.freePlanCalls.length, 2, "同回合不应重发 free_plan");
      assert.strictEqual(hRetry.adviceCalls.length, 1, "同回合变盘重算不应复用旧 timeout");
      assert.strictEqual(s7Mid.reason, "降级建议#1", "同回合变盘应正常拿到 D83 建议");

      // T8 非关键回合也不继承
      hRetry.ctrl._latestCtx = makeNonCriticalCtx({ turn: 8, cardId: 451, cardName: "奥术冲击" });
      const s8AfterRetry = await hRetry.ctrl._execute();
      assert.strictEqual(hRetry.adviceCalls.length, 2, "T8 应正常调 D83");
      assert.strictEqual(s8AfterRetry.reason, "降级建议#2", "T8 不受重试超时污染");

      // 3d 无本地保底步骤时 T7 超时落 offline，T8 仍正常走 D83
      const hNoLocal = createController({
        onFreePlan: async () => ({
          ok: false,
          status: "timeout",
          latencyMs: 17000,
          model: "gemini-4-hydrogen",
        }),
        onAdvice: async () => okJudgeAdvice("B", "无本地步骤后T8正常"),
      });
      hNoLocal.ctrl._latestCtx = makeCriticalT7Ctx({ includeLocalSteps: false });
      const s7Offline = await hNoLocal.ctrl._execute();
      assert.strictEqual(s7Offline.status, "offline", "无本地步骤时 T7 超时应落 offline");
      assert.strictEqual(s7Offline.latencyMs, 17000, "offline 超时应保留 T7 耗时");
      assert.strictEqual(hNoLocal.ctrl._lastFreePlanFailReason, "", "offline 超时消费后不应残留失败原因");
      hNoLocal.ctrl._latestCtx = makeNonCriticalCtx({ turn: 8, cardId: 456, cardName: "冰霜新星" });
      const s8AfterOffline = await hNoLocal.ctrl._execute();
      assert.strictEqual(hNoLocal.adviceCalls.length, 1, "T8 不得继承无本地步骤时的 T7 超时");
      assert.strictEqual(s8AfterOffline.reason, "无本地步骤后T8正常", "T8 应正常拿到云端建议");

      // 3e reset() 清理失败状态字段
      hRetry.ctrl.reset();
      assert.strictEqual(hRetry.ctrl._lastFreePlanFailReason, "", "reset 应清空失败原因");
      assert.strictEqual(hRetry.ctrl._lastFreePlanLatencyMs, 0, "reset 应清零失败耗时");
      assert.strictEqual(hRetry.ctrl._lastFreePlanFailToken, 0, "reset 应清零失败令牌");
      console.log("  [PASS] C06-3：正常自由计划 / 非超时降级 / 重试超时 / 无本地步骤超时 / 同回合变盘 / reset 全部通过");
    }

    // 4) 保留竞技场隔离行为，且竞技场 T7 超时不污染 T8
    {
      const hArena = createController({
        onFreePlan: async () => ({
          ok: false,
          status: "timeout",
          latencyMs: 19000,
          model: "gemini-4-hydrogen",
        }),
        onAdvice: async () => okJudgeAdvice("B", "竞技场T8正常"),
      });
      hArena.ctrl._latestCtx = makeCriticalT7Ctx({
        isArena: true,
        oppArchetype: "标准宇宙猎",
        metaMatch: { winrate: 58.1, sample: 999 },
        turnIntelligence: { oppDeck: { archetype: "标准宇宙猎", confidence: 0.9 }, secrets: null },
      });
      const sa7 = await hArena.ctrl._execute();
      assert.strictEqual(hArena.freePlanCalls.length, 1, "竞技场 T7 应触发 free_plan");
      assert(
        !hArena.freePlanCalls[0].prompt.includes("标准宇宙猎"),
        "竞技场自由规划 Prompt 必须保持隔离，不得混入标准对手原型"
      );
      assert.strictEqual(sa7.verdict, "timeout", "竞技场 T7 超时应正常提示");

      hArena.ctrl._latestCtx = makeNonCriticalCtx({ turn: 8, cardId: 461, cardName: "冰枪术", isArena: true });
      const sa8 = await hArena.ctrl._execute();
      assert.strictEqual(hArena.adviceCalls.length, 1, "竞技场 T8 不应继承 T7 超时");
      assert.strictEqual(sa8.reason, "竞技场T8正常", "竞技场 T8 应正常走 D83");
      assert.notStrictEqual(sa8.verdict, "timeout", "竞技场 T8 verdict 不得为 timeout");
      console.log("  [PASS] C06-4：竞技场隔离保留且 T7 超时不污染 T8");
    }
  });
};
