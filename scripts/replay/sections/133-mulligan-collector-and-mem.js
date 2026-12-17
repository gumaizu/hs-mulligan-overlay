"use strict";

const fs = require("fs"), path = require("path");
const { assert, mkEmitter, mkSpy } = require("../helpers");
const { createMulliganCollector } = require("../../../src/main/mulliganCollector");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const R = path.join(__dirname, "../../..");

function testGuards() {
  const mc = path.join(R, "src/main/mulliganCollector.js");
  const pe = path.join(R, "src/main/parserEvents.js");
  assert(fs.statSync(mc).size <= 4500 && fs.statSync(pe).size <= 15500, "main size");
  assert(fs.statSync(__filename).size <= 4000, "section 133 <= 4000 B");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(mc, "utf8") + "\n" + fs.readFileSync(pe, "utf8")), "no electron");
}

function testCollector() {
  const p = { entities: new Map(), localPlayerId: 1, displayTurn: 0, mainGameStarted: false };
  const ent = (id, cardId, zone, controller = 1, x = {}) => p.entities.set(id, { id, cardId, zone, controller, ...x });
  const c = createMulliganCollector(() => p);

  ent(1, "K1", "HAND"); ent(2, "M1", "HAND"); ent(3, "COIN", "DECK", 1, { isCoinCard: true });
  ent(4, "D1", "DECK"); ent(5, "R1", "DECK"); ent(6, "B1", "PLAY"); ent(9, "O1", "DECK", 2);
  c.startMulligan([{ entityId: 1, cardId: "K1" }, { entityId: 2, cardId: "M1" }]);
  p.entities.get(2).zone = "DECK"; p.entities.get(5).zone = "HAND";
  c.collectTracker();
  p.mainGameStarted = true; p.displayTurn = 1;
  [3, 4, 6, 9].forEach((id) => { p.entities.get(id).zone = "HAND"; });
  c.collectTracker();
  assert.deepStrictEqual(c.buildMatchRecordFields(), { openingKept: ["K1"], openingMulliganed: ["M1"], drawnCards: ["D1"] });

  ent(10, "D2", "DECK");
  p.displayTurn = 4; c.collectTracker();
  p.displayTurn = 1; c.collectTracker();
  p.entities.get(10).zone = "HAND"; c.collectTracker();
  const f2 = c.buildMatchRecordFields();
  assert(!("openingKept" in f2) && !("openingMulliganed" in f2), "rollback clears opening");
  assert.deepStrictEqual(f2.drawnCards, ["D2"]);

  c.resetOnRollback(p);
  assert.strictEqual(c.getSnapshot().drawn.length, 0);
  assert.strictEqual(c.getSnapshot().zoneCount, p.entities.size);
  assert.doesNotThrow(() => createMulliganCollector().collectTracker(null));
  assert.doesNotThrow(() => c.collectTracker({ displayTurn: 2, entities: { forEach() { throw new Error("e"); } } }));
}

function mkWire(bridge) {
  const parser = Object.assign(mkEmitter(), { entities: new Map(), getTrackerInput: () => ({ phase: "IN_GAME" }) });
  const spy = mkSpy(), noop = () => {};
  setupParserEvents({
    state: { parser, decksParser: mkEmitter(), configStore: { get: () => false }, windowManager: { hideTrackers: spy.fn("hide"), showTrackers: noop }, diagnosticsBridge: bridge, gameSeq: 0 },
    applyDecksLogMatch: () => Promise.resolve(), flushTrackerPush: spy.fn("flush"), scheduleTrackerPush: noop,
    recomputeMulliganAdvice: noop, syncSlotStrip: noop, pushPanelState: spy.fn("push"), maybeApplyPowerFallback: () => Promise.resolve(),
  });
  return { parser, spy };
}

function testGameEndSample() {
  let n = 0;
  mkWire({ sampleMemory: () => { n += 1; } }).parser.emit("game:end", { result: "win" });
  assert.strictEqual(n, 1, "game:end calls sampleMemory()");
  const bad = mkWire({ sampleMemory: () => { throw new Error("boom"); } });
  assert.doesNotThrow(() => bad.parser.emit("game:end", { result: "loss" }));
  assert(bad.spy.count("hide") === 1 && bad.spy.count("push") === 1 && bad.spy.count("flush") === 1);
  assert.doesNotThrow(() => mkWire(undefined).parser.emit("game:end", { result: "tie" }));
  assert.doesNotThrow(() => mkWire({}).parser.emit("game:end", { result: "win" }));
}

module.exports = async function section133() {
  console.log("\n=== 133. mulliganCollector 拆分与局末内存采样 ===");
  testGuards(); testCollector(); testGameEndSample();
  console.log("  [PASS] mulliganCollector 独立单测 + 体积守卫 + game:end 内存采样");
};
