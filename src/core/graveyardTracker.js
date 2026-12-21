"use strict";

// 坟场与复活池追踪器：按双方独立记录阵亡随从（resurrectPool / recentDeaths）与已用/弃置法术。
// 纯 Node，不依赖 Electron；重复 entityId 去重，烧牌（DECK->GRAVEYARD）不污染复活池。
const openCardDb = require("./openCardDb");

function cardMetaName(cardId, db) {
  if (cardId == null || cardId === "") return "";
  const id = String(cardId);
  try {
    let meta = null;
    if (db) {
      if (typeof db.getCardMeta === "function") meta = db.getCardMeta(id);
      else if (db.cards && typeof db.cards === "object") meta = db.cards[id];
    } else {
      meta = openCardDb.getCardMeta(id);
    }
    return meta && meta.name ? String(meta.name) : id;
  } catch (_) {
    return id;
  }
}

function emptySide() {
  return { seenIds: new Set(), minions: [], spells: [], weapons: [] };
}

function buildSideSnapshot(side) {
  const poolMap = new Map();
  for (const m of side.minions) {
    const cur = poolMap.get(m.cardId);
    if (cur) cur.count++;
    else poolMap.set(m.cardId, { cardId: m.cardId, name: m.name, count: 1 });
  }
  const resurrectPool = Array.from(poolMap.values()).sort((a, b) => b.count - a.count);
  const recentDeaths = side.minions
    .slice(-5)
    .reverse()
    .map((m) => ({ cardId: m.cardId, name: m.name, turn: m.turn }));
  return {
    minionCount: side.minions.length,
    spellCount: side.spells.length,
    weaponCount: side.weapons.length,
    resurrectPool,
    recentDeaths,
  };
}

function createGraveyardTracker({ db, localPlayerId = 1, oppPlayerId = 2 } = {}) {
  let sides = { local: emptySide(), opp: emptySide() };

  function sideFor(controller) {
    const c = Number(controller);
    if (c === Number(localPlayerId)) return sides.local;
    if (c === Number(oppPlayerId)) return sides.opp;
    return null;
  }

  function onEnteredGraveyard({ entityId, controller, cardId, cardType, fromZone, turn } = {}) {
    const side = sideFor(controller);
    const id = cardId == null ? "" : String(cardId).trim();
    if (!side || !id) return false;
    const eid = entityId == null ? null : String(entityId);
    if (eid != null && side.seenIds.has(eid)) return false;

    const from = String(fromZone || "").toUpperCase();
    const type = String(cardType || "").toUpperCase();
    const turnNum = Number.isFinite(Number(turn)) ? Number(turn) : 0;
    const entry = { entityId: eid, cardId: id, name: cardMetaName(id, db), turn: turnNum };

    let added = false;
    if (type === "MINION" && from === "PLAY") {
      side.minions.push(entry);
      added = true;
    } else if (type === "SPELL" && (from === "PLAY" || from === "HAND" || from === "SECRET")) {
      side.spells.push(entry);
      added = true;
    } else if (type === "WEAPON" && from === "PLAY") {
      side.weapons.push(entry);
      added = true;
    }

    if (added && eid != null) side.seenIds.add(eid);
    return added;
  }

  function getSnapshot() {
    return {
      local: buildSideSnapshot(sides.local),
      opp: buildSideSnapshot(sides.opp),
    };
  }

  function reset() {
    sides = { local: emptySide(), opp: emptySide() };
  }

  return { onEnteredGraveyard, getSnapshot, reset };
}

module.exports = { createGraveyardTracker };
