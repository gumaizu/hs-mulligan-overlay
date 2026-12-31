"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { fs, os, path, DataClient, TrackerEngine, evaluateMulligan, encodeSyntheticDeck } = require("../helpers");
const detector = require("../../../src/core/deckDetector");
const { resolveEffectiveMatchMode } = require("../../../src/core/matchMode");
const { createDeckSelection, selectionWindow } = require("../../../src/main/deckSelection");
const { createRendererState } = require("../../../src/main/rendererState");
const { createDataSync } = require("../../../src/main/dataSync");
const { setupLogWatchers, stopLogWatchers } = require("../../../src/main/logWatchers");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { MatchHistoryStore } = require("../../../src/core/matchHistory");
const { MatchHistoryStore: Reviews } = require("../../../src/main/matchHistoryStore");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");

const noop = () => {};
const tick = () => new Promise(setImmediate);
const ids = Array.from({ length: 15 }, (_, i) => i + 1);
const code = encodeSyntheticDeck({ cardsMap: new Map(ids.map(i => [i, 2])) });
const rawDbfMap = Object.fromEntries(ids.map(i => [i, ["C" + i, "卡" + i, 1, "SPELL"]]));
const cards = ids.flatMap(i => ["C" + i, "C" + i]);
const index = { 卡组列表: [
  { 卡组代码: "old", 卡组原型: "旧卡组", 职业: "猎人" },
  { 卡组代码: code, 卡组原型: "新卡组", 职业: "法师" },
] };
const response = text => ({ ok: true, status: 200, text: async () => text });

function fixture(root) {
  const dir = fs.mkdtempSync(path.join(root, "case-"));
  const panels = [], writes = [];
  const client = new DataClient({ cacheDir: dir, retries: 0, fetchImpl: async () => { throw Error("offline"); } });
  client.seedOfflineData({ indexPayload: index, rawDbfMap });
  const [old, next] = client.decks;
  const parser = Object.assign(new EventEmitter(), {
    phase: "IDLE", getBoardState: () => ({}),
    getState: () => ({ phase: parser.phase, friendlyClassZh: "法师", mulliganCards: parser.hand || [] }),
  });
  const state = {
    gameSeq: 0, parser, decksParser: new detector.DecksLogParser(), dataClient: client,
    trackerEngine: new TrackerEngine(), selectedDeckFull: old, manualDeckOverrideInGame: false,
    pendingDecksLogPayload: null, autoMatch: null, recentDecksLogMatch: null,
    configStore: { get: k => k === "selectedDeckCode" ? writes.at(-1) : false,
      getAll: () => ({ selectedDeckCode: writes.at(-1) }), set: v => writes.push(v.selectedDeckCode) },
    matchHistory: new MatchHistoryStore(path.join(dir, "history.json")),
    reviewHistory: new Reviews(path.join(dir, "review.jsonl")),
  };
  state.blunderLoop = createBlunderLoop({ state, userDataDir: dir, log: noop, telemetry: { logBlunderEnd: noop } });
  const view = createRendererState({ state, evaluateBoard: (_, opts) => opts });
  const pushPanelState = () => panels.push(view.buildPanelState());
  const sync = createDataSync({
    state, evaluateMulligan, pushPanelState, flushTrackerPush: noop, diag: noop, findPlaybook: noop,
    getDeckOverviewTips: deck => deck?.卡组代码, buildDeckProfile: ({ deck }) => deck?.卡组代码,
    applyDecksLogMatch: (...args) => selection.applyDecksLogMatch(...args),
  });
  const selection = createDeckSelection({
    state, pushPanelState, recomputeMulliganAdvice: sync.recomputeMulliganAdvice,
    matchDeckByCode: detector.matchDeckByCode, matchDeckByClassAndHand: detector.matchDeckByClassAndHand,
    matchDeckByCardIds: (list, decks) => detector.matchDeckByCardIds(list, decks, {
      getCardMeta: id => client.cardIdIndex.get(id),
    }),
  });
  setupParserEvents({ state, ...selection, pushPanelState, flushTrackerPush: noop,
    recomputeMulliganAdvice: sync.recomputeMulliganAdvice, scheduleTrackerPush: noop, syncSlotStrip: noop });
  class Watcher extends EventEmitter { start() {} stop() {} }
  setupLogWatchers({ state, PowerLogWatcher: Watcher, inspectLogConfig: noop, onStateChange: noop,
    locateLogsDir: () => ({ logsDir: dir }), onRotate: noop });
  sync.setupLocalDataWatcher();
  function scene(to) {
    const from = state.sceneSync.getScene() || "HUB";
    state.loadingWatcher.emit("line", "LoadingScreen.OnSceneLoaded() - prevMode=" + from + " currMode=" + to);
    assert.equal(state.sceneSync.getScene(), to);
  }
  function begin(from) {
    scene(from);
    scene("GAMEPLAY");
    parser.phase = "IN_GAME";
    parser.emit("game:create");
  }
  function end() {
    parser.phase = "IDLE";
    parser.emit("game:end", { result: "win", turns: 6, friendlyClassZh: "法师", fingerprint: "seed:201" });
  }
  function queue() {
    for (const line of ["Finding Game With Deck:", "### 测试套牌", code]) state.decksWatcher.emit("line", line);
    assert.equal(state.decksParser.getLastDeck()?.code, code);
  }
  return { client, state, view, sync, selection, panels, writes, old, next, scene, begin, end, queue,
    manual: (target = code) => selection.selectDeckByCode(target, { isManual: true }) };
}

async function entries(f, allowed) {
  const { state, selection, next, old, writes } = f;
  const results = [];
  results.push(await selection.maybeApplyPowerFallback(state.gameSeq));
  results.push(await selection.applyDecksLogMatch({ code }));
  results.push(await selection.applyMemoryDeckMatch({ cardIds: cards }));
  const manual = await f.manual();
  assert.equal(manual, allowed ? next : null);
  results.push(manual === next);
  assert.deepEqual(results, Array(4).fill(allowed), "Power / Decks / Memory / manual");
  assert.deepEqual(writes, allowed ? Array(4).fill(code) : []);
  assert.equal(state.selectedDeckFull, allowed ? next : old);
}

async function blockedLog(f) {
  const { state, writes, old } = f;
  state.manualDeckOverrideInGame = true;
  const prior = state.pendingDecksLogPayload = { code: "prior" };
  const before = state.deckSelectionVersion;
  f.queue();
  await tick();
  assert.deepEqual([state.manualDeckOverrideInGame, state.pendingDecksLogPayload, state.trackerEngine.initialDeckCode,
    state.deckSelectionVersion, state.selectedDeckFull, state.autoMatch, state.recentDecksLogMatch, writes],
    [true, prior, "", before, old, null, null, []]);
}

function checkPanel(f, arena, panel) {
  assert(panel);
  assert.equal(Boolean(panel.isArena), arena);
  assert.equal(panel.decks.length, arena ? 0 : 2);
  assert.equal(panel.selectedDeckCode, arena ? "" : "old");
  assert.equal(panel.selectedDeckMeta?.code, arena ? undefined : "old");
  assert.equal(f.view.summarizeDeckList(!arena).length, arena ? 0 : 2);
  assert.equal(f.view.buildTacticalState(!arena).cardStats instanceof Map, !arena);
  assert.deepEqual([f.state.deckOverview, f.state.deckProfile], arena ? [null, null] : ["old", "old"]);
}

function slowShard(f, online = false) {
  f.next.卡组原型英文 = "slow";
  let release;
  f.client.fetchImpl = async url => {
    if (online && url.endsWith(".json")) return response(JSON.stringify(rawDbfMap));
    if (online && url.endsWith("index.js")) {
      return response("window.FIRESTONE_MULLIGAN_DATA=" + JSON.stringify({ 卡组列表: [f.next, f.old] }) + ";");
    }
    return new Promise(resolve => {
      release = () => resolve(response('window.FIRESTONE_ARCH["slow"]=' + JSON.stringify([{ 卡组代码: code, detail: true }]) + ";"));
    });
  };
  return async job => {
    assert.equal(typeof release, "function");
    const count = f.panels.length;
    release();
    await job;
    if (f.state.sceneSync.getScene() === "DRAFT") {
      for (const panel of f.panels.slice(count - 1)) checkPanel(f, true, panel);
    }
    await tick();
    assert.equal(f.client.decksByCode.get(code).detail, undefined);
    assert.deepEqual([f.client._readDiskCache("mulligan_arch_slow"), [...f.client.loadedShards],
      f.next.detail, f.writes], [null, [], undefined, []]);
    assert(!fs.readdirSync(f.client.cacheDir).some(p => p.includes("arch_slow")));
  };
}

module.exports = async function () {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hs-scene-"));
  const failures = [];
  async function run(name, check) {
    const f = fixture(root);
    try {
      await check(f);
      console.log("201 PASS", name);
    } catch (err) {
      failures.push(name);
      console.error("201 FAIL", name, err.message.slice(0, 330), err.stack.split("\n").find(s => s.includes(" at ")));
    } finally {
      f.sync.stopDataSync();
      stopLogWatchers(f.state);
    }
  }
  try {
    for (const arena of [true, false]) {
      const from = arena ? "TOURNAMENT" : "DRAFT", to = arena ? "DRAFT" : "TOURNAMENT";
      const settled = f => { f.begin(from); f.end(); f.scene(to); };
      await run(arena ? "A/K standard -> draft" : "B/K arena -> tournament", async f => {
        settled(f);
        await entries(f, !arena);
        assert.equal(resolveEffectiveMatchMode(f.state), arena ? "standard" : "arena");
        assert(f.state.matchIdentity.isReviewStillValid(f.state.matchIdentity.getState().lastSettledId));
      });
      await run("V11 review -> " + to, async f => {
        const { state } = f;
        let release;
        state.cloudClient = { configured: true, generatePostGameReview: () => new Promise(resolve => { release = resolve; }) };
        f.begin(from);
        state.parser.emit("game:end", { result: "loss", turns: 6, fingerprint: "seed:review" });
        f.scene(to);
        assert.equal(await f.manual(), arena ? null : f.next);
        release({ ok: true, advice: { summary: "ok", points: [] } });
        await tick();
        const row = state.reviewHistory.get("seed:review");
        assert.equal(row.review.source, "gemini");
        assert.equal(row.mode === "arena", !arena);
        assert.equal(row.myName, arena ? f.old.卡组原型 : "地下竞技场");
        assert.equal(state.selectedDeckFull, arena ? f.old : f.next);
      });
      await run("C/D3 " + to, f => {
        settled(f);
        f.sync.recomputeMulliganAdvice();
        checkPanel(f, arena, f.view.buildPanelState(!arena));
      });
      await run("L settled " + to, f => {
        settled(f);
        checkPanel(f, arena, f.panels.at(-1));
      });
    }
    await run("D legacy", async f => {
      delete f.state.matchIdentity;
      f.state.sceneSync = { isArenaMatch: () => true };
      assert.equal(f.view.buildPanelState(false).decks.length, 2);
      assert(f.view.buildPanelState().isArena);
      await entries(f, false);
      f.state.sceneSync = null;
      await entries(f, true);
    });
    await run("E idle draft", async f => {
      f.scene("DRAFT");
      await entries(f, false);
      f.sync.recomputeMulliganAdvice();
      checkPanel(f, true, f.view.buildPanelState(false));
    });
    await run("L lobby transitions", f => {
      for (const to of ["DRAFT", "TOURNAMENT", "DRAFT"]) {
        const count = f.panels.length;
        f.scene(to);
        assert(f.panels.length > count);
        checkPanel(f, to === "DRAFT", f.panels.at(-1));
      }
    });
    await run("A draft queue", f => {
      f.begin("TOURNAMENT"); f.end(); f.scene("DRAFT");
      return blockedLog(f);
    });
    await run("F active arena", f => { f.begin("DRAFT"); return blockedLog(f); });
    await run("A pending standard -> draft", async f => {
      f.begin("TOURNAMENT"); f.scene("DRAFT");
      const pending = f.state.matchIdentity.getPendingSettlement();
      await entries(f, false);
      checkPanel(f, true, f.panels.at(-1));
      await blockedLog(f);
      f.end();
      await entries(f, false);
      assert.equal(f.state.matchHistory.matches[0].deckName, pending.myDeckName);
      assert.equal(f.state.reviewHistory.get("seed:201").myName, pending.myDeckName);
    });
    await run("B queue after arena", async f => {
      f.begin("DRAFT"); f.end(); f.scene("TOURNAMENT"); f.queue(); await tick();
      assert.equal(f.state.selectedDeckFull, f.next);
      assert.equal(f.state.trackerEngine.initialDeckCode, code);
      assert.equal(f.state.autoMatch.source, "decks_log");
      f.begin("TOURNAMENT");
      f.state.parser.phase = "MULLIGAN";
      f.state.parser.hand = [{ cardId: "C1" }];
      f.state.parser.emit("mulligan:start");
      assert.equal(f.state.mulliganAdvice.deckMeta.code, code);
      assert.equal(f.state.trackerEngine.initialDeckCode, code);
    });
    for (const kind of ["no match", "offline", "dbf only", "shard error"]) {
      await run("G " + kind, async f => {
        f.scene("TOURNAMENT");
        if (kind === "no match") f.client.decks.pop();
        if (kind === "offline") f.client.decks = [];
        if (kind === "dbf only") {
          f.client.dbfIdIndex.clear();
          f.client.decks = [];
          f.client._writeDiskCache("dbf_map", JSON.stringify(rawDbfMap));
        }
        if (kind === "shard error") f.next.卡组原型英文 = "offline";
        f.queue();
        if (kind === "dbf only") await f.sync.hydrateInitialData();
        if (kind === "offline") await f.sync.loadOnlineData();
        await tick();
        assert.equal(f.state.pendingDecksLogPayload.code, code);
        assert.equal(f.state.trackerEngine.initialDeckCode, code);
        assert.equal(f.state.trackerEngine.initialDeckCounts.size, 15);
        if (kind !== "shard error") assert.deepEqual(f.writes, []);
      });
    }
    await run("G manual lock", async f => {
      f.begin("TOURNAMENT");
      await f.manual("old");
      f.queue();
      await tick();
      assert.equal(f.state.trackerEngine.initialDeckCode, code);
      assert(f.state.manualDeckOverrideInGame);
      assert.deepEqual(f.writes, ["old"]);
    });
    await run("G manual lock before dbf", async f => {
      f.begin("TOURNAMENT");
      f.client.dbfIdIndex.clear();
      await f.manual("old");
      f.queue();
      f.client._writeDiskCache("dbf_map", JSON.stringify(rawDbfMap));
      await f.sync.hydrateInitialData();
      assert.equal(f.state.trackerEngine.initialDeckCode, code);
      assert.deepEqual(f.writes, ["old"]);
    });
    for (const from of ["DRAFT", "TOURNAMENT", "empty"]) {
      await run("H pending " + from, async f => {
        if (from === "empty") f.state.selectedDeckFull = null;
        f.begin(from === "empty" ? "TOURNAMENT" : from);
        f.state.manualDeckOverrideInGame = true;
        f.scene("TOURNAMENT");
        const frozen = f.state.matchIdentity.getPendingSettlement();
        assert(Object.isFrozen(frozen));
        f.queue(); await tick();
        const recent = f.state.recentDecksLogMatch, pending = f.state.pendingDecksLogPayload;
        assert.equal(recent?.deckCode, code);
        assert.equal(await f.manual(), f.next);
        assert.equal(f.state.matchIdentity.getPendingSettlement(), frozen);
        f.end();
        const row = f.state.matchHistory.matches[0], review = f.state.reviewHistory.get("seed:201");
        const name = from === "DRAFT" ? "地下竞技场" : from === "empty" ? "未知法师" : "旧卡组";
        assert.equal(row.deckName, name);
        assert.equal(review.myName, name);
        assert.equal(row.fingerprint, "seed:201");
        assert.equal(f.state.recentDecksLogMatch, recent);
        assert.equal(f.state.pendingDecksLogPayload, pending);
        assert.equal(f.state.trackerEngine.initialDeckCode, code);
        assert.equal(f.state.selectedDeckFull, f.next);
        assert.equal(f.state.manualDeckOverrideInGame, false);
        assert.deepEqual(f.writes, [code, code]);
      });
    }
    for (const back of [false, true]) {
      await run(back ? "J sync return" : "I sync shard", async f => {
        f.scene("TOURNAMENT");
        const finish = slowShard(f, true);
        const job = f.sync.loadOnlineData();
        await tick();
        const bound = f.state.selectedDeckFull;
        assert(f.client._readDiskCache("mulligan_index") && f.client._readDiskCache("dbf_map"));
        f.scene("DRAFT");
        if (back) f.scene("TOURNAMENT");
        await finish(job);
        assert.equal(f.state.selectedDeckFull, bound);
        assert.equal(f.state.dataStatus.loading, false);
      });
      await run(back ? "J fast return" : "I late shard", async f => {
        f.begin("TOURNAMENT"); f.end(); f.scene("TOURNAMENT");
        const finish = slowShard(f), job = f.manual();
        f.scene("DRAFT");
        if (back) f.scene("TOURNAMENT");
        await finish(job);
        assert.equal(f.state.selectedDeckFull, f.old);
        if (back) assert.equal(await f.manual("old"), f.old);
      });
    }
    for (const late of [false, true]) {
      await run(late ? "V09 late arena" : "V09 new arena", async f => {
        if (late) f.begin("HUB");
        else f.scene("TOURNAMENT");
        const finish = slowShard(f), job = f.manual();
        if (late) f.state.onSceneEnterGameplay({ from: "DRAFT", to: "GAMEPLAY" });
        else f.begin("DRAFT");
        assert.equal(resolveEffectiveMatchMode(f.state), "arena");
        await finish(job);
        assert.equal(f.state.selectedDeckFull, f.old);
      });
    }
    await run("I mulligan shard", async f => {
      f.begin("TOURNAMENT");
      f.state.selectedDeckFull = f.next;
      const finish = slowShard(f);
      f.state.parser.emit("mulligan:start");
      f.scene("DRAFT");
      await finish();
    });
    await run("I generic cache", async f => {
      f.begin("TOURNAMENT"); f.end(); f.scene("DRAFT");
      f.client.fetchImpl = async url => response(url.endsWith(".json") ? JSON.stringify(rawDbfMap)
        : "window.FIRESTONE_MULLIGAN_DATA=" + JSON.stringify(index) + ";");
      await f.sync.loadOnlineData();
      assert(f.client._readDiskCache("mulligan_index") && f.client._readDiskCache("dbf_map"));
      assert.equal(f.state.selectedDeckFull, f.old);
      assert.deepEqual(f.writes, []);
      checkPanel(f, true, f.panels.at(-1));
      f.scene("TOURNAMENT");
      assert.equal(f.state.selectedDeckFull, f.client.decksByCode.get("old"));
    });
    await run("L preunload / repeated line / stop", f => {
      f.scene("TOURNAMENT");
      const valid = selectionWindow(f.state);
      const count = f.panels.length;
      f.state.loadingWatcher.emit("line", "LoadingScreen.OnScenePreUnload() - prevMode=TOURNAMENT nextMode=DRAFT");
      assert(valid());
      assert.equal(f.panels.length, count);
      f.scene("DRAFT");
      const version = f.state.deckSelectionVersion;
      assert(!valid());
      f.scene("DRAFT");
      assert.equal(f.state.deckSelectionVersion, version);
      assert.equal(f.panels.length, count + 1);
      f.sync.stopDataSync();
      f.scene("TOURNAMENT");
      assert.equal(f.panels.length, count + 1);
    });
    await run("C current gameplay before create", async f => {
      f.begin("TOURNAMENT"); f.end(); f.scene("DRAFT"); f.scene("GAMEPLAY");
      assert(f.view.buildPanelState(false).isArena);
      await entries(f, false);
    });
    await run("M create before arena entry", async f => {
      f.scene("DRAFT");
      f.state.parser.phase = "GAME_CREATED";
      f.state.parser.emit("game:create");
      assert.equal(resolveEffectiveMatchMode(f.state), "unknown");
      await entries(f, false);
      await blockedLog(f);
      f.scene("GAMEPLAY");
      assert.equal(resolveEffectiveMatchMode(f.state), "arena");
    });
    await run("M unknown + idle", async f => {
      f.begin("HUB");
      assert.equal(resolveEffectiveMatchMode(f.state), "unknown");
      assert(selectionWindow(f.state)());
      assert.equal(await f.manual(), f.next);
      f.end();
      assert.equal(f.state.matchHistory.matches[0].deckName, "未知法师");
      f.scene("DRAFT");
      assert.equal(await f.manual("old"), null);
      f.state.onPowerLogRotate();
      f.scene("TOURNAMENT");
      assert.equal(await f.manual("old"), f.old);
    });
    assert.deepEqual(failures, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};
