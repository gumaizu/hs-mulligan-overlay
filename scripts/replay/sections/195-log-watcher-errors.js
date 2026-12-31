"use strict";

// A02：真实装配 + 临时日志。仅在同步调用期间注入失败，恢复时走原有轮询/重扫。
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const { PowerLogWatcher } = require("../../../src/core/logWatcher");
const { PowerLogParser } = require("../../../src/core/powerParser");
const { MatchHistoryStore } = require("../../../src/core/matchHistory");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { setupLogWatchers, stopLogWatchers } = require("../../../src/main/logWatchers");

const P = "D 12:00:00.0000000 GameState.DebugPrintPower() - ";
const anchor = P + "CREATE_GAME";
const scene = "LoadingScreen.OnSceneLoaded() - prevMode=";
const keys = ["watcher", "decksWatcher", "loadingWatcher"];
const noop = () => {};
const fail = (code = "EIO") => { throw Object.assign(new Error(code), { code }); };

function inject(method, replace, run) {
  const original = fs[method];
  fs[method] = (...args) => replace(original, ...args);
  try { run(); } finally { fs[method] = original; }
}

function withLogs(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-a02-"));
  const power = path.join(dir, "Power.log"), decks = path.join(dir, "Decks.log");
  const loading = path.join(dir, "LoadingScreen.log");
  let now = 0;
  const lines = [], selected = [], reports = [], resets = [];
  const state = {
    parser: {
      feedLine: line => lines.push([line, state.watcher.isCatchup]),
      reset: () => resets.push("power"),
    },
    decksParser: { feedLine: line => selected.push(line), reset: () => resets.push("decks") },
  };
  const ctx = {
    state, inspectLogConfig: () => ({}), locateLogsDir: () => ({ logsDir: dir }),
    PowerLogWatcher: class extends PowerLogWatcher {
      constructor(opts) { super({ ...opts, now: () => now }); }
      start() {
        assert.equal(this.listenerCount("error"), 1, this.fileName);
        super.start();
      }
    },
    onStateChange: noop, onRotate: () => resets.push("rotate"),
    diag: (tag, detail) => reports.push([tag, detail]),
  };
  try {
    run({ dir, power, decks, loading, state, ctx, lines, selected, reports, resets,
      start: () => setupLogWatchers(ctx), advance: ms => { now += ms; } });
  } finally {
    stopLogWatchers(state);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function startup({ power, decks, loading, state, lines, selected, reports, start, advance }) {
  let leaves = 0;
  state.onSceneLeaveGameplay = () => leaves++;
  fs.writeFileSync(power, "old\n" + anchor + "\nhistory\n");
  fs.writeFileSync(decks, "old\nSelected Deck: 2\n");
  fs.writeFileSync(loading, scene + "GAMEPLAY currMode=HUB\n" + scene + "DRAFT currMode=GAMEPLAY\n");
  inject("openSync", () => fail(), () => assert.doesNotThrow(start));
  const watchers = keys.map(k => state[k]);
  assert.equal(reports.length, 3);
  assert.deepEqual(lines, []);
  assert.deepEqual(selected, []);
  start();
  keys.forEach((key, i) => {
    const w = state[key], poll = w._pollTimer, scan = w._rescanTimer;
    assert.equal(w, watchers[i]);
    assert.equal(w.offset, 0);
    assert.equal(state[key + "Status"].code, "EIO");
    w.start();
    assert(poll && scan && poll === w._pollTimer && scan === w._rescanTimer);
    assert.equal(w.listenerCount("line"), 1);
    assert.doesNotThrow(() => w.emit("error", { code: "EIO" }));
  });
  assert.equal(reports.length, 3);
  fs.appendFileSync(power, "live\n");
  fs.appendFileSync(decks, "next\n");
  advance(1000);
  // 短读后再次失败，仍不得交付半份回溯窗口。
  inject("readSync", (read, fd, buf, off, len, pos) =>
    off ? fail() : read(fd, buf, off, Math.min(8, len), pos), () => state.watcher._pollOnce());
  assert.equal(state.watcher.offset, 0);
  assert.equal(state.watcher.isCatchup, false);
  advance(2000);
  for (const key of keys) {
    state[key]._rescanAndAttach();
    state[key]._pollOnce();
    assert.equal(state[key + "Status"].status, "watching");
  }
  assert.deepEqual(lines, [[anchor, true], ["history", true], ["live", false]]);
  assert.deepEqual(selected, ["Selected Deck: 2", "next"]);
  assert.equal(leaves, 0);
  assert(state.sceneSync.isArenaMatch());
  fs.appendFileSync(loading, scene + "GAMEPLAY currMode=HUB\n");
  state.loadingWatcher._pollOnce();
  assert.equal(leaves, 1);
}

function resume({ power, state, ctx, lines, resets, start, advance }) {
  ctx.watchFile = power;
  start();
  const w = state.watcher;
  assert.equal(state.watcherStatus.status, "waiting_file");
  const input = "first\nhalf中行\r\nthird\n";
  fs.writeFileSync(power, input);
  const cut = Buffer.byteLength("first\nhalf") + 1;
  inject("readSync", (read, fd, buf, off, len, pos) =>
    pos ? fail() : read(fd, buf, off, cut, pos), () => w._rescanAndAttach());
  assert.equal(w.offset, cut);
  assert.equal(w.remainder, "half");
  assert.equal(w._reading, false);
  assert.equal(state.watcherStatus.code, "EIO");
  fs.renameSync(power, power + ".away");
  advance(1000);
  w._pollOnce();
  assert.equal(state.watcherStatus.status, "waiting_file");
  assert.equal(w.offset, cut);
  fs.renameSync(power + ".away", power);
  fs.appendFileSync(power, "last\n");
  w._rescanAndAttach();
  w._pollOnce();
  assert.equal(state.watcherStatus.status, "watching");
  assert.deepEqual(lines, ["first", "half中行", "third", "last"].map(x => [x, false]));
  assert.equal(w.offset, fs.statSync(power).size);
  assert.deepEqual(resets, []);
  fs.appendFileSync(power, "closed\n");
  inject("closeSync", (close, fd) => { close(fd); fail(); }, () => w._pollOnce());
  assert.equal(state.watcherStatus.code, "EIO");
  advance(1000);
  w._pollOnce();
  assert.equal(lines.length, 5);
  assert.equal(state.watcherStatus.status, "watching");
}

function persistent({ power, ctx, state, advance, start, reports, lines }) {
  ctx.watchFile = power;
  fs.writeFileSync(power, "a\n");
  let attempts = 0, updates = 0;
  ctx.onStateChange = () => updates++;
  inject("statSync", () => { attempts++; fail("EACCES"); }, () => {
    start();
    for (let i = 1; i <= 1200; i++) {
      advance(100);
      state.watcher._pollOnce();
      if (i % 20 === 0) state.watcher._rescanAndAttach();
    }
  });
  assert.equal(attempts, 8, "120s: 0, 1, 3, 7, 15, 31, 61, 91s");
  assert.equal(updates, 1);
  assert.deepEqual(reports, [["log-watcher", "Power.log EACCES"]]);
  assert.equal(state.watcherStatus.status, "error");
  advance(1000);
  state.watcher._pollOnce();
  assert.deepEqual(lines, [["a", false]]);
  assert.equal(state.watcherStatus.status, "watching");
}

function rotate({ dir, power, decks, state, start, advance, lines, resets }) {
  fs.writeFileSync(power, "");
  fs.writeFileSync(decks, "");
  start();
  fs.appendFileSync(power, "first\nunfinished");
  const w = state.watcher;
  w._pollOnce();
  inject("readdirSync", () => fail(), () => w._rescanAndAttach());
  assert.equal(state.watcherStatus.code, "EIO");
  advance(1000);
  w._pollOnce();
  assert.deepEqual(resets, []);
  const next = path.join(dir, "next");
  fs.mkdirSync(next);
  for (const file of [power, decks]) {
    fs.utimesSync(file, 10, 10);
    fs.writeFileSync(path.join(next, path.basename(file)), "rotated\n");
  }
  w._rescanAndAttach();
  state.decksWatcher._rescanAndAttach();
  fs.writeFileSync(path.join(next, "Power.log"), "t\n");
  w._pollOnce();
  assert.deepEqual(lines.map(x => x[0]), ["first", "rotated", "t"]);
  assert.deepEqual(resets, ["power", "rotate", "decks", "power", "rotate"]);
  const current = w.currentFile;
  fs.renameSync(current, current + ".away");
  w._pollOnce();
  w._rescanAndAttach();
  assert.equal(state.watcherStatus.status, "waiting_file");
  assert.equal(w.currentFile, current);
  fs.renameSync(current + ".away", current);
  fs.appendFileSync(current, "back\n");
  w._rescanAndAttach();
  assert.deepEqual(lines.map(x => x[0]), ["first", "rotated", "t", "back"]);
  assert.equal(resets.length, 5);
}

function shutdown({ decks, state, ctx, reports, start, advance }) {
  fs.writeFileSync(decks, "Selected Deck: 1\n");
  ctx.onStateChange = () => stopLogWatchers(state);
  inject("readSync", () => fail(), start);
  assert.equal(reports.length, 1);
  advance(90000);
  for (const key of keys) {
    const w = state[key];
    w.emit("error", { code: "EPERM" });
    w._pollOnce();
    w._rescanAndAttach();
    assert.equal(w._running, false);
    assert.equal(w._pollTimer, null);
    assert.equal(w._rescanTimer, null);
  }
  assert.equal(reports.length, 1);
}

function game(seed) {
  return [
    "CREATE_GAME", "    GameEntity EntityID=1", "        tag=GAME_SEED value=" + seed,
    "    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]",
    "FULL_ENTITY - Creating ID=4 CardID=HERO_08", "    tag=CONTROLLER value=1",
    "    tag=CARDTYPE value=HERO", "    tag=CLASS value=MAGE", "    tag=ZONE value=PLAY",
    "FULL_ENTITY - Creating ID=5 CardID=HERO_09", "    tag=CONTROLLER value=2",
    "    tag=CARDTYPE value=HERO", "    tag=CLASS value=PRIEST", "    tag=ZONE value=PLAY",
    "FULL_ENTITY - Creating ID=10 CardID=CS2_029", "    tag=CONTROLLER value=1", "    tag=ZONE value=HAND",
    "TAG_CHANGE Entity=GameEntity tag=TURN value=12",
    "TAG_CHANGE Entity=2 tag=PLAYSTATE value=WON", "TAG_CHANGE Entity=3 tag=PLAYSTATE value=LOST",
    "TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE",
  ].map(line => P + line + "\n").join("");
}

function settlement({ dir, state, power, loading, start, advance }, arena) {
  const history = path.join(dir, "match-history.json");
  Object.assign(state, {
    gameSeq: 0, parser: new PowerLogParser(), decksParser: new EventEmitter(),
    matchHistory: new MatchHistoryStore(history), configStore: { get: () => false },
  });
  setupParserEvents({
    state, pushPanelState: noop, flushTrackerPush: noop, syncSlotStrip: noop,
    recomputeMulliganAdvice: noop, scheduleTrackerPush: noop, maybeApplyPowerFallback: async () => {},
  });
  const ended = [];
  state.parser.on("game:end", e => ended.push([e.result, state.watcher.isCatchup]));
  fs.writeFileSync(loading, scene + (arena ? "DRAFT" : "HUB") + " currMode=GAMEPLAY\n");
  fs.writeFileSync(power, game(1));
  start();
  assert.deepEqual(ended, [["win", true]]);
  assert.equal(state.matchHistory.matches.length, 0);
  const next = game(2);
  const cut = next.lastIndexOf(P);
  fs.appendFileSync(power, next.slice(0, cut));
  state.watcher._pollOnce();
  fs.appendFileSync(power, next.slice(cut));
  inject("readSync", () => fail(), () => state.watcher._pollOnce());
  assert.equal(state.watcherStatus.code, "EIO");
  advance(1000);
  state.watcher._pollOnce();
  state.watcher._pollOnce();
  assert.deepEqual(ended, [["win", true], ["win", false]]);
  const saved = new MatchHistoryStore(history).matches;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].result, "win");
  assert.equal(saved[0].mode, arena ? "arena" : undefined);
}

module.exports = function testLogWatcherErrors() {
  for (const test of [startup, resume, persistent, rotate, shutdown]) withLogs(test);
  for (const arena of [false, true]) withLogs(h => settlement(h, arena));
  console.log("  [PASS] 195 A02 三路启动与恢复、断行续读、退避、轮换、停止、标准及竞技场结算");
};
