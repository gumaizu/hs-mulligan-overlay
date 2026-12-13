"use strict";

const { assert, PowerLogParser, DataClient } = require("../helpers");
const {
  MAX_DISCOVER_PROMPT_CHARS,
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
} = require("../../../src/core/discoverCoach");
const { createDataSync } = require("../../../src/main/dataSync");

/**
 * 57. P1 起手贴牌条「无数据」+ P2 发现上下文补齐（来源牌 / 实时费用 / 剩余法力 / 手牌）。
 *
 * P1：DataClient 必须接受注入的自定义 fetch（运行时是 Electron net.fetch，单测是桩）；
 *      后台线上同步完成后若处于换牌/对局，必须重算留牌并刷新贴牌条。
 * P2：发现 Prompt 必须带来源牌效果文本、候选实时费用（0 费不丢）、剩余可用法力与当前手牌。
 */

// 发现块：Source 行带触发牌的 id/cardId，用来验证来源牌透传。
const DISCOVER_LINES = [
  "D 00:19:37.0796845 GameState.DebugPrintEntityChoices() - id=6 Player=PlayerOne#1234 TaskList=152 ChoiceType=GENERAL CountMin=1 CountMax=1",
  "D 00:19:37.0796845 GameState.DebugPrintEntityChoices() -   Source=[entityName=淹没的地图 id=96 zone=PLAY zonePos=0 cardId=TLC_442 player=2]",
  "D 00:19:37.0796845 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=鱼人木乃伊 id=116 zone=SETASIDE zonePos=0 cardId=CORE_ULD_723 player=2]",
  "D 00:19:37.0796845 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=啮齿绿鳍鱼人 id=115 zone=SETASIDE zonePos=0 cardId=EDR_999 player=2]",
  "D 00:19:37.0796845 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=鱼人猎潮者 id=114 zone=SETASIDE zonePos=0 cardId=CORE_EX1_506 player=2]",
  "D 00:19:37.0796845 ChoiceCardMgr.WaitThenShowChoices() - id=6 WAIT for taskList 152",
];

function makeIndexBody(decks) {
  return `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify({ 卡组列表: decks, 数据更新时间: "2026-12-14" })};`;
}

async function testSourceCardPassthrough() {
  const parser = new PowerLogParser();
  const starts = [];
  parser.on("choice:start", (p) => starts.push(p));
  for (const line of DISCOVER_LINES) parser.feedLine(line);

  assert(starts.length === 1, "发现块应触发一次 choice:start");
  const src = starts[0].source;
  assert(src && src.sourceCardId === "TLC_442", "来源牌 cardId 必须透传（淹没的地图=TLC_442）");
  assert(src.sourceEntityId === 96, "来源牌 entityId 必须透传（96）");
  assert(src.sourceEntityName === "淹没的地图", "来源牌中文名必须透传");
  console.log("  [PASS] 发现来源牌 id/cardId/中文名随 choice:start 透传");
}

function testDataClientFetchInjection() {
  const seen = [];
  const client = new DataClient({
    origin: "https://hs-mulligan.pages.dev",
    timeoutMs: 1000,
    retries: 0,
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.includes("mulligan_index")) {
        return {
          status: 200,
          ok: true,
          headers: { get: () => null },
          text: async () => makeIndexBody([{ 卡组代码: "AAE", 卡组原型: "测试法" }]),
        };
      }
      if (url.includes("dbf-map")) {
        return {
          status: 200,
          ok: true,
          headers: { get: () => null },
          text: async () => JSON.stringify({ 1: ["CS2_029", "火球术", 4, "S"] }),
        };
      }
      return { status: 404, ok: false, headers: { get: () => null }, text: async () => "" };
    },
  });

  return (async () => {
    const idx = await client.loadIndex();
    const dbf = await client.loadDbfMap();
    assert(seen.some((u) => u.includes("mulligan_index")), "loadIndex 必须走注入的自定义 fetch");
    assert(seen.some((u) => u.includes("dbf-map")), "loadDbfMap 必须走注入的自定义 fetch");
    assert(idx.decks.length === 1, "注入 fetch 后应解析出 1 套卡组");
    assert(dbf.size === 1, "注入 fetch 后 dbf 索引应有 1 项");

    // 网络错误码：fetch 抛错时 loadIndex 必须把底层 code 暴露出来，不能吞成「无数据」。
    const broken = new DataClient({
      origin: "https://hs-mulligan.pages.dev",
      timeoutMs: 1000,
      retries: 0,
      fetchImpl: async () => {
        const e = new Error("connect ECONNREFUSED");
        e.code = "ECONNREFUSED";
        throw e;
      },
    });
    let threw = null;
    try {
      await broken.loadIndex();
    } catch (e) {
      threw = e;
    }
    assert(threw && String(threw.message).includes("ECONNREFUSED"), "网络失败必须带错误码抛出");
    console.log("  [PASS] DataClient 注入自定义 fetch + 网络错误码透出");
  })();
}

async function testAsyncSyncRecompute() {
  const logs = [];
  let evaluateCalls = 0;
  let pushCalls = 0;
  const deck = { 卡组代码: "AAE", 卡组原型: "测试法", 职业: "法师" };
  const state = {
    parser: {
      getState: () => ({
        phase: "MULLIGAN",
        mulliganCards: [{ cardId: "CS2_029", entityId: 1, name: "火球术" }],
        opponentClassZh: "法师",
        isCoin: false,
      }),
    },
    dataClient: {
      decks: [deck],
      decksByCode: new Map([["AAE", deck]]),
      cardIdIndex: new Map(),
      dbfIdIndex: new Map(),
      loadIndex: async () => ({
        decks: [deck],
        syncedAt: "2026-12-14",
        dataUpdatedAt: "2026-12-14",
        source: "remote",
        fromCache: false,
        localFile: null,
        remoteError: null,
        localError: null,
      }),
      loadDbfMap: async () => ({ size: 1 }),
      getDeckFull: async (code) => state.dataClient.decksByCode.get(code),
    },
    configStore: { get: () => null, set: () => {} },
    trackerEngine: { setInitialDeckFromCode: () => {} },
    pendingDecksLogPayload: null,
    manualDeckOverrideInGame: false,
    selectedDeckFull: null,
    cardTextIndex: null,
    cardBaseStats: null,
    playbooks: [],
    dataStatus: {},
    mulliganAdvice: null,
    deckProfile: null,
    deckOverview: null,
  };
  const ds = createDataSync({
    state,
    evaluateMulligan: () => {
      evaluateCalls += 1;
      return { cards: [{ name: "火球术", verdict: { label: "留" } }] };
    },
    getDeckOverviewTips: () => [],
    buildDeckProfile: () => ({}),
    findPlaybook: () => null,
    pushPanelState: () => {
      pushCalls += 1;
    },
    flushTrackerPush: () => {},
    applyDecksLogMatch: async () => true,
    diag: (reason) => logs.push(reason),
  });

  await ds.loadOnlineData({ force: false });

  assert(state.selectedDeckFull === deck, "同步后应选中卡组");
  assert(evaluateCalls >= 1, "后台同步完成后必须触发留牌重算");
  assert(pushCalls >= 1, "重算后必须刷新贴牌条 UI");
  assert(state.mulliganAdvice && state.mulliganAdvice.cards.length === 1, "mulliganAdvice 应被填充");
  assert(logs.includes("index-loaded"), "应打印 index-loaded 诊断");
  assert(logs.includes("refresh"), "应打印 refresh 诊断");

  // 卡组未匹配：pendingDecksLogPayload 存在但 applyDecksLogMatch 返回 false，必须打印并仍刷新。
  logs.length = 0;
  state.pendingDecksLogPayload = { code: "ZZZ", name: "任务法" };
  const ds2 = createDataSync({
    state,
    evaluateMulligan: () => ({ cards: [] }),
    getDeckOverviewTips: () => [],
    buildDeckProfile: () => ({}),
    findPlaybook: () => null,
    pushPanelState: () => {},
    flushTrackerPush: () => {},
    applyDecksLogMatch: async () => false,
    diag: (reason) => logs.push(reason),
  });
  await ds2.loadOnlineData({ force: false });
  assert(logs.includes("deck-not-matched"), "卡组未匹配必须打印 deck-not-matched 诊断");
  assert(logs.includes("refresh"), "卡组未匹配时仍必须重算刷新贴牌条");
  console.log("  [PASS] 异步同步后重算留牌 + 卡组未匹配诊断与刷新");
}

function testDiscoverPromptContext() {
  const cardIdIndex = new Map([
    ["CS2_029", { name: "火球术", cost: 4, type: "S" }],
    ["CS2_024", { name: "寒冰箭", cost: 2, type: "S" }],
    ["X_DISC", { name: "减费法术", cost: 1, type: "S" }],
  ]);
  // 候选带实体：X_DISC 实时 0 费（原 1 费），验证 0 费不被当缺失。
  const entities = new Map([[501, { cost: 0, cardType: "SPELL" }]]);
  const candidates = enrichDiscoverCandidates(
    [
      { entityId: 501, cardId: "X_DISC" },
      { cardId: "CS2_024" },
      { cardId: "CS2_029" },
    ],
    { cardIdIndex, entities }
  );
  assert(candidates[0].cost === 0, "0 费候选必须保留为 0（不能回退静态原费）");
  assert(candidates[0].costLabel === "0费(原1费)", "0 费减费候选必须标注原费");

  const boardSnapshot = {
    active: true,
    displayTurn: 5,
    turn: 5,
    isMyTurn: true,
    mana: { avail: 3, max: 5, used: 2 },
    me: {
      hp: 28,
      armor: 0,
      handCount: 2,
      minions: [],
      hand: [
        { name: "膨水鳐", cost: 0 },
        { name: "火球术", cost: 4 },
      ],
    },
    opp: { hp: 30, armor: 0, classZh: "法师", minions: [] },
  };
  const cardTextIndex = new Map([
    ["TLC_442", "<b>战吼：发现一张法术牌并置于你的牌库顶，其法力值消耗减少（2）点。</b>"],
  ]);

  const prompt = buildDiscoverPrompt({
    boardSnapshot,
    candidates,
    source: { sourceCardId: "TLC_442", sourceEntityId: 96, sourceEntityName: "线圈携载机" },
    cardTextIndex,
    deckName: "测试法",
  });

  assert(prompt.includes("【发现来源】线圈携载机"), "Prompt 必须包含来源牌中文名");
  assert(prompt.includes("发现一张法术牌"), "Prompt 必须包含来源牌效果文本");
  assert(prompt.includes("0费(原1费)"), "Prompt 候选必须标注 0 费减费原费");
  assert(prompt.includes("【本回合剩余可用法力 3/5】"), "Prompt 必须标注剩余可用法力 X/Y（5-2=3）");
  assert(prompt.includes("膨水鳐(0费)"), "Prompt 必须列出手牌并带实时费用（含 0 费）");
  assert(prompt.includes("火球术(4费)"), "Prompt 必须列出手牌并带实时费用");
  assert(prompt.length <= MAX_DISCOVER_PROMPT_CHARS, `Prompt 不得超预算，实际 ${prompt.length}`);
  console.log("  [PASS] 发现 Prompt 含来源牌效果 / 0 费候选 / 剩余法力 / 手牌清单");
}

module.exports = async function testP1P2Fixes() {
  console.log("\n=== 57. P1 贴牌条无数据 + P2 发现上下文补齐 ===");
  await testSourceCardPassthrough();
  await testDataClientFetchInjection();
  await testAsyncSyncRecompute();
  testDiscoverPromptContext();
};
