"use strict";

// 洁净室奥秘反向排除状态机（基于 openCardDb 可收集奥秘池）。
const openDb = require("./openCardDb");
const {
  SECRET_TRIGGER_RULES,
  SECRET_EVENTS,
  getSecretRule,
  listSecretsByClass,
  inferSecretClassByCost,
} = require("./secretRules");
const legacy = require("./secretTrackerLegacy");
const { stripCorePrefix } = require("./cardNormalize");

const CLASSES = ["MAGE", "HUNTER", "PALADIN", "ROGUE"];

function normClass(c) {
  const s = String(c || "").trim().toUpperCase();
  return CLASSES.includes(s) ? s : "";
}

function requiresMet(rule, ctx) {
  const req = rule && rule.requires;
  if (!req) return true;
  for (const key of Object.keys(req)) {
    if (typeof ctx[key] !== "boolean") return false;
    if (ctx[key] !== req[key]) return false;
  }
  return true;
}

function createSecretTracker(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const db = opts.db;
  const standardSets = opts.standardSets;
  const rules = Object.assign({}, SECRET_TRIGGER_RULES, opts.rules || {});
  const active = new Map();
  const names = new Map();
  // 兼容旧版状态容器（secrets 数组由 legacy 函数读写）。
  const state = { secrets: [] };

  function poolOf(cls) {
    const cards = listSecretsByClass(cls, { sets: standardSets, db });
    const ids = [];
    for (const c of cards) {
      if (!c || !c.id) continue;
      names.set(String(c.id), c.name || String(c.id));
      ids.push(String(c.id));
    }
    return ids;
  }

  function eliminate(entry, cardId, reason) {
    if (!entry.candidates.has(cardId)) return false;
    if (entry.candidates.size <= 1) return false; // 目标池仅剩 1 张不再强制清空
    entry.candidates.delete(cardId);
    entry.eliminated.set(cardId, reason);
    return true;
  }

  function propagate() {
    let changed = true;
    while (changed) {
      changed = false;
      const certain = [];
      for (const entry of active.values()) {
        if (entry.candidates.size === 1) certain.push([...entry.candidates][0]);
      }
      if (!certain.length) break;
      for (const entry of active.values()) {
        if (entry.candidates.size <= 1) continue;
        for (const cardId of certain) {
          if (eliminate(entry, cardId, "mutual_exclusion")) changed = true;
        }
      }
    }
  }

  function onSecretPlayed(info = {}) {
    const src = info && typeof info === "object" ? info : {};
    const entityId = src.entityId == null ? "" : String(src.entityId);
    if (!entityId) return null;
    const secretClass =
      normClass(src.secretClass) || inferSecretClassByCost(src.cost, src.oppClass) || "";
    const classes = secretClass ? [secretClass] : CLASSES;
    const candidates = new Set();
    for (const cls of classes) for (const id of poolOf(cls)) candidates.add(id);
    const eliminated = new Map();
    for (const other of active.values()) {
      if (other.candidates.size !== 1) continue;
      const certain = [...other.candidates][0];
      if (eliminate({ candidates, eliminated }, certain, "other_certain")) {
        // 已记录
      }
    }
    const entry = {
      entityId,
      secretClass,
      playedTurn: src.playedTurn == null ? null : src.playedTurn,
      cost: src.cost == null ? null : src.cost,
      oppClass: src.oppClass ? String(src.oppClass).toUpperCase() : null,
      format: src.format || null,
      candidates,
      eliminated,
    };
    active.set(entityId, entry);
    propagate();
    return entry.entityId;
  }

  function onSecretRevealed(info = {}) {
    const src = info && typeof info === "object" ? info : {};
    const entityId = src.entityId == null ? "" : String(src.entityId);
    if (entityId) active.delete(entityId);
    const cardId = src.cardId == null ? "" : String(src.cardId);
    if (cardId) {
      for (const entry of active.values()) eliminate(entry, cardId, "revealed_elsewhere");
      propagate();
    }
    return cardId || entityId;
  }

  function onSecretRemoved(info = {}) {
    const src = info && typeof info === "object" ? info : info;
    const entityId = src && src.entityId != null ? String(src.entityId) : String(src || "");
    if (entityId) active.delete(entityId);
    return entityId;
  }

  function onGameEvent(eventType, ctx = {}) {
    const context = ctx && typeof ctx === "object" ? ctx : {};
    if (context.triggeredInBlock === true) return; // 动作短路保护
    const type = eventType == null ? "" : String(eventType);
    if (!type) return;
    for (const entry of active.values()) {
      for (const cardId of [...entry.candidates]) {
        if (entry.candidates.size <= 1) break;
        const rule = rules[cardId];
        if (!rule) continue; // 未收录奥秘永不排除
        if (!Array.isArray(rule.events) || !rule.events.includes(type)) continue;
        if (!requiresMet(rule, context)) continue; // 前置条件不满足/字段缺失绝不排除
        eliminate(entry, cardId, "event:" + type);
      }
    }
    propagate();
  }

  function nameOf(cardId) {
    if (names.has(cardId)) return names.get(cardId);
    const meta = openDb.getCardMeta(cardId);
    return meta && meta.name ? meta.name : cardId;
  }

  function getActiveSecrets() {
    return [...active.values()].map((entry) => ({
      entityId: entry.entityId,
      secretClass: entry.secretClass,
      playedTurn: entry.playedTurn,
      candidates: [...entry.candidates].map((cardId) => ({ cardId, name: nameOf(cardId) })),
      eliminated: [...entry.eliminated.entries()].map(([cardId, reason]) => ({ cardId, reason })),
    }));
  }

  function reset() {
    active.clear();
    state.secrets.length = 0;
  }

  Object.setPrototypeOf(state, { onSecretPlayed, onSecretRevealed, onSecretRemoved, onGameEvent, getActiveSecrets, reset });
  return state;
}

module.exports = Object.assign({}, legacy, {
  createSecretTracker,
  SECRET_TRIGGER_RULES,
  SECRET_EVENTS,
  getSecretRule,
  listSecretsByClass,
  inferSecretClassByCost,
});
