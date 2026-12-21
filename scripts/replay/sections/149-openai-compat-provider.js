"use strict";

const { assert } = require("../helpers");
const {
  DEFAULT_GEMINI_URL,
  DEFAULT_GEMINI_MODEL,
  normalizeChatCompletionsUrl,
  resolveProviderConfig,
  buildGeminiRequest,
} = require("../../../src/core/coachProvider");
const { GeminiClient } = require("../../../src/main/geminiClient");

/** 149. 通用 OpenAI 兼容通道（DeepSeek / Qwen / SiliconFlow / OpenRouter 等免 VPN 直连）。 */

const KEY = "sk-TESTKEY0123456789abcdef";
const CUSTOM_BASE = "https://api.deepseek.com/v1";
const CUSTOM_URL = "https://api.deepseek.com/v1/chat/completions";

function testNormalizeUrl() {
  assert(normalizeChatCompletionsUrl("") === DEFAULT_GEMINI_URL, "URL: 空值返回默认 Gemini");
  assert(normalizeChatCompletionsUrl(null) === DEFAULT_GEMINI_URL, "URL: null 返回默认 Gemini");
  assert(normalizeChatCompletionsUrl("   ") === DEFAULT_GEMINI_URL, "URL: 空白返回默认 Gemini");
  assert(normalizeChatCompletionsUrl(CUSTOM_BASE) === CUSTOM_URL, "URL: /v1 自动补齐 /chat/completions");
  assert(normalizeChatCompletionsUrl(`${CUSTOM_BASE}/`) === CUSTOM_URL, "URL: 去掉末尾斜杠后补齐");
  assert(normalizeChatCompletionsUrl(`${CUSTOM_URL}///`) === CUSTOM_URL, "URL: 多个尾斜杠一并去掉");
  assert(normalizeChatCompletionsUrl(CUSTOM_URL) === CUSTOM_URL, "URL: 已有 /chat/completions 不重复补");
  assert(
    normalizeChatCompletionsUrl("http://127.0.0.1:11434/v1") === "http://127.0.0.1:11434/v1/chat/completions",
    "URL: http 协议允许"
  );
  assert(normalizeChatCompletionsUrl("ftp://evil.example/v1") === "", "URL: 非法协议返回空串");
  assert(normalizeChatCompletionsUrl("javascript:alert(1)") === "", "URL: 非 http(s) 一律非法");
  assert(normalizeChatCompletionsUrl("api.deepseek.com/v1") === "", "URL: 缺少协议返回空串");
}

function testResolveConfig() {
  const ok = resolveProviderConfig({
    COACH_PROVIDER: "openai",
    COACH_BASE_URL: `${CUSTOM_BASE}/`,
    COACH_API_KEY: KEY,
    COACH_MODEL: "deepseek-chat",
  });
  assert(ok.provider === "gemini", "通道: 云端引擎标识保持 gemini");
  assert(ok.requested === "openai", "通道: requested 保留原始通道名");
  assert(ok.configured === true && ok.reason === "", "通道: 有效自定义配置可用");
  assert(ok.apiKey === KEY, "通道: 取 COACH_API_KEY");
  assert(ok.url === CUSTOM_URL, "通道: url 为规范化端点");
  assert(ok.isCustomUrl === true, "通道: 标记为自定义端点");
  assert(ok.model === "deepseek-chat", "通道: COACH_MODEL 生效");

  // openai-compatible / custom 忽略大小写
  const compat = resolveProviderConfig({
    COACH_PROVIDER: "OpenAI-Compatible",
    COACH_BASE_URL: "https://api.siliconflow.cn/v1",
    COACH_API_KEY: KEY,
  });
  assert(compat.configured === true && compat.provider === "gemini", "通道: openai-compatible 忽略大小写");
  assert(compat.url === "https://api.siliconflow.cn/v1/chat/completions", "通道: 自定义端点补齐");
  assert(compat.model === DEFAULT_GEMINI_MODEL, "通道: 默认模型保留");

  const custom = resolveProviderConfig({
    COACH_PROVIDER: "CUSTOM",
    COACH_BASE_URL: "https://openrouter.ai/api/v1",
    COACH_API_KEY: KEY,
  });
  assert(custom.configured === true && custom.requested === "custom", "通道: custom 可用");

  // 自定义端点缺 COACH_API_KEY 时回退 GEMINI_API_KEY
  const fallbackKey = resolveProviderConfig({
    COACH_PROVIDER: "openai",
    COACH_BASE_URL: CUSTOM_BASE,
    GEMINI_API_KEY: KEY,
  });
  assert(fallbackKey.configured === true && fallbackKey.apiKey === KEY, "通道: 自定义端点缺 key 回退 GEMINI_API_KEY");

  // 非法 URL：绝不静默回退默认端点（防密钥泄露）
  const bad = resolveProviderConfig({
    COACH_PROVIDER: "openai",
    COACH_BASE_URL: "ftp://evil.example/v1",
    COACH_API_KEY: KEY,
  });
  assert(bad.configured === false, "通道: 非法 URL 不可用");
  assert(bad.reason === "invalid_url", "通道: 非法 URL 原因为 invalid_url");
  assert(bad.apiKey === "", "通道: 非法 URL 不携带密钥");
  assert(bad.url === "", "通道: 非法 URL 不回退默认端点");
  assert(bad.provider === "ollama", "通道: 非法 URL 回退本地");

  // 原有 gemini 行为不变
  const gem = resolveProviderConfig({ COACH_PROVIDER: "gemini", GEMINI_API_KEY: KEY });
  assert(gem.provider === "gemini" && gem.configured === true && gem.reason === "", "通道: gemini 行为不变");
  assert(gem.url === DEFAULT_GEMINI_URL && gem.isCustomUrl === false, "通道: gemini 默认端点");
  const gemPlaceholder = resolveProviderConfig({ COACH_PROVIDER: "gemini", GEMINI_API_KEY: "请替换你的密钥" });
  assert(gemPlaceholder.provider === "ollama" && gemPlaceholder.reason === "placeholder_key", "通道: gemini 占位符不变");
  const gemMissing = resolveProviderConfig({ COACH_PROVIDER: "gemini" });
  assert(gemMissing.provider === "ollama" && gemMissing.reason === "missing_key", "通道: gemini 缺 key 不变");

  // 空配置 / ollama 仍默认本地
  const local = resolveProviderConfig({});
  assert(local.provider === "ollama" && local.reason === "provider_local", "通道: 空配置默认本地");
  const ollama = resolveProviderConfig({ COACH_PROVIDER: "ollama", GEMINI_API_KEY: KEY });
  assert(ollama.provider === "ollama" && ollama.configured === false, "通道: ollama 强制本地");
  assert(ollama.apiKey === "" && ollama.url === DEFAULT_GEMINI_URL, "通道: 本地不携带密钥");
}

function testBuildRequest() {
  const gem = buildGeminiRequest({ prompt: "选 A", model: "gemini-4-hydrogen", apiKey: KEY });
  assert(gem.url === DEFAULT_GEMINI_URL, "请求: 默认 Gemini 端点");
  assert(gem.body.reasoning_effort === "low", "请求: Gemini 端点保留 reasoning_effort=low");
  assert(gem.headers.Authorization === `Bearer ${KEY}`, "请求: Gemini Bearer");

  const custom = buildGeminiRequest({
    prompt: "选 A",
    model: "deepseek-chat",
    apiKey: KEY,
    url: CUSTOM_URL,
    reasoningEffort: "low",
  });
  assert(custom.url === CUSTOM_URL, "请求: 使用自定义端点");
  assert(!Object.prototype.hasOwnProperty.call(custom.body, "reasoning_effort"), "请求: 自定义端点省略 reasoning_effort");
  assert(custom.headers.Authorization === `Bearer ${KEY}`, "请求: 自定义端点带 Bearer");
  assert(custom.body.model === "deepseek-chat", "请求: 自定义模型进 body");
  assert(custom.body.messages[0].content === "选 A", "请求: prompt 进 messages");

  // 未规范化传入也自动补齐
  const raw = buildGeminiRequest({ prompt: "x", apiKey: KEY, url: `${CUSTOM_BASE}/` });
  assert(raw.url === CUSTOM_URL && !("reasoning_effort" in raw.body), "请求: 传入原始地址也会规范化");
}

async function testClientCustomUrl() {
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ pick: "A", steps: ["寒冰箭"], reason: "解场" }) } }],
      }),
    };
  };

  const client = new GeminiClient({
    apiKey: KEY,
    model: "deepseek-chat",
    url: `${CUSTOM_BASE}/`,
    fetchImpl: okFetch,
  });
  assert(client.url === CUSTOM_URL, "客户端: 构造时规范化并保存 url");
  const r1 = await client.generateCoachAdvice("prompt", {});
  assert(r1.ok === true && r1.engine === "gemini", "客户端: 自定义端点正常返回且 engine 不变");
  assert(calls.length === 1 && calls[0].url === CUSTOM_URL, "客户端: 请求打到构造传入的自定义 URL");
  const body1 = JSON.parse(calls[0].init.body);
  assert(!("reasoning_effort" in body1), "客户端: 自定义端点 body 不带 reasoning_effort");
  assert(calls[0].init.headers.Authorization === `Bearer ${KEY}`, "客户端: Authorization 头");

  // configure({ url }) 更新端点
  const nextUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
  client.configure({ url: "https://dashscope.aliyuncs.com/compatible-mode/v1" });
  assert(client.url === nextUrl, "客户端: configure 更新 url");
  const r2 = await client.generateCoachAdvice("prompt", {});
  assert(r2.ok === true, "客户端: configure 后请求成功");
  assert(calls.length === 2 && calls[1].url === nextUrl, "客户端: configure 后请求打到新 URL");

  // 非法/空 url 回退默认，防止密钥发错主机
  const badClient = new GeminiClient({ apiKey: KEY, url: "ftp://evil.example/v1", fetchImpl: okFetch });
  assert(badClient.url === DEFAULT_GEMINI_URL, "客户端: 非法 url 构造回退默认端点");
  client.configure({ url: "" });
  assert(client.url === DEFAULT_GEMINI_URL, "客户端: configure 空 url 回退默认端点");

  // 报错信息仍走 redactSecret
  const failing = new GeminiClient({
    apiKey: KEY,
    url: CUSTOM_URL,
    fetchImpl: async () => {
      throw new Error(`connect failed key=${KEY}`);
    },
  });
  const r3 = await failing.generateCoachAdvice("prompt", {});
  assert(r3.ok === false && r3.status === "offline", "客户端: 网络错误返回 offline");
  assert(r3.error && r3.error.indexOf(KEY) < 0 && r3.error.indexOf("***") >= 0, "客户端: 报错信息脱敏密钥");
  assert(failing.getStatus().lastStatus.error.indexOf(KEY) < 0, "客户端: lastStatus 脱敏密钥");
}

module.exports = async function testOpenAiCompatProvider() {
  testNormalizeUrl();
  console.log("  [PASS] 149. normalizeChatCompletionsUrl：补齐 / 去尾斜杠 / 幂等 / 空值默认 / 非法协议拒绝");

  testResolveConfig();
  console.log("  [PASS] 149. resolveProviderConfig：openai 兼容通道 / 非法 URL 不回退 / 原 gemini 与本地行为不变");

  testBuildRequest();
  console.log("  [PASS] 149. buildGeminiRequest：Gemini 保留 reasoning_effort，自定义端点省略并用自定义 URL + Bearer");

  await testClientCustomUrl();
  console.log("  [PASS] 149. GeminiClient：构造 / configure 自定义 URL 生效 + 报错脱敏");
};
