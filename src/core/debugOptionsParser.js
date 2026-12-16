"use strict";

/**
 * GameState.DebugPrintOptions 客户端权威可点/目标校验 + 锁手/休眠附魔常量（纯 Node，零 Electron）。
 */

const ARRIVAL_LOCKS = Object.freeze({
  BE_EVENT_100E: "MINION",
  BE_EVENT_101E: "SPELL",
});

const HAND_LOCK_ENCHANTMENTS = new Set([
  "CATA_215E",
  "EDR_526E",
  "EDR_234E2",
  "JAIL_987E",
  "BE_EVENT_100E",
  "BE_EVENT_101E",
]);

const DORMANT_ENCHANTMENT_IDS = new Set(["JAIL_850E", "JAIL_997E3"]);

const RE_OPTIONS_ID = /^\s*id=(\d+)\s*$/;
const RE_OPTION = /^\s*option\s+\d+\s+type=(\w+)\s+mainEntity=(.*?)\s+error=(\w+)/;
const RE_SUB_OPTION = /^\s*subOption\b/i;
const RE_TARGET = /^\s*target\s+\d+\s+entity=(.*?)\s+error=(\w+)/;

function extractEntityId(raw) {
  const s = String(raw || "").trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s) || 0;
  const m = s.match(/\bid=(\d+)\b/);
  return m ? Number(m[1]) || 0 : 0;
}

function createDebugOptionsState() {
  return {
    valid: false,
    optionsId: null,
    currentEntityId: null,
    inSubOption: false,
    entries: new Map(),
  };
}

function invalidateDebugOptions(state) {
  if (!state) return;
  state.valid = false;
  state.optionsId = null;
  state.currentEntityId = null;
  state.inSubOption = false;
  state.entries.clear();
}

function feedDebugOptionLine(state, body) {
  if (!state || typeof body !== "string") return;
  let m = body.match(RE_OPTIONS_ID);
  if (m) {
    invalidateDebugOptions(state);
    state.valid = true;
    state.optionsId = Number(m[1]);
    return;
  }
  if (!state.valid) return;

  m = body.match(RE_OPTION);
  if (m) {
    const type = m[1];
    const mainEntity = m[2];
    const error = m[3];
    state.inSubOption = false;
    state.currentEntityId = null;
    if (type === "POWER") {
      const eid = extractEntityId(mainEntity);
      if (eid > 0) {
        let list = state.entries.get(eid);
        if (!list) {
          list = [];
          state.entries.set(eid, list);
        }
        list.push({ error, targets: new Set() });
        state.currentEntityId = eid;
      }
    }
    return;
  }

  if (RE_SUB_OPTION.test(body)) {
    state.inSubOption = true;
    return;
  }

  m = body.match(RE_TARGET);
  if (m && !state.inSubOption && state.currentEntityId && m[2] === "NONE") {
    const tid = extractEntityId(m[1]);
    if (tid > 0) {
      const list = state.entries.get(state.currentEntityId);
      if (list && list.length > 0) {
        list[list.length - 1].targets.add(tid);
      }
    }
  }
}

function exportDebugOptionsSnapshot(state) {
  if (!state || !state.valid) return null;
  const entities = Object.create(null);
  for (const [eid, list] of state.entries.entries()) {
    const errors = list.map((x) => x.error);
    const playable = list.some((x) => x.error === "NONE");
    const targetSet = new Set();
    for (const item of list) {
      if (item.error !== "NONE") continue;
      for (const tid of item.targets) targetSet.add(tid);
    }
    entities[eid] = { errors, playable, targets: [...targetSet] };
  }
  return { optionsId: state.optionsId, entities };
}

function isHandCardLockedByOptions(debugOptions, entityId) {
  const entry = debugOptions && debugOptions.entities && debugOptions.entities[entityId];
  if (!entry || entry.playable || !Array.isArray(entry.errors) || entry.errors.length === 0) {
    return false;
  }
  return entry.errors.every((err) => err && err !== "NONE" && err !== "REQ_ENOUGH_MANA");
}

function canMinionHitFaceByOptions(debugOptions, entityId, oppHeroEntityId) {
  const heroId = Number(oppHeroEntityId) || 0;
  if (!heroId) return false;
  const entry = debugOptions && debugOptions.entities && debugOptions.entities[entityId];
  return Boolean(entry && entry.playable && Array.isArray(entry.targets) && entry.targets.includes(heroId));
}

module.exports = {
  ARRIVAL_LOCKS,
  HAND_LOCK_ENCHANTMENTS,
  DORMANT_ENCHANTMENT_IDS,
  createDebugOptionsState,
  invalidateDebugOptions,
  feedDebugOptionLine,
  exportDebugOptionsSnapshot,
  isHandCardLockedByOptions,
  canMinionHitFaceByOptions,
};
