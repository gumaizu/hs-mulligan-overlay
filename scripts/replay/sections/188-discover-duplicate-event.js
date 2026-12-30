"use strict";

/**
 * 188. C04 回归：发现三选一重复事件不得取消有效防抖任务导致永久 loading。
 *
 * 覆盖：
 *   1) 真实调用链 PowerLogParser -> setupParserEvents -> CoachController.onDiscoverStart -> coachDiscover.startDiscover：
 *      防抖窗口内收到重复 choice:start 时，保留原防抖计时器并正常收敛至 ready；
 *   2) 正常单次发现与 choice:end 收尾；
 *   3) 请求在途期间收到重复事件：不取消在途请求、不重复发请求；
 *   4) 不同选择替换（防抖中 / 在途中 / 命中 _discoverLock 缓存）与旧任务结果失效；
 *   5) 非法 1 张牌事件不得打断正在等待防抖的合法发现任务。
 */

const { assert, PowerLogParser, mkEmitter } = require("../helpers");
const { CoachController } = require("../../../src/main/coachController");
const { setupParserEvents } = require("../../../src/main/parserEvents");

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const TS = "D 00:19:37.0796845";
const REAL_DISCOVER_LINES = [
  `${TS} GameState.DebugPrintEntityChoices() - id=6 Player=PlayerOne#1234 TaskList=152 ChoiceType=GENERAL CountMin=1 CountMax=1`,
  `${TS} GameState.DebugPrintEntityChoices() -   Source=[entityName=淹没的地图 id=96 zone=PLAY zonePos=0 cardId=TLC_442 player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=鱼人木乃伊 id=116 zone=SETASIDE zonePos=0 cardId=CORE_ULD_723 player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=啮齿绿鳍鱼人 id=115 zone=SETASIDE zonePos=0 cardId=EDR_999 player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=鱼人猎潮者 id=114 zone=SETASIDE zonePos=0 cardId=CORE_EX1_506 player=2]`,
  `${TS} ChoiceCardMgr.WaitThenShowChoices() - id=6 WAIT for taskList 152`,
];
const REAL_SEND_CHOICES_LINE = `${TS} GameState.SendChoices() - id=6 ChoiceType=GENERAL`;

function mkSnapshot(turn = 5) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    me: { mana: 5, maxMana: 5, hp: 30, handCount: 4, hand: [], board: [] },
    opp: { hp: 30, handCount: 4, board: [], secrets: [], playedCards: [] },
  };
}

function mkConfig(enabled = true) {
  return { getAll: () => ({ aiCoachEnabled: enabled, aiCoachAutoTrigger: true, aiCoachModel: "qwen2.5:7b" }) };
}

function mkStubClient({ model = "qwen2.5:7b", configured = true, handler } = {}) {
  let calls = 0;
  let cancels = 0;
  return {
    baseUrl: "http://127.0.0.1:11434",
    model,
    configured,
    configure() {},
    cancelInFlight() {
      cancels += 1;
    },
    async generateDiscoverAdvice(prompt, opts) {
      calls += 1;
      return handler(prompt, opts, calls);
    },
    get calls() { return calls; },
    get cancels() { return cancels; },
  };
}

function mkDeferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

async function testRealChainDuplicateDuringDebounce() {
  const parser = new PowerLogParser();
  const snap = mkSnapshot(5);
  const client = mkStubClient({
    handler: async (_prompt, opts) => ({
      ok: true,
      status: "ready",
      advice: {
        pick: 2,
        cardName: (opts.candidates && opts.candidates[1] && opts.candidates[1].name) || "啮齿绿鳍鱼人",
        reason: "曲线顺滑且节奏最佳",
      },
      latencyMs: 12,
      model: "qwen2.5:7b",
    }),
  });
  const emitted = [];
  const ctrl = new CoachController({
    configStore: mkConfig(true),
    ollamaClient: client,
    onStateChange: (s) => emitted.push(s),
    discoverDelayMs: 40,
  });

  const state = {
    parser,
    decksParser: mkEmitter(),
    trackerEngine: { setInitialDeckFromCode: () => {} },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [] },
    configStore: { get: () => true, getAll: () => ({}) },
    windowManager: { setMode: () => {}, setMatchActive: () => {}, showTrackers: () => {}, hideTrackers: () => {} },
    coachController: ctrl,
    matchHistory: { recordMatch: () => {} },
    cardTextIndex: new Map(),
    watcher: { isCatchup: false },
    selectedDeckFull: null,
    autoMatch: null,
    gameSeq: 1,
    lastOppArchetype: "",
    manualDeckOverrideInGame: false,
    recentDecksLogMatch: null,
    pendingDecksLogPayload: null,
  };
  setupParserEvents({
    state,
    applyDecksLogMatch: () => Promise.resolve(),
    flushTrackerPush: () => {},
    scheduleTrackerPush: () => {},
    recomputeMulliganAdvice: () => {},
    syncSlotStrip: () => {},
    pushPanelState: () => {},
    maybeApplyPowerFallback: () => {},
    buildTrackerState: () => ({ boardSnapshot: snap, opponent: {} }),
    buildTacticalState: () => ({ active: true, isMyTurn: true }),
    planLines: () => "",
    isArenaMatch: () => false,
  });

  let choiceStartCount = 0;
  parser.on("choice:start", () => { choiceStartCount += 1; });

  // 第一次真实发现块 -> 进入 loading 并挂起 40ms 防抖计时器
  for (const line of REAL_DISCOVER_LINES) parser.feedLine(line);
  assert.strictEqual(choiceStartCount, 1, "首次应触发 1 次 choice:start");
  assert.strictEqual(ctrl.getState().status, "loading", "首次触发应进入 loading");
  assert(ctrl._discoverDebounceTimer != null, "首次触发应挂起防抖计时器");

  // 防抖窗口内（10ms 后）再次收到相同 choice:start 重复事件
  await wait(10);
  for (const line of REAL_DISCOVER_LINES) parser.feedLine(line);
  assert.strictEqual(choiceStartCount, 2, "重复日志块应再次触发 choice:start");
  assert(
    ctrl._discoverDebounceTimer != null,
    "C04: 重复事件命中同锁返回时，不得清除仍在等待的有效防抖计时器"
  );

  // 等待防抖到期并完成请求
  await wait(80);
  const st = ctrl.getState();
  assert.strictEqual(client.calls, 1, `重复事件后仍应执行恰好 1 次发现请求（实际 ${client.calls}）`);
  assert.strictEqual(st.mode, "discover", "完成后应处于 discover 模式");
  assert.strictEqual(st.status, "ready", `重复事件不得导致永久 loading（实际 ${st.status}）`);
  assert.strictEqual(st.choiceId, 6, "choiceId 应保持为 6");
  assert.strictEqual(st.pick, 2, "应拿到模型推荐的第 2 张");

  // ready 态下再收到同锁重复事件：不得重置回 loading，也不得二次发请求
  for (const line of REAL_DISCOVER_LINES) parser.feedLine(line);
  await wait(50);
  assert.strictEqual(client.calls, 1, "ready 态重复事件不得二次发请求");
  assert.strictEqual(ctrl.getState().status, "ready", "ready 态重复事件应维持 ready");

  // 玩家选牌结束 -> 退出 discover 态
  parser.feedLine(REAL_SEND_CHOICES_LINE);
  assert(ctrl.getState().mode !== "discover", "SendChoices 后应退出 discover 态");
  ctrl.dispose();
}

async function testNormalAndInFlightDuplicate() {
  const snap = mkSnapshot(6);
  const cards = [
    { entityId: 201, cardId: "CS2_024", entityName: "寒冰箭" },
    { entityId: 202, cardId: "CS2_029", entityName: "火球术" },
    { entityId: 203, cardId: "CS2_032", entityName: "烈焰风暴" },
  ];

  // 正常单次发现
  {
    const client = mkStubClient({
      handler: async () => ({
        ok: true,
        status: "ready",
        advice: { pick: 1, cardName: "寒冰箭", reason: "低费解场" },
        latencyMs: 10,
        model: "qwen2.5:7b",
      }),
    });
    const ctrl = new CoachController({
      configStore: mkConfig(true),
      ollamaClient: client,
      discoverDelayMs: 15,
    });
    ctrl.onDiscoverStart({ choiceId: 11, cards, boardSnapshot: snap });
    assert.strictEqual(ctrl.getState().status, "loading", "正常发现先进入 loading");
    await wait(45);
    assert.strictEqual(client.calls, 1, "正常发现应调用 1 次");
    assert.strictEqual(ctrl.getState().status, "ready", "正常发现应收敛到 ready");
    assert.strictEqual(ctrl.getState().pick, 1, "正常发现 pick 应为 1");
    ctrl.onDiscoverEnd();
    assert(ctrl.getState().mode !== "discover", "onDiscoverEnd 后退出 discover");
    ctrl.dispose();
  }

  // 请求已在途时收到重复事件：不取消在途请求、不二次请求
  {
    const deferred = mkDeferred();
    const client = mkStubClient({ handler: () => deferred.promise });
    const ctrl = new CoachController({
      configStore: mkConfig(true),
      ollamaClient: client,
      discoverDelayMs: 5,
    });
    ctrl.onDiscoverStart({ choiceId: 12, cards, boardSnapshot: snap });
    await wait(25);
    assert.strictEqual(client.calls, 1, "请求应已发出并在途");
    const cancelsBeforeDup = client.cancels;

    ctrl.onDiscoverStart({ choiceId: 12, cards, boardSnapshot: snap });
    assert.strictEqual(client.cancels, cancelsBeforeDup, "在途重复事件不得 cancelInFlight");
    assert.strictEqual(client.calls, 1, "在途重复事件不得发起第二次请求");

    deferred.resolve({
      ok: true,
      status: "ready",
      advice: { pick: 3, cardName: "烈焰风暴", reason: "清场返场" },
      latencyMs: 20,
      model: "qwen2.5:7b",
    });
    await wait(15);
    assert.strictEqual(ctrl.getState().status, "ready", "在途任务完成后应变为 ready");
    assert.strictEqual(ctrl.getState().pick, 3, "应保留在途任务结论");
    ctrl.dispose();
  }
}

async function testReplaceDifferentChoiceAndStaleInvalidation() {
  const snap = mkSnapshot(7);
  const cardsA = [
    { entityId: 301, cardId: "CS2_024", entityName: "寒冰箭" },
    { entityId: 302, cardId: "CS2_029", entityName: "火球术" },
    { entityId: 303, cardId: "CS2_032", entityName: "烈焰风暴" },
  ];
  const cardsB = [
    { entityId: 304, cardId: "EX1_277", entityName: "奥术飞弹" },
    { entityId: 305, cardId: "CS2_023", entityName: "奥术智慧" },
    { entityId: 306, cardId: "CS2_022", entityName: "变形术" },
  ];

  // A. 防抖窗口内被不同选择替换：只执行新选择 B，不执行旧选择 A
  {
    const seen = [];
    const client = mkStubClient({
      handler: async (_prompt, opts) => {
        const firstId = opts.candidates && opts.candidates[0] && opts.candidates[0].cardId;
        seen.push(firstId);
        return {
          ok: true,
          status: "ready",
          advice: { pick: 2, cardName: "奥术智慧", reason: "过牌补资源" },
          latencyMs: 8,
          model: "qwen2.5:7b",
        };
      },
    });
    const ctrl = new CoachController({
      configStore: mkConfig(true),
      ollamaClient: client,
      discoverDelayMs: 35,
    });
    ctrl.onDiscoverStart({ choiceId: 21, cards: cardsA, boardSnapshot: snap });
    await wait(10);
    ctrl.onDiscoverStart({ choiceId: 22, cards: cardsB, boardSnapshot: snap });
    await wait(70);
    assert.deepStrictEqual(seen, ["EX1_277"], `防抖内替换应只执行新选择 B（实际 ${JSON.stringify(seen)}）`);
    assert.strictEqual(ctrl.getState().choiceId, 22, "结果应归属新选择 22");
    assert.strictEqual(ctrl.getState().status, "ready", "新选择应收敛到 ready");
    ctrl.dispose();
  }

  // B. 旧选择 A 已在途时被新选择 B 替换：即使旧任务晚到且返回 ok，也不得覆盖 B
  {
    const defA = mkDeferred();
    const defB = mkDeferred();
    const client = mkStubClient({
      handler: (_prompt, opts) => {
        const firstId = opts.candidates && opts.candidates[0] && opts.candidates[0].cardId;
        return firstId === "CS2_024" ? defA.promise : defB.promise;
      },
    });
    const ctrl = new CoachController({
      configStore: mkConfig(true),
      ollamaClient: client,
      discoverDelayMs: 5,
    });
    ctrl.onDiscoverStart({ choiceId: 31, cards: cardsA, boardSnapshot: snap });
    await wait(25);
    assert.strictEqual(client.calls, 1, "旧选择 A 应已在途");

    const cancelsBeforeReplace = client.cancels;
    ctrl.onDiscoverStart({ choiceId: 32, cards: cardsB, boardSnapshot: snap });
    assert(client.cancels > cancelsBeforeReplace, "不同选择替换必须取消旧选择在途请求");
    await wait(25);
    assert.strictEqual(client.calls, 2, "新选择 B 应已发出");

    // 模拟旧任务未返回 cancelled 而是晚到返回 ok
    defA.resolve({
      ok: true,
      status: "ready",
      advice: { pick: 1, cardName: "寒冰箭", reason: "旧任务结果" },
      latencyMs: 30,
      model: "qwen2.5:7b",
    });
    await wait(15);
    assert.strictEqual(ctrl.getState().status, "loading", "失效旧任务结果不得把新选择提前覆盖成 ready");
    assert.strictEqual(ctrl.getState().choiceId, 32, "状态应仍停在新选择 32");

    defB.resolve({
      ok: true,
      status: "ready",
      advice: { pick: 3, cardName: "变形术", reason: "硬解大怪" },
      latencyMs: 15,
      model: "qwen2.5:7b",
    });
    await wait(15);
    const st = ctrl.getState();
    assert.strictEqual(st.status, "ready", "新选择 B 完成后应为 ready");
    assert.strictEqual(st.choiceId, 32, "最终 choiceId 应为 32");
    assert.strictEqual(st.pick, 3, "最终 pick 应为新选择 B 的 3");
    ctrl.dispose();
  }

  // C. 不同选择 B 在途时，切回已命中云端 _discoverLock 缓存的选择 A：B 必须失效且不得覆盖缓存 A
  {
    const prevProvider = process.env.COACH_PROVIDER;
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.COACH_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "AIzaSyTestKeyForDiscoverLockRegression123456789012345";
    try {
      const defB = mkDeferred();
      const cloud = mkStubClient({
        model: "gemini-2.5-flash",
        configured: true,
        handler: async (_prompt, opts) => {
          const firstId = opts.candidates && opts.candidates[0] && opts.candidates[0].cardId;
          if (firstId === "CS2_024") {
            return {
              ok: true,
              status: "ready",
              advice: { pick: 2, cardName: "火球术", reason: "云端直伤" },
              latencyMs: 20,
              model: "gemini-2.5-flash",
            };
          }
          return defB.promise;
        },
      });
      const local = mkStubClient({
        handler: async () => ({ ok: false, status: "offline", latencyMs: 1, model: "qwen2.5:7b" }),
      });
      const ctrl = new CoachController({
        configStore: mkConfig(true),
        ollamaClient: local,
        cloudClient: cloud,
        discoverDelayMs: 5,
      });

      // 1) A 完成并写入 _discoverLock，随后结束
      ctrl.onDiscoverStart({ choiceId: 41, cards: cardsA, boardSnapshot: snap });
      await wait(25);
      assert.strictEqual(ctrl.getState().status, "ready", "A 应先完成云端推荐");
      ctrl.onDiscoverEnd();

      // 2) B 启动并进入在途
      ctrl.onDiscoverStart({ choiceId: 42, cards: cardsB, boardSnapshot: snap });
      await wait(25);
      assert.strictEqual(cloud.calls, 2, "B 应已发出云端请求");
      const cancelsBeforeCacheHit = cloud.cancels;

      // 3) 未结束 B 时重新收到 A（命中 _discoverLock）
      ctrl.onDiscoverStart({ choiceId: 41, cards: cardsA, boardSnapshot: snap });
      assert(cloud.cancels > cancelsBeforeCacheHit, "命中缓存替换不同在途选择时应取消旧在途请求");
      assert.strictEqual(ctrl.getState().status, "ready", "命中缓存应立刻 ready");
      assert.strictEqual(ctrl.getState().choiceId, 41, "应切回缓存选择 41");
      assert.strictEqual(ctrl.getState().locked, true, "应标记 locked=true");

      // 4) B 晚到返回 ok，也不得覆盖 A
      defB.resolve({
        ok: true,
        status: "ready",
        advice: { pick: 1, cardName: "奥术飞弹", reason: "失效旧任务 B" },
        latencyMs: 40,
        model: "gemini-2.5-flash",
      });
      await wait(15);
      assert.strictEqual(ctrl.getState().choiceId, 41, "失效旧任务 B 不得覆盖已命中缓存的 A");
      assert.strictEqual(ctrl.getState().pick, 2, "应保持 A 的 pick=2");
      ctrl.dispose();
    } finally {
      if (prevProvider == null) delete process.env.COACH_PROVIDER;
      else process.env.COACH_PROVIDER = prevProvider;
      if (prevKey == null) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  }
}

async function testInvalidEventDoesNotCancelValidDiscoverDebounce() {
  const snap = mkSnapshot(8);
  const cards = [
    { entityId: 401, cardId: "CS2_024", entityName: "寒冰箭" },
    { entityId: 402, cardId: "CS2_029", entityName: "火球术" },
    { entityId: 403, cardId: "CS2_032", entityName: "烈焰风暴" },
  ];
  const client = mkStubClient({
    handler: async () => ({
      ok: true,
      status: "ready",
      advice: { pick: 1, cardName: "寒冰箭", reason: "稳健解场" },
      latencyMs: 10,
      model: "qwen2.5:7b",
    }),
  });
  const ctrl = new CoachController({
    configStore: mkConfig(true),
    ollamaClient: client,
    discoverDelayMs: 35,
  });
  ctrl.onDiscoverStart({ choiceId: 51, cards, boardSnapshot: snap });
  await wait(10);
  // 非法 1 张牌事件不得取消有效发现防抖
  ctrl.onDiscoverStart({ choiceId: 52, cards: [{ entityId: 499, cardId: "CS2_024", entityName: "寒冰箭" }], boardSnapshot: snap });
  await wait(70);
  assert.strictEqual(client.calls, 1, "非法 1 张牌事件不得打断正在等待防抖的合法发现");
  assert.strictEqual(ctrl.getState().status, "ready", "合法发现仍应正常收敛到 ready");
  ctrl.dispose();
}

module.exports = async function () {
  console.log("\n=== 188. C04 发现三选一重复事件防永久 loading 回归 ===");
  await testRealChainDuplicateDuringDebounce();
  await testNormalAndInFlightDuplicate();
  await testReplaceDifferentChoiceAndStaleInvalidation();
  await testInvalidEventDoesNotCancelValidDiscoverDebounce();
  console.log("[188] 通过!");
};
