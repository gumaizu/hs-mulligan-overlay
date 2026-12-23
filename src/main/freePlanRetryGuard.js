"use strict";

/**
 * free_plan 重发前止损：局面已推进 / 令牌过期 / 预算见底 / 非法目标时不再二次烧额度。
 */

const { buildBoardSignature } = require("../core/boardSignature");
const { FREE_PLAN_MIN_RETRY_MS } = require("../core/freePlan");

const TARGET_ERROR_RE = /非法目标|找不到目标/;

function boardAdvanced(ctrl, signature) {
  const latest = ctrl && ctrl._latestCtx;
  if (!latest || !latest.boardSnapshot || !signature) return false;
  return buildBoardSignature(latest.boardSnapshot, latest.tactical) !== signature;
}

/**
 * @returns {string} "" = 允许重发；否则为落日志的 fallbackReason（stale / budget_exhausted / invalid_target）
 */
function stopFreePlanRetry({ ctrl, runToken, signature, firstError, remain, startedAt, turn, triggers, emit }) {
  let reason = "";
  if (runToken !== ctrl._runToken || boardAdvanced(ctrl, signature)) reason = "stale";
  else if (remain < FREE_PLAN_MIN_RETRY_MS) reason = "budget_exhausted";
  else if (TARGET_ERROR_RE.test(String(firstError || "")) && remain < FREE_PLAN_MIN_RETRY_MS * 2) {
    reason = "invalid_target";
  }
  if (!reason) return "";
  const latencyMs = Date.now() - startedAt;
  if (reason !== "stale") {
    ctrl._lastFreePlanFailReason = reason;
    ctrl._lastFreePlanLatencyMs = latencyMs;
  }
  if (typeof emit === "function") {
    emit({
      turn,
      triggers,
      firstValid: false,
      firstError,
      retried: false,
      retryError: "",
      fallbackToD83: reason !== "stale",
      fallbackReason: reason,
      latencyMs,
    });
  }
  return reason;
}

module.exports = { stopFreePlanRetry, boardAdvanced, TARGET_ERROR_RE };
