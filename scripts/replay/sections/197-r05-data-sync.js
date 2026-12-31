"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { createDeckSelection } = require("../../../src/main/deckSelection");

const source = (name) => fs.readFileSync(path.join(__dirname, "../../../src", name + ".js"), "utf8");
const main = source("main/main");
const noop = () => {};
const indexKey = "mulligan_index";
const dbfKey = "dbf_map";
const deadline = "data sync deadline";

function body(key, v, arch = "") {
  if (key === dbfKey) return JSON.stringify({ 1: [v, v, 1, "SPELL"] });
  if (key === indexKey) {
    const decks = [{ 卡组代码: v }];
    if (arch === "choices" || arch === "race") decks.push({ 卡组代码: "B" });
    if (arch === "race") decks[0].卡组原型英文 = "extra";
    else if (arch === "pending" || arch === "choices") decks.push({ 卡组代码: "P", 卡组原型英文: "extra" });
    else if (arch) decks[0].卡组原型英文 = arch;
    return "window.FIRESTONE_MULLIGAN_DATA=" + JSON.stringify({
      数据更新时间: v, 自动同步时间: v, 卡组列表: decks,
    }) + ";";
  }
  return 'window.FIRESTONE_ARCH["extra"]=' + JSON.stringify([{ 卡组代码: v, detail: true }]) + ";";
}

// Each fixture has a private module scope, clock and virtual cache directory.
function fixture() {
  let now = 0, saved = "", flushes = 0, tracked = 0;
  const timers = new Set(), disk = new Map(), writes = [], calls = [], panels = [], config = [];
  const plans = { [indexKey]: [], [dbfKey]: [], extra: [] };
  function setTimer(fn, ms) {
    const timer = { fn, at: now + ms };
    timers.add(timer);
    return timer;
  }
  async function until(end) {
    assert(end >= now);
    for (;;) {
      await new Promise(setImmediate);
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      timers.delete(next);
      now = next.at;
      next.fn();
    }
    now = end;
  }
  const mem = {
    mkdirSync: noop,
    existsSync: p => disk.has(p),
    readFileSync: p => disk.get(p),
    writeFileSync(p, text) {
      writes.push([now, path.basename(p)]);
      disk.set(p, text);
    },
    promises: { readFile: async p => disk.get(p) },
  };
  const env = {
    AbortController, AbortSignal, setTimeout: setTimer, clearTimeout: t => timers.delete(t),
    Date: class extends Date { constructor() { super(now); } },
  };
  const modules = { "./deckSelection": require("../../../src/main/deckSelection"),
    fs: mem, path, "./constants": { SITE_ORIGIN: "https://mock.invalid" } };
  for (const file of ["core/localDataSource", "core/dataClientParse", "core/dataClient", "main/dataSync"]) {
    const module = {};
    vm.runInNewContext(source(file), {
      ...env, module, __dirname: "virtual",
      require(id) { assert(Object.hasOwn(modules, id), id); return modules[id]; },
    }, { filename: file });
    modules["./" + path.basename(file)] = module.exports;
  }
  function pair(v, delay, opts = {}) {
    for (const key of [indexKey, dbfKey]) {
      plans[key].push({ v, delay, ...opts, ...opts[key] });
    }
  }
  function fetchImpl(url, { signal, headers }) {
    const key = url.endsWith(".json") ? dbfKey : url.endsWith("index.js") ? indexKey : "extra";
    const plan = plans[key].shift();
    calls.push({ at: now, key, signal, headers, plan });
    assert(plan, "unexpected fetch " + url);
    const { v, delay, status = 200, arch, read = 0, honor = false } = plan;
    return new Promise((resolve, reject) => {
      const timer = setTimer(() => resolve({
        status, ok: status >= 200 && status < 300, headers: { get: () => v },
        text: () => new Promise(done => setTimer(() => done(body(key, v, arch)), read)),
      }), delay);
      if (honor) signal.addEventListener("abort", () => {
        timers.delete(timer);
        reject(new Error("aborted"));
      }, { once: true });
    });
  }
  const newClient = () => new modules["./dataClient"].DataClient({ cacheDir: "virtual", fetchImpl });
  const client = newClient();
  const state = {
    gameSeq: 1, dataClient: client, parser: { getState: () => ({ phase: "idle" }) },
    configStore: { get: () => saved, set({ selectedDeckCode }) { config.push(saved = selectedDeckCode); } },
    trackerEngine: { setInitialDeckFromCode() { tracked++; } },
  };
  const pushPanelState = () => panels.push(JSON.stringify(state.dataStatus));
  const selection = createDeckSelection({
    state, pushPanelState, recomputeMulliganAdvice: noop,
    matchDeckByCode: (code, decks) => ({ deck: decks.find(d => d.卡组代码 === code) }),
  });
  const sync = modules["./dataSync"].createDataSync({
    state, pushPanelState, diag: noop, flushTrackerPush: () => flushes++,
    applyDecksLogMatch: selection.applyDecksLogMatch,
    getDeckOverviewTips: noop, buildDeckProfile: noop, findPlaybook: noop,
  });
  function quit() {
    const app = new EventEmitter();
    vm.runInNewContext(main.slice(main.indexOf('app.on("before-quit"'), main.indexOf('app.on("window-all-closed"')), {
      app, state, stopDataSync: sync.stopDataSync, schedulePanelState: { cancel: noop },
      require: () => ({ clearArenaDraftState: noop }), disposeHub: noop, unregisterHotkeys: noop,
      globalShortcut: {}, stopLogWatchers: noop,
    });
    app.emit("before-quit");
    assert(calls.every(c => c.signal.aborted));
    app.emit("will-quit");
  }
  async function seed() {
    for (const key of [indexKey, dbfKey]) client._writeDiskCache(key, body(key, "C"), "C");
    writes.length = 0;
    assert(await sync.hydrateInitialData());
    check("C", 0);
  }
  function indexes(c, v) {
    assert.equal(c.dataUpdatedAt, v);
    assert.equal(c.syncedAt, v);
    assert.equal(c.decks[0]?.卡组代码 ?? null, v);
    assert.deepEqual([...c.decksByCode.keys()], Array.from(c.decks, d => d.卡组代码));
    if (v) assert.equal(c.decksByCode.get(v), c.decks[0]);
    assert.deepEqual([...c.cardIdIndex.keys()], v ? [v] : []);
    assert.equal(c.dbfIdIndex.get(1)?.cardId ?? null, v);
  }
  function check(v, n, error = null, arch = "") {
    assert.equal(writes.length, n);
    indexes(client, v);
    for (const key of [indexKey, dbfKey]) {
      const cache = client._readDiskCache(key);
      if (!v) assert.equal(cache, null);
      else {
        assert.equal(cache.etag, v);
        assert.equal(cache.body, body(key, v, arch));
        assert.equal(cache.savedAt, new Date(writes.at(-1)?.[0] || 0).toISOString());
      }
    }
    assert.equal(state.dataStatus.loading, false);
    assert.equal(state.dataStatus.error, error);
    assert.equal(state.dataStatus.dataUpdatedAt ?? null, v);
    assert.equal(state.selectedDeckFull?.卡组代码 ?? null, v);
    assert.equal(saved, v || "");
    assert.equal(panels.at(-1), JSON.stringify(state.dataStatus));
  }
  function snapshot() {
    return JSON.stringify([writes, [...disk], client.indexPayload, client.decks, [...client.loadedShards],
      [...client.decksByCode], [...client.cardIdIndex], [...client.dbfIdIndex], client.source,
      client.dataUpdatedAt, client.localSignature, panels, state.dataStatus, state.selectedDeckFull,
      config, flushes, tracked, state.autoMatch, state.recentDecksLogMatch]);
  }
  async function stable() {
    const before = snapshot(), count = calls.length;
    await until(50000);
    assert.equal(snapshot(), before, "late cache, index, panel, config or tracker mutation");
    assert.equal(calls.length, count, "late retry");
    assert(calls.every(c => c.plan));
    assert.equal(timers.size, 0);
    const fresh = newClient();
    await fresh.hydrateFromLocalOrCache();
    indexes(fresh, client.dataUpdatedAt);
  }
  return { selection, config, pair, plans, until, calls, client, state, writes, panels, seed, quit, check, stable, snapshot,
    start: sync.loadOnlineData, hydrate: sync.hydrateInitialData, mem };
}

module.exports = async function testR05() {
  let count = 0;
  async function run(name, test) {
    const f = fixture();
    try {
      await test(f);
      await f.stable();
      count++;
    } catch (err) {
      err.message = name + ": " + err.message;
      throw err;
    }
  }
  await run("normal pair", async f => {
    f.pair("A", 500, { [dbfKey]: { delay: 100 } });
    const job = f.start();
    await f.until(499);
    assert.equal(f.writes.length, 0);
    assert.equal(f.client.cardIdIndex.size, 0);
    await f.until(500);
    await job;
    f.check("A", 4);
    assert(f.writes.every(([t]) => t === 500));
  });

  for (const [name, opts, delay = 8000, cached = false] of [
    ["ignored cancellation", {}],
    ["honored cancellation", { honor: true }],
    ["late retryable error", { status: 503 }],
    ["late 404", { status: 404 }],
    ["retry sleep", { status: 503 }, 5900],
    ["body pending", { read: 7500 }, 1000],
    ["late HTTP 206", { status: 206 }],
    ["silent timeout", {}, 8000, true],
    ["index first", { [indexKey]: { delay: 100 } }, 8000, true],
    ["dbf first", { [dbfKey]: { delay: 100 } }, 8000, true],
  ]) {
    await run(name, async f => {
      if (cached) await f.seed();
      f.client.loadedShards.add("existing");
      f.pair("A", delay, opts);
      const job = f.start({ silent: cached });
      await f.until(5999);
      assert.equal(f.writes.length, 0);
      assert.equal(f.client.dataUpdatedAt, cached ? "C" : null);
      assert.equal(f.client.dbfIdIndex.get(1)?.cardId, cached ? "C" : undefined);
      assert.equal(f.state.dataStatus.loading, !cached);
      await f.until(6000);
      await job;
      assert.equal(f.calls.length, 2);
      assert(f.calls.every(c => c.signal.aborted));
      assert(f.client.loadedShards.has("existing"));
      f.check(cached ? "C" : null, 0, cached ? null : deadline);
    });
  }

  for (const status of [200, 304, 404]) {
    await run("late after B " + status, async f => {
      await f.seed();
      f.pair("A", 9000, { status });
      f.pair("B", 300);
      const old = f.start({ silent: true });
      await f.until(6100);
      await old;
      f.check("C", 0);
      assert.equal(f.calls[0].headers["If-None-Match"], "C");
      const current = f.start({ force: true });
      await f.until(6400);
      await current;
      f.check("B", 4);
    });
  }
  await run("only old index arrives late", async f => {
    f.pair("A", 9000, { [dbfKey]: { delay: 500 } });
    f.pair("B", 300);
    const old = f.start();
    await f.until(6100);
    await old;
    f.check(null, 0, deadline);
    const current = f.start();
    await f.until(6400);
    await current;
    f.check("B", 4);
  });

  for (const status of [304, 404]) {
    await run("valid cache " + status, async f => {
      await f.seed();
      f.pair("A", 100, { status });
      const job = f.start();
      await f.until(100);
      await job;
      f.check("C", 0);
      assert.equal(f.client.source, "cache");
      assert.equal(f.state.dataStatus.fromCache, true);
    });
  }
  await run("valid retries", async f => {
    f.pair("X", 100, { status: 503 });
    f.pair("Y", 100, { status: 429 });
    f.pair("A", 100);
    const job = f.start();
    await f.until(1500);
    await job;
    assert.deepEqual(f.calls.map(c => c.at), [0, 0, 500, 500, 1400, 1400]);
    f.check("A", 4);
  });
  await run("early failure cancels outstanding DBF", async f => {
    f.pair("A", 4000, { [indexKey]: { delay: 100, status: 404 } });
    const job = f.start();
    await f.until(100);
    await job;
    assert(f.calls[1].signal.aborted);
    f.check(null, 0, "HTTP 404 for /output/mulligan_index.js");
  });
  await run("old finally during B, repeated takeover", async f => {
    f.pair("A", 300);
    f.pair("B", 2500);
    f.pair("D", 1200);
    f.pair("E", 100);
    const a = f.start();
    await f.until(100);
    const b = f.start();
    const loading = f.snapshot();
    await f.until(400);
    await a;
    assert.equal(f.snapshot(), loading);
    assert.equal(f.state.dataStatus.loading, true);
    assert.equal(f.panels.length, 2);
    assert(!f.calls[2].signal.aborted);
    const d = f.start();
    await f.until(500);
    assert(f.calls[2].signal.aborted);
    const e = f.start();
    await f.until(600);
    await e;
    f.check("E", 4);
    const published = f.snapshot();
    const pushes = f.panels.length;
    await f.until(3000);
    await Promise.all([b, d]);
    assert.equal(f.snapshot(), published);
    f.check("E", 4);
    assert.equal(f.panels.length, pushes);
  });
  for (const when of [100, 6100]) {
    await run("quit at " + when, async f => {
      await f.seed();
      f.pair("A", 8000);
      const old = f.start({ silent: true });
      await f.until(when);
      f.quit();
      await f.start();
      assert.equal(f.calls.length, 2);
      f.check("C", 0);
      const stopped = f.snapshot();
      await f.until(10000);
      await old;
      assert.equal(f.snapshot(), stopped);
      f.check("C", 0);
    });
  }

  for (const arch of ["extra", "pending"]) {
    await run("late shard " + arch, async f => {
      if (arch === "pending") f.state.pendingDecksLogPayload = { code: "P" };
      f.pair("A", 100, { arch });
      f.plans.extra.push({ v: arch === "pending" ? "P" : "A", delay: 4000 });
      f.pair("B", 100);
      const old = f.start();
      await f.until(200);
      assert.equal(f.calls[2].key, "extra");
      f.state.pendingDecksLogPayload = null;
      const current = f.start();
      await f.until(300);
      await current;
      assert(f.calls[2].signal.aborted);
      f.check("B", 8);
      const published = f.snapshot();
      const pushes = f.panels.length;
      await f.until(5000);
      await old;
      assert.equal(f.snapshot(), published);
      f.check("B", 8);
      assert.equal(f.panels.length, pushes);
      assert.equal(f.client.loadedShards.size, 0);
    });
  }
  await run("hydrate superseded", async f => {
    await f.seed();
    const read = f.mem.promises.readFile;
    let resume;
    f.mem.promises.readFile = p => new Promise(resolve => {
      const value = read(p);
      resume = () => resolve(value);
    });
    const old = assert.rejects(f.hydrate(), { name: "AbortError" });
    await f.until(10);
    f.mem.promises.readFile = read;
    f.pair("B", 100);
    const job = f.start();
    await f.until(110);
    await job;
    resume();
    await old;
    f.check("B", 4);
  });
  await run("standalone default timeout and retry", async f => {
    f.pair("X", 15000, { honor: true });
    f.pair("Y", 100, { status: 503 });
    f.pair("A", 100);
    const job = Promise.all([f.client.loadIndex(), f.client.loadDbfMap()]);
    await f.until(13400);
    await job;
    assert.deepEqual(f.calls.map(c => c.at), [0, 0, 12400, 12400, 13300, 13300]);
    assert.equal(f.writes.length, 4);
    assert.equal(f.panels.length, 0);
    assert.equal(f.client.dataUpdatedAt, "A");
    assert.equal(f.client.dbfIdIndex.get(1).cardId, "A");
  });
  const manual = (f, code) => f.selection.selectDeckByCode(code, { isManual: true });
  function selected(f, code) {
    assert.equal(f.state.selectedDeckFull, f.client.decksByCode.get(code));
    assert.equal(f.config.at(-1), code);
  }
  for (const action of ["manual", "log", "arena", "game end", "new game", "late error"]) {
    await run("sync A vs " + action, async f => {
      f.pair("A", 10, { arch: "race" });
      f.state.parser.phase = "IN_GAME";
      f.plans.extra.push({ v: "A", delay: 200, status: action === "late error" ? 404 : 200 });
      const job = f.start();
      await f.until(20);
      if (action === "manual" || action === "late error") await manual(f, "B");
      if (action === "log") assert(await f.selection.applyDecksLogMatch({ code: "B" }));
      if (action === "arena") f.state.sceneSync = { getScene: () => "DRAFT" };
      if (action === "game end" || action === "new game") f.state.parser.phase = "IDLE";
      if (action === "new game") {
        f.state.gameSeq++;
        f.state.parser.phase = "GAME_CREATED";
      }
      const before = f.config.slice();
      await f.until(220);
      await job;
      assert.deepEqual(f.config, before);
      if (before.length) selected(f, "B");
      else assert(!f.state.selectedDeckFull);
      assert.equal(f.state.dataStatus.loading, false);
      assert.equal(f.state.dataStatus.error, null);
    });
  }

  await run("manual before publication and normal log", async f => {
    f.pair("A", 10, { arch: "choices" });
    const first = f.start();
    await f.until(10);
    await first;
    f.pair("C", 10, { arch: "choices" });
    const next = f.start();
    const old = await manual(f, "B");
    f.state.pendingDecksLogPayload = { code: "A" };
    await f.until(20);
    await next;
    selected(f, "B");
    assert.notEqual(old, f.state.selectedDeckFull);
    assert.deepEqual(f.config, ["A", "B"]);
    f.plans.extra.push({ v: "P", delay: 10 });
    const log = f.selection.applyDecksLogMatch({ code: "P" });
    await f.until(30);
    assert(await log);
    selected(f, "P");
    assert(f.state.selectedDeckFull.detail && f.client.loadedShards.has("extra"));
  });

  async function startP(f, log) {
    f.pair("A", 10, { arch: "choices" });
    const job = f.start();
    await f.until(10);
    await job;
    f.plans.extra.push({ v: "P", delay: 200 });
    const late = log ? f.selection.applyDecksLogMatch({ code: "P" }) : manual(f, "P");
    return { late };
  }
  for (const log of [true, false]) {
    await run((log ? "log" : "manual") + " P vs manual B", async f => {
      const { late } = await startP(f, log);
      await manual(f, "B");
      await f.until(220);
      assert(!await late);
      selected(f, "B");
      assert.deepEqual(f.config, ["A", "B"]);
      assert(!f.state.autoMatch && !f.state.recentDecksLogMatch);
    });
  }

  await run("old P across publication", async f => {
    const { late } = await startP(f, false);
    const old = f.client.decksByCode.get("P");
    f.pair("B", 10, { arch: "pending" });
    const job = f.start();
    await f.until(20);
    await job;
    assert.notEqual(f.client.decksByCode.get("P"), old);
    const before = f.snapshot();
    await f.until(220);
    await late;
    assert(!f.client.decksByCode.get("P").detail);
    assert.equal(f.client.loadedShards.size, 0);
    assert.equal(f.snapshot(), before);
    selected(f, "B");
  });

  for (const concurrent of [false, true]) {
    await run("draft writes " + (concurrent ? "after takeover" : "after timeout"), async f => {
      await f.seed();
      const drafts = [], load = f.client.loadIndex;
      f.client.loadIndex = function (opts) {
        drafts.push(this);
        return load.call(this, opts);
      };
      f.pair("X", 9000);
      const old = f.start();
      let next;
      if (concurrent) {
        f.pair("B", 100);
        next = f.start();
      } else await f.until(6000);
      await old;
      const [a, b] = drafts;
      assert.equal(a.decks[0], a.decksByCode.get("C"));
      a.decks[0].dirty = a.indexPayload.卡组列表[0].dirty = true;
      a.cardIdIndex.get("C").dirty = a.dbfIdIndex.get(1).dirty = true;
      a.loadedShards.add("dirty");
      for (const c of [b, f.client].filter(Boolean)) {
        assert(!c.decksByCode.get("C").dirty && !c.indexPayload.卡组列表[0].dirty);
        assert(!c.cardIdIndex.get("C").dirty && !c.dbfIdIndex.get(1).dirty);
        assert(!c.loadedShards.has("dirty"));
      }
      if (next) {
        await f.until(100);
        await next;
        f.check("B", 4);
      }
    });
  }
  console.log("  [PASS] R05 data sync (" + count + " scenarios)");
};
