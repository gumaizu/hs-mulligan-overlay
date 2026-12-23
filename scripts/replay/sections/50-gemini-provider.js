"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");

const { parseEnvText, loadEnvFile } = require("../../../src/core/envLocal");
const {
  DEFAULT_GEMINI_URL,
  DEFAULT_GEMINI_MODEL,
  CLOUD_TIMEOUT_MS,
  isUsableKey,
  resolveProviderConfig,
  buildGeminiRequest,
  extractGeminiContent,
  redactSecret,
} = require("../../../src/core/coachProvider");
const { GeminiClient } = require("../../../src/main/geminiClient");

/**
 * 50. D83 零依赖 `.env.local` + Gemini 云端裁判（本地硬闸门保留）。
 *
 * 真机痛点：手动敲命令行设环境变量，重启终端就丢；换强模型又怕它给出打不出来的线。
 * 这里钉死四件事：
 *   ① 原生解析 `.env.local`，不覆盖已有环境变量，中文占位符当「没配」；
 *   ② `COACH_PROVIDER=gemini` 时的 URL / Bearer / `reasoning_effort`；
 *   ③ 缺 Key、超时都安静回退本地硬算，不卡悬浮窗；
 *   ④ 云端给的超费方案被 `validateManaSequence` 拦下，换回本地合法线。
 */

const KEY = "AIzaTESTKEY0123456789abcdef";

function tmpEnvFile(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d83-env-"));
  const file = path.join(dir, ".env.local");
  fs.writeFileSync(file, text, "utf8");
  return { dir, file };
}

function testEnvLocalLoader() {
  const { dir, file } = tmpEnvFile(
    [
      "# D83 本地密钥",
      "",
      "COACH_PROVIDER=gemini",
      `GEMINI_API_KEY=${KEY}`,
      'COACH_MODEL="gemini-4-hydrogen"',
      "  # 缩进注释",
      "BADLINE",
      "export COACH_PROVIDER=gemini",
    ].join("\n")
  );

  const parsed = parseEnvText(fs.readFileSync(file, "utf8"));
  assert(parsed.COACH_PROVIDER === "gemini", "解析: 普通键值");
  assert(parsed.GEMINI_API_KEY === KEY, "解析: 值原样保留");
  assert(parsed.COACH_MODEL === "gemini-4-hydrogen", "解析: 引号去掉");
  assert(!Object.prototype.hasOwnProperty.call(parsed, "BADLINE"), "解析: 无等号的行跳过");

  // 已显式传入的环境变量优先，文件只补空缺
  const env = { COACH_MODEL: "user-set-model" };
  const res = loadEnvFile(file, { env });
  assert(res.loaded === true, "加载: 文件存在即 loaded");
  assert(env.COACH_PROVIDER === "gemini", "加载: 空缺键被补上");
  assert(env.COACH_MODEL === "user-set-model", "加载: 已有环境变量不许被覆盖");
  assert(res.kept.includes("COACH_MODEL"), "加载: kept 记录被保留的键");
  assert(res.applied.includes("GEMINI_API_KEY"), "加载: applied 记录写入的键");

  // 文件缺失 / 路径为空一律静默
  const missing = loadEnvFile(path.join(dir, "nope.env"), { env: {} });
  assert(missing.loaded === false && missing.error === "", "加载: 文件缺失静默返回");
  const empty = loadEnvFile("", { env: {} });
  assert(empty.loaded === false, "加载: 空路径直接返回");

  fs.rmSync(dir, { recursive: true, force: true });
}

function testProviderResolution() {
  const placeholder = resolveProviderConfig({
    COACH_PROVIDER: "gemini",
    GEMINI_API_KEY: "请替换为你复制的AIza密钥",
  });
  assert(placeholder.provider === "ollama", "通道: 中文占位符必须回退本地");
  assert(placeholder.configured === false && placeholder.reason === "placeholder_key", "通道: 占位符原因");
  assert(placeholder.apiKey === "", "通道: 无效密钥不许带进后续链路");

  const missing = resolveProviderConfig({ COACH_PROVIDER: "gemini" });
  assert(missing.reason === "missing_key" && missing.provider === "ollama", "通道: 缺 Key 回退本地");

  const local = resolveProviderConfig({});
  assert(local.provider === "ollama" && local.reason === "provider_local", "通道: 未配置时默认本地");

  const ok = resolveProviderConfig({ COACH_PROVIDER: "gemini", GEMINI_API_KEY: KEY });
  assert(ok.provider === "gemini" && ok.configured === true, "通道: 有效 Key 走云端");
  assert(ok.model === DEFAULT_GEMINI_MODEL, `通道: 默认模型 ${DEFAULT_GEMINI_MODEL}`);
  assert(ok.timeoutMs === CLOUD_TIMEOUT_MS && CLOUD_TIMEOUT_MS === 12000, "通道: 云端超时 12s");

  const custom = resolveProviderConfig({ COACH_PROVIDER: "gemini", GEMINI_API_KEY: KEY, COACH_MODEL: "gemini-x" });
  assert(custom.model === "gemini-x", "通道: COACH_MODEL 覆盖默认模型");

  assert(isUsableKey(KEY) === true, "密钥: 正常 key 可用");
  assert(isUsableKey("") === false, "密钥: 空串不可用");
  assert(isUsableKey("短") === false, "密钥: 过短不可用");
}

function testGeminiRequestShape() {
  const req = buildGeminiRequest({ prompt: "选 A 还是 B", model: "gemini-4-hydrogen", apiKey: KEY });
  assert(
    req.url === "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    "请求: URL 必须是 OpenAI 兼容端点"
  );
  assert(req.url === DEFAULT_GEMINI_URL, "请求: 与常量一致");
  assert(req.headers.Authorization === `Bearer ${KEY}`, "请求: Bearer 头带 key");
  assert(req.body.reasoning_effort === "low", "请求: reasoning_effort=low");
  assert(req.body.model === "gemini-4-hydrogen", "请求: 模型名进 body");
  assert(Array.isArray(req.body.messages) && req.body.messages[0].content === "选 A 还是 B", "请求: prompt 进 messages");

  const content = extractGeminiContent({ choices: [{ message: { content: '{"pick":"A"}' } }] });
  assert(content === '{"pick":"A"}', "响应: 取 choices[0].message.content");
  assert(extractGeminiContent({}) === "", "响应: 结构不对时返回空串");
  assert(redactSecret(`boom ${KEY}`, KEY).indexOf(KEY) < 0, "日志: 密钥必须被抹掉");
}

async function testGeminiClient() {
  const calls = [];
  const client = new GeminiClient({
    apiKey: KEY,
    model: DEFAULT_GEMINI_MODEL,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ pick: "A", steps: ["打出 火球术"], reason: "抢血" }) } }],
        }),
      };
    },
  });
  const res = await client.generateCoachAdvice("prompt", {});
  assert(res.ok === true && res.engine === "gemini", "客户端: 正常返回带 engine 标记");
  assert(res.advice && res.advice.pick === "A", "客户端: 走 coachResponseParser 解析");
  assert(calls.length === 1, "客户端: 只发一次请求");
  const body = JSON.parse(calls[0].init.body);
  assert(body.reasoning_effort === "low", "客户端: body 带 reasoning_effort");
  assert(calls[0].init.headers.Authorization === `Bearer ${KEY}`, "客户端: Authorization 头");
  assert(JSON.stringify(res).indexOf(KEY) < 0, "客户端: 返回结果里不许出现 key");

  // 缺 key：不发请求，直接 not_configured
  let hit = 0;
  const noKey = new GeminiClient({ apiKey: "", fetchImpl: async () => (hit++, { ok: true }) });
  const r2 = await noKey.generateCoachAdvice("prompt", {});
  assert(r2.ok === false && r2.status === "not_configured", "客户端: 缺 key 走 not_configured");
  assert(hit === 0, "客户端: 缺 key 不许发请求");

  // 超时：6s 缩到 40ms，必须优雅降级成 timeout
  const slow = new GeminiClient({
    apiKey: KEY,
    timeoutMs: 40,
    fetchImpl: (url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      }),
  });
  const r3 = await slow.generateCoachAdvice("prompt", {});
  assert(r3.ok === false && r3.status === "timeout", `客户端: 超时必须返回 timeout（实际 ${r3.status}）`);
}

module.exports = async function testGeminiProvider() {
  testEnvLocalLoader();
  console.log("  [PASS] .env.local 原生解析 + 不覆盖已有变量 + 缺文件静默");

  testProviderResolution();
  console.log("  [PASS] 通道判定 + 占位符 / 缺 Key 回退本地 + 超时 6s");

  testGeminiRequestShape();
  console.log("  [PASS] Gemini URL / Bearer / reasoning_effort=low + 密钥脱敏");

  await testGeminiClient();
  console.log("  [PASS] 云端客户端正常返回 / 缺 Key 不发请求 / 超时优雅降级");

  await require("./50b-gemini-provider-extra")({ KEY });
};
