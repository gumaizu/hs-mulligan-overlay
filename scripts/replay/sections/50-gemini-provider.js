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
const { applyCoachResult } = require("../../../src/main/coachResult");
const { resolveAdvice } = require("../../../src/main/coachDispatch");
const { CoachController } = require("../../../src/main/coachController");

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
  assert(ok.timeoutMs === CLOUD_TIMEOUT_MS && CLOUD_TIMEOUT_MS === 6000, "通道: 云端超时 6s");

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

const LEGAL_LINE = { id: "A", label: "寒冰箭", plays: [{ name: "寒冰箭", cost: 2, type: "S" }], attack: "trade" };

function snapOf(mana, hand) {
  return {
    active: true,
    isMyTurn: true,
    turn: 4,
    mana: { avail: mana, max: mana },
    me: { hp: 30, armor: 0, hand, minions: [] },
    opp: { hp: 30, armor: 0, minions: [], handCount: 3 },
  };
}

function testManaGate() {
  const snap = snapOf(2, [
    { name: "火球术", cost: 4 },
    { name: "寒冰箭", cost: 2 },
  ]);
  const turnSim = { bestLine: LEGAL_LINE, lines: [LEGAL_LINE] };

  // 云端自拟「火球 + 寒冰箭」= 6 费，2 费回合打不出来 → 必须拦
  const over = applyCoachResult({
    res: {
      ok: true,
      status: "ready",
      engine: "gemini",
      advice: { pick: "C", steps: ["打出 火球术", "打出 寒冰箭"], reason: "全打出去" },
      latencyMs: 900,
      model: DEFAULT_GEMINI_MODEL,
    },
    judge: false,
    lineCompare: null,
    turnSim,
    tactical: null,
    boardSnapshot: snap,
    signature: "sig-over",
    engine: "gemini",
  });
  assert(over && over.gateBlocked === true, "闸门: 超费方案必须被拦截");
  assert(over.pick === "A", "闸门: 拦截后回落到 A");
  assert(
    over.steps.length === 1 && over.steps[0].indexOf("寒冰箭") >= 0,
    `闸门: 必须换成本地 Top-1 合法线（实际 ${JSON.stringify(over.steps)}）`
  );
  assert(over.engine === "gemini", "闸门: 拦截不改变引擎标记（来源仍是云端）");
  // 脱敏回归：步骤换成本地兜底后，reason 必须同步改口并标注已切本地兜底
  assert(
    over.reason === "本地兜底 · 云端步骤超费" && over.fallback === true,
    `闸门: reason 应与本地步骤同源（实际 ${over.reason}）`
  );

  // 合法方案放行
  const legal = applyCoachResult({
    res: {
      ok: true,
      status: "ready",
      engine: "gemini",
      advice: { pick: "C", steps: ["打出 寒冰箭"], reason: "解场" },
      latencyMs: 800,
      model: DEFAULT_GEMINI_MODEL,
    },
    judge: false,
    lineCompare: null,
    turnSim,
    tactical: null,
    boardSnapshot: snap,
    signature: "sig-ok",
    engine: "gemini",
  });
  assert(legal && legal.gateBlocked === false, "闸门: 合法方案不许误伤");
  assert(legal.steps[0].indexOf("寒冰箭") >= 0, "闸门: 合法方案保留原步骤");
  assert(legal.reason === "解场", "闸门: 合法方案保留云端理由");

  // 裁判选 B 但无 B 线 → 退回 A 本地线时 reason 同步改口
  const judge = resolveAdvice({
    mode: "judge",
    advice: { pick: "B", reason: "抢脸" },
    lineCompare: { primary: { id: "A" }, alternative: { id: "B" } },
    turnSim: { bestLine: LEGAL_LINE, lines: [LEGAL_LINE] },
  });
  assert(
    judge.pick === "A" && judge.reason === "本地兜底 · 方案B无可用步骤，改用A",
    `闸门: 裁判兜底理由（实际 ${judge.reason}）`
  );

  // 超时 → 本地硬算兜底
  const timeout = applyCoachResult({
    res: { ok: false, status: "timeout", latencyMs: 6000, model: DEFAULT_GEMINI_MODEL, engine: "gemini" },
    judge: false,
    lineCompare: null,
    turnSim,
    tactical: null,
    boardSnapshot: snap,
    signature: "sig-timeout",
    engine: "gemini",
  });
  assert(timeout && timeout.status === "ready" && timeout.fallback === true, "降级: 超时落到本地硬算");
  assert(timeout.engine === "local", "降级: 兜底态引擎标记为本地硬算");
  assert(timeout.steps.length === 1 && timeout.steps[0].indexOf("寒冰箭") >= 0, "降级: 兜底仍是具体牌名");
}

function testControllerEngineLabel() {
  const prevProvider = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;
  const stub = () => ({ configure() {}, cancelInFlight() {}, generateCoachAdvice: async () => ({ ok: false, status: "timeout" }) });
  const cloudStub = { ...stub(), configured: true };
  try {
    process.env.COACH_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = KEY;
    const ctrl = new CoachController({
      configStore: { getAll: () => ({}) },
      ollamaClient: stub(),
      cloudClient: cloudStub,
    });
    assert(ctrl.getState().provider === "gemini", "控制器: 状态里 provider 是 gemini");
    assert(ctrl.getState().cloudReady === true, "控制器: cloudReady 为真");
    assert(ctrl.getState().engineLabel === "Gemini 云端", `控制器: 引擎标签（实际 ${ctrl.getState().engineLabel}）`);
    assert(ctrl._activeClient() === cloudStub, "控制器: 已配密钥时走云端客户端");

    // 占位符密钥 → 回落本地 7B
    process.env.GEMINI_API_KEY = "请替换为你复制的AIza密钥";
    const local = new CoachController({
      configStore: { getAll: () => ({}) },
      ollamaClient: stub(),
      cloudClient: cloudStub,
    });
    assert(local.getState().provider === "ollama", "控制器: 占位符回退本地");
    assert(local.getState().engineLabel === "本地 7B", "控制器: 本地引擎标签");
    assert(local._activeClient() !== cloudStub, "控制器: 占位符时不许走云端");
  } finally {
    if (prevProvider == null) delete process.env.COACH_PROVIDER;
    else process.env.COACH_PROVIDER = prevProvider;
    if (prevKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
}

async function testCloudDiscover() {
  // ① 客户端层：OpenAI 兼容请求 + 现有 parseDiscoverResponse 解析
  const calls = [];
  const client = new GeminiClient({
    apiKey: KEY,
    model: DEFAULT_GEMINI_MODEL,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ pick: 2, reason: "先拿解牌" }) } }],
        }),
      };
    },
  });
  const candidates = [{ name: "火球术" }, { name: "寒冰箭" }, { name: "水元素" }];
  const result = await client.generateDiscoverAdvice("选一张", {
    candidateCount: candidates.length,
    candidates,
    boardSnapshot: { opp: { minions: [{ name: "3/2" }] } },
  });
  const advice = result && result.advice;
  assert(result && result.ok === true, "云端发现: 请求成功");
  assert(advice && advice.pick === 2 && advice.cardName === "寒冰箭", "云端发现: 候选解析回真实牌名");
  assert(advice.reason === "先拿解牌", "云端发现: 理由透传");
  assert(calls.length === 1, "云端发现: 只发一次请求");
  const body = JSON.parse(calls[0].init.body);
  assert(body.reasoning_effort === "low", "云端发现: 带 reasoning_effort=low");
  assert(calls[0].init.headers.Authorization === `Bearer ${KEY}`, "云端发现: Bearer 头");

  // ② 控制器层：gemini 通道下发现请求必须走云端，不走本地 7B
  const prevProvider = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;
  const tick = () => new Promise((r) => setTimeout(r, 10));
  const cards = [
    { cardId: "CS2_029", name: "火球术" },
    { cardId: "CS2_024", name: "寒冰箭" },
    { cardId: "CS2_023", name: "水元素" },
  ];
  const snap = {
    active: true,
    isMyTurn: true,
    mana: { avail: 5, max: 5 },
    me: { hp: 30, armor: 0, hand: [], minions: [] },
    opp: { hp: 30, armor: 0, minions: [{ name: "3/2 海盗" }] },
  };
  const baseStub = () => ({
    configure() {},
    cancelInFlight() {},
    generateCoachAdvice: async () => ({ ok: false, status: "timeout" }),
    generateDiscoverAdvice: async () => ({ ok: false, status: "not_configured" }),
  });
  try {
    process.env.COACH_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = KEY;

    let cloudHits = 0;
    let localHits = 0;
    const cloud = {
      ...baseStub(),
      configured: true,
      generateDiscoverAdvice: async () => {
        cloudHits++;
        return {
          ok: true,
          status: "ready",
          advice: { pick: 2, cardName: "寒冰箭", reason: "云端选二" },
          latencyMs: 900,
          model: DEFAULT_GEMINI_MODEL,
          engine: "gemini",
        };
      },
    };
    const local = {
      ...baseStub(),
      generateDiscoverAdvice: async () => {
        localHits++;
        return { ok: true, status: "ready", advice: { pick: 1, cardName: "火球术", reason: "本地" }, latencyMs: 300, model: "qwen2.5:7b" };
      },
    };
    const ctrl = new CoachController({
      configStore: { getAll: () => ({}) },
      ollamaClient: local,
      cloudClient: cloud,
      discoverDelayMs: 0,
    });
    ctrl.onDiscoverStart({ choiceId: "d1", cards, boardSnapshot: snap });
    await tick();
    const st = ctrl.getState();
    assert(cloudHits === 1 && localHits === 0, `云端发现: 必须走 geminiClient（cloud=${cloudHits} local=${localHits}）`);
    assert(st.mode === "discover" && st.status === "ready" && st.pick === 2, "云端发现: 状态收敛到 ready/第2张");
    assert(st.engine === "gemini", `云端发现: 引擎标记为 gemini（实际 ${st.engine}）`);
    ctrl.onDiscoverEnd();

    // ③ 云端超时 → 优雅降级本地 7B，不卡在 loading
    cloudHits = 0;
    localHits = 0;
    const badCloud = {
      ...baseStub(),
      configured: true,
      generateDiscoverAdvice: async () => {
        cloudHits++;
        return { ok: false, status: "timeout", latencyMs: 6000, model: DEFAULT_GEMINI_MODEL, engine: "gemini" };
      },
    };
    const ctrl2 = new CoachController({
      configStore: { getAll: () => ({}) },
      ollamaClient: local,
      cloudClient: badCloud,
      discoverDelayMs: 0,
    });
    ctrl2.onDiscoverStart({ choiceId: "d2", cards, boardSnapshot: snap });
    await tick();
    const st2 = ctrl2.getState();
    assert(cloudHits === 1 && localHits === 1, `云端超时: 必须降级本地一次（cloud=${cloudHits} local=${localHits}）`);
    assert(st2.status === "ready" && st2.pick === 1, "云端超时: 本地结果照常出推荐，不卡 loading");
    assert(st2.engine === "ollama", `云端超时: 降级后引擎标记为本地 7B（实际 ${st2.engine}）`);
    assert(st2.latencyMs >= 6000, "云端超时: 延迟累计含云端等待时间");
    ctrl2.onDiscoverEnd();
  } finally {
    if (prevProvider == null) delete process.env.COACH_PROVIDER;
    else process.env.COACH_PROVIDER = prevProvider;
    if (prevKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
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

  testManaGate();
  console.log("  [PASS] 云端超费线被行费闸门拦截 + 合法线放行 + 超时落本地硬算");

  testControllerEngineLabel();
  console.log("  [PASS] 控制器引擎标签（本地硬算 / 本地 7B / Gemini 云端）");

  await testCloudDiscover();
  console.log("  [PASS] 云端发现三选一：真实解析 / 通道切换 / 超时降级本地 7B");
};
