"use strict";

/**
 * D87：决胜档调度。非关键回合返回 false 交回 D83；命中时全权负责
 * Prompt、校验、重试与状态推送；失败 / 超时 / 校验不过一律交回兜底。
 */

const { criticalReasons } = require("../core/criticalTrigger");
const { validatePlan } = require("../core/planValidator");
const { comparePlans } = require("../core/planDiff");
const { rememberPlan } = require("../core/planStepReuser");
const { buildTurnIntelligence } = require("../core/turnIntelligence");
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
  if (ctrl._state && ctrl._state.status === "ready" && Array.isArray(ctrl._state.steps) && ctrl._state.steps.length > 0) {
    ctrl._emitState({ ...ctrl._state, refreshing: true });
    return;
  }
  if (silent) return;
  ctrl._emitState({
    status: "loading",
    signature,
    model: cfg.model || "",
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
  localSteps = [],
  turnSim = null,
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
    cardTextIndex: ctx.cardTextIndex || null,
  });
  if (!reasons.length) return false;

  // D91：同回合只发一次。
  const planTurn = Number(boardSnapshot && (boardSnapshot.displayTurn || boardSnapshot.turn)) || 0;
  if (planTurn && ctrl._freePlanTurn === planTurn) return false;
  if (planTurn) ctrl._freePlanTurn = planTurn;
  ctrl._lastFreePlanFailReason = "";
  ctrl._lastFreePlanLatencyMs = 0;

  const startedAt = Date.now();
  const deadline = startedAt + FREE_PLAN_TOTAL_BUDGET_MS;
  const turn = Number(boardSnapshot && (boardSnapshot.displayTurn || boardSnapshot.turn)) || 0;
  const client = ctrl.cloudClient;
  const oppPlayed =
    ctx.trackerSnapshot && ctx.trackerSnapshot.opponent
      ? ctx.trackerSnapshot.opponent.playedCards
      : null;
  const oppSnap = boardSnapshot && boardSnapshot.opp ? boardSnapshot.opp : null;
  const oppClass =
    (oppSnap && (oppSnap.classZh || oppSnap.heroClass)) ||
    (ctx.trackerSnapshot && ctx.trackerSnapshot.opponent && ctx.trackerSnapshot.opponent.classZh) ||
    (boardSnapshot && boardSnapshot.opponentClassZh) ||
    "";
  // 阶段二：优先复用 trackerPush 同帧算好的总线结果，缺失时才兜底重算。
  const intelligence =
    ctx.turnIntelligence ||
    buildTurnIntelligence(boardSnapshot, {
      trackerSnapshot: ctx.trackerSnapshot || null,
      oppClass,
      oppPlayed,
      oppMaxMana: boardSnapshot && boardSnapshot.mana ? boardSnapshot.mana.oppMax : undefined,
      cardTextIndex: ctx.cardTextIndex || null,
      secretState: (ctx.trackerSnapshot && ctx.trackerSnapshot.secretState) || null,
    });
  const oppDeckInference = intelligence.oppDeck;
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
    reviewEntries: ctx.reviewEntries || null,
    extraContext: {
      simResult: turnSim || null,
      overlayIntel: (ctx.trackerSnapshot && ctx.trackerSnapshot.overlayIntel) || null,
      oppPlayed,
      oppDeckInference,
      turnIntelligence: intelligence,
      secretState: intelligence.secrets,
      myPlayed:
        ctx.trackerSnapshot && ctx.trackerSnapshot.ledger
          ? ctx.trackerSnapshot.ledger.myPlayed
          : null,
      entities: ctx.entities || null,
      localPlayerId: ctx.localPlayerId != null ? ctx.localPlayerId : null,
      cardTextIndex: ctx.cardTextIndex || null,
    },
  };
  emitLoading(ctrl, { signature, cfg, silent });
  // D96：每轮重置 Token 计数，避免串到下一轮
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
    return true;
  }
  if (!first || !first.ok || !first.advice) {
    const failReason =
      first && first.status === "offline" && first.error
        ? `offline: ${first.error}`
        : (first && first.status) || "request_failed";
    ctrl._lastFreePlanFailReason = failReason;
    ctrl._lastFreePlanLatencyMs = (first && first.latencyMs) || Date.now() - startedAt;
    emitFreePlanLog(ctrl, {
      turn,
      triggers: reasons,
      firstValid: false,
      firstError: "",
      retried: false,
      retryError: "",
      fallbackToD83: failReason !== "timeout",
      fallbackReason: failReason,
      latencyMs: ctrl._lastFreePlanLatencyMs,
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
      ctrl._lastFreePlanFailReason = "budget_exhausted";
      ctrl._lastFreePlanLatencyMs = Date.now() - startedAt;
      emitFreePlanLog(ctrl, {
        turn,
        triggers: reasons,
        firstValid: false,
        firstError,
        retried: false,
        retryError: "",
        fallbackToD83: true,
        fallbackReason: "budget_exhausted",
        latencyMs: ctrl._lastFreePlanLatencyMs,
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
      return true;
    }
    if (!second || !second.ok || !second.advice) {
      const failReason = (second && second.status) || "retry_failed";
      ctrl._lastFreePlanFailReason = failReason;
      ctrl._lastFreePlanLatencyMs = Date.now() - startedAt;
      emitFreePlanLog(ctrl, {
        turn,
        triggers: reasons,
        firstValid: false,
        firstError,
        retried: true,
        retryError: "",
        fallbackToD83: failReason !== "timeout",
        fallbackReason: failReason,
        latencyMs: ctrl._lastFreePlanLatencyMs,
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
      ctrl._lastFreePlanFailReason = "retry_invalid";
      ctrl._lastFreePlanLatencyMs = latencyMs;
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

  const diff = comparePlans(localSteps, check.steps);
  const hasBaseline = Array.isArray(localSteps) && localSteps.length > 0;
  emitFreePlanLog(ctrl, {
    turn,
    triggers: reasons,
    firstValid: !retried,
    firstError,
    retried,
    retryError: "",
    fallbackToD83: false,
    fallbackReason: "",
    agreed: hasBaseline ? diff.agreed : null,
    localSig: diff.localSig,
    cloudSig: diff.cloudSig,
    latencyMs,
  });

  rememberPlan(ctrl, ctx, check.steps, "free_plan", signature);
  commitState(ctrl, {
    signature,
    state: {
      status: "ready",
      signature,
      pick: "C",
      steps: check.steps,
      reason: advice.reason || "自由规划",
      watchOut: advice.watchOut || "",
      tradeoff: !diff.agreed && lineCompare && lineCompare.fallbackTradeoff ? lineCompare.fallbackTradeoff : "",
      freePlan: true,
      retried,
      criticalReasons: reasons,
      gateBlocked: false,
      refreshing: false,
      source: "cloud",
      agreed: hasBaseline ? diff.agreed : null,
      verdict: hasBaseline ? (diff.agreed ? "confirmed" : "revised") : "",
      engine: "gemini",
      latencyMs,
      model: (first && first.model) || cfg.model || "",
    },
  });
  return true;
}

module.exports = { maybeRunFreePlan };
