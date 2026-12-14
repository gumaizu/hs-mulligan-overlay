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

const PROVIDER_LOCAL = "ollama";
const PROVIDER_GEMINI = "gemini";
// Gemini 的 OpenAI 兼容端点（官方文档口径）
const DEFAULT_GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";
/** 云端只做「裁判/微调」，6s 拿不到就退回本地硬算，绝不卡住悬浮窗。 */
const CLOUD_TIMEOUT_MS = 6000;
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
 * 解析通道配置。任何异常一律降级成本地，不抛错：
 *   `{ provider, requested, configured, reason, apiKey, model, url, timeoutMs }`
 * `apiKey` 只在 `configured === true` 时才有值，避免把无效密钥带进后续链路。
 */
function resolveProviderConfig(env = process.env) {
  const source = env || {};
  const requested = String(source.COACH_PROVIDER || "").trim().toLowerCase() || PROVIDER_LOCAL;
  const rawKey = String(source.GEMINI_API_KEY || "").trim();
  const model = String(source.COACH_MODEL || "").trim() || DEFAULT_GEMINI_MODEL;
  const wantGemini = requested === PROVIDER_GEMINI;
  const configured = wantGemini && isUsableKey(rawKey);
  let reason = "provider_local";
  if (wantGemini) {
    if (configured) reason = "";
    else reason = rawKey ? "placeholder_key" : "missing_key";
  }
  return {
    provider: configured ? PROVIDER_GEMINI : PROVIDER_LOCAL,
    requested,
    configured,
    reason,
    apiKey: configured ? rawKey : "",
    model,
    url: DEFAULT_GEMINI_URL,
    timeoutMs: CLOUD_TIMEOUT_MS,
  };
}

/** 拼 Gemini 请求：OpenAI 兼容体 + 低推理档（省 token、压延迟）。 */
function buildGeminiRequest({
  prompt = "",
  model = DEFAULT_GEMINI_MODEL,
  apiKey = "",
  reasoningEffort = "low",
  temperature = 0.35,
} = {}) {
  return {
    url: DEFAULT_GEMINI_URL,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${String(apiKey || "").trim()}`,
    },
    body: {
      model: String(model || "").trim() || DEFAULT_GEMINI_MODEL,
      messages: [{ role: "user", content: String(prompt || "") }],
      temperature,
      // D83：裁判只做 A/B 取舍，不需要长思维链
      reasoning_effort: String(reasoningEffort || "low"),
      response_format: { type: "json_object" },
    },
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
  PROVIDER_LOCAL,
  PROVIDER_GEMINI,
  DEFAULT_GEMINI_URL,
  DEFAULT_GEMINI_MODEL,
  CLOUD_TIMEOUT_MS,
  isUsableKey,
  resolveProviderConfig,
  buildGeminiRequest,
  extractGeminiContent,
  extractUsage,
  redactSecret,
};
