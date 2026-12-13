"use strict";

/**
 * D83：Gemini 云端客户端（OpenAI 兼容接口）。
 *
 * 与 `OllamaClient` 保持同一套返回契约（`{ok, status, advice, latencyMs, model}`），
 * 控制器因此可以无差别切换通道：云端超时 / 报错 / 返回非法 JSON 时，调用方按既有
 * `buildFallbackState` 落到本地硬算，悬浮窗不会卡在「思考中」。
 *
 * 红线：密钥只用于 `Authorization` 头，任何日志与错误信息都过 `redactSecret`。
 */

const {
  CLOUD_TIMEOUT_MS,
  DEFAULT_GEMINI_MODEL,
  buildGeminiRequest,
  extractGeminiContent,
  redactSecret,
} = require("../core/coachProvider");
const { COACH_JSON_SCHEMA, parseCoachResponse } = require("../core/aiCoach");

class GeminiClient {
  constructor({ apiKey = "", model = DEFAULT_GEMINI_MODEL, timeoutMs = CLOUD_TIMEOUT_MS, fetchImpl = null } = {}) {
    this.apiKey = String(apiKey || "").trim();
    this.model = String(model || "").trim() || DEFAULT_GEMINI_MODEL;
    this.timeoutMs =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : CLOUD_TIMEOUT_MS;
    this._fetch = fetchImpl || globalThis.fetch;
    this._activeController = null;
    this._seq = 0;
  }

  configure({ apiKey, model, timeoutMs } = {}) {
    if (apiKey !== undefined) this.apiKey = String(apiKey || "").trim();
    if (model !== undefined) this.model = String(model || "").trim() || DEFAULT_GEMINI_MODEL;
    if (timeoutMs !== undefined) {
      const n = Number(timeoutMs);
      if (Number.isFinite(n) && n > 0) this.timeoutMs = n;
    }
  }

  get configured() {
    return Boolean(this.apiKey);
  }

  /** 云端没有「加载权重」这一步，预热恒为瞬时成功，保持接口一致。 */
  warmup() {
    return Promise.resolve({
      ok: this.configured,
      status: this.configured ? "warm" : "offline",
      latencyMs: 0,
      model: this.model,
    });
  }

  cancelInFlight() {
    if (this._activeController) {
      try {
        this._activeController.abort();
      } catch {
        // Ignore abort errors
      }
      this._activeController = null;
    }
  }

  async generateCoachAdvice(prompt, parseContext = null, { parseFn = null, format = null } = {}) {
    if (!this.configured) {
      return { ok: false, status: "not_configured", latencyMs: 0, model: this.model, engine: "gemini" };
    }
    return this._requestJson({
      prompt,
      format: format || COACH_JSON_SCHEMA,
      parseFn: parseFn || ((raw) => parseCoachResponse(raw, parseContext || {})),
    });
  }

  /** 发现三选一仍走本地 7B（云端只做裁判），保留空实现避免调用方误用。 */
  async generateDiscoverAdvice() {
    return { ok: false, status: "not_configured", latencyMs: 0, model: this.model, engine: "gemini" };
  }

  async checkHealth({ timeoutMs = 1500 } = {}) {
    return this.configured
      ? { ok: true, status: "online", latencyMs: 0, model: this.model }
      : { ok: false, status: "offline", error: "missing_key", latencyMs: 0 };
  }

  async _requestJson({ prompt, format, parseFn }) {
    this.cancelInFlight();
    const seq = ++this._seq;
    const startedAt = Date.now();
    const limitMs = this.timeoutMs;
    const fetchFn = this._fetch;
    if (typeof fetchFn !== "function") {
      return { ok: false, status: "offline", error: "fetch unavailable", latencyMs: 0, model: this.model, engine: "gemini" };
    }

    const req = buildGeminiRequest({ prompt, model: this.model, apiKey: this.apiKey });
    // 裁判用的精简 schema 云端不吃 JSON schema，只要求「纯 JSON」——已在 Prompt 里写死。
    void format;

    const controller = new AbortController();
    this._activeController = controller;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        // Ignore
      }
    }, limitMs);

    try {
      const res = await fetchFn(req.url, {
        method: "POST",
        headers: req.headers,
        signal: controller.signal,
        body: JSON.stringify(req.body),
      });
      const latencyMs = Date.now() - startedAt;
      if (seq !== this._seq) {
        return { ok: false, status: "cancelled", latencyMs, model: this.model, engine: "gemini" };
      }
      if (!res || !res.ok) {
        return {
          ok: false,
          status: "error",
          error: `HTTP ${res ? res.status : "error"}`,
          latencyMs,
          model: this.model,
          engine: "gemini",
        };
      }
      const data = await res.json();
      const advice = parseFn(extractGeminiContent(data));
      if (!advice) {
        return {
          ok: false,
          status: "invalid_format",
          error: "invalid coach JSON",
          latencyMs,
          model: this.model,
          engine: "gemini",
        };
      }
      return { ok: true, status: "ready", advice, latencyMs, model: this.model, engine: "gemini" };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      if (timedOut) {
        return {
          ok: false,
          status: "timeout",
          error: `timeout after ${limitMs}ms`,
          latencyMs,
          model: this.model,
          engine: "gemini",
        };
      }
      if ((err && err.name === "AbortError") || seq !== this._seq) {
        return { ok: false, status: "cancelled", latencyMs, model: this.model, engine: "gemini" };
      }
      return {
        ok: false,
        status: "offline",
        error: redactSecret((err && err.message) || "connection failed", this.apiKey),
        latencyMs,
        model: this.model,
        engine: "gemini",
      };
    } finally {
      clearTimeout(timer);
      if (this._activeController === controller) {
        this._activeController = null;
      }
    }
  }
}

module.exports = { GeminiClient };
