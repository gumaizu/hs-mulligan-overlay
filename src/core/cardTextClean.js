"use strict";

const { normalizeCardId } = require("./constants");

// 手牌/单卡效果的统一上限（放宽至 100 字以完整透传长文本，避免关键减费/条件被截断）。
const MAX_HAND_EFFECT_CHARS = 100;

/**
 * 剥掉炉石卡牌 HTML 标签与格式标记（<b>、[x]、$、#、转义换行），
 * 清掉动态计数占位（如 `（还剩{0}点！）`）、`&` 软换行与 `~GAMEPLAY` 内部占位。
 */
function stripCardText(rawText, maxLen = MAX_HAND_EFFECT_CHARS) {
  const cleaned = String(rawText || "")
    .replace(/（[^）]*\{\d+\}[^）]*）/g, "")
    .replace(/\{\d+\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[x\]/gi, "")
    .replace(/&/g, "")
    .replace(/~GAMEPLAY\b[\sA-Za-z0-9_\-]*/gi, "")
    .replace(/[$#]/g, "")
    .replace(/\\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  if (maxLen <= 1) return cleaned.slice(0, maxLen);
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

/** `{cardId: [name, cost, text]}` → `Map<归一 cardId, 效果>`；冲突时保留先出现的。 */
function buildCardTextMap(raw, maxChars = MAX_HAND_EFFECT_CHARS) {
  const map = new Map();
  if (!raw || typeof raw !== "object") return map;
  for (const [rawId, row] of Object.entries(raw)) {
    if (!Array.isArray(row)) continue;
    const key = normalizeCardId(rawId);
    if (!key || map.has(key)) continue;
    const text = stripCardText(row[2], maxChars);
    if (text) map.set(key, text);
  }
  return map;
}

/** 全量卡牌数组 → 只补 `map` 里没有的键；`@` 多状态取首段，空文本不收。 */
function mergePreviewCards(map, rows, maxChars = MAX_HAND_EFFECT_CHARS) {
  if (!Array.isArray(rows)) return map;
  for (const card of rows) {
    if (!card || typeof card !== "object") continue;
    const key = normalizeCardId(card.id);
    if (!key || map.has(key)) continue;
    const rawText = card.text || card.collectionText || "";
    const text = stripCardText(String(rawText).split("@")[0], maxChars);
    if (text) map.set(key, text);
  }
  return map;
}

/** 印刷基础值索引（D38）：`Map<归一 cardId, {cost, atk, hp}>`。 */
function buildBaseStats(rows) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  for (const card of rows) {
    if (!card || typeof card !== "object") continue;
    const key = normalizeCardId(card.id);
    if (!key || map.has(key)) continue;
    const stat = {};
    const cost = Number(card.cost);
    if (card.cost != null && Number.isFinite(cost)) stat.cost = cost;
    const atk = Number(card.attack);
    if (card.attack != null && Number.isFinite(atk)) stat.atk = atk;
    const hp = Number(card.health);
    if (card.health != null && Number.isFinite(hp)) stat.hp = hp;
    if (Object.keys(stat).length > 0) map.set(key, stat);
  }
  return map;
}

/** 提取附魔及非 collectible 衍生法术的中文名。 */
function buildExtraNames(rows) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  for (const card of rows) {
    if (!card || typeof card !== "object" || !card.name) continue;
    const isEnch = card.type === "ENCHANTMENT";
    const isDerivedSpell = !card.collectible && card.type === "SPELL" && (card.text || card.collectionText);
    if (!isEnch && !isDerivedSpell) continue;
    const key = normalizeCardId(card.id);
    if (key && !map.has(key)) map.set(key, String(card.name).trim());
  }
  return map;
}

function isCollectible(card) {
  return !!card && card.collectible === true;
}

const CARD_TYPE_SHORT = { MINION: "M", SPELL: "S", WEAPON: "W", LOCATION: "L", HERO: "H" };
function normalizeCardType(rawType) {
  const s = String(rawType || "");
  return CARD_TYPE_SHORT[s] || s;
}

function putCardIdEntry(map, id, name, cost, type) {
  const key = normalizeCardId(id);
  if (!key || map.has(key)) return;
  const numCost = Number(cost);
  map.set(key, {
    cardId: key,
    name: String(name || key),
    cost: cost === "-" || cost == null ? "-" : Number.isFinite(numCost) ? numCost : "-",
    type: normalizeCardType(type),
    isDamage: false,
    isQuest: false,
  });
}

function mergeCardIdRows(map, rows) {
  if (!Array.isArray(rows)) return;
  for (const c of rows) {
    if (c && c.id) putCardIdEntry(map, c.id, c.name, c.cost, c.type);
  }
}

function mergeLegacyCardIdRaw(map, raw) {
  if (!raw || typeof raw !== "object") return;
  for (const [id, row] of Object.entries(raw)) {
    if (Array.isArray(row)) putCardIdEntry(map, id, row[0], row[1], "");
  }
}

module.exports = {
  MAX_HAND_EFFECT_CHARS,
  stripCardText,
  buildCardTextMap,
  mergePreviewCards,
  buildBaseStats,
  buildExtraNames,
  isCollectible,
  normalizeCardType,
  putCardIdEntry,
  mergeCardIdRows,
  mergeLegacyCardIdRaw,
};
