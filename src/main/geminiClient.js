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
  DEFAULT_GEMINI_URL,
  normalizeChatCompletionsUrl,
  buildGeminiRequest,
  extractGeminiContent,
  extractUsage,
  redactSecret,
} = require("../core/coachProvider");
const { COACH_JSON_SCHEMA, parseCoachResponse } = require("../core/aiCoach");
// D84：发现三选一也走云端，复用同一套 OpenAI 兼容请求 + 现有发现解析器。
const { buildDiscoverSchema, parseDiscoverResponse } = require("../core/discoverCoach");
// D86：起手留牌与后台前瞻——两条都是「结构化 JSON」，解析器在 core 里。
const {
  MULLIGAN_JSON_SCHEMA,
  LOOKAHEAD_JSON_SCHEMA,
  parseMulliganResponse,
  parseLookaheadResponse,
} = require("../core/planCoach");
// D87：决胜档自由规划——独立 high-effort 请求，失败由调用方降级，不重试网络。
const {
  FREE_PLAN_JSON_SCHEMA,
  FREE_PLAN_TIMEOUT_MS,
  FREE_PLAN_REASONING_EFFORT,
  parseFreePlanResponse,
} = require("../core/freePlan");
// 赛后上帝视角复盘：单次请求，失败静默由调用方降级本地硬失误清单。
const { HINDSIGHT_TIMEOUT_MS, parseHindsightResponse } = require("../core/postGameHindsightReview");

/** 换牌阶段独立超时：比出牌宽（要多想），但绝不能拖过换牌倒计时。 */
// D93：8000→10000。实测留牌成功耗时就落在 6.2~7.6s，8s 只剩 0.4~1.8s 余量，
// 网络稍抖就打满；换牌倒计时 30~60s，10s 仍安全（晚到结果由 endMulligan 令牌作废）。
const MULLIGAN_TIMEOUT_MS = 10000;
/** 后台前瞻只写锚点、不阻塞当前出牌，放宽到 12s 让提前思考算得完。 */
const LOOKAHEAD_TIMEOUT_MS = 12000;

function formatFetchError(err, apiKey) {
  const msg = String((err && err.message) || "connection failed").trim() || "connection failed";
  const cause = err && err.cause && typeof err.cause === "object" ? err.cause : null;
  const code = (err && err.code) || (cause && cause.code) || "";
  const causeMsg = cause && cause.message && cause.message !== msg ? cause.message : "";
  const detail = [code, causeMsg].filter(Boolean).join(": ");
  const full = detail && !msg.includes(detail) ? `${msg} (${detail})` : msg;
  return redactSecret(full, apiKey);
}

class GeminiClient {
  constructor({ apiKey = "", model = DEFAULT_GEMINI_MODEL, timeoutMs = CLOUD_TIMEOUT_MS, fetchImpl = null, url = DEFAULT_GEMINI_URL } = {}) {
    this.apiKey = String(apiKey || "").trim();
    this.model = String(model || "").trim() || DEFAULT_GEMINI_MODEL;
    // 自定义 OpenAI 兼容端点；非法/空地址回退官方 Gemini，绝不把密钥发往错误主机。
    this.url = normalizeChatCompletionsUrl(url) || DEFAULT_GEMINI_URL;
    this.timeoutMs =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : CLOUD_TIMEOUT_MS;
    this._fetch = fetchImpl || globalThis.fetch;
    this._activeController = null;
    this._seq = 0;
    this.lastStatus = null;
  }

  _recordStatus(res) {
    if (!res || res.status === "cancelled") return res;
    this.lastStatus = {
      ok: Boolean(res.ok),
      status: String(res.status || "error"),
      error: res.error ? redactSecret(String(res.error), this.apiKey) : null,
      latencyMs: Number.isFinite(Number(res.latencyMs)) ? Number(res.latencyMs) : 0,
      model: String(res.model || this.model || ""),
      at: new Date().toISOString(),
    };
    return res;
  }

  getStatus() {
    return {
      configured: this.configured,
      model: this.model,
      lastStatus: this.lastStatus,
    };
  }

  configure({ apiKey, model, timeoutMs, url } = {}) {
    if (apiKey !== undefined) this.apiKey = String(apiKey || "").trim();
    if (model !== undefined) this.model = String(model || "").trim() || DEFAULT_GEMINI_MODEL;
    if (url !== undefined) this.url = normalizeChatCompletionsUrl(url) || DEFAULT_GEMINI_URL;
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

  /**
   * D84：发现三选一走云端。复用 `_requestJson`（Bearer / reasoning_effort:low / 6s 超时），
   * 解析仍用 core 的 `parseDiscoverResponse`，保证云端与本地 7B 的候选校验口径一致。
   */
  async generateDiscoverAdvice(prompt, { candidateCount = 3, candidates = [], boardSnapshot = null } = {}) {
    if (!this.configured) {
      return { ok: false, status: "not_configured", latencyMs: 0, model: this.model, engine: "gemini" };
    }
    return this._requestJson({
      prompt,
      format: buildDiscoverSchema(candidateCount),
      parseFn: (raw) => parseDiscoverResponse(raw, { candidateCount, candidates, boardSnapshot }),
    });
  }

  /**
   * D86：起手留牌 + 本局锚点 + 关键回合触发器。
   *
   * 独立 10s 超时；D93 起 reasoning_effort 从 medium 降到 low——
   * 留牌是启发式判断，不需要长思维链，medium 的典型耗时反而贴着超时线。
   * 整条请求仍是「失败就静默」——换牌阶段宁可不给锚点，也不能卡住倒计时。
   */
  async generateMulliganAdvice(prompt, { cardCount = 0 } = {}) {
    if (!this.configured) {
      return { ok: false, status: "not_configured", latencyMs: 0, model: this.model, engine: "gemini" };
    }
    return this._requestJson({
      prompt,
      format: MULLIGAN_JSON_SCHEMA,
      reasoningEffort: "low",
      timeoutMs: MULLIGAN_TIMEOUT_MS,
      parseFn: (raw) => parseMulliganResponse(raw, { cardCount }),
    });
  }

  /** D86：简单回合的后台前瞻。结果只写状态，调用方不许拿它覆盖当前建议。 */
  async generateLookahead(prompt) {
    if (!this.configured) {
      return { ok: false, status: "not_configured", latencyMs: 0, model: this.model, engine: "gemini" };
    }
    return this._requestJson({
      prompt,
      format: LOOKAHEAD_JSON_SCHEMA,
      timeoutMs: LOOKAHEAD_TIMEOUT_MS,
      parseFn: (raw) => parseLookaheadResponse(raw),
    });
  }

  /**
   * D87：关键回合自由规划。单次 10s / low 推理；纠错重试由上层按总预算控制，
   * 这里不自动重发，免得两次请求叠起来烧过 12s 总闸。
   */
  async generateFreePlan(prompt, { timeoutMs = FREE_PLAN_TIMEOUT_MS, reasoningEffort = FREE_PLAN_REASONING_EFFORT } = {}) {
    if (!this.configured) {
      return { ok: false, status: "not_configured", latencyMs: 0, model: this.model, engine: "gemini" };
    }
    return this._requestJson({
      prompt,
      format: FREE_PLAN_JSON_SCHEMA,
      reasoningEffort,
      timeoutMs,
      parseFn: (raw) => parseFreePlanResponse(raw),
    });
  }

  /** 赛后上帝视角复盘：每局只发 1 次，超时/报错由上层静默降级本地。 */
  async generatePostGameReview(prompt, { timeoutMs = HINDSIGHT_TIMEOUT_MS } = {}) {
    if (!this.configured) {
      return { ok: false, status: "not_configured", latencyMs: 0, model: this.model, engine: "gemini" };
    }
    return this._requestJson({
      prompt,
      format: null,
      reasoningEffort: "low",
      timeoutMs,
      // 独立请求：不占用 _activeController / _seq，换局 reset() 的 cancelInFlight() 不会掐断复盘。
      detached: true,
      parseFn: (raw) => parseHindsightResponse(raw),
    });
  }

  async probe({ timeoutMs = 5000 } = {}) {
    if (!this.configured) {
      return { ok: false, status: "not_configured", error: "missing_key", latencyMs: 0, model: this.model, engine: "gemini" };
    }
    return this._requestJson({
      prompt: '仅输出JSON：{"ok":true}',
      format: null,
      reasoningEffort: "low",
      timeoutMs,
      detached: true,
      parseFn: (raw) => (String(raw || "").trim() ? { ok: true } : null),
    });
  }

  async checkHealth({ timeoutMs = 1500 } = {}) {
    return this.configured
      ? { ok: true, status: "online", latencyMs: 0, model: this.model }
      : { ok: false, status: "offline", error: "missing_key", latencyMs: 0 };
  }

  async _requestJson({ prompt, format, parseFn, timeoutMs = null, reasoningEffort = "low", detached = false }) {
    // 赛后复盘走 detached：不取消别的请求、也不被 cancelInFlight() 取消，避免换局 reset 把它掐成 cancelled。
    if (!detached) this.cancelInFlight();
    const seq = detached ? this._seq : ++this._seq;
    const startedAt = Date.now();
    // D86：留牌 / 前瞻各自带独立超时，没传就沿用客户端默认（6s）。
    const limitMs =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : this.timeoutMs;
    const fetchFn = this._fetch;
    if (typeof fetchFn !== "function") {
      return this._recordStatus({ ok: false, status: "offline", error: "fetch unavailable", latencyMs: 0, model: this.model, engine: "gemini" });
    }

    const req = buildGeminiRequest({
      prompt,
      model: this.model,
      apiKey: this.apiKey,
      url: this.url,
      reasoningEffort,
    });
    // 裁判用的精简 schema 云端不吃 JSON schema，只要求「纯 JSON」——已在 Prompt 里写死。
    void format;

    const controller = new AbortController();
    if (!detached) this._activeController = controller;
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
      if (!detached && seq !== this._seq) {
        return { ok: false, status: "cancelled", latencyMs, model: this.model, engine: "gemini" };
      }
      if (!res || !res.ok) {
        const httpStatus = res ? Number(res.status) || 0 : 0;
        const mappedStatus =
          httpStatus === 401 || httpStatus === 403
            ? "auth_error"
            : httpStatus === 429
              ? "rate_limited"
              : httpStatus >= 500
                ? "server_error"
                : "error";
        return this._recordStatus({
          ok: false,
          status: mappedStatus,
          error: `HTTP ${httpStatus || "error"}`,
          latencyMs,
          model: this.model,
          engine: "gemini",
        });
      }
      const data = await res.json();
      const advice = parseFn(extractGeminiContent(data));
      if (!advice) {
        return this._recordStatus({
          ok: false,
          status: "invalid_format",
          error: "invalid coach JSON",
          latencyMs,
          model: this.model,
          engine: "gemini",
        });
      }
      // D96：只被动记录 Token 用量，不参与任何分支判断。
      return this._recordStatus({
        ok: true,
        status: "ready",
        advice,
        latencyMs,
        model: this.model,
        engine: "gemini",
        usage: extractUsage(data),
      });
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      if (timedOut) {
        return this._recordStatus({
          ok: false,
          status: "timeout",
          error: `timeout after ${limitMs}ms`,
          latencyMs,
          model: this.model,
          engine: "gemini",
        });
      }
      if ((err && err.name === "AbortError") || (!detached && seq !== this._seq)) {
        return { ok: false, status: "cancelled", latencyMs, model: this.model, engine: "gemini" };
      }
      return this._recordStatus({
        ok: false,
        status: "offline",
        error: formatFetchError(err, this.apiKey),
        latencyMs,
        model: this.model,
        engine: "gemini",
      });
    } finally {
      clearTimeout(timer);
      if (this._activeController === controller) {
        this._activeController = null;
      }
    }
  }
}

module.exports = { GeminiClient,MULLIGAN_TIMEOUT_MS };
