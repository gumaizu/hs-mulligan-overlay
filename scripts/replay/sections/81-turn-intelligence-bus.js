"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { archetypes } = require("../../../src/core/standardDeckArchetypes");
const { createSecretTracker, addEnemySecret, recordPlayerAction } = require("../../../src/core/secretTracker");
const { buildTurnIntelligence, createTurnIntelligenceCache } = require("../../../src/core/turnIntelligence");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const runner = require("../index");

// 81. 阶段二：统一单帧战术情报总线聚合 / 同帧缓存 / 三条下游消费链路一致性。
const CORE_DIR = path.join(__dirname, "../../../src/core");
const MAIN_DIR = path.join(__dirname, "../../../src/main");
const PLAYED = [...archetypes.find((a) => a.id === "std09").cards]
  .slice(0, 4)
  .map(([cardId]) => ({ cardId, count: 2 }));

const board = () => ({
  active: true, isMyTurn: true, turn: 6, displayTurn: 6,
  mana: { avail: 6, max: 6, oppMax: 6 },
  me: {
    hp: 30, armor: 0, rem: 1, handCount: 1,
    hand: [{ id: "h1", entityId: 1, cardId: "CS2_182", name: "小兵", cost: 1, type: "M", atk: 1, hp: 2 }],
    minions: [{ id: "m1", cardId: "CS2_182", name: "小兵", atk: 6, hp: 6, rem: 1, canHitFace: true }],
  },
  opp: {
    classZh: "术士", hp: 6, armor: 0, weapon: null,
    minions: [{ id: "d1", cardId: "BE_861", name: "晶石魔像", atk: 5, hp: 5 }],
    secretCount: 1, secretHints: ["爆炸陷阱", "冰冻陷阱"],
  },
});

const metrics = (over = {}) => ({
  oppHp: 6, meHp: 30, oppBoardAtk: 0, meBoardAtk: 6,
  oppMinions: 0, meMinions: 1, lethal: false, ...over,
});

function rawCandidates() {
  return [
    {
      id: "greed", label: "贪解场", score: 70,
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }], metrics: metrics(),
    },
    {
      id: "safe", label: "留场", score: 50, plays: [],
      metrics: metrics({ oppMinions: 1, oppBoardAtk: 5 }),
    },
  ];
}

// 追踪状态：猎人挂奥秘后我方打脸未触发 → 爆炸/冰冻等已从候选池排除。
function narrowedSecrets() {
  const st = createSecretTracker();
  addEnemySecret(st, { entityId: "s1", classEnum: "HUNTER", cost: 2 });
  recordPlayerAction(st, "attack_hero");
  return st;
}

function busContext(secretState = narrowedSecrets()) {
  return {
    oppClass: "术士", oppPlayed: PLAYED, oppMaxMana: 6,
    secretState, rawCandidates: rawCandidates(),
    cardTextIndex: new Map(), oppNextMana: 7,
  };
}

function testSizesAndDiscovery() {
  const size = (p) => fs.statSync(p).size;
  assert(size(path.join(CORE_DIR, "turnIntelligence.js")) <= 9500, "总线应 <= 9500 B");
  assert(size(path.join(MAIN_DIR, "trackerPush.js")) <= 12000, "trackerPush 应 <= 12000 B");
  assert(size(path.join(MAIN_DIR, "freePlanCoach.js")) <= 10955, "freePlanCoach 不应膨胀");
  assert(size(path.join(CORE_DIR, "promptContextPacker.js")) <= 13600, "promptContextPacker 应 <= 13600 B");
  for (const [dir, file] of [
    [CORE_DIR, "turnIntelligence.js"], [MAIN_DIR, "trackerPush.js"],
    [MAIN_DIR, "freePlanCoach.js"], [CORE_DIR, "promptContextPacker.js"],
  ]) {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${file} 不应依赖 electron`);
  }
  const files = runner.listSections();
  assert(files.some((f) => f.startsWith("81-")), "第 81 节未被自动发现");
  assert(runner.selectSections(files, ["81"]).some((f) => f.startsWith("81-")), "按节号过滤失败");
  console.log("  [PASS] 体积 / 零 Electron / 自动发现");
}

function testAggregation() {
  const intel = buildTurnIntelligence(board(), { ...busContext(), cache: createTurnIntelligenceCache() });
  assert.strictEqual(intel.oppDeck.topArchetype.name, "动物园术");
  assert(intel.oppDeck.confidence >= 0.4 && intel.oppDeck.summary.includes("动物园术"));
  assert(intel.oppDeck.remainingKeyCards.length > 0, "应给出剩余关键牌");

  assert.strictEqual(intel.secrets.count, 1);
  assert(intel.secrets.candidates.includes("狙击"), "收敛名单应保留未触发奥秘");
  assert(!intel.secrets.candidates.includes("爆炸陷阱"), "打脸未触发应排除爆炸陷阱");
  assert(intel.secrets.probeOrder.length > 0 && intel.secrets.hint.includes("探"), "缺探测顺序建议");
  assert(intel.secrets.summary.includes("敌有1奥秘"), "快照/追踪摘要应归一化");

  assert(intel.lethal && intel.lethal.lethal === true, "6 攻随从应算出必杀");
  assert(intel.lethal.hasEnemySecret === true, "有未破奥秘必须附标记");
  assert(intel.lethal.secretProbeHint.includes("未破奥秘"), "必杀应附探测提醒");

  assert.strictEqual(intel.candidates.length, 2);
  assert.strictEqual(intel.candidates[0].id, "greed");
  assert.strictEqual(intel.candidates[0].horizonDelta, -10, "复生未清应扣残值");
  assert(intel.candidates[0].horizonRisk.includes("复生未清"), "应带亡语/复生标签");
  assert.strictEqual(intel.candidates[0].score, 60);
  assert.strictEqual(intel.candidates[0].scoreDelta, 0);
  assert.strictEqual(intel.candidates[1].scoreDelta, -10);
  assert.strictEqual(intel.meta.cacheHit, false, "首次应实算");
  assert(typeof intel.meta.fingerprint === "string" && intel.meta.fingerprint.includes("术士"));
  console.log("  [PASS] 总线一次性聚合构筑 / 奥秘 / 必杀 / horizonDelta 候选");
}

function testCacheAndReset() {
  const cache = createTurnIntelligenceCache();
  const a = cache.build(board(), busContext());
  const b = buildTurnIntelligence(board(), { ...busContext(), cache });
  assert.strictEqual(a.meta.cacheHit, false);
  assert.strictEqual(b.meta.cacheHit, true, "同帧二次应命中缓存");
  assert.strictEqual(a.meta.fingerprint, b.meta.fingerprint);
  assert.deepStrictEqual(b.oppDeck, a.oppDeck);
  assert.deepStrictEqual(b.secrets, a.secrets);
  assert.deepStrictEqual(b.candidates, a.candidates);
  assert.strictEqual(cache.size, 1);

  const changed = board();
  changed.mana.avail = 7;
  assert.strictEqual(cache.build(changed, busContext()).meta.cacheHit, false, "法力变化必须重算");
  cache.reset();
  assert.strictEqual(cache.size, 0, "reset 应清空缓存");
  assert.strictEqual(cache.build(board(), busContext()).meta.cacheHit, false, "清空后应重新计算");
  console.log("  [PASS] 同帧缓存命中 / 盘面变化失效 / 新局 reset 清空");
}

function testArenaCache() {
  const cache = createTurnIntelligenceCache();
  const ctx = { ...busContext(), myClass: "术士", myPlayed: PLAYED };
  const standard = cache.build(board(), ctx);
  assert.strictEqual(standard.oppDeck.topArchetype.name, "动物园术");
  assert.strictEqual(standard.myDeck.sourceMode, "archetype");
  const player = { deckCount: 35, cards: [{ cardId: "BE_009", inDeckCount: 2 }] };
  const arena = { ...ctx, isArena: true, trackerSnapshot: { player } };
  const a = cache.build(board(), arena);
  assert(!a.meta.cacheHit && a.oppDeck === null);
  assert(a.lethal.lethal && a.secrets.count === 1 && a.candidates.length === 2 && a.burnClock);
  assert.strictEqual(a.myDeck.archetypeName, "");
  assert.strictEqual(a.myDeck.cards[0].nextDrawPct, 5.7);
  assert(cache.build(board(), arena).meta.cacheHit);
  player.cards[0].inDeckCount = 1;
  const b = cache.build(board(), { ...ctx, trackerSnapshot: { player, isArena: true } });
  assert(!b.meta.cacheHit && b.oppDeck === null && b.myDeck.cards[0].nextDrawPct === 2.9);
  for (let n = 34; n >= 30; n--) {
    player.deckCount = n;
    assert.strictEqual(cache.build(board(), arena).myDeck.remainingTotal, n);
  }
  const back = cache.build(board(), ctx);
  assert(back.meta.cacheHit && back.oppDeck === standard.oppDeck, "竞技场帧不挤掉标准缓存");
  cache.reset();
  assert.strictEqual(cache.size, 0);
  assert(!cache.build(board(), arena).meta.cacheHit);
}

async function testFreePlanFallback() {
  // 用独立总线计数，避免同帧缓存命中掩盖标准推断调用。
  const busPath = require.resolve("../../../src/core/turnIntelligence");
  const coachPath = require.resolve("../../../src/main/freePlanCoach");
  const infer = require("../../../src/core/oppDeckInferencer");
  const original = infer.inferOpponentDeck;
  const oldBus = require.cache[busPath], oldCoach = require.cache[coachPath];
  const calls = [];
  let guesses = 0, run;
  try {
    infer.inferOpponentDeck = (args) => { guesses++; return original(args); };
    delete require.cache[busPath];
    const bus = require(busPath);
    const build = bus.buildTurnIntelligence;
    bus.buildTurnIntelligence = (snap, ctx) => {
      calls.push(ctx);
      return build(snap, { ...ctx, cache: createTurnIntelligenceCache() });
    };
    delete require.cache[coachPath];
    run = require(coachPath).maybeRunFreePlan;
  } finally {
    infer.inferOpponentDeck = original;
    require.cache[busPath] = oldBus;
    require.cache[coachPath] = oldCoach;
  }
  const opponent = { classZh: "术士", playedCards: PLAYED };
  async function prompt(overrides) {
    let text = "";
    const ctrl = {
      _runToken: 0,
      gamePlan: { snapshot: () => ({ triggers: ["对手到7费"] }) },
      cloudClient: { async generateFreePlan(p) { text = p; return { status: "cancelled" }; } },
    };
    const ctx = {
      boardSnapshot: board(), trackerSnapshot: { opponent }, myDeckCode: "STANDARD",
      oppArchetype: "动物园术", metaMatch: { name: "标准样本", winRate: 62 }, ...overrides,
    };
    await run({ ctrl, ctx, plan: { mode: "full" }, silent: true });
    return text;
  }
  for (const flags of [{ isArena: true }, { trackerSnapshot: { opponent, isArena: true } }]) {
    const arena = await prompt(flags);
    assert(arena.includes("【地下竞技场】") && arena.includes("【敌方奥秘】"));
    assert(!/动物园术|标准样本|【敌方构筑】/.test(arena));
    assert.strictEqual(calls.length, 1);
    const ctx = calls.pop();
    assert.strictEqual(ctx.isArena, true);
    assert.strictEqual(ctx.myDeckCode, "");
    assert.strictEqual(guesses, 0);
  }
  const standard = await prompt({});
  assert.strictEqual(guesses, 1);
  assert(standard.includes("【敌方构筑】") && standard.includes("术士-动物园术") && standard.includes("标准样本"));
  console.log("  [PASS] 自由计划兜底：竞技场两入口零标准推断，标准模式正常推断");
}

async function testDownstream() {
  const snap = board();
  const frame = {
    active: true, isMyTurn: true, turn: 6, displayTurn: 6,
    opponent: {
      classZh: "术士", playedCards: PLAYED, prediction: null,
      secretCount: 1, handCount: 4,
      secrets: { active: [{ entityId: "s1", classEnum: "HUNTER", cost: 2 }], triggered: [] },
    },
    boardSnapshot: snap,
  };
  const pushed = [], updates = [];
  const state = {
    gameSeq: 1,
    parser: { getTrackerInput: () => ({ phase: "IN_GAME" }), getBoardState: () => ({}) },
    trackerEngine: { buildSnapshot: () => frame },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [] },
    configStore: { getAll: () => ({}) },
    selectedDeckFull: null, autoMatch: null, cardTextIndex: new Map(), _trackerPushTimer: null,
    coachController: { onBoardUpdate: (u) => updates.push(u), getState: () => ({}) },
    windowManager: {
      sendTracker: (ch, p) => { if (ch === "tracker:state") pushed.push(p); },
      sendTrackerSide() {},
    },
  };
  const push = createTrackerPush({
    state, CLASS_COLORS: {},
    buildTacticalState: () => ({ active: true, isMyTurn: true, hasLethal: false }),
    withPosture: (t) => t,
  });
  push.flushTrackerPush();
  assert.strictEqual(pushed.length, 1);
  assert.strictEqual(updates.length, 1);
  const intel = pushed[0].turnIntelligence;
  assert(intel && intel.oppDeck.topArchetype.name === "动物园术", "状态载荷缺 turnIntelligence");
  assert.strictEqual(pushed[0].oppDeckInference, intel.oppDeck);
  assert.strictEqual(pushed[0].secretState, intel.secrets);
  assert.strictEqual(updates[0].turnIntelligence, intel, "coachPayload 应复用同一份情报");
  assert.strictEqual(updates[0].oppDeckInference, intel.oppDeck);
  assert.strictEqual(updates[0].secretState, intel.secrets);

  // 新局：同一盘面也必须清空缓存重新推演
  state.gameSeq = 2;
  push.flushTrackerPush();
  assert.strictEqual(pushed[1].turnIntelligence.meta.cacheHit, false, "新局缓存应清空");

  const sim = { lines: rawCandidates() };
  const prompts = [];
  const ctrl = {
    _runToken: 1, _state: { status: "idle" }, _cache: new Map(), _emitState() {},
    gamePlan: { snapshot: () => ({ anchor: "控场", triggers: ["对手下回合7费"] }), promptText: () => "" },
    cloudClient: {
      configure() {}, cancelInFlight() {},
      async generateFreePlan(prompt) {
        prompts.push(prompt);
        return { ok: true, status: "ready", latencyMs: 10, model: "test", advice: { steps: [{ kind: "play", name: "小兵", entityId: 1 }], reason: "稳住场面" } };
      },
    },
  };
  const handled = await maybeRunFreePlan({
    ctrl, ctx: updates[0],
    cfg: { model: "test", provider: { provider: "gemini", configured: true } },
    signature: "sig-81", runToken: 1, plan: { mode: "full" },
    silent: true, localSteps: [], turnSim: sim,
  });
  assert.strictEqual(handled, true, "决胜档应接管");
  assert.strictEqual(prompts.length, 1, "同帧情报应只请求一次");

  const independent = buildTurnIntelligence(board(), {
    ...busContext(), secretState: intel.secrets, cache: createTurnIntelligenceCache(),
  });
  const direct = packEnrichedPromptBlocks(board(), sim, {
    turnIntelligence: independent, oppDeckInference: independent.oppDeck,
    secretState: independent.secrets, cardTextIndex: new Map(),
  });
  assert(direct.oppDeck.startsWith("【敌方构筑】") && direct.enemySecrets.startsWith("【敌方奥秘】"));
  assert(direct.candidates.startsWith("【候选分差】") && direct.candidates.includes("复生未清"));
  for (const block of [direct.oppDeck, direct.enemySecrets, direct.candidates]) {
    assert(prompts[0].includes(block), `云端 Prompt 缺块：${block}`);
  }
  console.log("  [PASS] trackerPush → freePlanCoach → Prompt 三块与独立计算一致");
}

module.exports = async function testTurnIntelligenceBus() {
  console.log("\n=== 81. 统一单帧战术情报总线（阶段二）断言 ===");
  testSizesAndDiscovery();
  testAggregation();
  testCacheAndReset();
  testArenaCache();
  await testFreePlanFallback();
  await testDownstream();
  console.log("  [PASS] 情报总线 / 缓存 / 下游一致性 全部通过");
};
