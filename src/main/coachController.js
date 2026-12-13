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
const { startMulligan, endMulligan, maybeLookahead } = require("./mulliganCoach");
// D87：决胜档全权交给 freePlanCoach；非关键回合它直接返回 false，路由不变。
const { maybeRunFreePlan } = require("./freePlanCoach");
const { createGamePlan } = require("../core/gamePlan");
// D75：攻防定位在 core 里算，controller 只负责把这一行塞进 Prompt。
// D76：对手手牌留存 → 读牌预警，同样在 core 里算，这里只负责接线。
// D77：双路线对比（Line A vs Line B）+ 取舍句兜底，推演只跑一次，两处共用。
const { buildLineComparison } = require("../core/lineComparator");
const { simulateFromTactical } = require("../core/turnSimulator");
// D80：短路 / 裁判 / 全量三态派发（模型只选 A/B，steps 全由 JS 给）。
const {
  MODE_SHORT,
  planCoachRequest,
  judgeRequestOptions,
  createCoachLearning,
  buildCoachSignals,
} = require("./coachDispatch");
// D83：云端 / 本地双通道——结果收口、行费硬闸门与引擎标签都在这里，控制器只留调度。
const {
  ENGINE_LOCAL,
  ENGINE_OLLAMA,
  ENGINE_GEMINI,
  engineLabel,
  applyCoachResult,
} = require("./coachResult");
const { resolveProviderConfig } = require("../core/coachProvider");
// D61：回合内实时重算的签名与守门，纯计算放 core，controller 只留调度。
const {
  buildMidturnSignature,
  hasPlayableAction,
} = require("../core/midturnReplan");

class CoachController {
  constructor({
    configStore,
    ollamaClient,
    cloudClient = null,
    backgroundClient = null,
    onStateChange = null,
    onMulliganAdvice = null,
    autoDelayMs = 600,
    discoverDelayMs = 120,
    handDelayMs = 500,
    midturnDelayMs = null,
    userDataDir = "",
  } = {}) {
    this.configStore = configStore;
    this.ollamaClient = ollamaClient;
    // D83：可选云端通道；为 null 或未配置密钥时全程走本地。
    this.cloudClient = cloudClient;
    // D86：后台前瞻专用客户端。必须与主客户端分开——`GeminiClient` 是单飞的，
    // 共用实例会让前瞻请求把正在飞的出牌请求 cancel 掉。
    this.backgroundClient = backgroundClient;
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
    this._pendingReplan = false;
    this._cache = new Map();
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
    this._gameToken = 0;
    this._turnPlays = [];
    this._turnPlaysTurn = 0;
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
    this._pendingReplan = false;
    this._cache.clear();
    this._latestCtx = null;
    this._activeDiscover = null;
    this._discoverState = null;
    // D86：换局 = 所有在飞请求作废；宏观计划跟着清空（新局新锚点）。
    this._mulliganToken += 1;
    this._lookaheadToken += 1;
    this._lookaheadTurn = null;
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
      this._lastMidturnSig = buildMidturnSignature(boardSnapshot);
      this._emitState({ status: "skipped", reason: "no_action", signature: "" });
      return;
    }


    if (this._cache.has(signature)) {
      this._emitState({ ...this._cache.get(signature) });
      return;
    }

    if (!cfg.autoTrigger) return;
    const turnKey = String(boardSnapshot.turn || 0);
    const turnChanged = turnKey !== this._lastTurnKey;
    if (turnChanged) this._lastTurnKey = turnKey;

    // D61：解除整回合锁。局面签名改变（打牌 / 偏离计划 / 随从交换死亡召唤 / 新牌进手）
    // 就排一次 700ms 防抖；同签名连续事件被合并。换回合首帧仍走回合初节奏。
    const midSig = buildMidturnSignature(boardSnapshot);
    if (!turnChanged && midSig === this._lastMidturnSig) return;
    this._lastMidturnSig = midSig;

    this._clearDebounce();
    const delay = turnChanged ? this.autoDelayMs : this.midturnDelayMs;
    // 换回合首帧推 loading（显示「思考中」）；回合内重算静默（保留旧建议，只标更新中）。
    const silent = !turnChanged;
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      // D61：防抖到期时若上一条请求仍在飞，先取消；_execute 会推进 _runToken，
      // D56 的令牌检查保证这条被取消的旧请求不会踩掉新请求的状态。
      if (this._state.status === "loading" && this.ollamaClient) {
        this._cancelInFlight();
      }
      this._execute({ force: false, silent });
    }, delay);
  }

  async requestManual() {
    const cfg = this._readConfig();
    if (!cfg.enabled || !this._latestCtx) return this.getState();
    this._clearDebounce();
    return this._execute({ force: true });
  }

  async _execute({ force = false, silent = false } = {}) {
    const ctx = this._latestCtx;
    const cfg = this._readConfig();
    if (!cfg.enabled || !ctx) return this.getState();

    const guard = shouldSkipAiCoach(ctx.boardSnapshot, ctx.tactical);
    if (guard.skip) {
      this._cancelInFlight();
      this._emitState({ status: "skipped", reason: guard.reason, signature: "" });
      return this.getState();
    }

    const signature = buildBoardSignature(ctx.boardSnapshot, ctx.tactical);
    if (!force && this._cache.has(signature)) {
      this._emitState({ ...this._cache.get(signature) });
      return this.getState();
    }

    // 每次真正发请求才推进令牌：缓存命中 / 跳过都不算，免得把在飞的请求误判成「已被接管」
    const runToken = ++this._runToken;
    const { beatdown, handRead, beatdownLine, handReadLine, oppContext } = buildCoachSignals(ctx);
    // D77：推演只跑一次——【最优推演】与【备选对比】读同一份结果，绝不各算一遍。
    // D78：顺带把卡组画像（核心牌 / 配合锁）与卡表文本传下去，出牌顺序与保留扣重要用。
    let turnSim = ctx.turnSim || null;
    if (!turnSim) {
      try {
        turnSim = simulateFromTactical(ctx.boardSnapshot, ctx.tactical, {
          deckProfile: ctx.deckProfile || null,
          cardTextIndex: ctx.cardTextIndex || null,
          weights: this._weights.getWeights((ctx.deckProfile && ctx.deckProfile.speed) || ""),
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
    const anchorLines = this.gamePlan.promptText();
    const plan = planCoachRequest({
      ctx,
      turnSim,
      lineCompare,
      beatdownLine,
      handReadLine,
      anchorLines,
      prefs: this._prefs,
    });
    // D87：只有「非本地短路 + 命中关键条件」才升级决胜档；失败原路交回 D83。
    if (plan.mode !== MODE_SHORT) {
      const handled = await maybeRunFreePlan({
        ctrl: this, ctx, cfg, signature, runToken, plan, handRead, lineCompare, anchorLines, silent,
      });
      if (handled) return this.getState();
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
      if (this._cache.size >= 16) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(signature, shortState);
      this._emitState(shortState);
      // D86：简单回合是本局唯一的空闲窗口——后台想下一步，结果只进 gamePlan。
      // 不 await、不改状态、失败静默：当前建议已经发出去了，谁也不能动它。
      maybeLookahead(this, ctx);
      return this.getState();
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
      this._emitState({ status: "loading", signature, model: cfg.model, engine: this._activeEngine() });
    } else if (this._state.status === "ready" && Array.isArray(this._state.steps)) {
      this._emitState({ ...this._state, refreshing: true });
    }

    // D83：云端优先（已配密钥时），超时 / 报错一律走下面的本地兜底，绝不卡住悬浮窗。
    const client = this._activeClient();
    const engine = this._activeEngine();
    const res = judge
      ? await client.generateCoachAdvice(prompt, null, judgeRequestOptions())
      : await client.generateCoachAdvice(prompt, parseContext);
    if (res.status === "cancelled") {
      // D56：取消不是「什么也没发生」——只有令牌仍是自己时才回落，否则新请求已接管。
      if (runToken === this._runToken && this._state.status === "loading" && this._state.signature === signature) {
        const cached = this._cache.get(signature);
        this._emitState(cached ? { ...cached } : { status: "idle" });
      }
      return this.getState();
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
      if (this._cache.size >= 16) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(signature, resultState);
      this._emitState(resultState);
      return this.getState();
    }

    const mappedStatus =
      res.status === "offline" || res.status === "timeout" ? "offline" : "error";
    this._emitState({
      status: mappedStatus,
      reason: res.status,
      signature,
      latencyMs: res.latencyMs,
      model: cfg.model,
    });
    return this.getState();
  }
}

module.exports = {
  CoachController,
};
