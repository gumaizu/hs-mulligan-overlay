"use strict";

const COIN_CARD_ID = "GAME_005";
const HAND_TAGS = new Set(["HAND_BUFFED", "DISCOUNTED", "FORGED"]);

function createHandMetaTracker({ oppPlayerId = 2, oppGoingSecond = false } = {}) {
  const hand = new Map();
  const publicCards = new Map();
  const knownCache = new Map();
  let blockStack = [];
  let currentTurn = 0;
  let inMulligan = false;
  let mulliganPending = 0;
  let initialEntered = 0;
  const maxInitial = oppGoingSecond ? 4 : 3;
  const key = (id) => String(id);
  const toNum = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const isOpp = (c) => c != null && Number(c) === Number(oppPlayerId);

  function addTag(meta, tag) {
    if (!meta || !HAND_TAGS.has(tag)) return;
    if (!meta.tags) meta.tags = [];
    if (!meta.tags.includes(tag)) meta.tags.push(tag);
  }

  function resolveCreator({ displayedCreatorCardId, creatorCardId, creatorEntityId }) {
    if (displayedCreatorCardId) return displayedCreatorCardId;
    if (creatorCardId) return creatorCardId;
    if (creatorEntityId != null) {
      const cached = publicCards.get(key(creatorEntityId));
      if (cached) return cached;
    }
    for (let i = blockStack.length - 1; i >= 0; i--) {
      const b = blockStack[i];
      if (b.cardId) return b.cardId;
      if (b.entityId != null) {
        const cached = publicCards.get(key(b.entityId));
        if (cached) return cached;
      }
    }
    return null;
  }

  function setTurn(turn) {
    currentTurn = toNum(turn, 0);
  }

  function onStepChange(step) {
    const s = String(step || "").toUpperCase();
    if (s === "BEGIN_MULLIGAN") { inMulligan = true; mulliganPending = 0; initialEntered = 0; }
    else if (s === "MAIN_READY") { inMulligan = false; mulliganPending = 0; }
  }

  function onBlockStart({ type, entityId, cardId } = {}) {
    blockStack.push({ type: type || null, entityId: entityId == null ? null : entityId, cardId: cardId || null });
    if (entityId != null && cardId) publicCards.set(key(entityId), cardId);
  }
  function onBlockEnd() { blockStack.pop(); }
  function onEntityRevealed({ entityId, cardId } = {}) {
    if (entityId == null || !cardId) return;
    const id = key(entityId);
    publicCards.set(id, cardId);
    knownCache.set(id, cardId);
    const meta = hand.get(id);
    if (meta) meta.knownCardId = cardId;
  }
  function onEntityHidden({ entityId } = {}) {
    if (entityId == null) return;
    const id = key(entityId);
    publicCards.delete(id);
    knownCache.delete(id);
    const meta = hand.get(id);
    if (meta && meta.origin !== "RETURNED" && meta.origin !== "COIN") meta.knownCardId = null;
  }

  function onEntityZoneChange(ev = {}) {
    const { entityId, controller, fromZone, toZone, zonePosition, cardId, creatorEntityId, creatorCardId, displayedCreatorCardId, isCoin } = ev;
    if (entityId == null || !isOpp(controller)) return;
    const id = key(entityId);
    const fz = String(fromZone || "").toUpperCase();
    const tz = String(toZone || "").toUpperCase();

    if (tz === "HAND") {
      if (fz === "HAND") {
        const existing = hand.get(id);
        if (existing) existing.zonePosition = toNum(zonePosition, existing.zonePosition);
        return;
      }
      let origin, known = null, creator = null;
      const coin = Boolean(isCoin) || cardId === COIN_CARD_ID || (inMulligan && oppGoingSecond && fz !== "DECK");
      if (coin) {
        origin = "COIN";
        known = COIN_CARD_ID;
        knownCache.set(id, COIN_CARD_ID);
      } else if (fz === "PLAY") {
        origin = "RETURNED";
        known = knownCache.get(id) || publicCards.get(id) || cardId || null;
        if (known) knownCache.set(id, known);
      } else if (fz === "DECK") {
        if (!inMulligan) origin = "DRAWN";
        else if (mulliganPending > 0) {
          origin = "MULLIGAN_REDRAW";
          mulliganPending--;
        } else if (initialEntered >= maxInitial) origin = "MULLIGAN_REDRAW";
        else {
          origin = "MULLIGAN_KEPT";
          initialEntered++;
        }
      } else {
        origin = "CREATED";
        creator = resolveCreator({ displayedCreatorCardId, creatorCardId, creatorEntityId });
        known = cardId || null;
        if (known) knownCache.set(id, known);
      }
      hand.set(id, { entityId, zonePosition: toNum(zonePosition, 0), enteredTurn: currentTurn, origin, creatorCardId: creator, knownCardId: known, tags: [] });
      return;
    }

    if (fz === "HAND") {
      const meta = hand.get(id);
      if (!meta) return;
      hand.delete(id);
      if (inMulligan && meta.origin !== "COIN") mulliganPending++;
      if (tz === "DECK") {
        knownCache.delete(id);
        publicCards.delete(id);
      } else if (tz === "PLAY") {
        const known = cardId || meta.knownCardId;
        if (known) {
          knownCache.set(id, known);
          publicCards.set(id, known);
        }
      }
    }
  }

  function onTagChange({ entityId, tag, value } = {}) {
    if (entityId == null || tag == null) return;
    const meta = hand.get(key(entityId));
    if (!meta) return;
    const t = String(tag).toUpperCase();
    if (t === "ZONE_POSITION" || t === "TAG_ZONE_POSITION") meta.zonePosition = toNum(value, meta.zonePosition);
    else if (t === "FORGED" || t === "TAG_FORGED") {
      if (value === true || Number(value) > 0 || value === "true") addTag(meta, "FORGED");
    }
  }

  function markHandTag(tag, entityIds) {
    const t = String(tag || "").toUpperCase();
    if (!HAND_TAGS.has(t) || entityIds == null) return;
    const list = Array.isArray(entityIds) || entityIds instanceof Set ? Array.from(entityIds) : [entityIds];
    for (const eid of list) {
      const meta = hand.get(key(eid));
      if (meta) addTag(meta, t);
    }
  }

  function getOpponentHand() {
    return Array.from(hand.values())
      .map((m) => ({ entityId: m.entityId, zonePosition: m.zonePosition, enteredTurn: m.enteredTurn, origin: m.origin, creatorCardId: m.creatorCardId, knownCardId: m.knownCardId, tags: Array.isArray(m.tags) ? m.tags.slice() : [] }))
      .sort((a, b) => a.zonePosition - b.zonePosition);
  }

  function reset() {
    hand.clear(); publicCards.clear(); knownCache.clear();
    blockStack = []; currentTurn = 0; inMulligan = false; mulliganPending = 0; initialEntered = 0;
  }

  return { setTurn, onStepChange, onBlockStart, onBlockEnd, onEntityRevealed, onEntityHidden, onEntityZoneChange, onTagChange, markHandTag, getOpponentHand, reset };
}

module.exports = { createHandMetaTracker };
