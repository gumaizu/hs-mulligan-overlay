"use strict";

const { assert } = require("../helpers");

const {
  DEFAULT_TIMEOUT_MS,
  COLD_TIMEOUT_MS,
} = require("../../../src/core/aiCoach");
const { OllamaClient } = require("../../../src/main/ollamaClient");
const { CoachController } = require("../../../src/main/coachController");

/**
 * 29. D56 教练卡「思考中...」防残留 + 冷启动预热。
 *
 * 真机症状：卡片永久停在「AI 教练 · 思考中...」，底下本地兜底建议照常刷新。
 * 两个独立原因，分别钉死：
 *   ① 状态机 —— 请求被「取消」时静默 return，loading 留在界面上；
 *      非法选择（1 张牌）先打断在飞请求再 return，没人接盘。
 *   ② 环境 —— 冷启动实测 72s（load 36.7s）> 12s 超时；显存不足时 7B 有 16% 层落 CPU。
 * 这里只测「代码能不能自证」，不测模型快慢（那要靠真机）。
 */

const boardSnapshot = {
  active: true,
  isMyTurn: true,
  turn: 6,
  me: {
    hero: { hp: 26, armor: 0 },
    mana: { avail: 5, total: 5 },
    hand: [
      { name: "火球术", cost: 4, text: "造成 6 点伤害" },
      { name: "寒冰箭", cost: 2, text: "造成 3 点伤害并冻结" },
      { name: "水元素", cost: 4, text: "战吼：冻结一个角色" },
    ],
    board: [{ name: "随从甲", atk: 2, hp: 3 }],
  },
  opponent: {
    hero: { hp: 22, armor: 0 },
    hand: { count: 4 },
    board: [{ name: "随从乙", atk: 3, hp: 2 }],
  },
};

const ctx = { boardSnapshot, tactical: { hasLethal: false, playSuggestion: null }, deckName: "法术法" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** 假客户端：请求挂起，只能被 cancelInFlight 或测试手动 resolve */
function makePendingClient() {
  const pending = [];
  return {
    baseUrl: "",
    model: "qwen2.5:7b",
    configure() {},
    cancelInFlight() {
      // 真实客户端只 abort「最后一个」控制器
      const last = pending.pop();
      if (last) last({ ok: false, status: "cancelled", latencyMs: 1, model: "qwen2.5:7b" });
    },
    resolveLast(res) {
      const last = pending.pop();
      if (last) last(res);
    },
    generateCoachAdvice() {
      return new Promise((r) => pending.push(r));
    },
    generateDiscoverAdvice() {
      return new Promise((r) => pending.push(r));
    },
  };
}

function makeController(client) {
  const log = [];
  const ctrl = new CoachController({
    configStore: { getAll: () => ({}) },
    ollamaClient: client,
    onStateChange: (s) => log.push(`${s.mode || "coach"}:${s.status}${s.reason ? "/" + s.reason : ""}`),
  });
  return { ctrl, log };
}

// ---------- ① 取消不许留 loading ----------

async function testCancelledNoResidue() {
  // 场景 A：合法发现（3 张）→ 出牌请求被取消 → choice:end 之后不许停在 loading
  {
    const client = makePendingClient();
    const { ctrl, log } = makeController(client);
    ctrl._latestCtx = ctx;
    const run = ctrl._execute({ force: true });
    await tick();
    assert(ctrl.getState().status === "loading", "A: 请求发出后应为 loading");

    ctrl.onDiscoverStart({
      choiceId: "c1",
      cards: [{ name: "A" }, { name: "B" }, { name: "C" }],
      boardSnapshot,
      tactical: {},
    });
    await tick();
    assert(ctrl.getState().mode === "discover", "A: 发现期间 getState 优先返回发现态");
    await run; // 被取消的出牌请求收尾

    ctrl.onDiscoverEnd();
    await tick();
    assert(ctrl.getState().status !== "loading", `A: 发现结束后不许残留 loading（实际 ${ctrl.getState().status}）`);
    assert(log.includes("coach:idle"), `A: 取消后要发一次 idle（事件流 ${log.join(" -> ")}）`);
  }

  // 场景 B：非法选择（1 张牌）→ 不许误杀在飞请求，请求照常跑完
  {
    const client = makePendingClient();
    const { ctrl } = makeController(client);
    ctrl._latestCtx = ctx;
    const run = ctrl._execute({ force: true });
    await tick();
    assert(ctrl.getState().status === "loading", "B: 请求发出后应为 loading");

    ctrl.onDiscoverStart({ choiceId: "c2", cards: [{ name: "only one" }], boardSnapshot, tactical: {} });
    await tick();
    assert(ctrl.getState().mode !== "discover", "B: 非法选择不进发现态");

    client.resolveLast({
      ok: true,
      status: "ready",
      advice: { pick: "A", steps: ["火球打脸"], reason: "抢血" },
      latencyMs: 900,
      model: "qwen2.5:7b",
    });
    await run;
    assert(ctrl.getState().status === "ready", `B: 在飞请求必须照常出结果（实际 ${ctrl.getState().status}）`);
  }

  // 场景 C：真超时仍要落到 offline/timeout（D56 不许把这条改坏）
  {
    const client = {
      baseUrl: "",
      model: "qwen2.5:7b",
      configure() {},
      cancelInFlight() {},
      generateCoachAdvice: async () => ({ ok: false, status: "timeout", latencyMs: 15000, model: "qwen2.5:7b" }),
    };
    const { ctrl } = makeController(client);
    ctrl._latestCtx = ctx;
    await ctrl._execute({ force: true });
    const st = ctrl.getState();
    assert(st.status === "offline", "C: 超时映射为 offline");
    assert(st.reason === "timeout", "C: reason 必须是 timeout（卡片据此显示「AI 超时」）");
  }
}

async function testStaleCancelDoesNotClobber() {
  // 晚到的 cancelled 不许踩掉新请求刚写进去的 loading（靠 _runToken 令牌）
  const resolvers = [];
  const client = {
    baseUrl: "",
    model: "qwen2.5:7b",
    configure() {},
    cancelInFlight() {},
    generateCoachAdvice: () => new Promise((r) => resolvers.push(r)),
  };
  const { ctrl } = makeController(client);
  ctrl._latestCtx = ctx;

  const first = ctrl._execute({ force: true }); // 令牌 1，推 loading
  await tick();
  const second = ctrl._execute({ force: true, silent: true }); // 令牌 2，静默
  await tick();
  assert(resolvers.length === 2, "两条请求都要发出");
  assert(ctrl.getState().status === "loading", "令牌: 第二条在飞时仍是 loading");

  // 第一条晚到「取消」——令牌已过期，不许把状态改成 idle
  resolvers[0]({ ok: false, status: "cancelled", latencyMs: 1, model: "qwen2.5:7b" });
  await first;
  await tick();
  assert(ctrl.getState().status === "loading", "令牌: 过期请求的取消不许清掉新请求的 loading");

  // 第二条正常回来 → ready
  resolvers[1]({
    ok: true,
    status: "ready",
    advice: { pick: "B", steps: ["寒冰箭解场"], reason: "先站住" },
    latencyMs: 1200,
    model: "qwen2.5:7b",
  });
  await second;
  assert(ctrl.getState().status === "ready", "令牌: 新请求要能正常收敛到 ready");
  assert(ctrl.getState().pick === "B", "令牌: 结果取新请求的");
}

// ---------- ② 预热与超时分档 ----------

function testTimeoutTiers() {
  assert(DEFAULT_TIMEOUT_MS === 15000, "D56：常规超时必须是 15s");
  assert(COLD_TIMEOUT_MS === 25000, "D56：未预热的首次请求必须是 25s");
  assert(COLD_TIMEOUT_MS > DEFAULT_TIMEOUT_MS, "冷启动分档必须比常规宽松");

  const c = new OllamaClient({});
  assert(c._warmed === false, "新建客户端默认未预热");
  assert(c.timeoutMs === DEFAULT_TIMEOUT_MS, "默认 timeoutMs 取 DEFAULT_TIMEOUT_MS");

  // 换模型等于换权重，预热作废
  c._warmed = true;
  c.configure({ model: "qwen2.5:3b" });
  assert(c._warmed === false, "换模型必须复位预热标记");
  c.configure({ model: "qwen2.5:3b" });
  c._warmed = true;
  c.configure({ model: "qwen2.5:3b" });
  assert(c._warmed === true, "同模型重复 configure 不许误复位");
}

async function testExplicitTimeoutWins() {
  // 显式 timeoutMs 优先于分档（用 120ms 实测，快）
  let aborted = false;
  const client = new OllamaClient({
    timeoutMs: 120,
    fetchImpl: (url, opts) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ ok: true, json: async () => ({ response: "{}" }) }), 5000);
        if (opts && opts.signal) {
          opts.signal.addEventListener("abort", () => {
            aborted = true;
            clearTimeout(timer);
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      }),
  });
  client._warmed = true;
  const res = await client._requestJson({ prompt: "x", format: null, numPredict: 1, parseFn: () => ({}) });
  assert(aborted, "超时必须真的 abort 底层请求");
  assert(res.status === "timeout", "超时要返回 timeout");
  assert(res.error === "timeout after 120ms", `显式 timeoutMs 必须优先（实际 ${res.error}）`);
}

async function testWarmup() {
  const bodies = [];
  let mode = "ok";
  const client = new OllamaClient({
    fetchImpl: async (url, opts) => {
      bodies.push(JSON.parse(opts.body));
      if (mode === "throw") throw new Error("connect ECONNREFUSED");
      if (mode === "http500") return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, json: async () => ({ response: "ok" }) };
    },
  });

  // 1) 正常预热：num_predict 1 + keep_alive 30m + num_ctx 与常规请求一致
  const r1 = await client.warmup();
  assert(r1.ok === true && r1.status === "warm", "预热成功要返回 warm");
  assert(bodies.length === 1, "预热只发一次请求");
  assert(bodies[0].keep_alive === "30m", "keep_alive 必须是 30m（一局可能超过 10 分钟）");
  assert(bodies[0].options.num_predict === 1, "预热只要 1 个 token");
  assert(bodies[0].options.num_ctx === 2048, "预热上下文必须与常规请求一致，否则会二次加载");
  assert(bodies[0].stream === false, "预热不流式");
  assert(client._warmed === true, "预热成功后标记已预热");

  // 2) 已预热再调用：直接返回，不再打网络
  const r2 = await client.warmup();
  assert(r2.status === "warm" && bodies.length === 1, "已预热不许重复请求");

  // 3) 失败静默：抛错与 5xx 都不许外溢，且不许把 _warmed 置真
  const c2 = new OllamaClient({ fetchImpl: async () => { throw new Error("boom"); } });
  const r3 = await c2.warmup();
  assert(r3.ok === false, "预热抛错要吞掉");
  assert(c2._warmed === false, "预热失败不许标记已预热");
  assert(typeof r3.error === "string" && r3.error.includes("boom"), "失败要带回原因（只用于日志）");

  const c3 = new OllamaClient({ fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) });
  const r4 = await c3.warmup();
  assert(r4.ok === false && r4.status === "error", "5xx 也要静默失败");
  assert(c3._warmed === false, "5xx 不许标记已预热");

  // 4) fetch 不可用（沙箱 / 老环境）也要安全返回
  const c4 = new OllamaClient({ fetchImpl: () => {} });
  c4._fetch = null;
  const r5 = await c4.warmup();
  assert(r5.ok === false && r5.status === "offline", "没有 fetch 要返回 offline 而不是抛");

  // 5) 失败之后允许重试（game:create 每局都会再叫一次）
  const c5 = new OllamaClient({
    fetchImpl: (() => {
      let n = 0;
      return async () => {
        n += 1;
        if (n === 1) throw new Error("first fail");
        return { ok: true, json: async () => ({}) };
      };
    })(),
  });
  const f1 = await c5.warmup();
  const f2 = await c5.warmup();
  assert(f1.ok === false && f2.ok === true, "预热失败后下一局要能重试成功");
}

async function testRegularRequestBody() {
  let body = null;
  const client = new OllamaClient({
    fetchImpl: async (url, opts) => {
      body = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ response: JSON.stringify({ pick: "A", steps: ["打脸"], reason: "抢血" }) }) };
    },
  });
  await client.generateCoachAdvice("【场面】测试", {});
  assert(body.keep_alive === "30m", "常规请求也要 30m 保活");
  assert(body.options.num_ctx === 2048, "常规请求上下文不变");
  assert(body.options.num_predict === 150, "常规请求仍是 150 token");
  assert(client._warmed === true, "跑完一次真实请求即可视为已预热");
}

module.exports = async function testCoachTimeout() {
  console.log("\n=== 29. D56 教练卡防残留（取消/非法选择/令牌）+ 预热与超时分档 断言 ===");
  await testCancelledNoResidue();
  await testStaleCancelDoesNotClobber();
  await testTimeoutTiers();
  await testExplicitTimeoutWins();
  await testWarmup();
  await testRegularRequestBody();
  console.log("  [PASS] cancelled 不留 loading + 非法选择不误杀 + 预热静默失败 + 超时 15s/25s 分档");
};
