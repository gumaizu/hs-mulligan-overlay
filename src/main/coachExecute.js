"use strict";

/**
 * 出牌建议主执行流程（从 `coachController` 拆出，纯结构重构，零行为变更）。
 */

const { buildBoardSignature, shouldSkipAiCoach } = require("../core/aiCoach");
const { maybeLookahead } = require("./mulliganCoach");
const { maybeRunFreePlan } = require("./freePlanCoach");
const { buildLineComparison } = require("../core/lineComparator");
const { simulateFromTactical } = require("../core/turnSimulator");
const {
  MODE_SHORT,
  planCoachRequest,
  judgeRequestOptions,
  buildCoachSignals,
} = require("./coachDispatch");
const { ENGINE_LOCAL, applyCoachResult } = require("./coachResult");

async function executeCoach(ctrl, { force = false, silent = false } = {}) {
  const ctx = ctrl._latestCtx;
  const cfg = ctrl._readConfig();
  if (!cfg.enabled || !ctx) return ctrl.getState();

  const guard = shouldSkipAiCoach(ctx.boardSnapshot, ctx.tactical);
  if (guard.skip) {
    ctrl._cancelInFlight();
    ctrl._emitState({ status: "skipped", reason: guard.reason, signature: "" });
    return ctrl.getState();
  }

  const signature = buildBoardSignature(ctx.boardSnapshot, ctx.tactical);
  if (!force && ctrl._cache.has(signature)) {
    ctrl._emitState({ ...ctrl._cache.get(signature) });
    return ctrl.getState();
  }

  // 每次真正发请求才推进令牌：缓存命中 / 跳过都不算，免得把在飞的请求误判成「已被接管」
  const runToken = ++ctrl._runToken;
  const { beatdown, handRead, beatdownLine, handReadLine, oppContext } = buildCoachSignals(ctx);
  // D77：推演只跑一次——【最优推演】与【备选对比】读同一份结果，绝不各算一遍。
  // D78：顺带把卡组画像（核心牌 / 配合锁）与卡表文本传下去，出牌顺序与保留扣重要用。
  let turnSim = ctx.turnSim || null;
  if (!turnSim) {
    try {
      turnSim = simulateFromTactical(ctx.boardSnapshot, ctx.tactical, {
        deckProfile: ctx.deckProfile || null,
        cardTextIndex: ctx.cardTextIndex || null,
        weights: ctrl._weights.getWeights((ctx.deckProfile && ctx.deckProfile.speed) || ""),
        oppContext,
      });
    } catch {
      turnSim = null;
    }
  }
  const lineCompare = buildLineComparison({
    boardSnapshot: ctx.boardSnapshot,
    tactical: ctx.tactical,
    turnSim,
    beatdown,
    handRead,
  });
  // D80：必杀 / 无实质分歧 / 手牌无牌可出 → 0 模型调用，直接硬算具体线。
  // D86：锚点与前瞻随请求一起进 Prompt（空串时一个字都不加）。
  const anchorLines = ctrl.gamePlan.promptText();
  const plan = planCoachRequest({
    ctx,
    turnSim,
    lineCompare,
    beatdownLine,
    handReadLine,
    anchorLines,
    prefs: ctrl._prefs,
  });
  // D87：只有「非本地短路 + 命中关键条件」才升级决胜档；失败原路交回 D83。
  if (plan.mode !== MODE_SHORT) {
    const handled = await maybeRunFreePlan({
      ctrl,
      ctx,
      cfg,
      signature,
      runToken,
      plan,
      handRead,
      lineCompare,
      anchorLines,
      silent,
    });
    if (handled) return ctrl.getState();
  }
  if (plan.mode === MODE_SHORT) {
    const shortState = {
      status: "ready",
      signature,
      pick: "A",
      steps: plan.steps,
      reason: "本地硬算",
      tradeoff: lineCompare.fallbackTradeoff || "",
      shortCircuit: true,
      shortReason: plan.shortReason,
      engine: ENGINE_LOCAL,
      latencyMs: 0,
      model: cfg.model,
    };
    if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
    ctrl._cache.set(signature, shortState);
    ctrl._emitState(shortState);
    // D86：简单回合是本局唯一的空闲窗口——后台想下一步，结果只进 gamePlan。
    // 不 await、不改状态、失败静默：当前建议已经发出去了，谁也不能动它。
    maybeLookahead(ctrl, ctx);
    return ctrl.getState();
  }
  const judge = plan.judge;
  const prompt = plan.prompt;
  const parseContext = {
    boardSnapshot: ctx.boardSnapshot,
    alternatives:
      (ctx.tactical &&
        ctx.tactical.playSuggestion &&
        ctx.tactical.playSuggestion.alternatives) ||
      null,
  };
  // D61 无感刷新：回合内二次重算不推 loading 空壳，而是保留上一条 ready 建议，
  // 只加 refreshing 标记让状态栏显示「更新中…」；新结果回来直接覆盖。
  if (!silent) {
    ctrl._emitState({ status: "loading", signature, model: cfg.model, engine: ctrl._activeEngine() });
  } else if (ctrl._state.status === "ready" && Array.isArray(ctrl._state.steps)) {
    ctrl._emitState({ ...ctrl._state, refreshing: true });
  }

  // D83：云端优先（已配密钥时），超时 / 报错一律走下面的本地兜底，绝不卡住悬浮窗。
  const client = ctrl._activeClient();
  const engine = ctrl._activeEngine();
  const res = judge
    ? await client.generateCoachAdvice(prompt, null, judgeRequestOptions())
    : await client.generateCoachAdvice(prompt, parseContext);
  if (res.status === "cancelled") {
    // D56：取消不是「什么也没发生」——只有令牌仍是自己时才回落，否则新请求已接管。
    if (runToken === ctrl._runToken && ctrl._state.status === "loading" && ctrl._state.signature === signature) {
      const cached = ctrl._cache.get(signature);
      ctrl._emitState(cached ? { ...cached } : { status: "idle" });
    }
    return ctrl.getState();
  }

  // D83：结果统一进 coachResult —— 含 D82 逐步行费硬闸门（模型超费即拦截回 Top-1 合法线）。
  const resultState = applyCoachResult({
    res,
    judge: Boolean(judge),
    lineCompare,
    turnSim,
    tactical: ctx.tactical,
    boardSnapshot: ctx.boardSnapshot,
    signature,
    engine,
  });
  if (resultState) {
    if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
    ctrl._cache.set(signature, resultState);
    ctrl._emitState(resultState);
    return ctrl.getState();
  }

  const mappedStatus =
    res.status === "offline" || res.status === "timeout" ? "offline" : "error";
  ctrl._emitState({
    status: mappedStatus,
    reason: res.status,
    signature,
    latencyMs: res.latencyMs,
    model: cfg.model,
  });
  return ctrl.getState();
}

module.exports = {
  executeCoach,
};
