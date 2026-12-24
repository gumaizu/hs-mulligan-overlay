"use strict";

/**
 * D83：云端 / 本地双通道的「配置解析 + 请求拼装」（纯 Node，零 Electron、零外部依赖）。
 *
 * 只做三件事：
 *   ① 从环境变量判定走哪个通道（`COACH_PROVIDER` + `GEMINI_API_KEY` 是否真的可用）；
 *   ② 拼 Gemini 的 OpenAI 兼容请求（URL / Bearer Header / `reasoning_effort: 'low'`）；
 *   ③ 从响应里抠出文本，并把密钥从任何字符串里抹掉（日志 / 报错都不许带 key）。
 *
 * 真正发请求在 `src/main/geminiClient.js`，这里保持可单测的纯函数。
 */

const pkg = require("../../package.json");

const PROVIDER_LOCAL = "ollama";
const PROVIDER_GEMINI = "gemini";
// 发行版本：basic = 基础版（锁死纯本地，永不发云端 LLM 请求）；pro = 进阶版（原行为）。
const EDITION_BASIC = "basic";
const EDITION_PRO = "pro";
const BASIC_EDITION_LABEL = "基础版 · 纯本地免费";
// COACH_PROVIDER 显式写这几个值都按纯本地处理（reason: provider_local）。
const LOCAL_PROVIDERS = new Set(["", "local", "ollama", "off", "none"]);

/** 版本识别：env.HS_EDITION 优先，其次打包注入的 package.hsEdition，默认 pro。 */
function resolveEdition(env = process.env) {
  const raw = String((env && env.HS_EDITION) || pkg.hsEdition || EDITION_PRO).trim().toLowerCase();
  return raw === EDITION_BASIC ? EDITION_BASIC : EDITION_PRO;
}
// Gemini 的 OpenAI 兼容端点（官方文档口径）
const DEFAULT_GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";
/** 云端只做「裁判/微调」，6s 拿不到就退回本地硬算，绝不卡住悬浮窗。 */
const CLOUD_TIMEOUT_MS = 12000;
/** 模板里的中文占位符、明显的示例值都算「没配」。 */
const PLACEHOLDER_RE = /请替换|替换为|你的|填入|密钥|placeholder|your[_-]?key|changeme|xxxx/i;
const CJK_RE = /[\u4e00-\u9fa5]/;

/** 密钥是否可用：非空、无中文、不是占位符、长度够。 */
function isUsableKey(key) {
  const v = String(key == null ? "" : key).trim();
  if (!v) return false;
  if (CJK_RE.test(v)) return false;
  if (PLACEHOLDER_RE.test(v)) return false;
  return v.length >= 16;
}

/**
 * 规范化 OpenAI 兼容的 chat/completions 地址：
 *   - 空值 → 官方 Gemini 端点；
 *   - 去尾部斜杠；非 http(s) 协议 → ""（非法，绝不静默回退，防密钥泄露）；
 *   - 已有 `/chat/completions` 结尾则保留，否则补齐。
 */
function normalizeChatCompletionsUrl(rawUrl) {
  const raw = String(rawUrl == null ? "" : rawUrl).trim();
  if (!raw) return DEFAULT_GEMINI_URL;
  const base = raw.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) return "";
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

const CLOUD_PROVIDERS = new Set([PROVIDER_GEMINI, "openai", "openai-compatible", "custom"]);
const INVALID_URL_REASON = "invalid_url";

/**
 * 解析通道配置。任何异常一律降级成本地，不抛错：
 *   `{ provider, requested, configured, reason, apiKey, model, url, timeoutMs, isCustomUrl }`
 * `apiKey` 只在 `configured === true` 时才有值，避免把无效密钥带进后续链路。
 * 兼容 DeepSeek / Qwen / SiliconFlow / OpenRouter 等 OpenAI 兼容端点（COACH_BASE_URL）。
 */
function resolveProviderConfig(env = process.env) {
  const source = env || {};
  const edition = resolveEdition(source);
  const rawRequested = String(source.COACH_PROVIDER || "").trim().toLowerCase();
  const requested = LOCAL_PROVIDERS.has(rawRequested) ? PROVIDER_LOCAL : rawRequested;
  const rawBaseUrl = String(source.COACH_BASE_URL || "").trim();
  const model = String(source.COACH_MODEL || "").trim() || DEFAULT_GEMINI_MODEL;
  const url = rawBaseUrl ? normalizeChatCompletionsUrl(rawBaseUrl) : DEFAULT_GEMINI_URL;
  const invalidUrl = Boolean(rawBaseUrl) && !url;
  const finalUrl = invalidUrl ? "" : url;
  // 基础版：彻底短路云端通道——即使环境里有有效 Key 或 COACH_PROVIDER=gemini 也不联网。
  if (edition === EDITION_BASIC) {
    return {
      provider: PROVIDER_LOCAL,
      requested,
      configured: false,
      reason: "edition_basic",
      apiKey: "",
      model,
      url: finalUrl,
      timeoutMs: CLOUD_TIMEOUT_MS,
      isCustomUrl: false,
      edition,
    };
  }
  const wantCloud = CLOUD_PROVIDERS.has(requested);
  // 自定义端点优先 COACH_API_KEY，缺省再回退 GEMINI_API_KEY；否则反之。
  const rawKey = rawBaseUrl
    ? String(source.COACH_API_KEY || source.GEMINI_API_KEY || "").trim()
    : String(source.GEMINI_API_KEY || source.COACH_API_KEY || "").trim();
  const configured = wantCloud && !invalidUrl && isUsableKey(rawKey);
  let reason = "provider_local";
  if (wantCloud) {
    if (invalidUrl) reason = INVALID_URL_REASON;
    else if (configured) reason = "";
    else reason = rawKey ? "placeholder_key" : "missing_key";
  }
  return {
    provider: configured ? PROVIDER_GEMINI : PROVIDER_LOCAL,
    requested,
    configured,
    reason,
    apiKey: configured ? rawKey : "",
    model,
    url: finalUrl,
    timeoutMs: CLOUD_TIMEOUT_MS,
    isCustomUrl: Boolean(finalUrl) && finalUrl !== DEFAULT_GEMINI_URL,
    edition,
  };
}

/** 拼 Gemini / OpenAI 兼容请求：低推理档仅发 Gemini，自定义端点省略以防 HTTP 400。 */
function buildGeminiRequest({
  prompt = "",
  model = DEFAULT_GEMINI_MODEL,
  apiKey = "",
  url = DEFAULT_GEMINI_URL,
  reasoningEffort = "low",
  temperature = 0.35,
} = {}) {
  const endpoint = normalizeChatCompletionsUrl(url) || DEFAULT_GEMINI_URL;
  const isGeminiEndpoint =
    endpoint === DEFAULT_GEMINI_URL || endpoint.includes("generativelanguage.googleapis.com");
  const body = {
    model: String(model || "").trim() || DEFAULT_GEMINI_MODEL,
    messages: [{ role: "user", content: String(prompt || "") }],
    temperature,
    response_format: { type: "json_object" },
  };
  // D83：裁判只做 A/B 取舍，不需要长思维链（仅 Gemini 识别该字段）
  if (isGeminiEndpoint) body.reasoning_effort = String(reasoningEffort || "low");
  return {
    url: endpoint,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${String(apiKey || "").trim()}`,
    },
    body,
  };
}

/** 从 chat/completions 响应里抠文本（content 可能是字符串或分段数组）。 */
function extractGeminiContent(data) {
  const choices = Array.isArray(data && data.choices) ? data.choices : [];
  const first = choices[0] || null;
  const message = first && first.message ? first.message : null;
  const content = message ? message.content : null;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

/**
 * D96：从响应里抠 Token 用量，只做被动计量（不参与任何决策）。
 *
 * 官方 OpenAI 兼容层用 `usage.{prompt_tokens, completion_tokens}`，
 * 原生 Gemini 形状用 `usageMetadata.{promptTokenCount, candidatesTokenCount}`——
 * 两种键名都认，都取不到就给 0，绝不让计量拖垮主流程。
 */
function extractUsage(data) {
  const u = (data && data.usage) || null;
  const meta = (data && data.usageMetadata) || null;
  // 注意 `Number(null) === 0`：必须先判空，否则「键不存在」会被误读成真实的 0。
  const pick = (a, b) => {
    for (const v of [a, b]) {
      if (v == null || v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return Math.round(n);
    }
    return 0;
  };
  return {
    inTok: pick(u && u.prompt_tokens, meta && meta.promptTokenCount),
    outTok: pick(u && u.completion_tokens, meta && meta.candidatesTokenCount),
  };
}

/** 把密钥从任意字符串里抹掉（日志 / 错误信息 / 状态对象统一走这里）。 */
function redactSecret(text, secret) {
  const s = String(text == null ? "" : text);
  const key = String(secret || "").trim();
  if (!key || key.length < 8) return s;
  return s.split(key).join("***");
}

module.exports = {
  DEFAULT_GEMINI_URL,
  DEFAULT_GEMINI_MODEL,
  CLOUD_TIMEOUT_MS,
  EDITION_BASIC,
  EDITION_PRO,
  BASIC_EDITION_LABEL,
  resolveEdition,
  isUsableKey,
  normalizeChatCompletionsUrl,
  resolveProviderConfig,
  buildGeminiRequest,
  extractGeminiContent,
  extractUsage,
  redactSecret,
};
