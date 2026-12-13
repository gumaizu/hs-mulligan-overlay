"use strict";

const { assert } = require("../helpers");
const { buildCoachPrompt, NORMAL_PROMPT_BUDGET } = require("../../../src/core/aiCoach");
const { buildDiscoverPrompt } = require("../../../src/core/discoverCoach");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { CoachController } = require("../../../src/main/coachController");

/**
 * 52b. D86 下半：控制器接线（留牌 / 后台前瞻）与两条 Prompt 的注入位置。
 *
 * 上半（状态机 + 两套 Prompt 解析）在 52 节；拆开是为了不顶破 20KB 红线。
 */

const KEY = "AIzaTESTKEY0123456789abcdef";

const stubConfig = () => {
  const cfg = { aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" };
  return { getAll: () => cfg, get: (k) => cfg[k] };
};

const unit = (id, name, atk, hp, extra = {}) => ({ id, name, atk, hp, rem: 1, canHitFace: true, ...extra });
const ANGER = { cardId: "ANGER", name: "愤怒", cost: 2, type: "S" };

function mkSnap({ mana = 4, hand = [], turn = 5, me = [], opp = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    mana: { avail: mana, max: 10 },
    me: { hp: 30, armor: 0, spellPower: 0, hand, handCount: hand.length, minions: me },
    opp: { hp: 30, armor: 0, minions: opp, classZh: "德鲁伊" },
  };
}

const tacOf = (plays) => ({
  hasLethal: false,
  playSuggestion: { summary: "本地建议", plan: { plays }, steps: [`打出 ${plays[0].name}`], alternatives: [] },
});

const localClient = () => ({
  baseUrl: "",
  model: "qwen2.5:3b",
  configure() {},
  cancelInFlight() {},
  async generateCoachAdvice() {
    return { ok: false, status: "offline", latencyMs: 0, model: "qwen2.5:3b" };
  },
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

module.exports = async function runSection52b() {
  console.log("\n=== 52b. D86 留牌接线 / 后台前瞻 / Prompt 注入 ===");

  // -------------------------------------------------------------------------
  // 4) 控制器：留牌成功写锚点 / 失败静默 / 换牌结束作废
  // -------------------------------------------------------------------------
  {
    const prevProvider = process.env.COACH_PROVIDER;
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.COACH_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = KEY;
    try {
      const seen = [];
      let calls = 0;
      const cloud = {
        configure() {},
        cancelInFlight() {},
        async generateMulliganAdvice(prompt, opts) {
          calls += 1;
          assert(opts && opts.cardCount === 1, "客户端应拿到候选张数");
          return {
            ok: true,
            status: "ready",
            advice: { cards: [{ slot: 1, keep: true, reason: "1费站场" }], anchor: "铺场抢血", triggers: ["对手到5费"] },
            latencyMs: 120,
            model: "m",
          };
        },
      };
      const ctrl = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        cloudClient: cloud,
        onMulliganAdvice: (advice) => seen.push(advice),
        autoDelayMs: 1,
      });
      await ctrl.onMulliganStart({ cards: [{ cardId: "T_ONE", entityName: "小精灵" }], isCoin: false });
      assert(calls === 1, `应只发一次留牌请求，实际 ${calls}`);
      assert(ctrl.gamePlan.snapshot().anchor === "铺场抢血", "成功响应应写入锚点");
      assert(ctrl.gamePlan.snapshot().triggers.length === 1, "触发器应一起写入");
      assert(seen.length === 1, "应回调一次留牌结论");

      // 失败静默：锚点保持空，不抛错
      const bad = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        cloudClient: { configure() {}, cancelInFlight() {}, async generateMulliganAdvice() { return { ok: false, status: "timeout" }; } },
        autoDelayMs: 1,
      });
      await bad.onMulliganStart({ cards: [{ cardId: "T_ONE" }], isCoin: true });
      assert(bad.gamePlan.snapshot().anchor === "", "失败必须静默留空");

      // 换牌结束 → 晚到响应作废
      let release = null;
      const slow = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        cloudClient: {
          configure() {},
          cancelInFlight() {},
          generateMulliganAdvice: () =>
            new Promise((resolve) => {
              release = resolve;
            }),
        },
        autoDelayMs: 1,
      });
      const task = slow.onMulliganStart({ cards: [{ cardId: "T_ONE" }], isCoin: false });
      slow.onMulliganEnd();
      release({ ok: true, status: "ready", advice: { cards: [], anchor: "迟到的锚点", triggers: [] } });
      await task;
      assert(slow.gamePlan.snapshot().anchor === "", "换牌结束后的晚到响应必须作废");

      // 没配密钥：一次请求都不发
      process.env.GEMINI_API_KEY = "请替换为你复制的AIza密钥";
      let offlineCalls = 0;
      const off = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        cloudClient: { configure() {}, cancelInFlight() {}, async generateMulliganAdvice() { offlineCalls += 1; return { ok: false }; } },
        autoDelayMs: 1,
      });
      await off.onMulliganStart({ cards: [{ cardId: "T_ONE" }], isCoin: false });
      assert(offlineCalls === 0, "密钥不可用时不得发请求");

      // 回归：mulligan:start 同一次事件里 flushTrackerPush 会因空盘面命中守门而
      // _cancelInFlight()；留牌必须走独立客户端，不能被这次 cancel 掐成 cancelled。
      process.env.GEMINI_API_KEY = KEY;
      let cloudCancels = 0;
      let mulliganCancels = 0;
      let mulliganConfigures = 0;
      const mainCloud = {
        configure() {},
        cancelInFlight() {
          cloudCancels += 1;
        },
        async generateMulliganAdvice() {
          throw new Error("主客户端不应收到留牌请求");
        },
      };
      const dedicated = {
        configure() {
          mulliganConfigures += 1;
        },
        cancelInFlight() {
          mulliganCancels += 1;
        },
        async generateMulliganAdvice() {
          return {
            ok: true,
            status: "ready",
            advice: { cards: [], anchor: "独立通道锚点", triggers: [] },
            latencyMs: 100,
          };
        },
      };
      const guarded = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        cloudClient: mainCloud,
        mulliganClient: dedicated,
        onMulliganAdvice: () => {},
        autoDelayMs: 1,
      });
      const guardedTask = guarded.onMulliganStart({
        cards: [{ cardId: "T_ONE", entityName: "小精灵" }],
        isCoin: false,
      });
      guarded.onBoardUpdate({ boardSnapshot: { active: false }, tactical: { hasLethal: false } });
      await guardedTask;
      assert(mulliganConfigures === 1, "syncConfig 必须同步配置留牌独立客户端");
      assert(cloudCancels >= 1, "空盘面守门应照常 cancel 主客户端");
      assert(mulliganCancels === 0, "守门 cancel 绝不能碰到留牌独立客户端");
      assert(guarded.gamePlan.snapshot().anchor === "独立通道锚点", "留牌请求不应被空盘面守门取消");
      console.log(
        "  [PASS] 控制器留牌：成功写锚点 / 失败静默 / 换牌结束作废晚到响应 / 缺密钥不发请求 / 空盘面守门不掐留牌"
      );
    } finally {
      if (prevProvider == null) delete process.env.COACH_PROVIDER;
      else process.env.COACH_PROVIDER = prevProvider;
      if (prevKey == null) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  }

  // -------------------------------------------------------------------------
  // 5) 控制器：简单回合只发一次前瞻，结果只写状态
  // -------------------------------------------------------------------------
  {
    const prevProvider = process.env.COACH_PROVIDER;
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.COACH_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = KEY;
    try {
      const prompts = [];
      const bg = {
        configure() {},
        cancelInFlight() {},
        async generateLookahead(prompt) {
          prompts.push(prompt);
          return {
            ok: true,
            status: "ready",
            advice: { anchor: "改抢血", triggers: ["对手到7费"], nextTurnPlan: "先解场再铺" },
            latencyMs: 80,
            model: "m",
          };
        },
      };
      const ctrl = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        backgroundClient: bg,
        autoDelayMs: 1,
      });

      ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ hand: [ANGER] }), tactical: tacOf([ANGER]), deckName: "法师" });
      const shortState = await ctrl.requestManual();
      await tick();
      assert(shortState.shortCircuit === true, "应先给本地硬算");
      assert(prompts.length === 1, `简单回合应发一次前瞻，实际 ${prompts.length}`);
      assert(prompts[0].includes("【局面】"), "前瞻 Prompt 应带局面");
      assert(ctrl.gamePlan.snapshot().nextTurnPlan === "先解场再铺", "前瞻结果应写进状态");
      assert(ctrl.gamePlan.snapshot().anchor === "改抢血", "锚点应被刷新");
      // 当前建议一个字都不能被改
      assert(ctrl.getState().steps.length === shortState.steps.length, "当前建议不得被前瞻覆盖");
      assert(ctrl.getState().status === "ready" && ctrl.getState().shortCircuit === true, "状态仍是本地硬算");

      // 同一回合再来一次：只换局面签名，不再发请求
      ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ mana: 5, hand: [ANGER] }), tactical: tacOf([ANGER]), deckName: "法师" });
      await ctrl.requestManual();
      await tick();
      assert(prompts.length === 1, `同一回合最多一次，实际 ${prompts.length}`);

      // 下一回合：允许再发一次
      ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ mana: 6, hand: [ANGER], turn: 6 }), tactical: tacOf([ANGER]), deckName: "法师" });
      await ctrl.requestManual();
      await tick();
      assert(prompts.length === 2, `下一回合应再发一次，实际 ${prompts.length}`);

      // 换局（reset）→ 晚到前瞻作废
      let release = null;
      const slowBg = {
        configure() {},
        cancelInFlight() {},
        generateLookahead: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      };
      const ctrl2 = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        backgroundClient: slowBg,
        autoDelayMs: 1,
      });
      ctrl2.onBoardUpdate({ boardSnapshot: mkSnap({ hand: [ANGER] }), tactical: tacOf([ANGER]), deckName: "法师" });
      await ctrl2.requestManual();
      ctrl2.reset();
      release({ ok: true, status: "ready", advice: { anchor: "上一局的锚点", triggers: [], nextTurnPlan: "上一局的计划" } });
      await tick();
      assert(ctrl2.gamePlan.snapshot().anchor === "", "换局后的晚到前瞻必须作废");

      // 后台失败：静默，不抛错
      const failBg = {
        configure() {},
        cancelInFlight() {},
        async generateLookahead() {
          throw new Error("boom");
        },
      };
      const ctrl3 = new CoachController({
        configStore: stubConfig(),
        ollamaClient: localClient(),
        backgroundClient: failBg,
        autoDelayMs: 1,
      });
      ctrl3.onBoardUpdate({ boardSnapshot: mkSnap({ hand: [ANGER] }), tactical: tacOf([ANGER]), deckName: "法师" });
      await ctrl3.requestManual();
      await tick();
      assert(ctrl3.gamePlan.snapshot().anchor === "", "后台失败必须静默");
      console.log("  [PASS] 后台前瞻：每回合一次 / 不覆盖当前建议 / 下一回合再发 / 换局作废 / 失败静默");
    } finally {
      if (prevProvider == null) delete process.env.COACH_PROVIDER;
      else process.env.COACH_PROVIDER = prevProvider;
      if (prevKey == null) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  }

  // -------------------------------------------------------------------------
  // 6) Prompt 注入位置与空数据零字数
  // -------------------------------------------------------------------------
  {
    const bs = buildBoardSnapshot(
      {
        active: true,
        phase: "IN_GAME",
        turn: 6,
        displayTurn: 6,
        isMyTurn: true,
        availableMana: 5,
        resources: 5,
        opponentResources: 5,
        friendlyHand: [{ id: 1, cardId: "ANGER", cost: 2, entityName: "愤怒" }],
        friendlyHero: { health: 30, damage: 0, armor: 0, atk: 0 },
        opponentHero: { health: 30, damage: 0, armor: 0 },
        opponentMinions: [],
      },
      { cardIdIndex: null }
    );
    const anchorLines = "【锚点】铺场抢血，5费前压死\n【前瞻】下回合先解场";
    const withAnchor = buildCoachPrompt({ boardSnapshot: bs, deckName: "控制法", anchorLines });
    const without = buildCoachPrompt({ boardSnapshot: bs, deckName: "控制法" });
    assert(withAnchor.includes("【锚点】铺场抢血"), "出牌 Prompt 应带锚点");
    assert(withAnchor.includes("【前瞻】下回合先解场"), "出牌 Prompt 应带前瞻");
    assert(withAnchor.indexOf("你是") < withAnchor.indexOf("【锚点】"), "锚点应紧跟人设之后");
    assert(withAnchor.indexOf("【锚点】") < withAnchor.indexOf("【局面】"), "锚点必须排在盘面细节之前");
    assert(!without.includes("【锚点】") && !without.includes("【前瞻】"), "没有计划时不得出现空行");
    assert(withAnchor.length <= NORMAL_PROMPT_BUDGET, `注入后不得超 1200 字，实际 ${withAnchor.length}`);

    const candidates = [
      { index: 1, cardId: "ANGER", name: "愤怒", cost: 2, typeLabel: "法术", effect: "造成3点伤害。" },
      { index: 2, cardId: "T_X", name: "甲", cost: 3, typeLabel: "法术", effect: "获得5点护甲。" },
      { index: 3, cardId: "T_Y", name: "乙", cost: 1, typeLabel: "随从", effect: "1/1" },
    ];
    const discover = buildDiscoverPrompt({ boardSnapshot: bs, candidates, deckName: "控制法", anchorLines });
    const discoverPlain = buildDiscoverPrompt({ boardSnapshot: bs, candidates, deckName: "控制法" });
    assert(discover.includes("【锚点】铺场抢血"), "发现 Prompt 应带锚点");
    assert(discover.indexOf("【局面】") < discover.indexOf("【锚点】"), "锚点应在局面之后");
    assert(discover.indexOf("【锚点】") < discover.indexOf("【场面】"), "锚点应在场面之前");
    assert(discover.indexOf("【锚点】") < discover.indexOf("【候选】"), "锚点必须排在候选之前");
    assert(!discoverPlain.includes("【锚点】"), "没有计划时发现 Prompt 不得多一行");
    console.log("  [PASS] Prompt 注入：出牌人设后 / 发现场面之前 + 空数据零字数");
  }
};
