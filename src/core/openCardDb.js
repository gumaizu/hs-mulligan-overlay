"use strict";

// 洁净室开放卡牌库只读访问层；缺失/损坏安全降级为空表。
const fs = require("fs");
const path = require("path");

const DEFAULT_FILE = path.join(__dirname, "..", "..", "data", "cards-open.json");
let sourceFile = DEFAULT_FILE;
let injected = null;
let cache = null;

function emptyIndex() {
  return {
    meta: { source: "", license: "", build: null, count: 0, updatedAt: null },
    cards: {},
    byDbf: new Map(),
  };
}

function normalizeIndex(payload) {
  const idx = emptyIndex();
  if (!payload || typeof payload !== "object") return idx;
  const meta = payload._meta && typeof payload._meta === "object" ? payload._meta : payload.meta;
  if (meta && typeof meta === "object") {
    idx.meta = {
      source: meta.source || "",
      license: meta.license || "",
      build: meta.build == null ? null : String(meta.build),
      count: Number(meta.count) || 0,
      updatedAt: meta.updatedAt || null,
    };
  }
  const cards =
    payload.cards && typeof payload.cards === "object" && !Array.isArray(payload.cards)
      ? payload.cards
      : {};
  for (const id of Object.keys(cards)) {
    const card = cards[id];
    if (!card || typeof card !== "object") continue;
    const norm = typeof card.text === "string" ? card : Object.assign({}, card, { text: "" });
    idx.cards[id] = norm;
    const n = Number(norm.dbfId);
    if (norm.dbfId != null && Number.isFinite(n)) idx.byDbf.set(n, norm);
  }
  if (!idx.meta.count) idx.meta.count = Object.keys(idx.cards).length;
  return idx;
}

function loadIndex() {
  if (injected) return injected;
  if (cache) return cache;
  let payload = null;
  try {
    payload = JSON.parse(fs.readFileSync(sourceFile, "utf8"));
  } catch (_) {
    payload = null;
  }
  cache = normalizeIndex(payload);
  return cache;
}

/** 测试注入：传编译产物 { _meta, cards } 或 null 恢复默认惰性加载。 */
function setOpenDbIndex(payload) {
  injected = payload ? normalizeIndex(payload) : null;
  cache = null;
}

/** 测试注入数据文件路径（如缺失/损坏样本）：传 null 恢复默认 data/cards-open.json。 */
function setOpenDbFile(filePath) {
  sourceFile = filePath ? String(filePath) : DEFAULT_FILE;
  injected = null;
  cache = null;
}

function getOpenDbMeta() {
  return loadIndex().meta;
}

function getCardMeta(cardId) {
  const id = cardId == null ? "" : String(cardId);
  if (!id) return null;
  return loadIndex().cards[id] || null;
}

function getCardByDbfId(dbfId) {
  const n = Number(dbfId);
  if (!Number.isFinite(n)) return null;
  return loadIndex().byDbf.get(n) || null;
}

function getCardRaces(cardId) {
  const c = getCardMeta(cardId);
  return c && Array.isArray(c.races) ? c.races.slice() : [];
}

function getStaticSpellPower(cardId) {
  const c = getCardMeta(cardId);
  const n = c ? Number(c.spellDamage) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function hasMechanic(cardId, mech) {
  const c = getCardMeta(cardId);
  return Boolean(c && Array.isArray(c.mechanics) && c.mechanics.includes(mech));
}

/** 严格依据 playRequirements 含 REQ_MINION_TARGET 判定，绝不把 referencedTags 混入。 */
function isMinionOnlyTarget(cardId) {
  const c = getCardMeta(cardId);
  const req = c && c.playRequirements;
  if (!req || typeof req !== "object") return false;
  if (!Object.prototype.hasOwnProperty.call(req, "REQ_MINION_TARGET")) return false;
  const v = req.REQ_MINION_TARGET;
  return v != null && v !== false && Number(v) !== 0;
}

/** 只读列出卡牌（支持注入索引）；predicate 异常视为不匹配。 */
function listOpenCards(predicate) {
  const cards = Object.values(loadIndex().cards);
  if (typeof predicate !== "function") return cards;
  return cards.filter((c) => {
    try {
      return Boolean(predicate(c));
    } catch (_) {
      return false;
    }
  });
}

function getCardNameZh(cardId) {
  try {
    const id = cardId == null ? "" : String(cardId).trim();
    if (!id) return "";
    return require("./cardNameResolver").resolveCardNameZh(id, { getCardMeta });
  } catch (_) {
    return cardId == null ? "" : String(cardId);
  }
}

module.exports = {
  listOpenCards,
  getOpenDbMeta,
  getCardMeta,
  getCardNameZh,
  getCardByDbfId,
  getCardRaces,
  getStaticSpellPower,
  hasMechanic,
  isMinionOnlyTarget,
  setOpenDbIndex,
  setOpenDbFile,
};
