"use strict";

const MATCH_MODE_ARENA = "arena";
const MATCH_MODE_STANDARD = "standard";
const MATCH_MODE_UNKNOWN = "unknown";

function parseExplicitMode(raw) {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === MATCH_MODE_ARENA) return MATCH_MODE_ARENA;
  if (v === MATCH_MODE_STANDARD) return MATCH_MODE_STANDARD;
  if (v === MATCH_MODE_UNKNOWN) return MATCH_MODE_UNKNOWN;
  return null;
}

function normalizeMatchMode(raw) {
  return parseExplicitMode(raw) || MATCH_MODE_UNKNOWN;
}

function modeFromSceneTransition(from, to) {
  const src = String(from || "").trim().toUpperCase();
  const dst = String(to || "").trim().toUpperCase();
  if (dst !== "GAMEPLAY") return MATCH_MODE_UNKNOWN;
  if (src === "DRAFT") return MATCH_MODE_ARENA;
  if (src === "TOURNAMENT") return MATCH_MODE_STANDARD;
  return MATCH_MODE_UNKNOWN;
}

function modeToNullableArena(mode) {
  const m = normalizeMatchMode(mode);
  if (m === MATCH_MODE_ARENA) return true;
  if (m === MATCH_MODE_STANDARD) return false;
  return null;
}

// 已知模式以对局身份为准。仅活动中的未知对局可用竞技场信号补判，
// 离场和结算后不再读取实时场景。局外才允许使用 fallbackHint。
function resolveEffectiveMatchMode(state, fallbackHint) {
  const id = state && state.matchIdentity;
  if (id && typeof id.hasValidMatchIdentity === "function" && id.hasValidMatchIdentity()) {
    const mode = normalizeMatchMode(id.getMode());
    if (mode === MATCH_MODE_ARENA || mode === MATCH_MODE_STANDARD) return mode;
    if (
      typeof id.getState === "function" &&
      id.getState().lifecycle === "active" &&
      (state.isArenaMatch === true ||
        (state.sceneSync && typeof state.sceneSync.isArenaMatch === "function" && state.sceneSync.isArenaMatch()))
    ) {
      return MATCH_MODE_ARENA;
    }
    return MATCH_MODE_UNKNOWN;
  }

  if (typeof fallbackHint === "string") {
    const exp = parseExplicitMode(fallbackHint);
    if (exp) return exp;
  }
  if (typeof fallbackHint === "boolean") {
    return fallbackHint ? MATCH_MODE_ARENA : MATCH_MODE_STANDARD;
  }

  if (state && state.isArenaMatch === true) return MATCH_MODE_ARENA;

  const ss = state && state.sceneSync;
  if (ss) {
    if (typeof ss.getMatchMode === "function") {
      return normalizeMatchMode(ss.getMatchMode());
    }
    if (typeof ss.isArenaMatch === "function") {
      return ss.isArenaMatch() ? MATCH_MODE_ARENA : MATCH_MODE_STANDARD;
    }
    return MATCH_MODE_UNKNOWN;
  }

  if (state && state.isArenaMatch === false) return MATCH_MODE_STANDARD;
  return MATCH_MODE_UNKNOWN;
}

function isEffectiveArenaMatch(state, fallbackHint) {
  return modeToNullableArena(resolveEffectiveMatchMode(state, fallbackHint));
}

// 选组和面板只在活动局继承身份。离场后的身份仍归结算，不能代替当前场景。
function resolveCurrentContext(state, fallbackHint) {
  const ss = state?.sceneSync;
  const scene = ss?.getScene?.();
  const draft = scene === "DRAFT";
  let isArena;
  if (state?.matchIdentity?.getState?.().lifecycle === "active") {
    isArena = isEffectiveArenaMatch(state);
  } else if (draft || scene === "TOURNAMENT") {
    isArena = draft;
  } else {
    // 兼容只有布尔信号的旧调用方及显式面板投影，不向历史查询传入上一局身份。
    isArena = modeToNullableArena(ss?.getMatchMode?.()) ??
      isEffectiveArenaMatch({ sceneSync: ss, isArenaMatch: state?.isArenaMatch }, fallbackHint);
  }
  // 保留 active + unknown 的三态口径和原选组入口对 DRAFT 的额外保护。
  return { isArena, blockDeckSelection: isArena ?? draft };
}

module.exports = {
  MATCH_MODE_ARENA, MATCH_MODE_STANDARD, MATCH_MODE_UNKNOWN,
  parseExplicitMode, normalizeMatchMode, modeFromSceneTransition, modeToNullableArena,
  resolveEffectiveMatchMode, isEffectiveArenaMatch, resolveCurrentContext,
};
