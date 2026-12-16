"use strict";

/**
 * 统一卡牌/文本基础归一（阶段一）：前缀变体、标准种族枚举、卡牌基础信息与脱敏。
 * 纯 Node 零 Electron；只读本地 token 兜底表与调用方传入的 cardTextIndex，零网络。
 */
const { lookupTokenFallback } = require("./tokenCardFallback");
const { getCardEffectText } = require("./cardTextIndex");

const BATTLETAG_RE = /[A-Za-z0-9\u4e00-\u9fff_.\-]{1,24}#\d{1,8}/g;
const PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|root)\/)[^\s|｜,，;；)）]*/g;

/** 战网 BattleTag / 本地路径脱敏，空值安全。 */
function sanitizeText(text) {
  return String(text == null ? "" : text).replace(BATTLETAG_RE, "玩家").replace(PATH_RE, "[路径]");
}

/** CORE_/CORE-/Legacy_ 等前缀变体 + 年份后缀归一，返回大写 cardId。 */
function stripCorePrefix(cardId) {
  const raw = String(cardId == null ? "" : cardId).trim();
  if (!raw) return "";
  return raw.replace(/^(?:CORE[_-]?|LEGACY[_-])/i, "").replace(/_20\d{2}$/i, "").toUpperCase();
}

const RACE_ENUM = new Set([
  "BEAST", "ELEMENTAL", "MURLOC", "DRAGON", "MECHANICAL", "DEMON", "PIRATE", "TOTEM",
  "UNDEAD", "NAGA", "QUILBOAR", "ALL", "SPELL",
]);
const RACE_ZH = {
  野兽: "BEAST", 元素: "ELEMENTAL", 鱼人: "MURLOC", 龙: "DRAGON", 机械: "MECHANICAL",
  恶魔: "DEMON", 海盗: "PIRATE", 图腾: "TOTEM", 亡灵: "UNDEAD", 纳迦: "NAGA", 野猪人: "QUILBOAR",
};
const RACE_NUM = {
  11: "UNDEAD", 14: "MURLOC", 15: "DEMON", 17: "MECHANICAL", 18: "ELEMENTAL", 20: "BEAST",
  21: "TOTEM", 23: "PIRATE", 24: "DRAGON", 26: "ALL",
};
// 只认已核实的牌号，绝不按牌名/效果文本猜种族。
const RACE_BY_ID = { WC_042: "ELEMENTAL", UNG_809: "ELEMENTAL", UNG_809T1: "ELEMENTAL", GIL_531: "BEAST" };

function raceToken(raw) {
  if (raw == null) return "";
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const hit = raceToken(item);
      if (hit) return hit;
    }
    return "";
  }
  if (typeof raw === "number") return RACE_NUM[raw] || "";
  const s = String(raw).trim();
  if (!s) return "";
  const upper = s.toUpperCase();
  return RACE_ENUM.has(upper) ? upper : RACE_ZH[s] || "";
}

/** 从 race/races/cardRace/CARDRACE/tags.CARDRACE 取标准种族大写枚举；未知返回 ""。 */
function extractCardRace(card) {
  if (!card || typeof card !== "object") return "";
  const tags = card.tags && typeof card.tags === "object" ? card.tags : {};
  const sources = [card.race, card.races, card.cardRace, card.CARDRACE, tags.CARDRACE, tags.race];
  for (const src of sources) {
    const hit = raceToken(src);
    if (hit) return hit;
  }
  return RACE_BY_ID[stripCorePrefix(card.cardId)] || "";
}

function indexValue(index, id) {
  if (!index) return undefined;
  if (typeof index.get === "function") return index.get(id);
  return index[id];
}

/**
 * 统一查询牌名/费用/效果文本：先本地 token 兜底（含 standardTokenFallback），
 * 再用 cardTextIndex 补齐；两者都缺时返回空串 / null，不抛异常。
 */
function resolveCardBasic(cardId, cardTextIndex = null) {
  const id = stripCorePrefix(cardId);
  const empty = { cardId: id, name: "", cost: null, text: "", type: "" };
  if (!id) return { ...empty, cardId: "" };

  const token = lookupTokenFallback(cardId) || lookupTokenFallback(id) || null;
  const raw = indexValue(cardTextIndex, cardId) || indexValue(cardTextIndex, id);
  let name = "", cost = null, text = "", type = "";
  if (typeof raw === "string") {
    text = raw;
  } else if (Array.isArray(raw) && raw.length) {
    name = String(raw[0] || "");
    cost = Number.isFinite(Number(raw[1])) ? Number(raw[1]) : null;
    text = String(raw[2] || "");
  } else if (raw && typeof raw === "object") {
    name = String(raw.name || "");
    cost = Number.isFinite(Number(raw.cost)) ? Number(raw.cost) : null;
    text = String(raw.text || "");
    type = String(raw.type || "");
  }
  if (!text) text = getCardEffectText(id, cardTextIndex);
  const fee = token && Number.isFinite(Number(token.cost)) ? Number(token.cost) : cost;
  return {
    cardId: id,
    name: (token && token.name) || name,
    cost: fee,
    text: (token && token.text) || text,
    type: (token && token.type) || type,
  };
}

module.exports = { sanitizeText, stripCorePrefix, extractCardRace, resolveCardBasic };
