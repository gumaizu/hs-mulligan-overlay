"use strict";

const {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS,
  COLD_TIMEOUT_MS,
  COACH_JSON_SCHEMA,
  parseCoachResponse,
} = require("../core/aiCoach");
const {
  buildDiscoverSchema,
  parseDiscoverResponse,
} = require("../core/discoverCoach");
const {
  POSTGAME_JSON_SCHEMA,
  POSTGAME_TIMEOUT_MS,
  parsePostgameResponse,
} = require("../core/postgameReview");

function normalizeBaseUrl(url) {
  const raw = String(url || "").trim() || DEFAULT_OLLAMA_URL;
  return raw.replace(/\/+$/, "");
}

// D56：一局可能打超过 10 分钟，10m 保活会在局中掉回冷启动（实测冷启动 72s）
const KEEP_ALIVE = "30m";
// 预热请求的上下文必须与常规请求一致，否则 Ollama 会按不同 num_ctx 重新加载一遍
const NUM_CTX = 2048;
const WARMUP_TIMEOUT_MS = 90000;

class OllamaClient {
  constructor({
    baseUrl = DEFAULT_OLLAMA_URL,
    model = DEFAULT_OLLAMA_MODEL,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = null,
  } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.model = String(model || "").trim() || DEFAULT_OLLAMA_MODEL;
    this.timeoutMs =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
        ? Number(timeoutMs)
        : DEFAULT_TIMEOUT_MS;
    this._fetch = fetchImpl || globalThis.fetch;
    this._activeController = null;
    this._seq = 0;
    // D56：模型是否已在显存里。false 时首个请求走 COLD_TIMEOUT_MS（25s）
    this._warmed = false;
    this._warmupPromise = null;
  }

  configure({ baseUrl, model, timeoutMs } = {}) {
    if (baseUrl !== undefined) this.baseUrl = normalizeBaseUrl(baseUrl);
    if (model !== undefined) {
      const next = String(model || "").trim() || DEFAULT_OLLAMA_MODEL;
      // 换模型等于换权重，之前的预热作废
      if (next !== this.model) this._warmed = false;
      this.model = next;
    }
    if (timeoutMs !== undefined) {
      const n = Number(timeoutMs);
      if (Number.isFinite(n) && n > 0) this.timeoutMs = n;
    }
  }

  /**
   * D56：把「模型加载」从出牌请求里挪出去。
   * 冷启动实测 72s（load 36.7s），塞进对局第一个请求里必定撞超时；改成开局与启动各预热一次，
   * 加载时间藏进起手换牌那 30~60 秒空窗。预热只是优化，失败一律静默，不能变成新的错误源。
   */
  warmup() {
    if (this._warmed) return Promise.resolve({ ok: true, status: "warm", latencyMs: 0, model: this.model });
    if (this._warmupPromise) return this._warmupPromise;
    const fetchFn = this._fetch;
    if (typeof fetchFn !== "function") {
      return Promise.resolve({ ok: false, status: "offline", error: "fetch unavailable", latencyMs: 0, model: this.model });
    }
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // Ignore
      }
    }, WARMUP_TIMEOUT_MS);
    this._warmupPromise = (async () => {
      try {
        const res = await fetchFn(`${this.baseUrl}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.model,
            prompt: "ok",
            stream: false,
            keep_alive: KEEP_ALIVE,
            options: { num_predict: 1, num_ctx: NUM_CTX },
          }),
        });
        const ok = Boolean(res && res.ok);
        if (ok) this._warmed = true;
        return {
          ok,
          status: ok ? "warm" : "error",
          error: ok ? undefined : `HTTP ${res ? res.status : "error"}`,
          latencyMs: Date.now() - startedAt,
          model: this.model,
        };
      } catch (err) {
        return {
          ok: false,
          status: "offline",
          error: err && err.message ? err.message : "warmup failed",
          latencyMs: Date.now() - startedAt,
          model: this.model,
        };
      } finally {
        clearTimeout(timer);
        this._warmupPromise = null;
      }
    })();
    return this._warmupPromise;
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

  async generateCoachAdvice(prompt, parseContext = null) {
    return this._requestJson({
      prompt,
      format: COACH_JSON_SCHEMA,
      // D41：steps 数组比单条 order 长（3 条命令 + JSON 结构），96 容易截断成半个数组
      numPredict: 150,
      parseFn: (raw) => parseCoachResponse(raw, parseContext || {}),
    });
  }

  async generateDiscoverAdvice(prompt, { candidateCount = 3, candidates = [], boardSnapshot = null } = {}) {
    return this._requestJson({
      prompt,
      format: buildDiscoverSchema(candidateCount),
      numPredict: 64,
      parseFn: (raw) => parseDiscoverResponse(raw, { candidateCount, candidates, boardSnapshot }),
    });
  }

  // 局后复盘：不占出牌时间，超时放宽到 18s（3 条要点比单条建议长得多）
  async generatePostgameReview(prompt, { turns = [] } = {}) {
    return this._requestJson({
      prompt,
      format: POSTGAME_JSON_SCHEMA,
      numPredict: 320,
      timeoutMs: POSTGAME_TIMEOUT_MS,
      parseFn: (raw) => parsePostgameResponse(raw, { turns }),
    });
  }

  async _requestJson({ prompt, format, numPredict, parseFn, timeoutMs = null }) {
    this.cancelInFlight();
    const seq = ++this._seq;
    const startedAt = Date.now();
    // D56：没预热过（例如中途才开应用）说明模型可能还在从磁盘加载，给 25s；预热命中后按 15s
    const limitMs =
      Number(timeoutMs) > 0
        ? Number(timeoutMs)
        : this._warmed
          ? this.timeoutMs
          : Math.max(this.timeoutMs, COLD_TIMEOUT_MS);
    const fetchFn = this._fetch;
    if (typeof fetchFn !== "function") {
      return {
        ok: false,
        status: "offline",
        error: "fetch unavailable",
        latencyMs: 0,
        model: this.model,
      };
    }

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
      const res = await fetchFn(`${this.baseUrl}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.model,
          prompt,
          stream: false,
          format,
          keep_alive: KEEP_ALIVE,
          options: {
            temperature: 0.35,
            top_p: 0.85,
            num_predict: numPredict,
            // 手牌带效果文本后 Prompt 常规已过 1000 字，1024 上下文会把【备选】截掉
            num_ctx: NUM_CTX,
          },
        }),
      });
      const latencyMs = Date.now() - startedAt;
      if (seq !== this._seq) {
        return { ok: false, status: "cancelled", latencyMs, model: this.model };
      }
      if (!res || !res.ok) {
        return {
          ok: false,
          status: "error",
          error: `HTTP ${res ? res.status : "error"}`,
          latencyMs,
          model: this.model,
        };
      }
      const data = await res.json();
      const advice = parseFn(data && data.response);
      // 能跑完一次真实请求，说明权重已经在显存里，后续按短超时走
      this._warmed = true;
      if (!advice) {
        return {
          ok: false,
          status: "invalid_format",
          error: "invalid coach JSON",
          latencyMs,
          model: this.model,
        };
      }
      return {
        ok: true,
        status: "ready",
        advice,
        latencyMs,
        model: this.model,
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      if (timedOut) {
        return {
          ok: false,
          status: "timeout",
          error: `timeout after ${limitMs}ms`,
          latencyMs,
          model: this.model,
        };
      }
      if ((err && err.name === "AbortError") || seq !== this._seq) {
        return { ok: false, status: "cancelled", latencyMs, model: this.model };
      }
      return {
        ok: false,
        status: "offline",
        error: err && err.message ? err.message : "connection failed",
        latencyMs,
        model: this.model,
      };
    } finally {
      clearTimeout(timer);
      if (this._activeController === controller) {
        this._activeController = null;
      }
    }
  }

  async checkHealth({ timeoutMs = 1500 } = {}) {
    const startedAt = Date.now();
    const fetchFn = this._fetch;
    if (typeof fetchFn !== "function") {
      return { ok: false, status: "offline", error: "fetch unavailable", latencyMs: 0 };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // Ignore
      }
    }, timeoutMs);
    try {
      const res = await fetchFn(`${this.baseUrl}/api/tags`, {
        method: "GET",
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedAt;
      if (!res || !res.ok) {
        return {
          ok: false,
          status: "error",
          error: `HTTP ${res ? res.status : "error"}`,
          latencyMs,
        };
      }
      const data = await res.json();
      const models = Array.isArray(data && data.models)
        ? data.models.map((m) => String((m && (m.name || m.model)) || "")).filter(Boolean)
        : [];
      const hasModel = models.some(
        (m) => m === this.model || m.startsWith(`${this.model}:`)
      );
      return { ok: true, status: "online", hasModel, models, latencyMs };
    } catch (err) {
      return {
        ok: false,
        status: "offline",
        error: err && err.message ? err.message : "offline",
        latencyMs: Date.now() - startedAt,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = {
  OllamaClient,
  normalizeBaseUrl,
};
