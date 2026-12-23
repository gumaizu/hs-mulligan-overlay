"use strict";

const {
  buildBoardSignature,
  shouldSkipAiCoach,
} = require("../core/aiCoach");
const { startDiscover, runDiscover, endDiscover } = require("./coachDiscover");
const { startMulligan, endMulligan } = require("./mulliganCoach");
const { createGamePlan } = require("../core/gamePlan");
const { createCoachLearning, resetTurnGuards, checkTurnLock } = require("./coachDispatch");
const { executeCoach } = require("./coachExecute");
const { createCoachTelemetry } = require("./coachTelemetry");
const { ENGINE_GEMINI } = require("./coachResult");
const { simulateFromTactical } = require("../core/turnSimulator");
const { buildFallbackSteps } = require("../core/fallbackSteps");
const {
  buildMidturnSignature,
  hasPlayableAction,
} = require("../core/midturnReplan");
const { buildCombatStateDigest } = require("../core/combatThrottle");
const { createPlanReuser, rememberPlan, checkPlanReuse } = require("../core/planStepReuser");
const { findGuaranteedLethal } = require("../core/lethalFinder");
const {
  normalizeCoachConfig,
  resolveActiveEngine,
  buildCoachStateSnapshot,
  buildLocalReadyState,
  buildReusedReadyState,
  buildLethalReadyState,
  buildBaselineReadyState,
  putBoundedCache,
  shouldPreserveCombatReadyState,
  createInitialRuntimeState,
  createResetRuntimePatch,
} = require("./coachControllerHelpers");

class CoachController {
  constructor({
    configStore,
    ollamaClient,
    cloudClient = null,
    backgroundClient = null,
    mulliganClient = null,
    onStateChange = null,
    onMulliganAdvice = null,
    autoDelayMs = 200,
    discoverDelayMs = 120,
    handDelayMs = 500,
    midturnDelayMs = null,
    userDataDir = "",
    telemetry = null,
  } = {}) {
    this.configStore = configStore;
    this.ollamaClient = ollamaClient;
    this.cloudClient = cloudClient;
    // D86：后台前瞻专用客户端。必须与主客户端分开——`GeminiClient` 是单飞的，
    // 共用实例会让前瞻请求把正在飞的出牌请求 cancel 掉。
    this.backgroundClient = backgroundClient;
    // 留牌专用客户端：独立 _seq / _activeController，不受局面守门的 cancel 波及。
    this.mulliganClient = mulliganClient;
    this.onStateChange = onStateChange;
    this.onMulliganAdvice = onMulliganAdvice;
    this.gamePlan = createGamePlan();
    this.autoDelayMs = autoDelayMs;
    this.discoverDelayMs = discoverDelayMs;
    this.handDelayMs = handDelayMs;
    // 未单独指定时沿用 handDelayMs，便于测试注入短延迟。
    this.midturnDelayMs = midturnDelayMs == null ? handDelayMs : midturnDelayMs;
    Object.assign(this, createInitialRuntimeState());
    this._cache = new Map();
    this._planReuser = createPlanReuser();
    this.telemetry = telemetry || createCoachTelemetry({ userDataDir });
    const learning = createCoachLearning(userDataDir); // D80：不传目录则纯内存
    this._weights = learning.weights;
    this._prefs = learning.prefs;
    this.syncConfig();
  }

  _readConfig() {
    return normalizeCoachConfig(this.configStore ? this.configStore.getAll() : {}, process.env);
  }

  _activeEngine() {
    return resolveActiveEngine(this._readConfig().provider, Boolean(this.cloudClient));
  }

  _activeClient() {
    return this._activeEngine() === ENGINE_GEMINI ? this.cloudClient : this.ollamaClient;
  }

  _cancelInFlight() {
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();
    if (this.cloudClient) this.cloudClient.cancelInFlight();
  }

  getState() {
    const cfg = this._readConfig();
    const active = this._discoverState || this._state;
    return buildCoachStateSnapshot(
      active,
      cfg,
      this._activeEngine(),
      this._latestCtx ? this._latestCtx.boardSnapshot : null
    );
  }

  _emitCurrent() {
    const snapshot = this.getState();
    const json = JSON.stringify(snapshot);
    if (json !== this._lastEmittedJson) {
      this._lastEmittedJson = json;
      if (typeof this.onStateChange === "function") {
        this.onStateChange(snapshot);
      }
    }
  }

  _emitState(nextState) {
    this._state = nextState;
    this._emitCurrent();
  }

  syncConfig() {
    const cfg = this._readConfig();
    const prevUrl = this.ollamaClient ? this.ollamaClient.baseUrl : "";
    const prevModel = this.ollamaClient ? this.ollamaClient.model : "";
    if (this.ollamaClient) {
      this.ollamaClient.configure({ baseUrl: cfg.url, model: cfg.model });
    }
    const cloudCfg = {
      apiKey: cfg.provider.apiKey,
      model: cfg.provider.model,
      timeoutMs: cfg.provider.timeoutMs,
      url: cfg.provider.url,
    };
    for (const client of [this.cloudClient, this.backgroundClient, this.mulliganClient]) {
      if (client && typeof client.configure === "function") {
        client.configure(cloudCfg);
      }
    }
    if (prevUrl !== (this.ollamaClient ? this.ollamaClient.baseUrl : cfg.url) || prevModel !== cfg.model) {
      this._cache.clear();
    }
    if (!cfg.enabled) {
      this._clearDebounce();
      this._cancelInFlight();
      this._emitState({ status: "disabled" });
    } else if (this._state.status === "disabled") {
      this._emitState({ status: "idle" });
    }
    return this.getState();
  }

  _clearDebounce() {
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
  }

  _clearDiscoverDebounce() {
    if (this._discoverDebounceTimer) {
      clearTimeout(this._discoverDebounceTimer);
      this._discoverDebounceTimer = null;
    }
  }

  _abortPendingRun() {
    this._clearDebounce();
    this._cancelInFlight();
    this._runToken += 1;
  }

  _resetDiscoverState() {
    this._clearDiscoverDebounce();
    this._activeDiscover = null;
    this._discoverState = null;
  }

  _setCache(signature, state) {
    putBoundedCache(this._cache, signature, state, 16);
  }

  _buildLocalReadyState(signature, cfg, opts) {
    return buildLocalReadyState(signature, cfg, opts);
  }

  reset() {
    this._clearDebounce();
    this._resetDiscoverState();
    this._cancelInFlight();
    Object.assign(this, createResetRuntimePatch());
    this._cache.clear();
    resetTurnGuards(this, true);
    this._planReuser.clear();
    this._mulliganToken += 1;
    this._lookaheadToken += 1;
    this._gameToken += 1;
    this.gamePlan.reset();
    if (this._prefs && this._prefs.clearPending) this._prefs.clearPending();
    const cfg = this._readConfig();
    this._emitState({ status: cfg.enabled ? "idle" : "disabled" });
  }

  dispose() {
    this._clearDebounce();
    this._resetDiscoverState();
    this._pendingReplan = false;
    this._cancelInFlight();
  }

  onDiscoverStart(args = {}) { return startDiscover(this, args); }
  async _executeDiscover() { return runDiscover(this); }
  onDiscoverEnd() { return endDiscover(this); }
  onMulliganStart(args = {}) { return startMulligan(this, args); }
  onMulliganEnd() { return endMulligan(this); }

  recordPlay(turn, play) {
    const t = Number(turn) || 0;
    if (t !== this._turnPlaysTurn) {
      this._turnPlaysTurn = t;
      this._turnPlays = [];
    }
    if (play && play.name) this._turnPlays.push({ name: String(play.name) });
  }

  finishGame(win) { this._prefs.finishGame({ win: Boolean(win) }); }

  onBoardUpdate(ctx) {
    this._latestCtx = ctx || null;
    if (ctx && ctx.boardSnapshot) {
      this.gamePlan.observeTurn(ctx.boardSnapshot.displayTurn || ctx.boardSnapshot.turn || 0);
    }
    if (ctx && this._prefs) {
      if (ctx.boardSnapshot && ctx.boardSnapshot.active === false) {
        if (typeof ctx.gameWin === "boolean") this._prefs.finishGame({ gameId: ctx.gameId, win: ctx.gameWin });
        else if (ctx.gameResult === "tie" && this._prefs.clearPending) this._prefs.clearPending(ctx.gameId);
      } else if (this._turnPlays && this._turnPlays.length) {
        this._prefs.observeTurn({ gameId: ctx.gameId, turn: this._turnPlaysTurn, plays: this._turnPlays });
        this._turnPlays = [];
      }
    }
    const cfg = this._readConfig();
    if (!cfg.enabled) {
      this._clearDebounce();
      this._resetDiscoverState();
      this._emitState({ status: "disabled" });
      return;
    }

    const { boardSnapshot, tactical } = ctx || {};
    // D61 守门二：发现三选一活跃 → 暂缓出牌重算，等发现结束后按最新手牌触发。
    if (this._activeDiscover || this._discoverState) {
      if (!boardSnapshot || !boardSnapshot.active || !boardSnapshot.isMyTurn) {
        this.onDiscoverEnd();
      } else {
        // 记下「发现结束后要按最新局面补一次」，onDiscoverEnd 会消费
        this._pendingReplan = true;
      }
      return;
    }
    const guard = shouldSkipAiCoach(boardSnapshot, tactical);
    if (guard.skip) {
      this._abortPendingRun();
      resetTurnGuards(this);
      if (!boardSnapshot || !boardSnapshot.active) {
        this._lastTurnKey = null;
        this._lastMidturnSig = null;
      }
      this._emitState({ status: "skipped", reason: guard.reason, signature: "" });
      return;
    }

    const signature = buildBoardSignature(boardSnapshot, tactical);

    if (!hasPlayableAction(boardSnapshot)) {
      this._abortPendingRun();
      resetTurnGuards(this);
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._emitState({ status: "skipped", reason: "no_action", signature: "" });
      return;
    }

    if (this._cache.has(signature)) {
      this._abortPendingRun();
      this._lastCombatDigest = buildCombatStateDigest(boardSnapshot, tactical);
      this._emitState({ ...this._cache.get(signature) });
      return;
    }

    if (!cfg.autoTrigger) return;
    const turnKey = String(boardSnapshot.turn || 0);
    const turnChanged = turnKey !== this._lastTurnKey;
    if (turnChanged) {
      this._lastTurnKey = turnKey;
      resetTurnGuards(this, true);
    }

    const reuse = checkPlanReuse(this, ctx);
    if (reuse.hit) {
      this._abortPendingRun();
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._lastCombatDigest = buildCombatStateDigest(boardSnapshot, tactical);
      const reusedState = buildReusedReadyState(signature, cfg, reuse);
      this._setCache(signature, reusedState);
      this._emitState(reusedState);
      return;
    }
    const lethal = findGuaranteedLethal(boardSnapshot);
    if (lethal && lethal.lethal) {
      this._abortPendingRun();
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._lastCombatDigest = buildCombatStateDigest(boardSnapshot, tactical);
      const lethalState = buildLethalReadyState(signature, cfg, lethal);
      this._setCache(signature, lethalState);
      this._emitState(lethalState);
      rememberPlan(this, ctx, lethal.steps, "lethal_precheck", signature);
      return;
    }

    // D61：签名变化即防抖重算，同签名合并。
    const midSig = buildMidturnSignature(boardSnapshot);
    if (!turnChanged && midSig === this._lastMidturnSig) return;
    this._lastMidturnSig = midSig;

    const curDigest = buildCombatStateDigest(boardSnapshot, tactical);
    if (shouldPreserveCombatReadyState(turnChanged, this._lastCombatDigest, curDigest, this._state)) {
      this._lastCombatDigest = curDigest;
      if (!this._state.refreshing) {
        this._emitLocalBaseline(ctx, cfg, signature, { refreshing: false });
      }
      return;
    }
    if (checkTurnLock(this, ctx, turnChanged, curDigest)) return;
    this._lastCombatDigest = curDigest;

    // 变盘立即中止旧请求并推进令牌。
    this._abortPendingRun();
    // 路线B：回合首帧及变盘时立刻用同步本地推演先出完整编号步骤（refreshing: true）。
    this._emitLocalBaseline(ctx, cfg, signature, { refreshing: true });
    const delay = turnChanged ? this.autoDelayMs : this.midturnDelayMs;
    const silent = !turnChanged;
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      // 竞态修复2：无论 loading 还是 ready+refreshing，发起新请求前一律取消在途请求。
      this._cancelInFlight();
      this._execute({ force: false, silent });
    }, delay);
  }

  _emitLocalBaseline(ctx, cfg, signature, { refreshing = true } = {}) {
    if (!ctx || !ctx.boardSnapshot) return null;
    let turnSim = ctx.turnSim || null;
    if (!turnSim) {
      try {
        turnSim = simulateFromTactical(ctx.boardSnapshot, ctx.tactical, {
          deckProfile: ctx.deckProfile || null,
          cardTextIndex: ctx.cardTextIndex || null,
          weights: this._weights
            ? this._weights.getWeights((ctx.deckProfile && ctx.deckProfile.speed) || "")
            : undefined,
        });
      } catch {
        turnSim = null;
      }
    }
    const steps = buildFallbackSteps(turnSim, ctx.tactical);
    if (!steps.length) {
      this._localBaseline = null;
      return null;
    }
    this._localBaseline = { signature, steps };
    rememberPlan(this, ctx, steps, "local_baseline", signature);
    this._emitState(buildBaselineReadyState(signature, cfg, steps, refreshing));
    return { steps, turnSim };
  }

  async requestManual() {
    const cfg = this._readConfig();
    if (!cfg.enabled || !this._latestCtx) return this.getState();
    this._clearDebounce();
    return this._execute({ force: true });
  }

  async _execute(opts = {}) {
    return executeCoach(this, opts);
  }
}

module.exports = {
  CoachController,
};
