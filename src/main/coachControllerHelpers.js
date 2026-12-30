"use strict";

const { DEFAULT_OLLAMA_URL, DEFAULT_OLLAMA_MODEL } = require("../core/aiCoach");
const { resolveProviderConfig } = require("../core/coachProvider");
const { auditCoachPlan } = require("../core/coachPlanGuard");
const { isPureAttackTransition } = require("../core/combatThrottle");
const { ENGINE_LOCAL, ENGINE_OLLAMA, ENGINE_GEMINI, engineLabel } = require("./coachResult");

const SHARED_RUNTIME_FIELDS = {
  _lastTurnKey: null, _lastMidturnSig: null, _lastCombatDigest: null,
  _pendingReplan: false, _latestCtx: null, _lookaheadTurn: null, _lookaheadSkipTurn: null,
  _freePlanTurn: 0, _lastFreePlanThink: "", _lastFreePlanFailReason: "",
  _lastFreePlanLatencyMs: 0, _lastFreePlanFailToken: 0,
};

function normalizeCoachConfig(rawCfg = {}, env = process.env) {
  const cfg = rawCfg || {};
  return {
    enabled: cfg.aiCoachEnabled !== false,
    autoTrigger: cfg.aiCoachAutoTrigger !== false,
    url: String(cfg.aiCoachUrl || "").trim() || DEFAULT_OLLAMA_URL,
    model: String(cfg.aiCoachModel || "").trim() || DEFAULT_OLLAMA_MODEL,
    hotkey: String(cfg.aiCoachHotkey || "").trim() || "Alt+A",
    provider: resolveProviderConfig(env),
  };
}

function resolveActiveEngine(provider, hasCloudClient) {
  return provider && provider.provider === ENGINE_GEMINI && hasCloudClient ? ENGINE_GEMINI : ENGINE_OLLAMA;
}

function buildCoachStateSnapshot(activeState, cfg, activeEngine, boardSnapshot) {
  const s = activeState || {};
  const pm = cfg.provider && cfg.provider.model;
  const cloud = s.engine === ENGINE_GEMINI || (!s.model && activeEngine === ENGINE_GEMINI);
  const model = cloud && pm && (!s.model || s.model === cfg.model) ? pm : s.model || cfg.model;
  return {
    ...activeState,
    enabled: cfg.enabled, autoTrigger: cfg.autoTrigger, url: cfg.url, model, hotkey: cfg.hotkey,
    provider: cfg.provider.provider, cloudReady: Boolean(cfg.provider.configured),
    cloudReason: cfg.provider.reason || "", edition: cfg.provider.edition || "pro",
    engineLabel: engineLabel(activeEngine),
    guardAudit: auditCoachPlan(activeState, boardSnapshot || null),
  };
}

function buildLocalReadyState(signature, cfg, { steps, reason, source, refreshing = false, ...extra }) {
  return {
    status: "ready", signature, pick: "A", steps, reason, tradeoff: "",
    source, engine: ENGINE_LOCAL, refreshing, latencyMs: 0, model: cfg.model, ...extra,
  };
}

function buildReusedReadyState(signature, cfg, reuse) {
  return buildLocalReadyState(signature, cfg, {
    steps: reuse.remainingSteps, reason: "沿用回合计划",
    source: reuse.source || "local_baseline", planReused: true,
  });
}

function buildLethalReadyState(signature, cfg, lethal) {
  return buildLocalReadyState(signature, cfg, {
    steps: lethal.steps, reason: `确定性斩杀·${lethal.totalDamage}伤`, source: "lethal_precheck",
    lethal: true, totalDamage: lethal.totalDamage, remainingMana: lethal.remainingMana,
  });
}

function buildBaselineReadyState(signature, cfg, steps, refreshing) {
  return buildLocalReadyState(signature, cfg, {
    steps, reason: "本地保底", source: "local_baseline", refreshing: Boolean(refreshing),
  });
}

function putBoundedCache(cache, signature, state, maxSize = 16) {
  if (cache.size >= maxSize) cache.delete(cache.keys().next().value);
  cache.set(signature, state);
}

function shouldPreserveCombatReadyState(turnChanged, lastCombatDigest, curDigest, state) {
  return !turnChanged && Boolean(lastCombatDigest) && Boolean(state && state.status === "ready") &&
    isPureAttackTransition(lastCombatDigest, curDigest);
}

function createInitialRuntimeState() {
  return {
    ...SHARED_RUNTIME_FIELDS,
    _debounceTimer: null, _discoverDebounceTimer: null, _activeDiscover: null,
    _discoverState: null, _lastEmittedJson: "", _state: { status: "idle" },
    _runToken: 0, _mulliganToken: 0, _lookaheadToken: 0, _gameToken: 0,
    _turnPlays: [], _turnPlaysTurn: 0,
  };
}

function createResetRuntimePatch() {
  return {
    ...SHARED_RUNTIME_FIELDS,
    _mulliganInFlight: false, _mulliganTask: null, _localBaseline: null,
  };
}

module.exports = {
  normalizeCoachConfig, resolveActiveEngine,
  buildCoachStateSnapshot, buildLocalReadyState, buildReusedReadyState,
  buildLethalReadyState, buildBaselineReadyState, putBoundedCache,
  shouldPreserveCombatReadyState, createInitialRuntimeState, createResetRuntimePatch,
};
