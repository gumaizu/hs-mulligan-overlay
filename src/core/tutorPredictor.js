"use strict";

/**
 * 定向检索（Tutor）确定性预测：纯 Node，零 Electron/IO。
 * 手牌里的定向抽牌卡 + 可信剩余牌库 → 单行确定性情报；无命中零注入。
 */

const openCardDb = require("./openCardDb");
const { getCardEffectText } = require("./cardTextIndex");

const DEFAULT_MAX_CHARS = 64;
const TUTOR_PREFIX = "【定向抽】";

const TYPE_MAP = {
  随从: "MINION",
  法术: "SPELL",
  武器: "WEAPON",
  地标: "LOCATION",
  MINION: "MINION",
  SPELL: "SPELL",
  WEAPON: "WEAPON",
  LOCATION: "LOCATION",
};

const KEYWORD_MAP = {
  战吼: { mechanic: "BATTLECRY", re: /战吼/ },
  亡语: { mechanic: "DEATHRATTLE", re: /亡语/ },
  嘲讽: { mechanic: "TAUNT", re: /嘲讽/ },
  圣盾: { mechanic: "DIVINE_SHIELD", re: /圣盾/ },
  突袭: { mechanic: "RUSH", re: /突袭/ },
  冲锋: { mechanic: "CHARGE", re: /冲锋/ },
  风怒: { mechanic: "WINDFURY", re: /风怒/ },
  法术伤害: { mechanic: "SPELLPOWER", re: /法术伤害/ },
  奥秘: { mechanic: "SECRET", re: /奥秘/ },
};

const DRAW = "抽(?:取)?";
const QTY = "(?:[一两三四五六七八九十\\d]+)?(?:张)?";
// 限定在同一句内，且不跨越「使其…」改写句，避免把「抽一张牌，使其法力值消耗为(1)」误判为定向检索。
const CLAUSE = "(?:(?!使其)[^。；;！!?？])*?";

const ATTACK_RE = new RegExp(`${DRAW}${QTY}${CLAUSE}攻击力为\\s*(\\d+)\\s*的?(随从)?`);
const ATTACK_POINT_RE = new RegExp(`${DRAW}${QTY}${CLAUSE}(\\d+)\\s*点?攻击力的随从`);
const COST_RE = new RegExp(
  `${DRAW}${QTY}${CLAUSE}法力值消耗\\s*(小于或等于|不高于|小于|大于或等于|不低于|大于|为|等于)?\\s*\\(?\\s*(\\d+)\\s*\\)?\\s*(?:点)?\\s*(或以下|或以上)?\\s*的?\\s*(随从|法术|武器|地标|牌)?`
);
const KEYWORD_RE = new RegExp(
  `${DRAW}${QTY}(?:具有|带有)?(战吼|亡语|嘲讽|圣盾|突袭|冲锋|风怒|法术伤害|奥秘)`
);
const TYPE_RE = new RegExp(`${DRAW}${QTY}(法术|武器|地标|随从)(?:牌)?`);

function stripEffectText(raw) {
  return String(raw == null ? "" : raw)
    .replace(/<[^>]*>/g, "")
    .replace(/\$/g, "")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normType(t) {
  const raw = String(t == null ? "" : t).trim();
  return TYPE_MAP[raw.toUpperCase()] || TYPE_MAP[raw] || "";
}

/**
 * 解析单张卡牌效果文本中的定向抽牌条件。
 * 返回 `{ kind: "attack"|"cost"|"type"|"keyword", ... }`；非定向抽牌返回 null。
 */
function parseTutorFilter(rawText) {
  const text = stripEffectText(rawText);
  if (!text || !/抽/.test(text)) return null;

  let m = ATTACK_RE.exec(text);
  if (m) return { kind: "attack", attack: Number(m[1]) };
  m = ATTACK_POINT_RE.exec(text);
  if (m) return { kind: "attack", attack: Number(m[1]) };

  m = COST_RE.exec(text);
  if (m) {
    const prefix = m[1] || "";
    const suffix = m[3] || "";
    let op = "eq";
    if (suffix === "或以下" || /小于|不高于/.test(prefix)) op = "lte";
    else if (suffix === "或以上" || /大于|不低于/.test(prefix)) op = "gte";
    const typeTxt = m[4] && m[4] !== "牌" ? normType(m[4]) : "";
    return {
      kind: "cost",
      cost: Number(m[2]),
      op,
      cardType: typeTxt || null,
    };
  }

  m = KEYWORD_RE.exec(text);
  if (m) {
    const keyword = m[1];
    const info = KEYWORD_MAP[keyword];
    return { kind: "keyword", keyword, mechanic: info ? info.mechanic : "" };
  }

  m = TYPE_RE.exec(text);
  if (m) {
    const cardType = normType(m[1]);
    if (cardType) return { kind: "type", cardType };
  }
  return null;
}

function matchesFilter(meta, filter) {
  if (!meta || typeof meta !== "object" || !filter) return false;
  const type = normType(meta.type);
  if (filter.kind === "attack") {
    if (type !== "MINION" || meta.attack == null) return false;
    const atk = Number(meta.attack);
    return Number.isFinite(atk) && atk === filter.attack;
  }
  if (filter.kind === "cost") {
    if (meta.cost == null) return false;
    const cost = Number(meta.cost);
    if (!Number.isFinite(cost)) return false;
    if (filter.cardType && type !== filter.cardType) return false;
    if (filter.op === "lte") return cost <= filter.cost;
    if (filter.op === "gte") return cost >= filter.cost;
    return cost === filter.cost;
  }
  if (filter.kind === "type") return type === filter.cardType;
  if (filter.kind === "keyword") {
    const info = KEYWORD_MAP[filter.keyword];
    if (!info) return false;
    if (Array.isArray(meta.mechanics) && meta.mechanics.includes(info.mechanic)) return true;
    if (info.mechanic === "SPELLPOWER" && Number(meta.spellDamage) > 0) return true;
    return info.re.test(String(meta.text || ""));
  }
  return false;
}

function safeMeta(db, cardId) {
  if (!db || typeof db.getCardMeta !== "function" || !cardId) return null;
  try {
    const meta = db.getCardMeta(String(cardId));
    return meta && typeof meta === "object" ? meta : null;
  } catch (_) {
    return null;
  }
}

function readCardText(card, cardId, db, cardTextIndex) {
  let text = "";
  try {
    const hit = getCardEffectText(cardId, cardTextIndex);
    if (typeof hit === "string") text = hit;
    else if (Array.isArray(hit)) text = String(hit[2] || "");
    else if (hit && typeof hit === "object" && typeof hit.text === "string") text = hit.text;
  } catch (_) {
    text = "";
  }
  if (!text && card && typeof card.text === "string") text = card.text;
  if (!text) {
    const meta = safeMeta(db, cardId);
    if (meta && typeof meta.text === "string") text = meta.text;
  }
  return text;
}

function extractDeckCards(myDeck) {
  if (!myDeck) return null;
  if (Array.isArray(myDeck)) return myDeck;
  if (typeof myDeck !== "object") return null;
  if (Array.isArray(myDeck.cards)) return myDeck.cards;
  if (Array.isArray(myDeck.remaining)) return myDeck.remaining;
  return null;
}

/**
 * 手牌定向抽牌卡 + 可信剩余牌库 → `【定向抽】...` 单行；无命中 / 不可信牌库返回 ""。
 */
function buildTutorPromptLine(boardSnapshot, { myDeck = null, db = openCardDb, cardTextIndex = null, maxChars = 64 } = {}) {
  try {
    const deckCards = extractDeckCards(myDeck);
    if (!deckCards || !deckCards.length) return "";
    const snap = boardSnapshot && typeof boardSnapshot === "object" ? boardSnapshot : null;
    if (!snap) return "";
    const hand = Array.isArray(snap.me && snap.me.hand)
      ? snap.me.hand
      : Array.isArray(snap.hand)
        ? snap.hand
        : [];
    if (!hand.length) return "";
    const useDb = db && typeof db.getCardMeta === "function" ? db : openCardDb;
    const rawMax = Number(maxChars);
    const cap = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_CHARS;

    const pool = [];
    const seenDeck = new Set();
    let resolvedCount = 0;
    for (const row of deckCards) {
      if (!row || typeof row !== "object") continue;
      const remain =
        row.remain != null
          ? row.remain
          : row.count != null
            ? row.count
            : row.remainCopies != null
              ? row.remainCopies
              : 1;
      if (!(Number(remain) > 0)) continue;
      const id = String(row.cardId || row.id || "").trim();
      const rowName = typeof row.name === "string" ? row.name.trim() : "";
      if (!id && !rowName) continue;
      const key = (id || rowName).toUpperCase();
      if (seenDeck.has(key)) continue;
      seenDeck.add(key);
      const meta = safeMeta(useDb, id);
      if (!meta) continue;
      resolvedCount += 1;
      const name = String(meta.name || rowName || id).trim();
      if (!name) continue;
      pool.push({ id, name, meta });
    }
    if (!resolvedCount) return "";

    const parts = [];
    const seenHand = new Set();
    for (const card of hand) {
      if (!card || typeof card !== "object") continue;
      const cardId = String(card.cardId || card.id || "").trim();
      const cardMeta = safeMeta(useDb, cardId);
      const cardName = String(card.name || (cardMeta && cardMeta.name) || cardId).trim();
      if (!cardName) continue;
      const handKey = (cardId || cardName).toUpperCase();
      if (seenHand.has(handKey)) continue;
      seenHand.add(handKey);
      const filter = parseTutorFilter(readCardText(card, cardId, useDb, cardTextIndex));
      if (!filter) continue;
      const hits = [];
      for (const item of pool) {
        if (!matchesFilter(item.meta, filter)) continue;
        if (!hits.includes(item.name)) hits.push(item.name);
      }
      if (hits.length === 0) {
        if (resolvedCount >= 1) parts.push(`${cardName}抽空(无匹配)`);
      } else if (hits.length === 1) {
        parts.push(`${cardName}必抽:${hits[0]}`);
      } else if (hits.length <= 3) {
        parts.push(`${cardName}仅抽:${hits.join("/")}`);
      }
    }
    if (!parts.length) return "";
    const line = TUTOR_PREFIX + parts.join("；");
    if (line.length <= cap) return line;
    return cap <= 1 ? "…" : `${line.slice(0, cap - 1)}…`;
  } catch (_) {
    return "";
  }
}

module.exports = {
  parseTutorFilter,
  matchesFilter,
  buildTutorPromptLine,
};
