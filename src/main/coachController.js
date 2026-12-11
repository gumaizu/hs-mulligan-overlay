"use strict";

const {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  buildBoardSignature,
  shouldSkipAiCoach,
  buildCoachPrompt,
  detectNewHandCards,
} = require("../core/aiCoach");
const {
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
} = require("../core/discoverCoach");
const {
  buildPostgamePrompt,
  buildFallbackReview,
  MAX_REVIEW_TURNS,
} = require("../core/postgameReview");
const { HABIT_LABELS } = require("../core/habitMemory");

/**
 * 习惯码 → 复盘卡上的短标签（D55）。
 * 词表只在 `habitMemory` 一处，渲染层只收成品字符串 —— 免得两处各维护一份中文名。
 */
function toHighlightLabels(kinds) {
  return (Array.isArray(kinds) ? kinds : [])
    .map((kind) => HABIT_LABELS[kind])
    .filter(Boolean)
    .slice(0, 4);
}

class CoachController {
  constructor({
    configStore,
    ollamaClient,
    onStateChange = null,
    autoDelayMs = 600,
    discoverDelayMs = 120,
    handDelayMs = 500,
  } = {}) {
    this.configStore = configStore;
    this.ollamaClient = ollamaClient;
    this.onStateChange = onStateChange;
    this.autoDelayMs = autoDelayMs;
    this.discoverDelayMs = discoverDelayMs;
    this.handDelayMs = handDelayMs;
    this._lastTurnKey = null;
    this._cache = new Map();
    this._debounceTimer = null;
    this._discoverDebounceTimer = null;
    this._handDebounceTimer = null;
    this._handTurnKey = null;
    this._prevHand = null;
    this._latestCtx = null;
    this._activeDiscover = null;
    this._discoverState = null;
    this._lastEmittedJson = "";
    this._state = { status: "idle" };
    // D56：出牌请求的自增令牌。被取消的旧请求只能在自己仍是「当前请求」时才动状态，
    // 否则晚到的 cancelled 会踩掉新请求刚写进去的 loading。
    this._runToken = 0;
    // 局后复盘独立于局中教练状态：它跨对局存在，但下一局 game:create 会清空。
    this._postgameState = null;
    this._postgameToken = 0;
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
      postgame: this._postgameState,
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
      this._clearHandDebounce();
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

  _clearHandDebounce() {
    if (this._handDebounceTimer) {
      clearTimeout(this._handDebounceTimer);
      this._handDebounceTimer = null;
    }
  }

  _resetHandBaseline() {
    this._handTurnKey = null;
    this._prevHand = null;
  }

  /**
   * 回合内手牌增量：换回合的第一帧只建基线（该帧由 600ms 回合初触发负责），
   * 之后只有「新实体」或「未知→已知」才算增量；普通打牌只减不增，不会命中。
   */
  _trackHandDelta(boardSnapshot) {
    const turnKey = String(boardSnapshot.turn || 0);
    const hand = (boardSnapshot.me && boardSnapshot.me.hand) || [];
    if (this._handTurnKey !== turnKey) {
      this._handTurnKey = turnKey;
      this._prevHand = hand.slice();
      return [];
    }
    const fresh = detectNewHandCards(this._prevHand, hand);
    this._prevHand = hand.slice();
    return fresh;
  }

  /**
   * 0 费空过时不浪费推理：只有新进手的已知 0 费牌才值得再算一次。
   */
  _handRecomputeWorthIt(boardSnapshot, freshCards) {
    const avail = Number(boardSnapshot && boardSnapshot.mana && boardSnapshot.mana.avail) || 0;
    if (avail > 0) return true;
    return freshCards.some((c) => c.cardId && Number(c.cost) === 0);
  }

  reset() {
    this._clearDebounce();
    this._clearDiscoverDebounce();
    this._clearHandDebounce();
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();
    this._lastTurnKey = null;
    this._resetHandBaseline();
    this._cache.clear();
    this._latestCtx = null;
    this._activeDiscover = null;
    this._discoverState = null;
    this._postgameState = null;
    this._postgameToken += 1;
    const cfg = this._readConfig();
    this._emitState({ status: cfg.enabled ? "idle" : "disabled" });
  }

  dispose() {
    this._clearDebounce();
    this._clearDiscoverDebounce();
    this._clearHandDebounce();
    this._resetHandBaseline();
    this._activeDiscover = null;
    this._discoverState = null;
    this._postgameState = null;
    this._postgameToken += 1;
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();
  }

  /** 用户点「收起」/ 下一局开局：复盘卡立即消失，晚到的结果按 token 丢弃。 */
  clearPostgame() {
    if (!this._postgameState) return this.getState();
    this._postgameState = null;
    this._postgameToken += 1;
    this._emitCurrent();
    return this.getState();
  }

  /**
   * 局后复盘：最多 3 个关键回合打包成**一次**请求。
   * 失败 / 超时 / 模型返回不合格 → 静默降级成规则版（建议 vs 实际 + 固定建议），
   * 不弹错误、不阻塞下一局；无分歧时调用方根本不会进来。
   */
  async startPostgameReview({ turns = [], result = "", deckName = "", oppClassZh = "", highlights = [] } = {}) {
    const list = (turns || []).slice(0, MAX_REVIEW_TURNS);
    if (!list.length) return this.getState();
    const cfg = this._readConfig();
    const token = ++this._postgameToken;
    this._postgameState = {
      mode: "postgame",
      status: "loading",
      result,
      count: list.length,
      turns: list.map((t) => t.turn),
      // D55：本局命中的正向习惯（空数组 = 不渲染亮点区块）
      highlights: toHighlightLabels(highlights),
      model: cfg.model,
    };
    this._emitCurrent();
    if (!cfg.enabled) {
      this._finishPostgame(token, list, null, "disabled");
      return this.getState();
    }

    const prompt = buildPostgamePrompt({ turns: list, result, deckName, oppClassZh });
    const res = await this.ollamaClient.generatePostgameReview(prompt, { turns: list });
    this._finishPostgame(token, list, res, null);
    return this.getState();
  }

  _finishPostgame(token, turns, res, forceReason) {
    if (token !== this._postgameToken) return;
    if (res && res.ok && res.advice) {
      this._postgameState = {
        mode: "postgame",
        status: "ready",
        source: "ai",
        result: this._postgameState ? this._postgameState.result : "",
        items: res.advice.items,
        latencyMs: res.latencyMs,
        highlights: (this._postgameState && this._postgameState.highlights) || [],
        model: res.model,
      };
    } else {
      // 兜底必须是「我们记录过的事实」，不能因为模型挂了就什么都不给
      this._postgameState = {
        mode: "postgame",
        status: "ready",
        source: "local",
        result: this._postgameState ? this._postgameState.result : "",
        items: buildFallbackReview(turns),
        reason: forceReason || (res && res.status) || "error",
        highlights: (this._postgameState && this._postgameState.highlights) || [],
        model: this._readConfig().model,
      };
    }
    this._emitCurrent();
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
    this._clearHandDebounce();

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
    if (this._state.status === "loading") {
      this._emitState({ status: "idle" });
    } else {
      this._emitCurrent();
    }
  }

  onBoardUpdate(ctx) {
    this._latestCtx = ctx || null;
    const cfg = this._readConfig();
    if (!cfg.enabled) {
      this._clearDebounce();
      this._clearDiscoverDebounce();
      this._clearHandDebounce();
      this._activeDiscover = null;
      this._discoverState = null;
      this._emitState({ status: "disabled" });
      return;
    }

    const { boardSnapshot, tactical } = ctx || {};
    if (this._activeDiscover) {
      if (!boardSnapshot || !boardSnapshot.active || !boardSnapshot.isMyTurn) {
        this.onDiscoverEnd();
      }
      return;
    }
    const guard = shouldSkipAiCoach(boardSnapshot, tactical);
    if (guard.skip) {
      this._clearDebounce();
      this._clearHandDebounce();
      if (this.ollamaClient) this.ollamaClient.cancelInFlight();
      if (!boardSnapshot || !boardSnapshot.active) {
        this._lastTurnKey = null;
        this._resetHandBaseline();
      }
      this._emitState({ status: "skipped", reason: guard.reason, signature: "" });
      return;
    }

    const signature = buildBoardSignature(boardSnapshot, tactical);

    // 回合内新牌入脑（过牌 / 发现选完 / 衍生进手）→ 500ms 合并防抖后静默重算。
    // 回合初 600ms 触发已排队时交给它，避免同一手牌被算两遍。
    const freshCards = this._trackHandDelta(boardSnapshot);
    if (
      freshCards.length > 0 &&
      cfg.autoTrigger &&
      !this._debounceTimer &&
      !this._cache.has(signature) &&
      this._handRecomputeWorthIt(boardSnapshot, freshCards)
    ) {
      this._clearHandDebounce();
      this._handDebounceTimer = setTimeout(() => {
        this._handDebounceTimer = null;
        this._execute({ force: false, silent: true });
      }, this.handDelayMs);
    }

    if (this._cache.has(signature)) {
      this._emitState({ ...this._cache.get(signature) });
      return;
    }

    if (!cfg.autoTrigger) return;
    const turnKey = String(boardSnapshot.turn || 0);
    if (turnKey === this._lastTurnKey) return;
    this._lastTurnKey = turnKey;

    this._clearDebounce();
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      this._execute({ force: false });
    }, this.autoDelayMs);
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
    const prompt = buildCoachPrompt(ctx);
    const parseContext = {
      boardSnapshot: ctx.boardSnapshot,
      alternatives:
        (ctx.tactical &&
          ctx.tactical.playSuggestion &&
          ctx.tactical.playSuggestion.alternatives) ||
        null,
    };
    // 静默重算不推 loading，保留上一条建议直到新结果回来，避免卡片闪烁
    if (!silent) {
      this._emitState({ status: "loading", signature, model: cfg.model });
    }

    const res = await this.ollamaClient.generateCoachAdvice(prompt, parseContext);
    if (res.status === "cancelled") {
      // D56：取消不等于「什么也没发生」。换回合 / 发现 / 手动重算都会取消在飞请求，
      // 原来这里静默 return，loading 就永久留在界面上（底下本地兜底建议照常刷新，所以只看到卡在思考中）。
      // 只有令牌仍是自己时才回落，否则说明新请求已经接管，别去踩它的状态。
      if (runToken === this._runToken && this._state.status === "loading" && this._state.signature === signature) {
        const cached = this._cache.get(signature);
        this._emitState(cached ? { ...cached } : { status: "idle" });
      }
      return this.getState();
    }

    if (res.ok && res.advice) {
      const readyState = {
        status: "ready",
        signature,
        pick: res.advice.pick,
        steps: res.advice.steps,
        reason: res.advice.reason,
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
