"use strict";

const {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  buildBoardSignature,
  shouldSkipAiCoach,
  buildCoachPrompt,
} = require("../core/aiCoach");
const {
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
} = require("../core/discoverCoach");
// D75：攻防定位在 core 里算，controller 只负责把这一行塞进 Prompt。
// D76：对手手牌留存 → 读牌预警，同样在 core 里算，这里只负责接线。
// D77：双路线对比（Line A vs Line B）+ 取舍句兜底，推演只跑一次，两处共用。
const { buildLineComparison } = require("../core/lineComparator");
const { simulateFromTactical } = require("../core/turnSimulator");
// D79：模型超时 / 判废时直接渲染 Line A 的具体牌名序列，不退回空泛提示。
const { buildFallbackSteps } = require("../core/fallbackSteps");
// D80：短路 / 裁判 / 全量三态派发（模型只选 A/B，steps 全由 JS 给）。
const {
  MODE_SHORT,
  planCoachRequest,
  judgeRequestOptions,
  resolveAdvice,
  buildFallbackState,
  createCoachLearning,
  buildCoachSignals,
} = require("./coachDispatch");
// D61：回合内实时重算的签名与守门，纯计算放 core，controller 只留调度。
const {
  buildMidturnSignature,
  hasPlayableAction,
} = require("../core/midturnReplan");

class CoachController {
  constructor({
    configStore,
    ollamaClient,
    onStateChange = null,
    autoDelayMs = 600,
    discoverDelayMs = 120,
    handDelayMs = 500,
    midturnDelayMs = null,
    userDataDir = "",
  } = {}) {
    this.configStore = configStore;
    this.ollamaClient = ollamaClient;
    this.onStateChange = onStateChange;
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
    };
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
    if (prevUrl !== (this.ollamaClient ? this.ollamaClient.baseUrl : cfg.url) || prevModel !== cfg.model) {
      this._cache.clear();
    }
    if (!cfg.enabled) {
      this._clearDebounce();
      if (this.ollamaClient) this.ollamaClient.cancelInFlight();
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
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();
    this._lastTurnKey = null;
    this._lastMidturnSig = null;
    this._pendingReplan = false;
    this._cache.clear();
    this._latestCtx = null;
    this._activeDiscover = null;
    this._discoverState = null;
    const cfg = this._readConfig();
    this._emitState({ status: cfg.enabled ? "idle" : "disabled" });
  }

  dispose() {
    this._clearDebounce();
    this._clearDiscoverDebounce();
    this._pendingReplan = false;
    this._activeDiscover = null;
    this._discoverState = null;
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();
  }

  onDiscoverStart({
    choiceId = null,
    cards = [],
    boardSnapshot = null,
    deckName = "",
    oppArchetype = "",
    oppKeyCards = [],
    cardIdIndex = null,
    entities = null,
    deck = null,
    tactical = null,
    cardTextIndex = null,
    playbookHint = "",
  } = {}) {
    this._clearDebounce();
    this._clearDiscoverDebounce();

    const cfg = this._readConfig();
    // D56：先判合法性再打断在飞的出牌请求 —— 顺序反过来时，一次「1 张牌的选择」
    // 会把出牌请求打掉、自己又直接 return，界面上就永久停在「思考中...」。
    if (!cfg.enabled || !Array.isArray(cards) || cards.length < 2 || cards.length > 4) {
      return;
    }
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();

    // D57：必须把本地文本索引一起传下去 —— 候选的效果文本只有这一个可靠来源
    const candidates = enrichDiscoverCandidates(cards, { cardIdIndex, entities, deck, cardTextIndex });
    this._activeDiscover = {
      choiceId,
      candidates,
      boardSnapshot,
      deckName,
      oppArchetype,
      oppKeyCards,
      tactical,
      cardTextIndex,
      // D59：发现侧只用核心赢法一句，由外层 resolver 以 mode:"discover" 算好
      playbookHint,
    };
    this._discoverState = {
      mode: "discover",
      status: "loading",
      choiceId,
      candidates,
      model: cfg.model,
    };
    this._emitCurrent();

    this._discoverDebounceTimer = setTimeout(() => {
      this._discoverDebounceTimer = null;
      this._executeDiscover();
    }, this.discoverDelayMs);
  }

  async _executeDiscover() {
    const active = this._activeDiscover;
    const cfg = this._readConfig();
    if (!active || !cfg.enabled) return this.getState();

    const prompt = buildDiscoverPrompt(active);
    const res = await this.ollamaClient.generateDiscoverAdvice(prompt, {
      candidateCount: active.candidates.length,
      candidates: active.candidates,
      // 空场反幻觉要用：敌方没有随从时，理由里出现「解场」一律清空
      boardSnapshot: active.boardSnapshot,
    });
    if (res.status === "cancelled" || this._activeDiscover !== active) {
      return this.getState();
    }

    if (res.ok && res.advice) {
      this._discoverState = {
        mode: "discover",
        status: "ready",
        choiceId: active.choiceId,
        pick: res.advice.pick,
        cardName: res.advice.cardName,
        reason: res.advice.reason,
        latencyMs: res.latencyMs,
        model: res.model,
      };
    } else {
      this._discoverState = {
        mode: "discover",
        status: res.status === "offline" || res.status === "timeout" ? "offline" : "error",
        reason: res.status,
        choiceId: active.choiceId,
        latencyMs: res.latencyMs,
        model: cfg.model,
      };
    }
    this._emitCurrent();
    return this.getState();
  }

  onDiscoverEnd() {
    this._clearDiscoverDebounce();
    if (!this._activeDiscover && !this._discoverState) return;
    if (this._activeDiscover && this.ollamaClient) {
      this.ollamaClient.cancelInFlight();
    }
    this._activeDiscover = null;
    this._discoverState = null;
    // D56：发现期间被取消的出牌请求不会再回来，状态若还停在 loading 就地收尾，
    // 否则 getState() 会回落到那条残留的 loading，卡片永久停在「思考中...」。
    const hadPending = this._pendingReplan;
    this._pendingReplan = false;
    if (this._state.status === "loading") {
      this._emitState({ status: "idle" });
    } else {
      this._emitCurrent();
    }
    // D61：发现期间若有新的出牌局面进来，结束后按最新手牌补一次重算（不走整回合锁）。
    if (hadPending && this._latestCtx && this._readConfig().enabled) {
      this._clearDebounce();
      this._debounceTimer = setTimeout(() => {
        this._debounceTimer = null;
        this._execute({ force: false, silent: true });
      }, this.midturnDelayMs);
    }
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
      if (this.ollamaClient) this.ollamaClient.cancelInFlight();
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
      if (this.ollamaClient) this.ollamaClient.cancelInFlight();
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
        this.ollamaClient.cancelInFlight();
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
      if (this.ollamaClient) this.ollamaClient.cancelInFlight();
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
    const plan = planCoachRequest({ ctx, turnSim, lineCompare, beatdownLine, handReadLine, prefs: this._prefs });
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
        latencyMs: 0,
        model: cfg.model,
      };
      if (this._cache.size >= 16) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(signature, shortState);
      this._emitState(shortState);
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
      this._emitState({ status: "loading", signature, model: cfg.model });
    } else if (this._state.status === "ready" && Array.isArray(this._state.steps)) {
      this._emitState({ ...this._state, refreshing: true });
    }

    const res = judge
      ? await this.ollamaClient.generateCoachAdvice(prompt, null, judgeRequestOptions())
      : await this.ollamaClient.generateCoachAdvice(prompt, parseContext);
    if (res.status === "cancelled") {
      // D56：取消不是「什么也没发生」——只有令牌仍是自己时才回落，否则新请求已接管。
      if (runToken === this._runToken && this._state.status === "loading" && this._state.signature === signature) {
        const cached = this._cache.get(signature);
        this._emitState(cached ? { ...cached } : { status: "idle" });
      }
      return this.getState();
    }

    if (res.ok && res.advice) {
      // D80：裁判模式只取 pick/reason/tradeoff，steps 从选定路线（A 或 B）精确复用。
      const resolved = resolveAdvice({
        mode: judge ? "judge" : "full",
        advice: res.advice,
        lineCompare,
        turnSim,
        tactical: ctx.tactical,
        fallbackTradeoff: lineCompare.fallbackTradeoff || "",
      });
      // 裁判路线取不到步骤时 resolved 为 null → 落到下面 D79 的 Line A 兜底。
      const readyState = {
        status: "ready",
        signature,
        pick: resolved ? resolved.pick : "A",
        steps: resolved ? resolved.steps : [],
        reason: resolved ? resolved.reason : "",
        tradeoff: resolved ? resolved.tradeoff : "",
        judge: Boolean(resolved && resolved.judge),
        latencyMs: res.latencyMs,
        model: res.model,
      };
      if (this._cache.size >= 16) {
        const firstKey = this._cache.keys().next().value;
        this._cache.delete(firstKey);
      }
      this._cache.set(signature, readyState);
      this._emitState(readyState);
      return this.getState();
    }

    // D79：只要本地推演有 Line A，超时 / 判废都改用具体牌名兜底（0 扣分空过不许赢正常出牌）。
    const fallbackState = buildFallbackState({ turnSim, tactical: ctx.tactical, lineCompare, res, signature });
    if (fallbackState) {
      if (this._cache.size >= 16) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(signature, fallbackState);
      this._emitState(fallbackState);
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
