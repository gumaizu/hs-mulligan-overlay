"use strict";

/**
 * 单帧战术情报总线（阶段二）：一次算完敌方构筑 / 未破奥秘 / 必杀 / 候选分差，
 * 供 trackerPush、freePlanCoach、promptContextPacker 共用同一份结果。
 * 纯 Node、零 Electron。同帧按「回合+法力+双方场面/手牌/奥秘+已交牌+候选」指纹命中缓存。
 */
const { inferOpponentDeck } = require("./oppDeckInferencer");
const { createMyDeckTracker } = require("./myDeckTracker");
const { findGuaranteedLethal } = require("./lethalFinder");
const { evaluateBurnClock } = require("./burnClockEvaluator");
const { annotateSimCandidates } = require("./turnSimCandidates");
const {
  SECRET_TRIGGERS, summarizeEnemySecrets, summarizeOppSecrets, secretProbeHint,
} = require("./secretTracker");

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const list = (v) => (Array.isArray(v) ? v : []);
const PROBE_ORDER = ["play_spell", "play_minion", "attack_minion", "attack_hero", "end_turn"];
const PROBE_TIP = {
  play_spell: "低费法术探", play_minion: "低费随从探", attack_minion: "小怪撞怪探",
  attack_hero: "小怪先撞再打脸", end_turn: "回合末留解牌",
};
const MAX_CACHE = 4;
// 无宿主注入时的兜底实例；正常路径由 trackerPush 持有单局实例。
const defaultMyDeckTracker = createMyDeckTracker();

function rawCandidates(c) {
  const raw = c.rawCandidates || c.candidates || c.simResult;
  return Array.isArray(raw) ? raw : list(raw && raw.lines);
}

function fingerprint(s, c) {
  const b = s || {}, m = b.mana || {}, me = b.me || {}, opp = b.opp || {};
  const unit = (u) => [
    String((u && (u.id || u.cardId || u.name)) || ""), num(u && u.atk),
    num(u && u.hp != null ? u.hp : u && u.health), num(u && u.rem), u && u.dormant ? 1 : 0,
  ];
  const hand = (x) => [String((x && (x.id || x.cardId || x.name)) || ""), num(x && x.cost)];
  const ts = c.trackerSnapshot || {}, so = ts.opponent || {}, ss = c.secretState || {};
  const player = ts.player || b.player || {};
  return JSON.stringify([
    b.active ? 1 : 0, b.isMyTurn ? 1 : 0, num(b.turn), num(b.displayTurn),
    num(m.avail), num(m.max), num(m.oppMax), num(me.hp) + num(me.armor), num(me.rem),
    list(me.minions).map(unit), list(me.hand).map(hand),
    num(opp.hp) + num(opp.armor), list(opp.minions).map(unit),
    me.weapon ? [num(me.weapon.atk), num(me.weapon.durability)] : 0, opp.weapon ? [num(opp.weapon.atk), num(opp.weapon.durability)] : 0,
    me.heroPower ? [String(me.heroPower.cardId || ""), num(me.heroPower.cost, 2), me.heroPower.ready === false ? 0 : 1] : 0,
    num(opp.secretCount), list(opp.secretHints),
    String(c.oppClass || so.classZh || ""),
    list(c.oppPlayed || so.playedCards).map((p) => [String((p && (p.cardId || p.id || p.name)) || ""), num(p && p.count, 1)]),
    c.isArena
      ? ["arena", player.deckCount ?? ts.ledger?.deckTotal ?? b.ledger?.deckTotal ?? me.deckCount,
          list(player.cards).map((r) => [r?.cardId, r?.inDeckCount])]
      : String(c.myDeckCode || ""),
    list(c.myPlayed).map((p) => [String((p && (p.cardId || p.id || p.name)) || ""), num(p && p.count, 1)]),
    list(ss.secrets).map((x) => [String(x && x.entityId), list(x && x.pool).length, list(x && x.excluded).length]),
    rawCandidates(c).map((x) => [String((x && (x.id || x.label)) || ""), num(x && x.score)]),
  ]);
}

/** 追踪状态优先；无追踪时回退快照数量 + 候选名。保留 secrets 字段以兼容既有消费者。 */
function normalizeSecrets(snapshot, secretState) {
  const opp = (snapshot && snapshot.opp) || {};
  const tracked = list(secretState && secretState.secrets);
  const names = [], triggers = new Set();
  for (const s of tracked) for (const c of list(s && s.pool)) {
    if (c && c.name && !names.includes(c.name)) names.push(c.name);
    for (const t of list(c && c.triggers)) triggers.add(t);
  }
  let count = tracked.length;
  if (!count) {
    count = Math.max(0, num(opp.secretCount));
    for (const h of list(opp.secretHints)) {
      const n = String(h || "").trim();
      if (n && !names.includes(n)) names.push(n);
      for (const t of list(SECRET_TRIGGERS[n])) triggers.add(t);
    }
    if (!count && names.length) count = names.length;
  }
  const probeOrder = PROBE_ORDER.filter((t) => triggers.has(t));
  const hint = secretProbeHint(opp) || (probeOrder.length ? `先${PROBE_TIP[probeOrder[0]]}再打脸` : "");
  const summary = (secretState ? summarizeEnemySecrets(secretState) : "") || summarizeOppSecrets(opp);
  const base = secretState && typeof secretState === "object" ? secretState : {};
  return { ...base, secrets: tracked, count, candidates: names, probeOrder, hint, summary };
}

function compute(snapshot, c, key) {
  const s = snapshot || {}, so = (c.trackerSnapshot || {}).opponent || {};
  const oppDeck = c.isArena ? null : inferOpponentDeck({
    oppClass: c.oppClass || so.classZh || (s.opp && s.opp.classZh) || "",
    oppPlayed: c.oppPlayed || so.playedCards || null,
    oppMaxMana: c.oppMaxMana != null ? c.oppMaxMana : (s.mana && s.mana.oppMax),
    cardTextIndex: c.cardTextIndex || null,
  });
  const secrets = normalizeSecrets(s, c.secretState || so.secretState || null);
  const cardTextIndex = c.cardTextIndex || null;
  let lethal = findGuaranteedLethal(s, { cardTextIndex });
  if (lethal && secrets.count > 0 && !lethal.hasEnemySecret) {
    lethal = { ...lethal, hasEnemySecret: true, secretProbeHint: secrets.hint };
  }
  // 我方牌库与敌方情报同帧算一次：实例由宿主持有，或退回模块内共享实例。
  const myDeckTracker = c.myDeckTracker || defaultMyDeckTracker;
  const myDeck = myDeckTracker.sync(s, c);
  const burnClock = evaluateBurnClock(s, { cardTextIndex, lethal, myDeck });
  const raw = rawCandidates(c);
  const candidates = annotateSimCandidates(Array.isArray(raw) ? { lines: raw } : raw, {
    limit: 3, snapshot: s, context: { ...c, oppDeckInference: oppDeck, secretState: secrets, burnClock },
  });
  return { oppDeck, secrets, lethal, burnClock, candidates, myDeck, meta: { fingerprint: key, cacheHit: false, computeMs: 0 } };
}

function createStore() {
  const map = new Map();
  return {
    get: (key) => map.get(key) || null,
    set(key, value) { if (map.size >= MAX_CACHE) map.clear(); map.set(key, value); return value; },
    reset() { map.clear(); },
    get size() { return map.size; },
  };
}

const defaultCache = createTurnIntelligenceCache();

/** 单局缓存：宿主持有它，换局 reset() 即可整帧清空。 */
function createTurnIntelligenceCache() {
  const store = createStore(), arena = createStore();
  const api = {
    arena,
    get: store.get,
    set: store.set,
    reset() { store.reset(); arena.reset(); },
    get size() { return store.size + arena.size; },
    build(snapshot, context) { return buildTurnIntelligence(snapshot, { ...(context || {}), cache: api }); },
  };
  return api;
}

function buildTurnIntelligence(snapshot, context = {}) {
  let c = context && typeof context === "object" ? context : {};
  if (c.isArena || c.trackerSnapshot?.isArena || snapshot?.isArena) {
    c = { ...c, isArena: true, myDeckCode: "" };
  }
  const key = fingerprint(snapshot, c);
  const host = typeof c.cache?.get === "function" ? c.cache : defaultCache;
  const cache = c.isArena ? host.arena || createStore() : host;
  const hit = cache.get(key);
  if (hit) return { ...hit, meta: { ...hit.meta, cacheHit: true, computeMs: 0 } };
  const t0 = Date.now();
  const out = compute(snapshot, c, key);
  out.meta.computeMs = Date.now() - t0;
  cache.set(key, out);
  return out;
}

module.exports = { buildTurnIntelligence, createTurnIntelligenceCache };
