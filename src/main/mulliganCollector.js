"use strict";

/**
 * 起手留牌 / 抽牌实局采集器（纯 Node、零 Electron 依赖）。
 *
 * 仅在内存中追踪单局的起手候选、换牌结果、开局后抽牌与各实体 zone 变化；
 * 在开局、切局或回合回溯时安全清零，防止跨局串号。
 */

function cardKey(c) {
  return String((c && (c.cardId || c.entityName || c.name)) || "").trim();
}

function createMulliganCollector(getParser) {
  const state = {
    opening: [],
    mulliganed: new Set(),
    drawn: [],
    zones: new Map(),
    lastTurn: 0,
  };

  const resolveParser = (parser) =>
    parser || (typeof getParser === "function" ? getParser() : null);

  function resetCollect() {
    state.opening = [];
    state.mulliganed = new Set();
    state.drawn = [];
    state.zones = new Map();
    state.lastTurn = 0;
  }

  function seedZones(parser) {
    try {
      const p = resolveParser(parser);
      const entities = p && p.entities;
      if (!entities || typeof entities.forEach !== "function") return;
      entities.forEach((e, id) => {
        if (e && typeof e === "object" && e.zone) {
          state.zones.set(id, String(e.zone));
        }
      });
    } catch {
      // 采集失败不影响对局主流程
    }
  }

  function startMulligan(mulliganCards, parser) {
    resetCollect();
    const list = Array.isArray(mulliganCards) ? mulliganCards : [];
    state.opening = list
      .map((c) => ({ entityId: c && c.entityId, cardId: cardKey(c) }))
      .filter((c) => c.entityId != null && c.cardId);
    seedZones(parser);
  }

  function resetOnRollback(parser) {
    resetCollect();
    try {
      const p = resolveParser(parser);
      if (!p) return;
      const turn = Number(p.displayTurn != null ? p.displayTurn : p.turn) || 0;
      state.lastTurn = turn > 0 ? turn : 0;
      seedZones(p);
    } catch {
      // ignore
    }
  }

  function collectTracker(parser) {
    try {
      const p = resolveParser(parser);
      if (!p) return;
      const turn = Number(p.displayTurn != null ? p.displayTurn : p.turn) || 0;
      if (turn > 0 && turn < state.lastTurn) resetCollect();
      if (turn > state.lastTurn) state.lastTurn = turn;
      const entities = p.entities;
      if (!entities || typeof entities.forEach !== "function") return;
      const localId = p.localPlayerId;
      const openingIds = new Set(state.opening.map((c) => c.entityId));
      entities.forEach((e, id) => {
        if (!e || typeof e !== "object") return;
        const curr = String(e.zone || "");
        const prev = state.zones.get(id);
        if (!curr || curr === prev) return;
        if (
          curr === "HAND" &&
          prev === "DECK" &&
          p.mainGameStarted === true &&
          localId != null &&
          Number(e.controller) === Number(localId) &&
          !e.isCoinCard
        ) {
          const key = cardKey(e);
          if (key) state.drawn.push(key);
        } else if (prev === "HAND" && curr === "DECK" && openingIds.has(id)) {
          state.mulliganed.add(id);
        }
        state.zones.set(id, curr);
      });
    } catch {
      // 采集失败不影响对局主流程
    }
  }

  function buildMatchRecordFields() {
    const openingKept = [];
    const openingMulliganed = [];
    for (const c of state.opening) {
      if (state.mulliganed.has(c.entityId)) openingMulliganed.push(c.cardId);
      else openingKept.push(c.cardId);
    }
    const drawnCards = state.drawn.slice();
    const hasOpening = openingKept.length + openingMulliganed.length > 0;
    return {
      ...(hasOpening ? { openingKept, openingMulliganed } : {}),
      ...(hasOpening || drawnCards.length ? { drawnCards } : {}),
    };
  }

  function getSnapshot() {
    return {
      opening: state.opening.slice(),
      mulliganed: Array.from(state.mulliganed),
      drawn: state.drawn.slice(),
      lastTurn: state.lastTurn,
      zoneCount: state.zones.size,
    };
  }

  return {
    resetCollect,
    seedZones,
    startMulligan,
    resetOnRollback,
    collectTracker,
    buildMatchRecordFields,
    getSnapshot,
  };
}

module.exports = { cardKey, createMulliganCollector };
