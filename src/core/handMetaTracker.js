"use strict";

const COIN_CARD_ID = "GAME_005";
const HAND_TAGS = new Set(["HAND_BUFFED", "DISCOUNTED", "FORGED"]);

function createHandMetaTracker({ oppPlayerId = 2, oppGoingSecond = false } = {}) {
  const hand = new Map(), publicCards = new Map(), knownCache = new Map();
  let blockStack = [], currentTurn = 0, inMulligan = false, mulliganPending = 0, initialEntered = 0;
  const maxInitial = oppGoingSecond ? 4 : 3;
  const key = (id) => String(id);
  const toNum = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const isOpp = (c) => c != null && Number(c) === Number(oppPlayerId);

  function addTag(m, tag) {
    if (!m || !HAND_TAGS.has(tag)) return;
    if (!m.tags) m.tags = [];
    if (!m.tags.includes(tag)) m.tags.push(tag);
  }

  function resolveCreator(o) {
    if (o.displayedCreatorCardId) return o.displayedCreatorCardId;
    if (o.creatorCardId) return o.creatorCardId;
    if (o.creatorEntityId != null && publicCards.has(key(o.creatorEntityId))) return publicCards.get(key(o.creatorEntityId));
    if (o.parentCardId) return o.parentCardId;
    if (o.parentEntityId != null && publicCards.has(key(o.parentEntityId))) return publicCards.get(key(o.parentEntityId));
    for (let i = blockStack.length - 1; i >= 0; i--) {
      const b = blockStack[i];
      if (b.cardId) return b.cardId;
      if (b.entityId != null && publicCards.has(key(b.entityId))) return publicCards.get(key(b.entityId));
    }
    return null;
  }

  const setTurn = (turn) => { currentTurn = toNum(turn, 0); };
  function onStepChange(step) {
    const s = String(step || "").toUpperCase();
    if (s === "BEGIN_MULLIGAN") { inMulligan = true; mulliganPending = 0; initialEntered = 0; }
    else if (s === "MAIN_READY") { inMulligan = false; mulliganPending = 0; }
  }
  function onBlockStart({ type, entityId, cardId } = {}) {
    blockStack.push({ type: type || null, entityId: entityId == null ? null : entityId, cardId: cardId || null });
    if (entityId != null && cardId) publicCards.set(key(entityId), cardId);
  }
  const onBlockEnd = () => { blockStack.pop(); };
  function onEntityRevealed({ entityId, cardId } = {}) {
    if (entityId == null || !cardId) return;
    const id = key(entityId);
    publicCards.set(id, cardId); knownCache.set(id, cardId);
    const m = hand.get(id); if (m) m.knownCardId = cardId;
  }
  function onEntityHidden({ entityId } = {}) {
    if (entityId == null) return;
    const id = key(entityId);
    publicCards.delete(id); knownCache.delete(id);
    const m = hand.get(id);
    if (m && m.origin !== "RETURNED" && m.origin !== "COIN") m.knownCardId = null;
  }

  function onEntityZoneChange(ev = {}) {
    const { entityId, controller, fromController, stolen, fromZone, toZone, zonePosition, cardId, isCoin } = ev;
    if (entityId == null || !isOpp(controller)) return;
    const id = key(entityId), fz = String(fromZone || "").toUpperCase(), tz = String(toZone || "").toUpperCase();
    const isStolen = Boolean(stolen) || (fromController != null && !isOpp(fromController));

    if (tz === "HAND") {
      if (fz === "HAND" && !isStolen) {
        const ex = hand.get(id);
        if (ex) ex.zonePosition = toNum(zonePosition, ex.zonePosition);
        return;
      }
      let origin, known = null, creator = null;
      const coin = Boolean(isCoin) || cardId === COIN_CARD_ID || (inMulligan && oppGoingSecond && fz !== "DECK" && !isStolen);
      if (coin) {
        origin = "COIN"; known = COIN_CARD_ID; knownCache.set(id, COIN_CARD_ID);
      } else if (isStolen) {
        origin = "STOLEN"; creator = resolveCreator(ev);
        known = knownCache.get(id) || publicCards.get(id) || cardId || null;
        if (known) knownCache.set(id, known);
      } else if (fz === "PLAY") {
        origin = "RETURNED";
        known = knownCache.get(id) || publicCards.get(id) || cardId || null;
        if (known) knownCache.set(id, known);
      } else if (fz === "DECK") {
        if (!inMulligan) origin = "DRAWN";
        else if (mulliganPending > 0) { origin = "MULLIGAN_REDRAW"; mulliganPending--; }
        else if (initialEntered >= maxInitial) origin = "MULLIGAN_REDRAW";
        else { origin = "MULLIGAN_KEPT"; initialEntered++; }
      } else {
        origin = "CREATED"; creator = resolveCreator(ev); known = cardId || null;
        if (known) knownCache.set(id, known);
      }
      hand.set(id, { entityId, zonePosition: toNum(zonePosition, 0), enteredTurn: currentTurn, origin, creatorCardId: creator, knownCardId: known, tags: [] });
      return;
    }

    if (fz === "HAND") {
      const m = hand.get(id); if (!m) return;
      hand.delete(id);
      if (inMulligan && m.origin !== "COIN") mulliganPending++;
      if (tz === "DECK") { knownCache.delete(id); publicCards.delete(id); }
      else if (tz === "PLAY") {
        const known = cardId || m.knownCardId;
        if (known) { knownCache.set(id, known); publicCards.set(id, known); }
      }
    }
  }

  function onTagChange({ entityId, tag, value } = {}) {
    if (entityId == null || tag == null) return;
    const m = hand.get(key(entityId)); if (!m) return;
    const t = String(tag).toUpperCase();
    if (t === "ZONE_POSITION" || t === "TAG_ZONE_POSITION") m.zonePosition = toNum(value, m.zonePosition);
    else if ((t === "FORGED" || t === "TAG_FORGED") && (value === true || Number(value) > 0 || value === "true")) addTag(m, "FORGED");
  }

  function markHandTag(tag, entityIds) {
    const t = String(tag || "").toUpperCase();
    if (!HAND_TAGS.has(t) || entityIds == null) return;
    const list = Array.isArray(entityIds) || entityIds instanceof Set ? Array.from(entityIds) : [entityIds];
    for (const eid of list) { const m = hand.get(key(eid)); if (m) addTag(m, t); }
  }

  const getOpponentHand = () => Array.from(hand.values())
    .map((m) => ({ entityId: m.entityId, zonePosition: m.zonePosition, enteredTurn: m.enteredTurn, origin: m.origin, creatorCardId: m.creatorCardId, knownCardId: m.knownCardId, tags: Array.isArray(m.tags) ? m.tags.slice() : [] }))
    .sort((a, b) => a.zonePosition - b.zonePosition);

  function reset() {
    hand.clear(); publicCards.clear(); knownCache.clear();
    blockStack = []; currentTurn = 0; inMulligan = false; mulliganPending = 0; initialEntered = 0;
  }

  return { setTurn, onStepChange, onBlockStart, onBlockEnd, onEntityRevealed, onEntityHidden, onEntityZoneChange, onTagChange, markHandTag, getOpponentHand, reset };
}

module.exports = { createHandMetaTracker };
