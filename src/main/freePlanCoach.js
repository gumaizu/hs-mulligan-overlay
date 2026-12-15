"use strict";

/**
 * D87：决胜档调度（从 `coachController` 拆出）。
 *
 * 控制器只调一个 `maybeRunFreePlan`：非关键回合原样返回 false，继续走 D83；
 * 命中决胜档时这里全权负责 Prompt、校验、纠错重试、缓存与状态推送。
 * 失败 / 超时 / 校验不过一律返回 false，让原 D83 路径接管兜底。
 */

const { criticalReasons } = require("../core/criticalTrigger");
const { validatePlan } = require("../core/planValidator");
const {
  FREE_PLAN_TIMEOUT_MS,
  FREE_PLAN_TOTAL_BUDGET_MS,
  FREE_PLAN_MIN_RETRY_MS,
  FREE_PLAN_REASONING_EFFORT,
  buildFreePlanPrompt,
} = require("../core/freePlan");

function cloudReady(cfg, client) {
  if (!client || typeof client.generateFreePlan !== "function") return false;
  const provider = cfg && cfg.provider ? cfg.provider : {};
  if (provider.provider && provider.provider !== "gemini") return false;
  return provider.configured !== false;
}

async function requestPlan(client, prompt, timeoutMs) {
  try {
    return await client.generateFreePlan(prompt, { timeoutMs, reasoningEffort: FREE_PLAN_REASONING_EFFORT });
  } catch {
    return null;
  }
}

function emitLoading(ctrl, { signature, cfg, silent }) {
  if (silent) {
    if (ctrl._state && ctrl._state.status === "ready" && Array.isArray(ctrl._state.steps)) {
      ctrl._emitState({ ...ctrl._state, refreshing: true });
    }
    return;
  }
  ctrl._emitState({
    status: "loading",
    signature,
    model: cfg.model || "",
    engine: "gemini",
    freePlan: true,
  });
}

/** 局面已变时给界面一个明确提示，别让 loading 一直空转（两处 stale 分支共用）。 */
const STALE_REASON = "局面已变，重新规划中…";

function emitStaleState(ctrl, { signature, cfg }) {
  if (!ctrl || typeof ctrl._emitState !== "function") return;
  ctrl._emitState({
    status: "loading",
    signature,
    reason: STALE_REASON,
    model: (cfg && cfg.model) || "",
    engine: "gemini",
    freePlan: true,
  });
}

function emitFreePlanLog(ctrl, payload) {
  try {
    if (ctrl && ctrl.telemetry && typeof ctrl.telemetry.logFreePlan === "function") {
      ctrl.telemetry.logFreePlan({
        ...payload,
        think: ctrl._lastFreePlanThink || "",
        usage: ctrl._lastUsage || null,
      });
    }
  } catch {
    // 诊断日志绝不阻塞主流程
  }
}

function commitState(ctrl, { signature, state }) {
  if (ctrl._cache) {
    if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
    ctrl._cache.set(signature, state);
  }
  ctrl._emitState(state);
}

/**
 * @returns {Promise<boolean>} true = 本回合已由决胜档处理（含迟到作废）；false = 交回 D83。
 */
async function maybeRunFreePlan({
  ctrl,
  ctx = {},
  cfg = {},
  signature = "",
  runToken = 0,
  plan = null,
  handRead = null,
  lineCompare = null,
  anchorLines = "",
  silent = false,
} = {}) {
  if (!ctrl || !plan || plan.mode === "short") return false;
  if (!cloudReady(cfg, ctrl.cloudClient)) return false;

  const boardSnapshot = ctx.boardSnapshot || null;
  const reasons = criticalReasons({
    boardSnapshot,
    gamePlan: ctrl.gamePlan ? ctrl.gamePlan.snapshot() : null,
    tactical: ctx.tactical || null,
    handRead,
    lineCompare,
  });
  if (!reasons.length) return false;

  // D91：同一 displayTurn 只允许一笔决胜档全价请求。此前 midturn 防抖会在
  // 同回合连续排两次 _execute，两笔签名不同绕开 _cache，白烧双倍 API。
  const planTurn = Number(boardSnapshot && (boardSnapshot.displayTurn || boardSnapshot.turn)) || 0;
  if (planTurn && ctrl._freePlanTurn === planTurn) return false;
  if (planTurn) ctrl._freePlanTurn = planTurn;

  const startedAt = Date.now();
  const deadline = startedAt + FREE_PLAN_TOTAL_BUDGET_MS;
  const turn = Number(boardSnapshot && (boardSnapshot.displayTurn || boardSnapshot.turn)) || 0;
  const client = ctrl.cloudClient;
  const promptArgs = {
    boardSnapshot,
    ledgerLines: ctx.ledgerLines || "",
    anchorLines,
    plan: ctrl.gamePlan ? ctrl.gamePlan.snapshot() : null,
    deckName: ctx.deckName || "",
    oppArchetype: ctx.oppArchetype || "",
    cardTextIndex: ctx.cardTextIndex || null,
    tactical: ctx.tactical || null,
    metaMatch: ctx.metaMatch || null,
  };
  emitLoading(ctrl, { signature, cfg, silent });
  // D96：每轮重置，避免上一局的 Token 数串到本轮的失败行里。
  ctrl._lastUsage = null;

  const first = await requestPlan(client, buildFreePlanPrompt(promptArgs), FREE_PLAN_TIMEOUT_MS);
  if (runToken !== ctrl._runToken) {
    emitFreePlanLog(ctrl, {
      turn,
      triggers: reasons,
      firstValid: false,
      firstError: "",
      retried: false,
      retryError: "",
      fallbackToD83: false,
      fallbackReason: "stale",
      latencyMs: Date.now() - startedAt,
    });
    emitStaleState(ctrl, { signature, cfg });
    return true;
  }
  if (!first || !first.ok || !first.advice) {
    const failReason =
      first && first.status === "offline" && first.error
        ? `offline: ${first.error}`
        : (first && first.status) || "request_failed";
    emitFreePlanLog(ctrl, {
      turn,
      triggers: reasons,
      firstValid: false,
      firstError: "",
      retried: false,
      retryError: "",
      fallbackToD83: true,
      fallbackReason: failReason,
      latencyMs: (first && first.latencyMs) || Date.now() - startedAt,
    });
    return false;
  }

  let advice = first.advice;
  ctrl._lastFreePlanThink = String(advice.think || "");
  ctrl._lastUsage = first.usage || null;
  let check = validatePlan({
    boardSnapshot,
    actions: advice.steps,
    cardIdIndex: ctx.cardIdIndex || null,
    cardTextIndex: ctx.cardTextIndex || null,
  });
  let retried = false;
  let latencyMs = first.latencyMs || Date.now() - startedAt;
  const firstError = check.ok ? "" : check.reason || "";

  if (!check.ok) {
    const remain = deadline - Date.now();
    if (remain < FREE_PLAN_MIN_RETRY_MS) {
      emitFreePlanLog(ctrl, {
        turn,
        triggers: reasons,
        firstValid: false,
        firstError,
        retried: false,
        retryError: "",
        fallbackToD83: true,
        fallbackReason: "budget_exhausted",
        latencyMs: Date.now() - startedAt,
      });
      return false;
    }
    retried = true;
    const retryPrompt = buildFreePlanPrompt({
      ...promptArgs,
      correction: check.reason,
    });
    const second = await requestPlan(client, retryPrompt, Math.min(FREE_PLAN_TIMEOUT_MS, remain));
    if (runToken !== ctrl._runToken) {
      emitFreePlanLog(ctrl, {
        turn,
        triggers: reasons,
        firstValid: false,
        firstError,
        retried: true,
        retryError: "",
        fallbackToD83: false,
        fallbackReason: "stale",
        latencyMs: Date.now() - startedAt,
      });
      emitStaleState(ctrl, { signature, cfg });
      return true;
    }
    if (!second || !second.ok || !second.advice) {
      emitFreePlanLog(ctrl, {
        turn,
        triggers: reasons,
        firstValid: false,
        firstError,
        retried: true,
        retryError: "",
        fallbackToD83: true,
        fallbackReason: (second && second.status) || "retry_failed",
        latencyMs: Date.now() - startedAt,
      });
      return false;
    }
    advice = second.advice;
    ctrl._lastFreePlanThink = String(advice.think || "");
    ctrl._lastUsage = second.usage || null;
    latencyMs += second.latencyMs || 0;
    check = validatePlan({
      boardSnapshot,
      actions: advice.steps,
      cardIdIndex: ctx.cardIdIndex || null,
      cardTextIndex: ctx.cardTextIndex || null,
    });
    if (!check.ok) {
      emitFreePlanLog(ctrl, {
        turn,
        triggers: reasons,
        firstValid: false,
        firstError,
        retried: true,
        retryError: check.reason || "",
        fallbackToD83: true,
        fallbackReason: "retry_invalid",
        latencyMs,
      });
      return false;
    }
  }

  emitFreePlanLog(ctrl, {
    turn,
    triggers: reasons,
    firstValid: !retried,
    firstError,
    retried,
    retryError: "",
    fallbackToD83: false,
    fallbackReason: "",
    latencyMs,
  });

  commitState(ctrl, {
    signature,
    state: {
      status: "ready",
      signature,
      pick: "C",
      steps: check.steps,
      reason: advice.reason || "自由规划",
      tradeoff: "",
      freePlan: true,
      retried,
      criticalReasons: reasons,
      gateBlocked: false,
      engine: "gemini",
      latencyMs,
      model: (first && first.model) || cfg.model || "",
    },
  });
  return true;
}

module.exports = { maybeRunFreePlan, cloudReady, requestPlan };
