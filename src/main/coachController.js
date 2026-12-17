"use strict";

const {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  buildBoardSignature,
  shouldSkipAiCoach,
} = require("../core/aiCoach");
const { startDiscover, runDiscover, endDiscover } = require("./coachDiscover");
const { startMulligan, endMulligan } = require("./mulliganCoach");
const { createGamePlan } = require("../core/gamePlan");
const { createCoachLearning } = require("./coachDispatch");
const { executeCoach } = require("./coachExecute");
const { createCoachTelemetry } = require("./coachTelemetry");
const {
  ENGINE_LOCAL,
  ENGINE_OLLAMA,
  ENGINE_GEMINI,
  engineLabel,
} = require("./coachResult");
const { resolveProviderConfig } = require("../core/coachProvider");
const { simulateFromTactical } = require("../core/turnSimulator");
const { buildFallbackSteps } = require("../core/fallbackSteps");
const {
  buildMidturnSignature,
  hasPlayableAction,
} = require("../core/midturnReplan");
const {
  buildCombatStateDigest,
  isPureAttackTransition,
} = require("../core/combatThrottle");
const { createPlanReuser, rememberPlan, checkPlanReuse } = require("../core/planStepReuser");
const { findGuaranteedLethal } = require("../core/lethalFinder");
const { auditCoachPlan } = require("../core/coachPlanGuard");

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
    this._lastTurnKey = null;
    this._lastMidturnSig = null;
    this._lastCombatDigest = null;
    this._pendingReplan = false;
    this._cache = new Map();
    this._planReuser = createPlanReuser();
    this._debounceTimer = null;
    this._discoverDebounceTimer = null;
    this._latestCtx = null;
    this._activeDiscover = null;
    this._discoverState = null;
    this._lastEmittedJson = "";
    this._state = { status: "idle" };
    // D56：出牌请求的自增令牌。被取消的旧请求只能在自己仍是「当前请求」时才动状态，
    // 否则晚到的 cancelled 会踩掉新请求刚写进去的 loading。
    this._runToken = 0;
    // D86：三条令牌各自负责一件事——换牌响应、前瞻响应、换局作废。
    this._mulliganToken = 0;
    this._lookaheadToken = 0;
    this._lookaheadTurn = null;
    this._lookaheadSkipTurn = null;
    this._gameToken = 0;
    this._turnPlays = [];
    this._turnPlaysTurn = 0;
    this.telemetry = telemetry || createCoachTelemetry({ userDataDir });
    const learning = createCoachLearning(userDataDir); // D80：不传目录则纯内存
    this._weights = learning.weights;
    this._prefs = learning.prefs;
    this.syncConfig();
  }

  _readConfig() {
    const cfg = this.configStore ? this.configStore.getAll() : {};
    return {
      enabled: cfg.aiCoachEnabled !== false,
      autoTrigger: cfg.aiCoachAutoTrigger !== false,
      url: String(cfg.aiCoachUrl || "").trim() || DEFAULT_OLLAMA_URL,
      model: String(cfg.aiCoachModel || "").trim() || DEFAULT_OLLAMA_MODEL,
      hotkey: String(cfg.aiCoachHotkey || "").trim() || "Alt+A",
      // D83：通道由环境变量决定（`.env.local` 已在校验后写进 process.env）
      provider: resolveProviderConfig(process.env),
    };
  }

  _activeEngine() {
    const provider = this._readConfig().provider;
    return provider.provider === ENGINE_GEMINI && this.cloudClient ? ENGINE_GEMINI : ENGINE_OLLAMA;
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
    return {
      ...active,
      enabled: cfg.enabled,
      autoTrigger: cfg.autoTrigger,
      url: cfg.url,
      model: cfg.model,
      hotkey: cfg.hotkey,
      provider: cfg.provider.provider,
      cloudReady: Boolean(cfg.provider.configured),
      cloudReason: cfg.provider.reason || "",
      engineLabel: engineLabel(this._activeEngine()),
      guardAudit: auditCoachPlan(active, this._latestCtx ? this._latestCtx.boardSnapshot : null),
    };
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
    if (this._cache.size >= 16) this._cache.delete(this._cache.keys().next().value);
    this._cache.set(signature, state);
  }

  _buildLocalReadyState(signature, cfg, { steps, reason, source, refreshing = false, ...extra }) {
    return {
      status: "ready",
      signature,
      pick: "A",
      steps,
      reason,
      tradeoff: "",
      source,
      engine: ENGINE_LOCAL,
      refreshing,
      latencyMs: 0,
      model: cfg.model,
      ...extra,
    };
  }

  reset() {
    this._clearDebounce();
    this._resetDiscoverState();
    this._cancelInFlight();
    this._lastTurnKey = null;
    this._lastMidturnSig = null;
    this._lastCombatDigest = null;
    this._pendingReplan = false;
    this._cache.clear();
    this._planReuser.clear();
    this._latestCtx = null;
    // D86：换局 = 所有在飞请求作废；宏观计划跟着清空（新局新锚点）。
    this._mulliganToken += 1;
    this._mulliganInFlight = false;
    this._mulliganTask = null;
    this._freePlanTurn = 0;
    this._lastFreePlanThink = "";
    this._lastFreePlanFailReason = "";
    this._lastFreePlanLatencyMs = 0;
    this._localBaseline = null;
    this._lookaheadToken += 1;
    this._lookaheadTurn = null;
    this._lookaheadSkipTurn = null;
    this._gameToken += 1;
    this.gamePlan.reset();
    const cfg = this._readConfig();
    this._emitState({ status: cfg.enabled ? "idle" : "disabled" });
  }

  dispose() {
    this._clearDebounce();
    this._resetDiscoverState();
    this._pendingReplan = false;
    this._cancelInFlight();
  }

  onDiscoverStart(args = {}) {
    return startDiscover(this, args);
  }

  async _executeDiscover() {
    return runDiscover(this);
  }

  onDiscoverEnd() {
    return endDiscover(this);
  }

  onMulliganStart(args = {}) {
    return startMulligan(this, args);
  }

  onMulliganEnd() {
    return endMulligan(this);
  }

  recordPlay(turn, play) {
    const t = Number(turn) || 0;
    if (t !== this._turnPlaysTurn) {
      this._turnPlaysTurn = t;
      this._turnPlays = [];
    }
    if (play && play.name) this._turnPlays.push({ name: String(play.name) });
  }

  finishGame(win) {
    this._prefs.finishGame({ win: Boolean(win) });
  }

  onBoardUpdate(ctx) {
    this._latestCtx = ctx || null;
    // D86：回溯（回合数倒退）清空宏观计划——重放的历史不该沿用旧锚点。
    if (ctx && ctx.boardSnapshot) {
      this.gamePlan.observeTurn(ctx.boardSnapshot.displayTurn || ctx.boardSnapshot.turn || 0);
    }
    if (ctx && this._prefs) {
      if (ctx.boardSnapshot && ctx.boardSnapshot.active === false) {
        this._prefs.finishGame({ gameId: ctx.gameId, win: Boolean(ctx.gameWin) });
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
      this._localBaseline = null;
      this._lastCombatDigest = null;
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
      this._localBaseline = null;
      this._lastCombatDigest = null;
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
      this._lastCombatDigest = null;
    }

    const reuse = checkPlanReuse(this, ctx);
    if (reuse.hit) {
      this._abortPendingRun();
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._lastCombatDigest = buildCombatStateDigest(boardSnapshot, tactical);
      const reusedState = this._buildLocalReadyState(signature, cfg, {
        steps: reuse.remainingSteps,
        reason: "沿用回合计划",
        source: reuse.source || "local_baseline",
        planReused: true,
      });
      this._setCache(signature, reusedState);
      this._emitState(reusedState);
      return;
    }
    const lethal = findGuaranteedLethal(boardSnapshot);
    if (lethal && lethal.lethal) {
      this._abortPendingRun();
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._lastCombatDigest = buildCombatStateDigest(boardSnapshot, tactical);
      const lethalState = this._buildLocalReadyState(signature, cfg, {
        steps: lethal.steps,
        reason: `确定性斩杀·${lethal.totalDamage}伤`,
        source: "lethal_precheck",
        lethal: true,
        totalDamage: lethal.totalDamage,
        remainingMana: lethal.remainingMana,
      });
      this._setCache(signature, lethalState);
      this._emitState(lethalState);
      rememberPlan(this, ctx, lethal.steps, "lethal_precheck", signature);
      return;
    }

    // D61：解除整回合锁。局面签名改变（打牌 / 偏离计划 / 随从交换死亡召唤 / 新牌进手）
    // 就排一次防抖；同签名连续事件被合并。
    const midSig = buildMidturnSignature(boardSnapshot);
    if (!turnChanged && midSig === this._lastMidturnSig) return;
    this._lastMidturnSig = midSig;

    const curDigest = buildCombatStateDigest(boardSnapshot, tactical);
    if (
      !turnChanged &&
      this._lastCombatDigest &&
      this._state &&
      this._state.status === "ready" &&
      isPureAttackTransition(this._lastCombatDigest, curDigest)
    ) {
      this._lastCombatDigest = curDigest;
      if (!this._state.refreshing) {
        this._emitLocalBaseline(ctx, cfg, signature, { refreshing: false });
      }
      return;
    }
    this._lastCombatDigest = curDigest;

    // 竞态修复1：有效动作/手牌变化时立即中止旧请求并推进令牌，不等防抖窗口。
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
    this._emitState(
      this._buildLocalReadyState(signature, cfg, {
        steps,
        reason: "本地保底",
        source: "local_baseline",
        refreshing: Boolean(refreshing),
      })
    );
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
