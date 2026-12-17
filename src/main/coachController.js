"use strict";

const {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  buildBoardSignature,
  shouldSkipAiCoach,
} = require("../core/aiCoach");
// D83：发现三选一流程整体搬到 coachDiscover.js。
const { startDiscover, runDiscover, endDiscover } = require("./coachDiscover");
// D86：起手留牌与简单回合后台前瞻（只写状态，绝不覆盖当前建议）。
const { startMulligan, endMulligan } = require("./mulliganCoach");
const { createGamePlan } = require("../core/gamePlan");
// D80：学习采集与状态收口。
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
// D61：回合内实时重算的签名与守门，纯计算放 core，controller 只留调度。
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
    // D83：可选云端通道；为 null 或未配置密钥时全程走本地。
    this.cloudClient = cloudClient;
    // D86：后台前瞻专用客户端。必须与主客户端分开——`GeminiClient` 是单飞的，
    // 共用实例会让前瞻请求把正在飞的出牌请求 cancel 掉。
    this.backgroundClient = backgroundClient;
    // 留牌专用客户端：独立 _seq / _activeController，不受局面守门的 cancel 波及。
    this.mulliganClient = mulliganClient;
    this.onStateChange = onStateChange;
    // D86：留牌结果回调（主进程负责并进 `state.mulliganAi` 并刷新贴牌条）。
    this.onMulliganAdvice = onMulliganAdvice;
    // D86：单局宏观计划（锚点 / 关键回合触发器 / 下回合前瞻）。
    this.gamePlan = createGamePlan();
    this.autoDelayMs = autoDelayMs;
    this.discoverDelayMs = discoverDelayMs;
    this.handDelayMs = handDelayMs;
    // D61：回合内重算防抖（默认 700ms；测试注入 handDelayMs 时用它保持快）。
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

  /** 当前该用哪个模型客户端：云端配好就用云端，否则本地 7B。 */
  _activeClient() {
    const provider = this._readConfig().provider;
    if (provider.provider === ENGINE_GEMINI && this.cloudClient) return this.cloudClient;
    return this.ollamaClient;
  }

  _activeEngine() {
    const provider = this._readConfig().provider;
    return provider.provider === ENGINE_GEMINI && this.cloudClient ? ENGINE_GEMINI : ENGINE_OLLAMA;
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
      // D83：状态栏区分「本地硬算 / 本地 7B / Gemini 云端」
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
    if (this.cloudClient) {
      this.cloudClient.configure({
        apiKey: cfg.provider.apiKey,
        model: cfg.provider.model,
        timeoutMs: cfg.provider.timeoutMs,
      });
    }
    // D86：后台客户端跟主客户端同源配置，但实例独立（互不 cancel）。
    if (this.backgroundClient && typeof this.backgroundClient.configure === "function") {
      this.backgroundClient.configure({
        apiKey: cfg.provider.apiKey,
        model: cfg.provider.model,
        timeoutMs: cfg.provider.timeoutMs,
      });
    }
    if (this.mulliganClient && typeof this.mulliganClient.configure === "function") {
      this.mulliganClient.configure({
        apiKey: cfg.provider.apiKey,
        model: cfg.provider.model,
        timeoutMs: cfg.provider.timeoutMs,
      });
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

  reset() {
    this._clearDebounce();
    this._clearDiscoverDebounce();
    this._cancelInFlight();
    this._lastTurnKey = null;
    this._lastMidturnSig = null;
    this._lastCombatDigest = null;
    this._pendingReplan = false;
    this._cache.clear();
    this._planReuser.clear();
    this._latestCtx = null;
    this._activeDiscover = null;
    this._discoverState = null;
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
    this._clearDiscoverDebounce();
    this._pendingReplan = false;
    this._activeDiscover = null;
    this._discoverState = null;
    this._cancelInFlight();
  }

  // D83：发现三选一整体搬到 coachDiscover.js（`coachController` 逼近 20KB 红线）。
  onDiscoverStart(args = {}) {
    return startDiscover(this, args);
  }

  async _executeDiscover() {
    return runDiscover(this);
  }

  onDiscoverEnd() {
    return endDiscover(this);
  }

  // D86：起手留牌整体搬到 mulliganCoach.js（只写状态，不进 coach:state）。
  onMulliganStart(args = {}) {
    return startMulligan(this, args);
  }

  onMulliganEnd() {
    return endMulligan(this);
  }

  /** D80：记一张本回合实际打出的牌（parser 的 card:played 直接喂进来）。 */
  recordPlay(turn, play) {
    const t = Number(turn) || 0;
    if (t !== this._turnPlaysTurn) {
      this._turnPlaysTurn = t;
      this._turnPlays = [];
    }
    if (play && play.name) this._turnPlays.push({ name: String(play.name) });
  }

  /** D80：对局结束时按胜负给偏好样本加权落盘。 */
  finishGame(win) {
    this._prefs.finishGame({ win: Boolean(win) });
  }

  onBoardUpdate(ctx) {
    this._latestCtx = ctx || null;
    // D86：回溯（回合数倒退）清空宏观计划——重放的历史不该沿用旧锚点。
    if (ctx && ctx.boardSnapshot) {
      this.gamePlan.observeTurn(ctx.boardSnapshot.displayTurn || ctx.boardSnapshot.turn || 0);
    }
    // D80：回合结束比对实际牌序；对局结束按胜负给偏好样本加权落盘（全静默）。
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
      this._clearDiscoverDebounce();
      this._activeDiscover = null;
      this._discoverState = null;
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
      this._clearDebounce();
      this._cancelInFlight();
      this._runToken += 1;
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

    // D61 守门一：剩余法力打不起任何手牌、技能不可用、无可攻击随从 → 直接跳过，不刷模型。
    if (!hasPlayableAction(boardSnapshot)) {
      this._clearDebounce();
      this._cancelInFlight();
      this._runToken += 1;
      this._localBaseline = null;
      this._lastCombatDigest = null;
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._emitState({ status: "skipped", reason: "no_action", signature: "" });
      return;
    }

    if (this._cache.has(signature)) {
      this._clearDebounce();
      this._cancelInFlight();
      this._runToken += 1;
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

    // 回合内动作序列复用：命中则直接推送剩余队列，跳过本地重算与重复云端请求。
    const reuse = checkPlanReuse(this, ctx);
    if (reuse.hit) {
      this._clearDebounce();
      this._cancelInFlight();
      this._runToken += 1;
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._lastCombatDigest = buildCombatStateDigest(boardSnapshot, tactical);
      const reusedState = {
        status: "ready",
        signature,
        pick: "A",
        steps: reuse.remainingSteps,
        reason: "沿用回合计划",
        tradeoff: "",
        source: reuse.source || "local_baseline",
        engine: ENGINE_LOCAL,
        refreshing: false,
        planReused: true,
        latencyMs: 0,
        model: cfg.model,
      };
      if (this._cache.size >= 16) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(signature, reusedState);
      this._emitState(reusedState);
      return;
    }
    // 独立斩杀前置预检：确定性斩杀首帧锁死路线，跳过常规云端重算。
    const lethal = findGuaranteedLethal(boardSnapshot);
    if (lethal && lethal.lethal) {
      this._clearDebounce();
      this._cancelInFlight();
      this._runToken += 1;
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._lastCombatDigest = buildCombatStateDigest(boardSnapshot, tactical);
      const lethalState = {
        status: "ready",
        signature,
        pick: "A",
        steps: lethal.steps,
        reason: `确定性斩杀·${lethal.totalDamage}伤`,
        tradeoff: "",
        source: "lethal_precheck",
        engine: ENGINE_LOCAL,
        refreshing: false,
        lethal: true,
        totalDamage: lethal.totalDamage,
        remainingMana: lethal.remainingMana,
        latencyMs: 0,
        model: cfg.model,
      };
      if (this._cache.size >= 16) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(signature, lethalState);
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

    this._clearDebounce();
    // 竞态修复1：有效动作/手牌变化时立即中止旧请求并推进令牌，不等防抖窗口。
    this._cancelInFlight();
    this._runToken += 1;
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
    this._emitState({
      status: "ready",
      signature,
      pick: "A",
      steps,
      reason: "本地保底",
      tradeoff: "",
      source: "local_baseline",
      engine: ENGINE_LOCAL,
      refreshing: Boolean(refreshing),
      latencyMs: 0,
      model: cfg.model,
    });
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
