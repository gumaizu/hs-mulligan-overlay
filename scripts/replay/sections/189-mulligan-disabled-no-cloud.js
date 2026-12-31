"use strict";

/**
 * 189. R02 回归：关闭 AI 教练（aiCoachEnabled=false）时不得发起起手云请求。
 *
 * 覆盖：
 *   1) 真实调用链 PowerLogParser(sample_first_mulligan.log) -> setupParserEvents
 *      -> CoachController.onMulliganStart -> mulliganCoach.startMulligan：
 *      enabled=false、COACH_PROVIDER=gemini 且已配密钥时：
 *      - 云端起手请求计数严格为 0，不写 gamePlan 锚点，不触发 onMulliganAdvice；
 *      - 本地起手推荐（evaluateMulligan / state.mulliganAdvice）不受影响；
 *   2) 正常启用（enabled=true）时：起手云请求正常发出并写入锚点/回调，本地起手推荐同样正常；
 *   3) 运行期通过 syncConfig() 在启用/关闭之间切换后，关闭态零云请求、恢复开启后正常请求；
 *   4) 手动触发（requestManual）原有语义保留：关闭态不发请求保持 disabled，开启态（含关闭 autoTrigger）正常触发。
 */

const fs = require("fs");
const path = require("path");
const {
  assert,
  PowerLogParser,
  evaluateMulligan,
  FIXTURES_DIR,
  OFFLINE_SAMPLE_DECK,
  mkEmitter,
} = require("../helpers");
const { CoachController } = require("../../../src/main/coachController");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { createWindowRestore } = require("../../../src/main/windowRestore");
const { buildStripData } = require("../../../src/core/slotAdvisor");
const { mergeAiMulligan } = require("../../../src/core/planCoach");

const FAKE_GEMINI_KEY = "AIzaSyTestKeyForR02RegressionCheck12345";
const SAMPLE_FIRST_LINES = fs
  .readFileSync(path.join(FIXTURES_DIR, "sample_first_mulligan.log"), "utf8")
  .split(/\r?\n/)
  .filter(Boolean);
const MULLIGAN_START_LINES = SAMPLE_FIRST_LINES.slice(
  0,
  SAMPLE_FIRST_LINES.findIndex((l) => l.includes("SendChoices"))
);

async function withGeminiEnv(fn) {
  const saved = {
    COACH_PROVIDER: process.env.COACH_PROVIDER,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    COACH_BASE_URL: process.env.COACH_BASE_URL,
    HS_EDITION: process.env.HS_EDITION,
  };
  process.env.COACH_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  delete process.env.COACH_BASE_URL;
  process.env.HS_EDITION = "pro";
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function mkMutableConfig({ enabled = true, autoTrigger = true } = {}) {
  const raw = {
    aiCoachEnabled: enabled,
    aiCoachAutoTrigger: autoTrigger,
    aiCoachModel: "qwen2.5:7b",
    trackerEnabled: true,
  };
  return {
    raw,
    get: (k) => raw[k],
    getAll: () => ({ ...raw }),
  };
}

function mkStubClients() {
  const counts = { mulligan: 0, cloudPlay: 0, localPlay: 0 };
  const stubOllama = {
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen2.5:7b",
    configure() {},
    cancelInFlight() {},
    async generateCoachAdvice() {
      counts.localPlay += 1;
      return {
        ok: true,
        status: "ready",
        advice: { pick: "A", steps: ["出 石头护手"], reason: "本地保底" },
        latencyMs: 10,
        model: "qwen2.5:7b",
      };
    },
  };
  const stubCloud = {
    configured: true,
    configure() {},
    cancelInFlight() {},
    async generateCoachAdvice() {
      counts.cloudPlay += 1;
      return {
        ok: true,
        status: "ready",
        advice: { pick: "A", steps: ["出 石头护手"], reason: "云端裁决" },
        latencyMs: 25,
        model: "gemini-4-hydrogen",
      };
    },
    async generateMulliganAdvice() {
      counts.mulligan += 1;
      return {
        ok: true,
        status: "ready",
        advice: {
          cards: [{ slot: 1, keep: true, reason: "1费站场" }],
          anchor: "稳住前期节奏",
          triggers: ["对手下关键牌"],
        },
        latencyMs: 30,
        model: "gemini-4-hydrogen",
      };
    },
  };
  const stubMulligan = {
    configured: true,
    configure() {},
    cancelInFlight() {},
    async generateMulliganAdvice() {
      counts.mulligan += 1;
      return {
        ok: true,
        status: "ready",
        advice: {
          cards: [{ slot: 1, keep: true, reason: "1费站场" }],
          anchor: "留1费护手稳节奏",
          triggers: ["对手5费爆发"],
        },
        latencyMs: 28,
        model: "gemini-4-hydrogen",
      };
    },
  };
  return { counts, stubOllama, stubCloud, stubMulligan };
}

function buildRealChainHarness({ enabled, autoTrigger = true, userDataDir = "" }) {
  const parser = new PowerLogParser();
  const configStore = mkMutableConfig({ enabled, autoTrigger });
  const { counts, stubOllama, stubCloud, stubMulligan } = mkStubClients();
  const mulliganCallbacks = [];
  const ctrl = new CoachController({
    configStore,
    ollamaClient: stubOllama,
    cloudClient: stubCloud,
    mulliganClient: stubMulligan,
    userDataDir,
    onMulliganAdvice: (advice) => {
      state.mulliganAi = advice;
      mulliganCallbacks.push(advice);
    },
    autoDelayMs: 5,
    handDelayMs: 5,
  });

  const state = {
    parser,
    decksParser: mkEmitter(),
    trackerEngine: { setInitialDeckFromCode: () => {} },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [OFFLINE_SAMPLE_DECK] },
    configStore,
    windowManager: {
      setMatchActive: () => {},
      showTrackers: () => {},
      hideTrackers: () => {},
    },
    coachController: ctrl,
    matchHistory: { recordMatch: () => {} },
    cardTextIndex: new Map(),
    watcher: { isCatchup: false },
    selectedDeckFull: OFFLINE_SAMPLE_DECK,
    autoMatch: null,
    gameSeq: 0,
    lastOppArchetype: "",
    manualDeckOverrideInGame: false,
    recentDecksLogMatch: null,
    pendingDecksLogPayload: null,
    mulliganAdvice: null,
    mulliganAi: null,
  };

  let localRecomputeCalls = 0;
  function recomputeMulliganAdvice() {
    localRecomputeCalls += 1;
    const game = state.parser.getState();
    if (game.phase === "MULLIGAN" && game.mulliganCards.length > 0) {
      state.mulliganAdvice = evaluateMulligan({
        deck: state.selectedDeckFull,
        opponentClassZh: game.opponentClassZh,
        isCoin: Boolean(game.isCoin),
        handCards: game.mulliganCards,
        cardIdIndex: state.dataClient.cardIdIndex,
      });
    } else {
      state.mulliganAdvice = null;
    }
  }

  setupParserEvents({
    state,
    applyDecksLogMatch: () => Promise.resolve(),
    flushTrackerPush: () => {},
    scheduleTrackerPush: () => {},
    recomputeMulliganAdvice,
    syncSlotStrip: () => {},
    pushPanelState: () => {},
    maybeApplyPowerFallback: () => Promise.resolve(false),
    buildTrackerState: () => ({}),
    buildTacticalState: () => ({}),
  });

  return {
    parser,
    state,
    ctrl,
    configStore,
    counts,
    mulliganCallbacks,
    getLocalRecomputeCalls: () => localRecomputeCalls,
  };
}

async function testDisabledZeroCloudAndLocalPreserved() {
  const h = buildRealChainHarness({ enabled: false });
  const cfg = h.ctrl._readConfig();
  assert.strictEqual(cfg.enabled, false, "前置条件：aiCoachEnabled=false 时 enabled 应为 false");
  assert.strictEqual(cfg.provider.provider, "gemini", "前置条件：provider 应为 gemini");
  assert.strictEqual(cfg.provider.configured, true, "前置条件：云端密钥应已配置");

  for (const line of MULLIGAN_START_LINES) h.parser.feedLine(line);
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 20));

  assert.strictEqual(
    h.counts.mulligan,
    0,
    `R02: 关闭 AI 教练后不得发起起手云请求（实际发起 ${h.counts.mulligan} 次）`
  );
  assert.strictEqual(h.mulliganCallbacks.length, 0, "关闭 AI 教练后不应触发 onMulliganAdvice");
  assert.strictEqual(h.ctrl.gamePlan.snapshot().anchor, "", "关闭 AI 教练后不应写入云端锚点");
  assert.strictEqual(h.ctrl.getState().status, "disabled", "教练状态应保持 disabled");

  // 本地起手推荐不受影响
  assert(h.getLocalRecomputeCalls() >= 1, "mulligan:start 应照常触发本地留牌重算");
  assert(
    h.state.mulliganAdvice && Array.isArray(h.state.mulliganAdvice.cards),
    "关闭 AI 教练时本地起手推荐仍应生成"
  );
  assert.strictEqual(h.state.mulliganAdvice.cards.length, 3, "本地起手推荐应完整覆盖 3 张起手牌");
  assert.strictEqual(
    h.state.mulliganAdvice.cards[0].verdict && h.state.mulliganAdvice.cards[0].verdict.code,
    "strong_keep",
    "石头护手本地建议应保持 strong_keep"
  );
  h.ctrl.dispose();
}

async function testEnabledNormalCloudAndLocalPreserved() {
  const h = buildRealChainHarness({ enabled: true });
  for (const line of MULLIGAN_START_LINES) h.parser.feedLine(line);
  if (h.ctrl._mulliganTask) await h.ctrl._mulliganTask;
  await new Promise((r) => setTimeout(r, 20));

  assert.strictEqual(
    h.counts.mulligan,
    1,
    `开启 AI 教练时应正常发起 1 次起手云请求（实际 ${h.counts.mulligan} 次）`
  );
  assert.strictEqual(h.mulliganCallbacks.length, 1, "开启 AI 教练时应收到 1 次 onMulliganAdvice 回调");
  assert.strictEqual(h.ctrl.gamePlan.snapshot().anchor, "留1费护手稳节奏", "开启时应写入云端锚点");
  assert(
    h.state.mulliganAdvice && Array.isArray(h.state.mulliganAdvice.cards),
    "开启时本地起手推荐应正常生成"
  );
  assert.strictEqual(h.state.mulliganAdvice.cards.length, 3, "开启时本地起手推荐应包含 3 张牌");
  assert.strictEqual(
    h.state.mulliganAdvice.cards[0].verdict && h.state.mulliganAdvice.cards[0].verdict.code,
    "strong_keep",
    "开启时石头护手本地建议应保持 strong_keep"
  );
  h.ctrl.dispose();
}

async function testRuntimeToggleAndManualTriggerSemantics() {
  const h = buildRealChainHarness({ enabled: true, autoTrigger: false });

  // 1) 运行期关闭 AI 教练 -> 下一局起手零云请求
  h.configStore.raw.aiCoachEnabled = false;
  h.ctrl.syncConfig();
  assert.strictEqual(h.ctrl.getState().status, "disabled", "关闭后 syncConfig 应切到 disabled");
  for (const line of MULLIGAN_START_LINES) h.parser.feedLine(line);
  await new Promise((r) => setTimeout(r, 15));
  assert.strictEqual(h.counts.mulligan, 0, "运行期关闭后新开局起手应零云请求");

  // 关闭态下手动触发不发请求
  const playableCtx = {
    boardSnapshot: {
      active: true,
      isMyTurn: true,
      turn: 3,
      displayTurn: 2,
      mana: { avail: 2, max: 2 },
      me: {
        hp: 30,
        armor: 0,
        handCount: 1,
        hand: [{ id: 14, cardId: "BE_558", name: "石头护手", cost: 1, type: "S" }],
        minions: [],
      },
      opp: { hp: 30, armor: 0, handCount: 3, minions: [], secrets: [], playedCards: [] },
    },
    tactical: { active: true, isMyTurn: true, actions: [{ kind: "play", cardId: "BE_558", name: "石头护手" }] },
  };
  h.ctrl.onBoardUpdate(playableCtx);
  const disabledManual = await h.ctrl.requestManual();
  assert.strictEqual(disabledManual.status, "disabled", "关闭态下 requestManual 应保持 disabled");
  assert.strictEqual(h.counts.cloudPlay, 0, "关闭态下 requestManual 不得发云端出牌请求");

  // 2) 运行期重新开启（保持 autoTrigger=false）-> 手动触发与起手云请求均恢复正常
  h.configStore.raw.aiCoachEnabled = true;
  h.ctrl.syncConfig();
  h.ctrl.onBoardUpdate(playableCtx);
  await new Promise((r) => setTimeout(r, 15));
  assert.strictEqual(h.counts.cloudPlay, 0, "autoTrigger=false 时 onBoardUpdate 不自动发起云请求");
  const enabledManual = await h.ctrl.requestManual();
  assert.strictEqual(enabledManual.status, "ready", "开启态下 requestManual 应正常收敛为 ready");
  assert.strictEqual(h.counts.cloudPlay, 1, "开启态下 requestManual 应正常触发 1 次云端出牌请求");

  // 重置并再次触发起手 -> 恢复起手云请求
  h.parser.reset();
  for (const line of MULLIGAN_START_LINES) h.parser.feedLine(line);
  if (h.ctrl._mulliganTask) await h.ctrl._mulliganTask;
  assert.strictEqual(h.counts.mulligan, 1, "重新开启后起手云请求应恢复正常（1 次）");
  h.ctrl.dispose();
}

async function testB07(userDataDir) {
  function start() {
    const h = buildRealChainHarness({ enabled: true, userDataDir });
    const pending = [];
    h.ctrl.mulliganClient.generateMulliganAdvice = () =>
      new Promise((resolve) => pending.push((anchor) => resolve({
        ok: true,
        advice: { anchor, cards: [{ slot: 1, keep: true, reason: anchor }] },
      })));
    for (const line of MULLIGAN_START_LINES) h.parser.feedLine(line);
    assert.strictEqual(pending.length, 1);
    const { resolveSlotStripData } = createWindowRestore({ state: h.state, buildStripData });
    return { ...h, pending, task: h.ctrl._mulliganTask, strip: resolveSlotStripData };
  }

  for (const [name, change] of [
    ["场景先切竞技场", h => { h.state.sceneSync = { isArenaMatch: () => true }; }],
    ["局序变化", h => { h.state.gameSeq++; }],
    ["选择变化", h => { h.parser.mulliganChoiceId++; }],
    ["阶段变化", h => { h.parser.phase = "IN_GAME"; }],
    ["确认换牌", h => h.parser.feedLine(SAMPLE_FIRST_LINES[MULLIGAN_START_LINES.length])],
    ["兼容退局事件", h => h.parser.emit("game:over")],
    ["槽位变化", h => { h.parser.mulliganCards[0].zonePos = 4; }],
    ["实体重复", h => { h.parser.mulliganCards[1].entityId = h.parser.mulliganCards[0].entityId; }],
    ["同名牌换位", h => {
      const cards = h.parser.mulliganCards;
      assert.strictEqual(cards[0].cardId, cards[1].cardId);
      assert.notStrictEqual(cards[0].entityId, cards[1].entityId);
      [cards[0], cards[1]] = [cards[1], cards[0]];
    }],
    ["同槽换实体", h => { h.parser.mulliganCards[0].entityId += 100; }],
    ["同实体换牌", h => { h.parser.mulliganCards[0].cardId = "OTHER"; }],
    ["关闭教练", h => { h.configStore.raw.aiCoachEnabled = false; h.ctrl.syncConfig(); }],
  ]) {
    const h = start();
    change(h);
    h.pending[0]("旧建议");
    assert.strictEqual(await h.task, null, name);
    assert.strictEqual(h.ctrl.gamePlan.snapshot().anchor, "", name);
    assert.strictEqual(h.mulliganCallbacks.length, 0, name);
    assert.strictEqual(h.state.mulliganAi, null, name);
    h.ctrl.dispose();
  }

  const h = start();
  h.parser.reset();
  for (const line of MULLIGAN_START_LINES) h.parser.feedLine(line);
  const next = h.ctrl._mulliganTask;
  assert.strictEqual(h.pending.length, 2);
  h.pending[0]("上局");
  assert.strictEqual(await h.task, null);
  assert.strictEqual(h.ctrl.gamePlan.snapshot().anchor, "");
  h.parser.emit("mulligan:start", h.parser.getState());
  assert.strictEqual(h.pending.length, 2, "上局 finally 不得解除新局去重");
  h.pending[1]("本局");
  await next;
  assert.strictEqual(h.ctrl.gamePlan.snapshot().anchor, "本局");
  assert.strictEqual(h.mulliganCallbacks.length, 1);
  assert.strictEqual(h.strip().slots[0].ref, "本局");
  const { mulliganAdvice: local, mulliganAi: ai } = h.state;
  const swapped = { ...local.cards[0], entityId: local.cards[1].entityId };
  assert.strictEqual(mergeAiMulligan({ cards: [swapped] }, ai).cards[0].ai, undefined);
  const arena = (mulliganAdvice) => buildStripData({ kind: "mulligan", isArena: true, mulliganAdvice });
  h.state.isArenaMatch = true;
  assert.deepStrictEqual(h.strip(), arena(local), "已提交的标准建议也不得带入竞技场");
  assert.deepStrictEqual(arena(mergeAiMulligan(local, ai)), arena(local), "竞技场评级、徽章、理由完整保留");
  h.ctrl.dispose();

  const race = start();
  race.state.isArenaMatch = true;
  race.parser.emit("mulligan:start", race.parser.getState());
  assert.strictEqual(race.pending.length, 2, "不同模式不得复用在途请求");
  race.pending[1]("竞技场");
  await race.ctrl._mulliganTask;
  race.pending[0]("标准");
  assert.strictEqual(await race.task, null);
  assert.strictEqual(race.mulliganCallbacks.length, 1);
  assert.strictEqual(race.ctrl.gamePlan.snapshot().anchor, "竞技场");
  assert.strictEqual(race.strip().slots[0].ref, "竞技场");
  race.state.isArenaMatch = false;
  assert.deepStrictEqual(race.strip(), buildStripData({ kind: "mulligan", mulliganAdvice: race.state.mulliganAdvice }));
  race.ctrl.dispose();
}

module.exports = async function testMulliganDisabledNoCloud() {
  console.log("\n=== 189. R02 关闭 AI 教练后起手零云请求回归 ===");
  await withGeminiEnv(async () => {
    await testDisabledZeroCloudAndLocalPreserved();
    await testEnabledNormalCloudAndLocalPreserved();
    await testRuntimeToggleAndManualTriggerSemantics();
    const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "hs-b07-"));
    try {
      await testB07(tmp);
      console.log("  [PASS] B07 起手迟到回包 / 对局、模式、选择、实体、开关隔离 / 竞技场评级");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
  console.log("  [PASS] 关闭态起手零云请求 / 本地留牌保留 / 开启态与运行期切换正常 / 手动触发语义不变");
};
