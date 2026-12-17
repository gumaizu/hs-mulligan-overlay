"use strict";

/**
 * 纯 JS 卡组代码解码器（零外部依赖）：AAEBA... Base64 + LEB128 varint。
 * 只解主牌表；未收录进 dbfIdMap 的卡号静默跳过，非法输入一律返回 null。
 */
const { cardIdByDbf } = require("./dbfIdMap");

const CODE_RE = /^AAE[A-Za-z0-9+/]+={0,2}$/;
const MAX_SECTION = 400;

/** 唯一解析核心：返回 dbfId -> 张数（不依赖 dbfIdMap，`deckDetector` 也复用它）。 */
function parseDeckstring(deckCode) {
  const code = String(deckCode == null ? "" : deckCode).trim();
  if (!CODE_RE.test(code) || code.length < 16 || code.length % 4 !== 0) return null;
  try {
    const bytes = Buffer.from(code, "base64");
    if (bytes.toString("base64") !== code || bytes.length < 6) return null;
    let pos = 0;
    const readVarint = () => {
      let value = 0;
      let shift = 0;
      while (pos < bytes.length) {
        const b = bytes[pos++];
        value += (b & 0x7f) * Math.pow(2, shift);
        if ((b & 0x80) === 0) {
          if (!Number.isSafeInteger(value)) throw new Error("varint overflow");
          return value;
        }
        shift += 7;
        if (shift > 49) throw new Error("varint overflow");
      }
      throw new Error("unexpected eof");
    };

    if (readVarint() !== 0 || readVarint() !== 1) return null;
    const format = readVarint();
    const heroCount = readVarint();
    if (heroCount <= 0 || heroCount > 8) return null;
    const heroDbfIds = [];
    for (let i = 0; i < heroCount; i++) heroDbfIds.push(readVarint());

    const cards = new Map();
    const add = (dbfId, count) => {
      if (dbfId <= 0 || count <= 0) return;
      cards.set(dbfId, (cards.get(dbfId) || 0) + count);
    };
    for (const kind of [1, 2, 0]) {
      const count = readVarint();
      if (count > MAX_SECTION) return null;
      for (let i = 0; i < count; i++) {
        const dbfId = readVarint();
        add(dbfId, kind === 0 ? readVarint() : kind);
      }
    }
    let totalCards = 0;
    for (const cnt of cards.values()) totalCards += cnt;
    return { format, heroDbfIds, cards, totalCards };
  } catch {
    return null;
  }
}

function decodeDeckstring(deckCode) {
  const parsed = parseDeckstring(deckCode);
  if (!parsed) return null;
  const out = [];
  for (const [dbfId, count] of parsed.cards) {
    const cardId = cardIdByDbf(dbfId);
    if (cardId) out.push([cardId, Math.min(30, count)]);
  }
  return out.length ? { format: parsed.format, heroDbfIds: parsed.heroDbfIds, cards: out } : null;
}

module.exports = { parseDeckstring, decodeDeckstring };
