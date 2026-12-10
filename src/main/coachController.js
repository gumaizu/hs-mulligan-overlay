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
  } = {}) {
    this._clearDebounce();
    this._clearDiscoverDebounce();
    this._clearHandDebounce();
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();

    const cfg = this._readConfig();
    if (!cfg.enabled || !Array.isArray(cards) || cards.length < 2 || cards.length > 4) {
      return;
    }

    const candidates = enrichDiscoverCandidates(cards, { cardIdIndex, entities, deck });
    this._activeDiscover = {
      choiceId,
      candidates,
      boardSnapshot,
      deckName,
      oppArchetype,
      oppKeyCards,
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
    this._emitCurrent();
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
      return this.getState();
    }

    if (res.ok && res.advice) {
      const readyState = {
        status: "ready",
        signature,
        pick: res.advice.pick,
        order: res.advice.order,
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
