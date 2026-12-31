"use strict";

const modes = require("./matchMode");
const { MATCH_MODE_UNKNOWN, parseExplicitMode, normalizeMatchMode, modeFromSceneTransition } = modes;
const { deepIsolateFrozen, buildSettlementSnapshot } = require("./settlementSnapshot");

function sceneMode(entry) {
  return parseExplicitMode(entry.mode) || modeFromSceneTransition(entry.from, entry.to);
}

function createMatchIdentity() {
  let matchId = 0;
  let gameSeq = 0;
  let lifecycleEpoch = 0;
  let lifecycle = "idle";
  let matchMode = MATCH_MODE_UNKNOWN;
  let modeSource = "none";
  let entryConfirmed = false;
  let boundSceneSeq = null;
  let lastConsumedEntrySeq = 0;
  let leavingPendingComplete = false;
  let completeReceived = false;
  let cleanupDone = false;
  let pendingSettlement = null;
  let lastSettledId = null;

  function hasValidMatchIdentity() {
    return (
      lifecycle === "active" ||
      lifecycle === "leaving_pending_complete" ||
      lifecycle === "settled"
    );
  }

  function isInMatch() {
    return lifecycle === "active" || lifecycle === "leaving_pending_complete";
  }

  function isLeavingPendingComplete() {
    return lifecycle === "leaving_pending_complete";
  }

  function getMode() {
    if (lifecycle === "leaving_pending_complete" && pendingSettlement) {
      return normalizeMatchMode(pendingSettlement.matchMode);
    }
    if (hasValidMatchIdentity()) return matchMode;
    return MATCH_MODE_UNKNOWN;
  }

  function getState() {
    return {
      matchId,
      gameSeq,
      lifecycleEpoch,
      lifecycle,
      matchMode: getMode(),
      modeSource,
      entryConfirmed,
      boundSceneSeq,
      leavingPendingComplete,
      completeReceived,
      cleanupDone,
      pendingSettlement,
      lastSettledId,
    };
  }

  function beginGame({ gameSeq: nextSeq, sceneEntry = null, explicitMode = null, isCatchup = false } = {}) {
    const clearedPendingSettlement = pendingSettlement;
    const hadUnclosedMatch = isInMatch() && !completeReceived;
    pendingSettlement = null;
    lastSettledId = null;

    const parsedSeq = Number(nextSeq);
    gameSeq = Number.isFinite(parsedSeq) && parsedSeq > 0 ? Math.floor(parsedSeq) : gameSeq + 1;
    matchId += 1;
    lifecycleEpoch += 1;
    lifecycle = "active";
    entryConfirmed = true;
    leavingPendingComplete = false;
    completeReceived = false;
    cleanupDone = false;
    boundSceneSeq = null;
    matchMode = MATCH_MODE_UNKNOWN;
    modeSource = "none";

    const exp = parseExplicitMode(explicitMode);
    if (exp !== null) {
      matchMode = exp;
      modeSource = "explicit";
    } else if (sceneEntry?.inGameplay) {
      const entrySeq = Number(sceneEntry.entrySeq) || 0;
      // 追赶可绑定当前场景，但不能抢占后续实时对局的入场序号。
      if (isCatchup || entrySeq === 0 || entrySeq >= lastConsumedEntrySeq) {
        if (!isCatchup && entrySeq > lastConsumedEntrySeq) lastConsumedEntrySeq = entrySeq;
        boundSceneSeq = entrySeq > 0 ? entrySeq : null;
        matchMode = sceneMode(sceneEntry);
        modeSource = matchMode === MATCH_MODE_UNKNOWN ? "none" : "scene_entry";
      }
    }

    return {
      matchId,
      gameSeq,
      lifecycleEpoch,
      matchMode,
      modeSource,
      boundSceneSeq,
      hadUnclosedMatch,
      clearedPendingSettlement,
    };
  }

  function onLateSceneEnter(info = {}) {
    if (lifecycle !== "active" || !info || info.isCatchup) {
      return { updated: false, matchMode };
    }
    if (matchMode !== MATCH_MODE_UNKNOWN) {
      return { updated: false, reason: "mode_already_locked", matchMode };
    }
    const entrySeq = Number(info.entrySeq) || 0;
    if (entrySeq > 0 && boundSceneSeq != null && entrySeq < boundSceneSeq) {
      return { updated: false, reason: "stale_scene", matchMode };
    }
    const sm = sceneMode(info);
    if (sm === MATCH_MODE_UNKNOWN) {
      return { updated: false, reason: "scene_mode_unknown", matchMode };
    }
    matchMode = sm;
    modeSource = "late_scene";
    if (entrySeq > 0) {
      boundSceneSeq = entrySeq;
      if (entrySeq > lastConsumedEntrySeq) lastConsumedEntrySeq = entrySeq;
    }
    lifecycleEpoch += 1;
    return { updated: true, matchMode, lifecycleEpoch };
  }

  function shouldHandleSceneLeave(info = {}) {
    if (lifecycle === "settled" || lifecycle === "leaving_pending_complete") return false;
    if (lifecycle !== "active") return true;
    const hasEntrySeq = info != null && info.entrySeq != null;
    if (boundSceneSeq != null && hasEntrySeq && Number(info.entrySeq) !== boundSceneSeq) {
      return false;
    }
    return true;
  }

  function markLeavingPending(preLeaveContext = {}) {
    if (lifecycle === "leaving_pending_complete" && pendingSettlement) {
      return pendingSettlement;
    }
    lifecycle = "leaving_pending_complete";
    leavingPendingComplete = true;
    lifecycleEpoch += 1;
    pendingSettlement = deepIsolateFrozen(
      {
        ...preLeaveContext,
        matchId,
        gameSeq,
        matchMode,
      },
      { strict: true }
    );
    return pendingSettlement;
  }

  function markCompleteReceived() {
    if (completeReceived) return false;
    completeReceived = true;
    return true;
  }

  function markSettled(settlementId) {
    lifecycle = "settled";
    leavingPendingComplete = false;
    pendingSettlement = null;
    lifecycleEpoch += 1;
    if (
      settlementId &&
      typeof settlementId === "object" &&
      typeof settlementId.fingerprint === "string" &&
      settlementId.fingerprint.trim()
    ) {
      lastSettledId = deepIsolateFrozen(
        {
          matchId: Number(settlementId.matchId) || matchId,
          gameSeq: Number(settlementId.gameSeq) || gameSeq,
          fingerprint: settlementId.fingerprint.trim(),
        },
        { strict: true }
      );
    } else {
      lastSettledId = null;
    }
    return lastSettledId;
  }

  function markCleanupDone() {
    cleanupDone = true;
  }

  function isReviewStillValid(settlementId) {
    return Boolean(
      settlementId &&
        lastSettledId &&
        lifecycle === "settled" &&
        matchId === settlementId.matchId &&
        gameSeq === settlementId.gameSeq &&
        typeof settlementId.fingerprint === "string" &&
        settlementId.fingerprint.length > 0 &&
        lastSettledId.fingerprint === settlementId.fingerprint
    );
  }

  function abortToIdle() {
    matchId += 1;
    lifecycleEpoch += 1;
    lifecycle = "idle";
    matchMode = MATCH_MODE_UNKNOWN;
    modeSource = "none";
    entryConfirmed = false;
    boundSceneSeq = null;
    leavingPendingComplete = false;
    completeReceived = false;
    cleanupDone = false;
    pendingSettlement = null;
    lastSettledId = null;
  }

  function resetAll() {
    abortToIdle();
    lastConsumedEntrySeq = 0;
  }

  return {
    hasValidMatchIdentity,
    isInMatch,
    isLeavingPendingComplete,
    getMode,
    getState,
    getPendingSettlement: () => pendingSettlement,
    beginGame,
    onLateSceneEnter,
    shouldHandleSceneLeave,
    markLeavingPending,
    markCompleteReceived,
    markSettled,
    markCleanupDone,
    isReviewStillValid,
    abortToIdle,
    resetAll,
  };
}

module.exports = { ...modes, deepIsolateFrozen, createMatchIdentity, buildSettlementSnapshot };
