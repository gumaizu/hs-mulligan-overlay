"use strict";

const EventEmitter = require("events");

const _decodedCache = new Map();

const RE_DECKS_LOG_LINE = /^[A-Z]\s+[\d:.]+\s+(.*)$/;
const RE_ACTIVE_QUEUE_HEADER =
  /^(?:Finding Game With Deck|Starting Game With Deck|Playing With Deck|Selected Deck)\s*:/i;
const RE_IGNORED_HEADER =
  /^(?:Deck Contents Received|Create Deck|Delete Deck|Rename Deck)\s*:/i;
const RE_DECK_NAME = /^###\s*(.+)$/;
const RE_DECK_ID = /^#\s*Deck ID:\s*(\S+)/i;
const RE_DECK_CODE = /^(AAE[A-Za-z0-9+/=]{16,})$/;

/**
 * Decode a Hearthstone deckstring into main-deck dbfId -> count map (memoized).
 */
function decodeDeckstring(rawCode) {
  const code = String(rawCode || "").trim();
  if (!code) return null;
  if (_decodedCache.has(code)) return _decodedCache.get(code);

  try {
    const bytes = Buffer.from(code, "base64");
    if (!bytes || bytes.length < 6) return null;

    let pos = 0;
    const readVarint = () => {
      let value = 0;
      let shift = 0;
      while (pos < bytes.length) {
        const b = bytes[pos++];
        value += (b & 0x7f) * Math.pow(2, shift);
        if ((b & 0x80) === 0) return value;
        shift += 7;
        if (shift > 49) throw new Error("Varint overflow");
      }
      throw new Error("Unexpected EOF in deckstring");
    };

    const reserved = readVarint();
    if (reserved !== 0) return null;
    const version = readVarint();
    if (version !== 1) return null;
    const format = readVarint();

    const heroCount = readVarint();
    const heroes = [];
    for (let i = 0; i < heroCount; i++) {
      heroes.push(readVarint());
    }

    const cards = new Map();
    const addCard = (dbfId, count) => {
      if (dbfId > 0 && count > 0) {
        cards.set(dbfId, (cards.get(dbfId) || 0) + count);
      }
    };

    const onceCount = readVarint();
    for (let i = 0; i < onceCount; i++) addCard(readVarint(), 1);

    const twiceCount = readVarint();
    for (let i = 0; i < twiceCount; i++) addCard(readVarint(), 2);

    const nCount = readVarint();
    for (let i = 0; i < nCount; i++) {
      const dbfId = readVarint();
      const count = readVarint();
      addCard(dbfId, count);
    }

    let totalCards = 0;
    for (const cnt of cards.values()) totalCards += cnt;

    const decoded = { code, format, heroes, cards, totalCards };
    _decodedCache.set(code, decoded);
    return decoded;
  } catch {
    return null;
  }
}

function computeDeckOverlap(userCards, refCards) {
  if (!userCards || !refCards) return 0;
  let overlap = 0;
  for (const [dbfId, userCnt] of userCards.entries()) {
    const refCnt = refCards.get(dbfId) || 0;
    if (refCnt > 0) {
      overlap += Math.min(userCnt, refCnt);
    }
  }
  return overlap;
}

/**
 * Match a user's deckstring against mulligan_index.js decks by Σ min(userCnt, refCnt).
 */
function matchDeckByCode(userCode, decks = [], options = {}) {
  const userDeck = decodeDeckstring(userCode);
  if (!userDeck || userDeck.totalCards <= 0 || !Array.isArray(decks) || decks.length === 0) {
    return null;
  }

  const minOverlap = options.minOverlap != null ? options.minOverlap : 12;
  const minRatio = options.minRatio != null ? options.minRatio : 0.4;

  let best = null;
  for (const deck of decks) {
    const refCode = deck && deck["卡组代码"];
    if (!refCode) continue;
    const refDeck = decodeDeckstring(refCode);
    if (!refDeck || refDeck.totalCards <= 0) continue;

    const overlap = computeDeckOverlap(userDeck.cards, refDeck.cards);
    if (overlap <= 0) continue;

    const denom = Math.max(userDeck.totalCards, refDeck.totalCards);
    const ratio = overlap / denom;
    const games = Number(deck["总场次"] || 0);

    const candidate = {
      deck,
      overlap,
      total: userDeck.totalCards,
      refTotal: refDeck.totalCards,
      ratio,
      games,
      source: "decks_log",
    };

    if (
      !best ||
      candidate.overlap > best.overlap ||
      (candidate.overlap === best.overlap && candidate.ratio > best.ratio) ||
      (candidate.overlap === best.overlap &&
        candidate.ratio === best.ratio &&
        candidate.games > best.games)
    ) {
      best = candidate;
    }
  }

  if (!best) return null;
  const userRatio = best.overlap / userDeck.totalCards;
  if (userDeck.totalCards >= minOverlap) {
    if (best.overlap < minOverlap || userRatio < minRatio) return null;
  } else if (userRatio < 0.5) {
    return null;
  }

  return best;
}

/**
 * Fallback deck matcher using Power.log friendly class + opening-hand cardId hits + total games.
 */
function matchDeckByClassAndHand(
  friendlyClassZh,
  handCardIds = [],
  decks = [],
  cardIdIndex = null
) {
  if (!friendlyClassZh || !Array.isArray(decks) || decks.length === 0) return null;

  const sameClassDecks = decks.filter((d) => d && d["职业"] === friendlyClassZh);
  if (sameClassDecks.length === 0) return null;

  const handDbfIds = [];
  if (cardIdIndex && typeof cardIdIndex.get === "function") {
    for (const cid of handCardIds) {
      const meta = cardIdIndex.get(String(cid || ""));
      if (meta && Number.isFinite(meta.dbfId) && meta.dbfId > 0) {
        handDbfIds.push(meta.dbfId);
      }
    }
  }

  let best = null;
  for (const deck of sameClassDecks) {
    const games = Number(deck["总场次"] || 0);
    let handHits = 0;

    if (handDbfIds.length > 0 && deck["卡组代码"]) {
      const decoded = decodeDeckstring(deck["卡组代码"]);
      if (decoded) {
        for (const dbfId of handDbfIds) {
          if ((decoded.cards.get(dbfId) || 0) > 0) {
            handHits += 1;
          }
        }
      }
    }

    const candidate = {
      deck,
      handHits,
      handTotal: handCardIds.length,
      games,
      source: "power_fallback",
    };

    if (
      !best ||
      candidate.handHits > best.handHits ||
      (candidate.handHits === best.handHits && candidate.games > best.games)
    ) {
      best = candidate;
    }
  }

  return best;
}

class DecksLogParser extends EventEmitter {
  constructor() {
    super();
    this.reset();
  }

  reset() {
    this._capturingActive = false;
    this._pendingName = "";
    this._pendingDeckId = "";
    this.lastDeck = null;
  }

  getLastDeck() {
    return this.lastDeck ? { ...this.lastDeck } : null;
  }

  feedText(text) {
    const lines = String(text || "").split(/\r?\n/);
    this.feedLines(lines);
  }

  feedLines(lines) {
    for (const line of lines) {
      this.feedLine(line);
    }
  }

  feedLine(rawLine) {
    if (!rawLine || typeof rawLine !== "string") return;
    const lineMatch = rawLine.match(RE_DECKS_LOG_LINE);
    const body = (lineMatch ? lineMatch[1] : rawLine).trim();
    if (!body) return;

    if (RE_ACTIVE_QUEUE_HEADER.test(body)) {
      this._capturingActive = true;
      this._pendingName = "";
      this._pendingDeckId = "";
      return;
    }

    if (RE_IGNORED_HEADER.test(body)) {
      this._capturingActive = false;
      this._pendingName = "";
      this._pendingDeckId = "";
      return;
    }

    if (!this._capturingActive) return;

    let m = body.match(RE_DECK_NAME);
    if (m) {
      this._pendingName = m[1].trim();
      return;
    }

    m = body.match(RE_DECK_ID);
    if (m) {
      this._pendingDeckId = m[1].trim();
      return;
    }

    m = body.match(RE_DECK_CODE);
    if (m) {
      const code = m[1].trim();
      this.lastDeck = {
        name: this._pendingName || "未命名卡组",
        deckId: this._pendingDeckId || "",
        code,
      };
      this._capturingActive = false;
      this._pendingName = "";
      this._pendingDeckId = "";
      this.emit("deck:selected", this.getLastDeck());
    }
  }
}

module.exports = {
  decodeDeckstring,
  matchDeckByCode,
  matchDeckByClassAndHand,
  DecksLogParser,
};
