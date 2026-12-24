"use strict";

const { assert } = require("../helpers");
const { DEFAULT_GEMINI_MODEL } = require("../../../src/core/coachProvider");
const { GeminiClient } = require("../../../src/main/geminiClient");
const { applyCoachResult } = require("../../../src/main/coachResult");
const { resolveAdvice } = require("../../../src/main/coachDispatch");
const { CoachController } = require("../../../src/main/coachController");

/** 50b. 从 50 拆出：行费闸门 / 控制器引擎标签 / 云端发现三选一。 */
module.exports = async function testGeminiProviderExtra({ KEY }) {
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
        advice: { pick: "C", steps: ["打出 火球术", "打出 寒冰箭"], reason: "全打出去", tradeoff: "抢节奏", watchOut: "防烈焰风暴" },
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
    // 脱敏回归：兜底后 watchOut 必须清空，避免云端原话与本地步骤不同源
    assert(over.watchOut === "", `闸门: 兜底时 watchOut 必须清空（实际 ${over.watchOut}）`);
    // 脱敏回归：兜底后 tradeoff 必须清空，避免云端原路线取舍句配本地兜底步骤
    assert(over.tradeoff === "", `闸门: 兜底时 tradeoff 必须清空（实际 ${over.tradeoff}）`);

    // 合法方案放行
    const legal = applyCoachResult({
      res: {
        ok: true,
        status: "ready",
        engine: "gemini",
        advice: { pick: "C", steps: ["打出 寒冰箭"], reason: "解场", watchOut: "  防烈焰风暴  " },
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
    // 脱敏回归：放行时 watchOut 去空白透传到下游状态
    assert(legal.watchOut === "防烈焰风暴", `闸门: watchOut 必须透传（实际 ${legal.watchOut}）`);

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

  function testEditionCoachCardQuiet() {
    const { renderTrackerCoachCard } = require("../../../src/renderer/trackerCoach");
    const mkCard = () => ({ hidden: false, className: "", innerHTML: "", offsetWidth: 0, classList: { add() {}, contains: () => false } });
    const tac = { active: true, isMyTurn: true };
    const base = { edition: "basic", cloudReason: "edition_basic" };
    // 基础版：本地保底不写「云端复核中」；离线/发现失败都安静显示「基础版 · 纯本地免费」，无「AI 未连接 / 重试」
    const a = mkCard();
    renderTrackerCoachCard({ cardEl: a, side: "player", tac, coach: { ...base, status: "ready", source: "local_baseline", steps: ["打出 寒冰箭"], refreshing: true, reason: "本地保底" }, lastFlashKey: "" });
    assert(a.innerHTML.includes("本地保底") && a.innerHTML.includes("本地推演中…") && !a.innerHTML.includes("云端复核中"), "基础版本地保底文案安静");
    const b = mkCard();
    renderTrackerCoachCard({ cardEl: b, side: "player", tac, coach: { ...base, status: "offline", reason: "offline" }, lastFlashKey: "" });
    assert(b.innerHTML.includes("基础版 · 纯本地免费") && !b.innerHTML.includes("AI 未连接") && !b.innerHTML.includes("重试"), "基础版离线卡片不报错");
    const c = mkCard();
    renderTrackerCoachCard({ cardEl: c, side: "player", tac, coach: { ...base, mode: "discover", enabled: true, status: "offline", reason: "offline" }, lastFlashKey: "" });
    assert(c.innerHTML.includes("基础版 · 纯本地免费") && !c.innerHTML.includes("未连接"), "基础版发现卡片不报错");
    // 进阶版离线仍保持原「AI 未连接 + 重试」
    const d = mkCard();
    renderTrackerCoachCard({ cardEl: d, side: "player", tac, coach: { edition: "pro", status: "offline", reason: "offline" }, lastFlashKey: "" });
    assert(d.innerHTML.includes("AI 未连接") && d.innerHTML.includes("重试"), "进阶版离线原行为不变");
  }

  testManaGate();
  console.log("  [PASS] 云端超费线被行费闸门拦截 + 合法线放行 + 超时落本地硬算");

  testEditionCoachCardQuiet();
  console.log("  [PASS] 悬浮窗教练卡片：基础版安静显示纯本地 / 进阶版离线原行为不变");

  testControllerEngineLabel();
  console.log("  [PASS] 控制器引擎标签（本地硬算 / 本地 7B / Gemini 云端）");

  await testCloudDiscover();
  console.log("  [PASS] 云端发现三选一：真实解析 / 通道切换 / 超时降级本地 7B");
};
