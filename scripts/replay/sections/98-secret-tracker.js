"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const openDb = require("../../../src/core/openCardDb");
const { SECRET_TRIGGER_RULES: RULES, getSecretRule, listSecretsByClass: byClass, inferSecretClassByCost: infer } = require("../../../src/core/secretRules");
const { createSecretTracker: create } = require("../../../src/core/secretTracker");

const ROOT = path.join(__dirname, "../../..");
const DATA = path.join(ROOT, "data/cards-open.json");
const CORE = path.join(ROOT, "src/core");
const FILES = [
  [path.join(CORE, "openCardDb.js"), 5000],
  [path.join(CORE, "secretRules.js"), 6000],
  [path.join(CORE, "secretTracker.js"), 6500],
  [__filename, 8500],
];
const CS = "CORE_EX1_287", ME = "CORE_EX1_294", ER = "CORE_LOOT_101", VA = "EX1_594", IB = "EX1_295";
const ET = "CORE_EX1_610", FT = "CORE_EX1_611", MI = "EX1_533", WM = "CORE_LOOT_079", PT = "CORE_ULD_152";
const NS = "CORE_EX1_130", RP = "EX1_379", AB = "CORE_BT_707", SS = "CORE_REV_827", SB = "LOOT_210";
const MG = "MAGE", HU = "HUNTER", RO = "ROGUE", PA = "PALADIN";
const mk = (id, cardClass, cost, set, name) => ({ id, cardClass, cost, set, name: name || id, type: "SPELL", mechanics: ["SECRET"], collectible: true });
const cards = {
  [CS]: mk(CS, MG, 3, "CORE"), [ME]: mk(ME, MG, 3, "CORE", "镜像实体"), [ER]: mk(ER, MG, 3, "CORE"),
  [VA]: mk(VA, MG, 3, "EXPERT1"), [IB]: mk(IB, MG, 3, "EXPERT1"),
  [ET]: mk(ET, HU, 2, "CORE"), [FT]: mk(FT, HU, 2, "CORE"), [MI]: mk(MI, HU, 2, "EXPERT1"),
  [WM]: mk(WM, HU, 2, "CORE"), [PT]: mk(PT, HU, 2, "CORE"),
  [NS]: mk(NS, PA, 1, "CORE"), [RP]: mk(RP, PA, 1, "EXPERT1"),
  [AB]: mk(AB, RO, 2, "CORE"), [SS]: mk(SS, RO, 2, "CORE"), [SB]: mk(SB, RO, 2, "EXPERT1"),
};
const DB = { cards };
const DB3 = { cards: { [CS]: cards[CS], [ME]: cards[ME], [VA]: cards[VA] } };
const ids = (t, e) => {
  const s = t.getActiveSecrets().find((x) => x.entityId === e);
  assert(s);
  return s.candidates.map((c) => c.cardId);
};
const P = "PLAY_MINION", SP = "PLAY_SPELL", HM = "ATTACK_HERO_BY_MINION", HH = "ATTACK_HERO_BY_HERO", AM = "ATTACK_MINION";
const ALL = { oppBoardNotFull: true, oppHandNotFull: true, otherOppMinionAlive: true };

function testBasics() {
  for (const [file, max] of FILES) {
    const bytes = fs.statSync(file).size;
    assert(bytes <= max, `${path.basename(file)} > ${max}: ${bytes}`);
  }
  openDb.setOpenDbIndex(DB);
  assert.strictEqual(openDb.listOpenCards((c) => c.cardClass === MG).length, 5);
  assert.strictEqual(openDb.listOpenCards().length, 15);
  assert.strictEqual(openDb.listOpenCards(() => { throw new Error("x"); }).length, 0);
  openDb.setOpenDbIndex(null);
}

function testEvents() {
  const t = create({ db: DB });
  t.onSecretPlayed({ entityId: "m", secretClass: MG, playedTurn: 3 });
  t.onGameEvent(SP, {});
  let c = ids(t, "m");
  assert(!c.includes(CS));
  for (const k of [ME, ER, VA, IB]) assert(c.includes(k));
  const s = t.getActiveSecrets()[0];
  assert.strictEqual(s.candidates.find((x) => x.cardId === ME).name, "镜像实体");
  assert(s.eliminated.some((e) => e.cardId === CS && /PLAY_SPELL/.test(e.reason)));
  JSON.stringify(s);

  const m = create({ db: DB });
  m.onSecretPlayed({ entityId: "m", secretClass: MG });
  m.onGameEvent(HH, { oppBoardNotFull: true, oppHandNotFull: true });
  assert(ids(m, "m").includes(VA));
  m.onGameEvent(HM, ALL);
  assert(!ids(m, "m").includes(VA));

  const h = create({ db: DB });
  h.onSecretPlayed({ entityId: "h", secretClass: HU });
  h.onGameEvent(HH, ALL);
  assert.strictEqual(ids(h, "h").length, 5);
  h.onGameEvent(HM, ALL);
  c = ids(h, "h");
  for (const g of [ET, FT, MI, WM]) assert(!c.includes(g));
  assert(c.includes(PT));
}

function testRequires() {
  const b = create({ db: DB });
  b.onSecretPlayed({ entityId: "b", secretClass: MG });
  b.onGameEvent(P, { oppBoardNotFull: false });
  assert(ids(b, "b").includes(ME));
  assert(!ids(b, "b").includes(ER));
  b.onGameEvent(P, {});
  assert(ids(b, "b").includes(ME));

  const h = create({ db: DB });
  h.onSecretPlayed({ entityId: "h", secretClass: HU });
  h.onGameEvent(HM, { oppHandNotFull: false, otherOppMinionAlive: true });
  assert(ids(h, "h").includes(FT));
  assert(!ids(h, "h").includes(ET));

  const n = create({ db: DB });
  n.onSecretPlayed({ entityId: "n", secretClass: HU });
  n.onGameEvent(HM, { oppHandNotFull: true, otherOppMinionAlive: false });
  assert(ids(n, "n").includes(MI));
  n.onGameEvent(HM, { oppHandNotFull: true });
  assert(ids(n, "n").includes(MI));

  const u = create({ db: DB, rules: { [ME]: { events: [P], requires: { oppUndamaged: true, oppHasMinion: true } } } });
  u.onSecretPlayed({ entityId: "u", secretClass: MG });
  u.onGameEvent(P, { oppUndamaged: true });
  assert(ids(u, "u").includes(ME));
  u.onGameEvent(P, { oppUndamaged: false, oppHasMinion: true });
  assert(ids(u, "u").includes(ME));
  u.onGameEvent(P, { oppUndamaged: true, oppHasMinion: true });
  assert(!ids(u, "u").includes(ME));
}

function testGuards() {
  const t = create({ db: DB });
  t.onSecretPlayed({ entityId: "m", secretClass: MG });
  t.onGameEvent(SP, { triggeredInBlock: true });
  assert.strictEqual(ids(t, "m").length, 5);
  for (const ev of [P, HM, AM, "OPP_MINION_DIED", "HERO_POWER", "TURN_END", "OPP_TURN_START"]) t.onGameEvent(ev, ALL);
  assert(ids(t, "m").includes(IB));
}

function testMutual() {
  const t = create({ db: DB3 });
  t.onSecretPlayed({ entityId: "a", secretClass: MG });
  t.onSecretPlayed({ entityId: "b", secretClass: MG });
  t.onSecretRevealed({ entityId: "a", cardId: CS });
  assert.strictEqual(t.getActiveSecrets().length, 1);
  assert.deepStrictEqual(ids(t, "b").sort(), [ME, VA]);
  t.onGameEvent(P, { oppBoardNotFull: true });
  assert.deepStrictEqual(ids(t, "b"), [VA]);
  t.onSecretPlayed({ entityId: "c", secretClass: MG });
  const c = ids(t, "c");
  assert(!c.includes(VA) && c.includes(CS));

  const k = create({ db: DB3 });
  k.onSecretPlayed({ entityId: "d", secretClass: MG });
  k.onSecretPlayed({ entityId: "e", secretClass: MG });
  k.onGameEvent(SP, {});
  k.onGameEvent(P, { oppBoardNotFull: true });
  assert.deepStrictEqual(ids(k, "d"), [VA]);
  assert.deepStrictEqual(ids(k, "e"), [VA]);
  k.onSecretRevealed({ entityId: "d", cardId: VA });
  assert.deepStrictEqual(ids(k, "e"), [VA]);
  k.onSecretRemoved({ entityId: "e" });
  assert.strictEqual(k.getActiveSecrets().length, 0);
  k.onSecretPlayed({ entityId: "f", secretClass: MG });
  assert.strictEqual(k.getActiveSecrets()[0].candidates.length, 3);
  k.reset();
  assert.strictEqual(k.getActiveSecrets().length, 0);
}

function testClass() {
  for (const [cost, opp, want] of [[1, MG, PA], [3, HU, MG], [2, RO, RO], [2, HU, HU], [2, "WARRIOR", HU], [5, MG, null]]) {
    assert.strictEqual(infer(cost, opp), want);
  }
  const t = create({ db: DB });
  t.onSecretPlayed({ entityId: "r", secretClass: RO, cost: 3 });
  assert.deepStrictEqual(ids(t, "r").sort(), [AB, SS, SB].sort());
  t.onSecretPlayed({ entityId: "p", cost: 1, oppClass: MG });
  assert.deepStrictEqual(ids(t, "p").sort(), [NS, RP].sort());
  t.onSecretPlayed({ entityId: "m", cost: 3 });
  assert.strictEqual(ids(t, "m").length, 5);
  t.onSecretPlayed({ entityId: "r2", cost: 2, oppClass: RO });
  assert.strictEqual(ids(t, "r2").length, 3);
  t.onSecretPlayed({ entityId: "h2", cost: 2, oppClass: HU });
  assert.strictEqual(ids(t, "h2").length, 5);
  const ch = byClass(HU, { db: DB, sets: ["CORE"] });
  assert(ch.length === 4 && ch.every((c) => c.set === "CORE"));
  assert.strictEqual(getSecretRule(ET).events[0], HM);
  assert.strictEqual(getSecretRule("NOPE"), null);
}

function testReal() {
  if (!fs.existsSync(DATA)) return;
  openDb.setOpenDbIndex(null);
  const ks = Object.keys(RULES);
  assert(ks.length >= 30, "rules: " + ks.length);
  const all = new Map(openDb.listOpenCards((c) => c && c.collectible === true && Array.isArray(c.mechanics) && c.mechanics.includes("SECRET")).map((c) => [c.id, c]));
  for (const id of ks) {
    assert(all.has(id), "real card: " + id);
    assert(getSecretRule(id).events.length > 0);
  }
  const cm = byClass(MG, { sets: ["CORE"] });
  assert(cm.some((c) => c.id === CS && c.name === "法术反制"), "real pool");
  assert(cm.every((c) => c.set === "CORE" && c.cardClass === MG));
}

module.exports = async function section98() {
  testBasics();
  testEvents();
  testRequires();
  testGuards();
  testMutual();
  testClass();
  testReal();
  console.log("  [98] secret-tracker OK");
};
