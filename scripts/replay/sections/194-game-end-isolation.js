"use strict";

// 194. C09-03 回归：对局结算（game:end）异常隔离与恢复。
// 覆盖：JSON 单独失败（I/O / 同步抛错 / buildSnapshot 失败）、JSONL 单独失败（I/O / 同步与异步抛错 / .catch 兜底抛错）、
// 两套存储同时失败、收尾辅助步骤异常、重复 STATE=COMPLETE、blunderLoop finally resetGame、故障后下一局恢复。
const assert = require("assert");
const EventEmitter = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { PowerLogParser } = require("../../../src/core/powerParser");
const { MatchHistoryStore: JsonStore } = require("../../../src/core/matchHistory");
const { MatchHistoryStore: JsonlStore } = require("../../../src/main/matchHistoryStore");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { recordGameStart, recordGameReview } = require("../../../src/main/historyRecorder");

const ioErr = (c) => Object.assign(new Error(c), { code: c });
const waitTick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const VDIR = path.join(os.tmpdir(), "hs-194-v");
const P = "D 12:00:00.0000000 GameState.DebugPrintPower() - ";
const COMPLETE_GE = `${P}TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE`;
const COMPLETE_ID1 = `${P}TAG_CHANGE Entity=1 tag=STATE value=COMPLETE`;
const COMPLETE_PTL = "D 12:00:03.0000002 PowerTaskList.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE";

function createDisk() {
  const files = new Map(), mode = { fail: "" }, at = (p) => path.resolve(String(p));
  return {
    files, mode,
    fsImpl: {
      existsSync: (p) => files.has(at(p)),
      readFileSync: (p) => { if (!files.has(at(p))) throw ioErr("ENOENT"); return files.get(at(p)); },
      mkdirSync: () => { if (mode.fail === "mkdir") throw ioErr("EACCES"); },
      writeFileSync: (p, d) => { if (mode.fail === "write") { files.set(at(p), String(d).slice(0, 8)); throw ioErr("ENOSPC"); } files.set(at(p), String(d)); },
      renameSync: (a, b) => { if (mode.fail === "rename") throw ioErr("EPERM"); files.set(at(b), files.get(at(a))); files.delete(at(a)); },
      unlinkSync: (p) => { if (!files.has(at(p))) throw ioErr("ENOENT"); files.delete(at(p)); },
    },
  };
}

const mkJson = (n, d) => new JsonStore(path.join(VDIR, n), { fsImpl: d.fsImpl });
const mkJsonl = (n, d) => new JsonlStore(path.join(VDIR, n), { fsImpl: d.fsImpl });
const mkPayload = (seed, x = {}) => ({
  fingerprint: `seed:${seed}`, result: "loss", turns: 6, durationSec: 320, isCoin: false,
  friendlyClassZh: "法师", oppClassZh: "牧师", gameEndTs: Date.UTC(2026, 11, 30, 12, 0, Number(seed) % 60), ignoredMode: false, ...x,
});

function buildGameLines(seed, meTag = "LOST", oppTag = "WON") {
  return [
    `${P}CREATE_GAME`, `${P}    GameEntity EntityID=1`, `${P}        tag=GAME_SEED value=${seed}`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]`,
    `${P}FULL_ENTITY - Creating ID=4 CardID=HERO_08`, `${P}    tag=CONTROLLER value=1`, `${P}    tag=CARDTYPE value=HERO`, `${P}    tag=CLASS value=MAGE`, `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=5 CardID=HERO_09`, `${P}    tag=CONTROLLER value=2`, `${P}    tag=CARDTYPE value=HERO`, `${P}    tag=CLASS value=PRIEST`, `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=10 CardID=CS2_029`, `${P}    tag=CONTROLLER value=1`, `${P}    tag=ZONE value=HAND`,
    `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=12`,
    `${P}TAG_CHANGE Entity=2 tag=PLAYSTATE value=${meTag}`,
    `${P}TAG_CHANGE Entity=3 tag=PLAYSTATE value=${oppTag}`,
  ];
}

function createHarness(tmpDir, o = {}) {
  const trace = [], parser = new PowerLogParser(), decksParser = new EventEmitter();
  const state = {
    parser, decksParser, watcher: { isCatchup: false }, configStore: { get: () => true, getAll: () => ({}) },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [], loadArchShard: async () => {} },
    trackerEngine: {
      setInitialDeckFromCode() {},
      buildSnapshot() { if (o.snapErr) throw new Error("SNAP_BOOM"); return { opponent: { prediction: { status: "matched", best: { archetype: "任务牧" } } } }; },
    },
    selectedDeckFull: { 卡组原型: "任务法", 卡组原型英文: "quest-mage", 职业: "法师" },
    lastOppArchetype: o.lastOpp !== undefined ? o.lastOpp : "任务牧",
    manualDeckOverrideInGame: true, recentDecksLogMatch: { matchedAt: Date.now() }, mulliganAi: { keep: ["CS2_029"] },
    matchHistory: o.json || null, reviewHistory: o.jsonl || null, cloudClient: o.cloud || null,
    hub: { onReviewSaved: (e) => trace.push(`hub:${e.id}:${e.status}`) },
    windowManager: {
      setMatchActive: (v) => trace.push(`active:${v}`),
      hideTrackers: () => { trace.push("hideTrackers"); if (o.hideErr && (!o.auxReady || o.auxReady())) throw new Error("HIDE_BOOM"); },
      showTrackers: () => {},
    },
    coachUpdateGate: { cancel: () => { trace.push("cancelGate"); if (o.gateErr && (!o.auxReady || o.auxReady())) throw new Error("GATE_BOOM"); } },
    coachController: {
      finishGame: (w) => trace.push(`coach.finish:${w}`), reset: () => trace.push("coach.reset"), onMulliganStart: () => {},
      telemetry: { logBlunderEnd: (x) => trace.push(`tel:${x.buf}:${x.status}`) },
    },
    diagnosticsBridge: { sampleMemory: () => trace.push("sampleMemory") },
    gameSeq: 1, pushPanelState: () => trace.push("state.pushPanel"),
  };
  state.blunderLoop = createBlunderLoop({
    state, userDataDir: tmpDir, badCasesDir: path.join(tmpDir, "bad-cases"), smokeTest: false,
    resolveMetaMatch: o.resolveMeta || null,
    flushTrackerPush: () => trace.push("blunder.flush"), pushPanelState: () => trace.push("blunder.push"),
    log: () => {}, telemetry: state.coachController.telemetry,
  });
  setupParserEvents({
    state, applyDecksLogMatch: async () => {}, scheduleTrackerPush: () => {}, syncSlotStrip: () => {},
    maybeApplyPowerFallback: async () => {}, buildTrackerState: () => null, buildTacticalState: () => null,
    recomputeMulliganAdvice: () => { trace.push("recompute"); if (o.recompErr && (!o.auxReady || o.auxReady())) throw new Error("RECOMP_BOOM"); },
    pushPanelState: () => { trace.push("pushPanel"); if (o.panelErr && (!o.auxReady || o.auxReady())) throw new Error("PANEL_BOOM"); },
    flushTrackerPush: () => { trace.push("flushTracker"); if (o.flushErr && (!o.auxReady || o.auxReady())) throw new Error("FLUSH_BOOM"); },
  });
  parser.on("state", (s) => trace.push(`parser.state:${s.phase}`));
  parser.on("tracker:update", () => trace.push("parser.tracker:update"));
  return { state, parser, trace };
}

function seedTurnAndOpening(state, parser) {
  parser.emit("mulligan:start", { mulliganCards: [{ entityId: 10, cardId: "CS2_029" }] });
  state.blunderLoop.onTrackerSnapshot({
    active: true, phase: "IN_GAME", displayTurn: 6, isArena: false,
    boardSnapshot: { displayTurn: 6, isMyTurn: true, me: { hp: 20, mana: { avail: 6, max: 6 } }, opp: { hp: 25 }, hand: [] },
  }, null);
  state.blunderLoop.onCardPlayed({ turn: 6, entityId: 10, cardId: "CS2_029", name: "火球术", cost: 4 });
}

function assertCleaned(state, trace, tag, win = false) {
  assert.deepStrictEqual([state.lastOppArchetype, state.manualDeckOverrideInGame, state.recentDecksLogMatch, state.mulliganAi], [null, false, null, null], `${tag}: 状态未清`);
  for (const s of [`coach.finish:${win}`, "coach.reset", "recompute", "hideTrackers", "pushPanel", "flushTracker", "sampleMemory"]) {
    assert(trace.includes(s), `${tag}: 缺 ${s}`);
  }
}

async function testJsonFailureIsolation(tmpDir) {
  { // 1a. 真实 JsonStore ENOSPC
    const jd = createDisk(), ld = createDisk(), j = mkJson("j1.json", jd), l = mkJsonl("l1.jsonl", ld);
    jd.mode.fail = "write";
    const { state, parser, trace } = createHarness(tmpDir, { json: j, jsonl: l });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(101)));
    await waitTick();
    assert.deepStrictEqual([j.matches.length, j.lastWriteError.code, l.list().length, l.get("seed:101").status], [0, "ENOSPC", 1, "not_configured"]);
    assertCleaned(state, trace, "1a");
    jd.mode.fail = "";
    parser.emit("game:end", mkPayload(102, { result: "win" }));
    assert.deepStrictEqual([j.matches.length, j.matches[0].openingKept], [1, undefined], "collector 须重置");
  }
  { // 1b. matchHistory.recordMatch 同步抛错
    const ld = createDisk(), l = mkJsonl("l2.jsonl", ld);
    let fail = true, cap = null;
    const flaky = { recordMatch(e) { if (fail) throw new Error("JSON_SYNC_BOOM"); cap = e; return { added: true, match: e }; } };
    const { state, parser, trace } = createHarness(tmpDir, { json: flaky, jsonl: l });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(103)), "recordMatch 同步抛错不得扩散");
    await waitTick();
    assert.deepStrictEqual([l.list().length, l.get("seed:103").status], [1, "not_configured"]);
    assertCleaned(state, trace, "1b");
    fail = false;
    parser.emit("game:end", mkPayload(104, { result: "win" }));
    assert.deepStrictEqual([cap && cap.fingerprint, cap && cap.openingKept], ["seed:104", undefined]);
  }
  { // 1c. buildSnapshot 抛错：降级空原型，不阻断 JSON/JSONL
    const jd = createDisk(), ld = createDisk(), j = mkJson("j3.json", jd), l = mkJsonl("l3.jsonl", ld);
    const { state, parser, trace } = createHarness(tmpDir, { json: j, jsonl: l, lastOpp: "", snapErr: true });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(105)));
    await waitTick();
    assert.deepStrictEqual([j.matches.length, j.matches[0].oppArchetype, l.list().length], [1, "", 1]);
    assertCleaned(state, trace, "1c");
  }
  console.log("  [PASS] 194-1：JSON 单独失败（I/O / 同步抛错 / buildSnapshot 失败）全隔离");
}

async function testJsonlFailureIsolation(tmpDir) {
  { // 2a. 真实 JsonlStore ENOSPC
    const jd = createDisk(), ld = createDisk(), j = mkJson("j4.json", jd), l = mkJsonl("l4.jsonl", ld);
    ld.mode.fail = "write";
    const { state, parser, trace } = createHarness(tmpDir, { json: j, jsonl: l });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(201)));
    await waitTick();
    assert.deepStrictEqual([j.matches.length, l.list().length, l.lastWriteError.code, state.lastPostGameReview.status], [1, 0, "ENOSPC", "not_configured"]);
    assert(trace.includes("blunder.push") && !trace.some((t) => t.startsWith("hub:")));
    assertCleaned(state, trace, "2a");
  }
  { // 2b. reviewHistory.upsert 同步+异步抛错（.then 正常复盘不被污染）
    const jd = createDisk(), j = mkJson("j5.json", jd);
    let calls = 0;
    const badL = { upsert() { calls++; throw new Error("JSONL_BOOM"); } };
    const cloud = { configured: true, async generatePostGameReview() { return { ok: true, advice: JSON.stringify({ summary: "稳健", points: [] }) }; } };
    const { state, parser, trace } = createHarness(tmpDir, { json: j, jsonl: badL, cloud });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(202)));
    await waitTick();
    assert.deepStrictEqual([j.matches.length, calls, state.lastPostGameReview.status, state.lastPostGameReview.source], [1, 2, "ready", "gemini"]);
    assert(trace.includes("blunder.push") && trace.includes("blunder.flush"));
    assertCleaned(state, trace, "2b");
  }
  { // 2c. 异步复盘本身 reject 进 .catch，且 .catch 内 recordGameReview 也抛错
    const jd = createDisk(), j = mkJson("j6.json", jd);
    const badL = { upsert() { throw new Error("JSONL_CATCH_BOOM"); } };
    const badCloud = { generatePostGameReview() {} };
    Object.defineProperty(badCloud, "configured", { get() { throw new Error("CLOUD_CFG_BOOM"); } });
    const { state, parser, trace } = createHarness(tmpDir, { json: j, jsonl: badL, cloud: badCloud });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(203)));
    await waitTick();
    assert.strictEqual(state.lastPostGameReview.status, "error");
    assert(state.lastPostGameReview.card.includes("CLOUD_CFG_BOOM"));
    assert(trace.includes("blunder.push") && trace.includes("blunder.flush"));
  }
  // 2d. historyRecorder 边界直调防护
  const badSt = { reviewHistory: { upsert() { throw new Error("REC_BOOM"); } } };
  assert.strictEqual(recordGameStart({ state: badSt, payload: mkPayload(204), result: "win", turns: 5 }), null);
  assert.strictEqual(recordGameReview({ state: badSt, rv: { gameKey: "seed:204", result: "win" }, payload: mkPayload(204) }), null);
  console.log("  [PASS] 194-2：JSONL 单独失败（I/O / 同步 / 异步 .then & .catch / historyRecorder）全隔离");
}

async function testBothStoresAndNextGameRecovery(tmpDir) {
  { // 3a. 双 Store I/O 失败 → 故障解除后下一局恢复
    const jd = createDisk(), ld = createDisk(), j = mkJson("j7.json", jd), l = mkJsonl("l7.jsonl", ld);
    jd.mode.fail = "write"; ld.mode.fail = "rename";
    const { state, parser, trace } = createHarness(tmpDir, { json: j, jsonl: l });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(301)));
    await waitTick();
    assert.deepStrictEqual([j.matches.length, l.list().length], [0, 0]);
    assertCleaned(state, trace, "3a");
    jd.mode.fail = ""; ld.mode.fail = "";
    parser.feedLines([...buildGameLines(302, "WON", "LOST"), COMPLETE_GE]);
    await waitTick();
    assert.deepStrictEqual([j.matches.length, j.matches[0].fingerprint, j.matches[0].openingKept, l.list().length, l.get("seed:302").result], [1, "seed:302", undefined, 1, "win"]);
  }
  { // 3b. 双 Store 同步抛错 → 恢复后下一局正常落盘
    const jd = createDisk(), ld = createDisk(), goodJ = mkJson("j8.json", jd), goodL = mkJsonl("l8.jsonl", ld);
    const { state, parser, trace } = createHarness(tmpDir, {
      json: { recordMatch() { throw new Error("BOTH_J"); } },
      jsonl: { upsert() { throw new Error("BOTH_L"); } },
    });
    seedTurnAndOpening(state, parser);
    assert.doesNotThrow(() => parser.emit("game:end", mkPayload(303)));
    await waitTick();
    assertCleaned(state, trace, "3b");
    state.matchHistory = goodJ; state.reviewHistory = goodL;
    parser.feedLines([...buildGameLines(304, "WON", "LOST"), COMPLETE_GE]);
    await waitTick();
    assert.deepStrictEqual([goodJ.matches.length, goodJ.matches[0].fingerprint, goodJ.matches[0].openingKept, goodL.list().length, goodL.get("seed:304").result], [1, "seed:304", undefined, 1, "win"]);
  }
  console.log("  [PASS] 194-3：两套存储同时失败互不崩溃，下一局完整恢复");
}

async function testAuxiliaryCleanupIsolation(tmpDir) {
  const jd = createDisk(), ld = createDisk(), j = mkJson("j9.json", jd), l = mkJsonl("l9.jsonl", ld);
  let arm = false;
  const { state, parser, trace } = createHarness(tmpDir, {
    json: j, jsonl: l, auxReady: () => arm,
    gateErr: true, recompErr: true, hideErr: true, panelErr: true, flushErr: true,
  });
  parser.feedLines(buildGameLines(401, "WON", "LOST"));
  trace.length = 0;
  arm = true;
  assert.doesNotThrow(() => parser.feedLine(COMPLETE_GE));
  await waitTick();
  assert.deepStrictEqual([j.matches.length, l.list().length], [1, 1]);
  assertCleaned(state, trace, "4", true);
  assert(trace.includes("parser.state:IDLE") && trace.includes("parser.tracker:update"));
  console.log("  [PASS] 194-4：收尾辅助步骤异常彼此隔离且不阻断 PowerLogParser");
}

async function testDuplicateCompleteAndFaultResilience(tmpDir) {
  { // 5a. 单局重复 STATE=COMPLETE 只结算 1 次
    const jd = createDisk(), ld = createDisk(), j = mkJson("j10.json", jd), l = mkJsonl("l10.jsonl", ld);
    const { parser, trace } = createHarness(tmpDir, { json: j, jsonl: l });
    let ends = 0;
    parser.on("game:end", () => { ends += 1; });
    parser.feedLines([...buildGameLines(501), COMPLETE_GE, COMPLETE_GE, COMPLETE_ID1, COMPLETE_PTL]);
    await waitTick();
    assert.deepStrictEqual([ends, j.matches.length, l.list().length, trace.filter((t) => t === "hideTrackers").length], [1, 1, 1, 1]);
  }
  { // 5b. 上局第 1 条 COMPLETE 存储抛错，紧跟重复 COMPLETE 与同批下一局
    const jd = createDisk(), ld = createDisk(), goodJ = mkJson("j11.json", jd), l = mkJsonl("l11.jsonl", ld);
    let calls = 0;
    const flaky = { recordMatch(e) { calls += 1; if (calls === 1) throw new Error("G1_BOOM"); return goodJ.recordMatch(e); } };
    const { state, parser, trace } = createHarness(tmpDir, { json: flaky, jsonl: l });
    assert.doesNotThrow(() => parser.feedLines([...buildGameLines(502), COMPLETE_GE, COMPLETE_GE, ...buildGameLines(503, "WON", "LOST"), COMPLETE_GE]));
    await waitTick();
    assert.deepStrictEqual([calls, goodJ.matches.length, goodJ.matches[0].fingerprint, l.list().length, state.lastOppArchetype, trace.filter((t) => t === "hideTrackers").length], [2, 1, "seed:503", 2, null, 2]);
  }
  console.log("  [PASS] 194-5：重复 STATE=COMPLETE 幂等且上局异常不阻断同批下一局");
}

async function testBlunderResetGameFinally(tmpDir) {
  let boom = true;
  const { state, parser, trace } = createHarness(tmpDir, {
    resolveMeta() { if (boom) throw new Error("META_BOOM"); return { slug: "quest-mage" }; },
  });
  seedTurnAndOpening(state, parser);
  assert.doesNotThrow(() => parser.emit("game:end", mkPayload(601)));
  boom = false;
  parser.emit("game:end", mkPayload(602, { result: "win", turns: 4 }));
  await waitTick();
  const tel = trace.find((t) => t.startsWith("tel:"));
  assert(tel && tel.startsWith("tel:0:"), `finally resetGame 须清缓冲，实际: ${tel}`);
  console.log("  [PASS] 194-6：blunderLoop.onGameEnd 异常时 finally 仍清空单局缓冲");
}

module.exports = async function section194() {
  console.log("\n=== 194. C09-03 结算异常隔离回归 ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-194-"));
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(String((e && e.message) || e));
  process.on("unhandledRejection", onUnhandled);
  try {
    await testJsonFailureIsolation(tmpDir);
    await testJsonlFailureIsolation(tmpDir);
    await testBothStoresAndNextGameRecovery(tmpDir);
    await testAuxiliaryCleanupIsolation(tmpDir);
    await testDuplicateCompleteAndFaultResilience(tmpDir);
    await testBlunderResetGameFinally(tmpDir);
    assert.deepStrictEqual(unhandled, [], `不得产生未处理 Promise 拒绝: ${JSON.stringify(unhandled)}`);
    console.log("  [PASS] 第 194 节全部通过");
  } finally {
    process.off("unhandledRejection", onUnhandled);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};
