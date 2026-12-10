"use strict";

const {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  buildBoardSignature,
  shouldSkipAiCoach,
  buildCoachPrompt,
} = require("../core/aiCoach");

class CoachController {
  constructor({ configStore, ollamaClient, onStateChange = null, autoDelayMs = 600 } = {}) {
    this.configStore = configStore;
    this.ollamaClient = ollamaClient;
    this.onStateChange = onStateChange;
    this.autoDelayMs = autoDelayMs;
    this._lastTurnKey = null;
    this._cache = new Map();
    this._debounceTimer = null;
    this._latestCtx = null;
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
    return {
      ...this._state,
      enabled: cfg.enabled,
      autoTrigger: cfg.autoTrigger,
      url: cfg.url,
      model: cfg.model,
      hotkey: cfg.hotkey,
    };
  }

  _emitState(nextState) {
    const prevJson = JSON.stringify(this._state);
    this._state = nextState;
    const nextJson = JSON.stringify(this._state);
    if (prevJson !== nextJson && typeof this.onStateChange === "function") {
      this.onStateChange(this.getState());
    }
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

  reset() {
    this._clearDebounce();
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();
    this._lastTurnKey = null;
    this._cache.clear();
    this._latestCtx = null;
    const cfg = this._readConfig();
    this._emitState({ status: cfg.enabled ? "idle" : "disabled" });
  }

  dispose() {
    this._clearDebounce();
    if (this.ollamaClient) this.ollamaClient.cancelInFlight();
  }

  onBoardUpdate(ctx) {
    this._latestCtx = ctx || null;
    const cfg = this._readConfig();
    if (!cfg.enabled) {
      this._clearDebounce();
      this._emitState({ status: "disabled" });
      return;
    }

    const { boardSnapshot, tactical } = ctx || {};
    const guard = shouldSkipAiCoach(boardSnapshot, tactical);
    if (guard.skip) {
      this._clearDebounce();
      if (this.ollamaClient) this.ollamaClient.cancelInFlight();
      if (!boardSnapshot || !boardSnapshot.active) {
        this._lastTurnKey = null;
      }
      this._emitState({ status: "skipped", reason: guard.reason, signature: "" });
      return;
    }

    const signature = buildBoardSignature(boardSnapshot, tactical);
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

  async _execute({ force = false } = {}) {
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
    this._emitState({ status: "loading", signature, model: cfg.model });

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
