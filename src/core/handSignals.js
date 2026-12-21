"use strict";

// 对手手牌情报提炼：牌名解析、槽位角标与单行摘要。
const openCardDb = require("./openCardDb");

const TAG_LABELS = { HAND_BUFFED: "增益", DISCOUNTED: "减费", FORGED: "锻造" };

function cardName(cardId, db) {
  if (cardId == null || cardId === "") return "";
  const id = String(cardId);
  try {
    if (db) {
      let meta = null;
      if (typeof db.getCardMeta === "function") meta = db.getCardMeta(id);
      else if (db.cards && typeof db.cards === "object") meta = db.cards[id];
      return meta && meta.name ? String(meta.name) : id;
    }
    const meta = openCardDb.getCardMeta(id);
    return meta && meta.name ? String(meta.name) : id;
  } catch (_) {
    return id;
  }
}

function formatHandSlotBadge(meta, { db } = {}) {
  const m = meta || {};
  let base = "";
  if (m.origin === "COIN") {
    base = "币";
  } else if (m.origin === "CREATED") {
    if (m.creatorCardId) base = "衍:" + cardName(m.creatorCardId, db);
    else if (m.knownCardId) base = "明:" + cardName(m.knownCardId, db);
    else base = "衍";
  } else if (m.origin === "STOLEN") {
    if (m.knownCardId) base = "偷:" + cardName(m.knownCardId, db);
    else if (m.creatorCardId) base = "偷:" + cardName(m.creatorCardId, db);
    else base = "偷";
  } else if (m.origin === "RETURNED") {
    base = m.knownCardId ? "回:" + cardName(m.knownCardId, db) : "回";
  } else if (m.knownCardId) {
    base = "明:" + cardName(m.knownCardId, db);
  } else if (m.origin === "MULLIGAN_KEPT") {
    base = "留";
  } else if (m.origin === "MULLIGAN_REDRAW") {
    base = "换";
  } else {
    const t = Number(m.enteredTurn);
    base = "T" + (Number.isFinite(t) ? t : "?");
  }
  const suffix = [];
  for (const raw of Array.isArray(m.tags) ? m.tags : []) {
    const label = TAG_LABELS[String(raw).toUpperCase()];
    if (label && !suffix.includes(label)) suffix.push(label);
  }
  return "[" + base + (suffix.length ? "·" + suffix.join("·") : "") + "]";
}

function buildOpponentHandSignals(handList, { currentTurn = 1, staleTurns = 4, db } = {}) {
  const list = Array.isArray(handList) ? handList.filter((x) => x && typeof x === "object") : [];
  const cur = Number(currentTurn);
  const stale = Number(staleTurns);
  let keptCount = 0;
  let returnedCount = 0;
  let staleHoldCount = 0;
  let hasCoin = false;
  const knownCards = [];
  const createdCards = [];
  const slots = [];

  for (const meta of list) {
    const isCoin = meta.origin === "COIN" || meta.knownCardId === "GAME_005";
    if (isCoin) hasCoin = true;
    if (meta.origin === "RETURNED") returnedCount++;
    if (meta.origin === "MULLIGAN_KEPT") {
      keptCount++;
      const entered = Number(meta.enteredTurn);
      if (
        !isCoin &&
        Number.isFinite(entered) &&
        Number.isFinite(cur) &&
        Number.isFinite(stale) &&
        cur - entered >= stale
      ) {
        staleHoldCount++;
      }
    }
    if (meta.knownCardId) {
      knownCards.push({
        entityId: meta.entityId,
        cardId: meta.knownCardId,
        name: cardName(meta.knownCardId, db),
      });
    }
    if (meta.origin === "CREATED") {
      const cid = meta.creatorCardId || null;
      createdCards.push({
        entityId: meta.entityId,
        cardId: meta.knownCardId || null,
        name: meta.knownCardId ? cardName(meta.knownCardId, db) : "",
        creatorCardId: cid,
        creatorName: cid ? cardName(cid, db) : "",
      });
    }
    slots.push(formatHandSlotBadge(meta, { db }));
  }

  const parts = [`对手手牌${list.length}张`];
  if (keptCount) parts.push(`留${keptCount}`);
  if (returnedCount) parts.push(`回${returnedCount}`);
  if (staleHoldCount) parts.push(`滞留${staleHoldCount}`);
  if (hasCoin) parts.push("有币");
  if (knownCards.length) parts.push("明:" + knownCards.map((c) => c.name).join("/"));
  if (createdCards.length) {
    parts.push(
      "衍:" +
        createdCards
          .map((c) => (c.creatorName ? `${c.creatorName}→${c.name || "?"}` : c.name || "?"))
          .join("/")
    );
  }
  const summaryText = parts.join(" | ");

  return { handCount: list.length, keptCount, returnedCount, staleHoldCount, hasCoin, knownCards, createdCards, slots, summaryText };
}

module.exports = { formatHandSlotBadge, buildOpponentHandSignals };
