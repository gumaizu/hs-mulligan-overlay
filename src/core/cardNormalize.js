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

const SP_BY_ID = new Set(["EX1_012", "CS2_142", "EX1_284"]);
const SP_BY_NAME = new Set(["血法师萨尔诺斯", "狗头人地卜师", "碧蓝幼龙"]);
const BURN_FALLBACK = { CS2_029: 6, CS2_024: 3, EX1_277: 3, 火球术: 6, 寒冰箭: 3, 奥术弹幕: 3 };

function positiveInt(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 牌面文本：牌对象自带优先，其次 cardTextIndex/token 兜底；剥 HTML 标签。 */
function cardEffectText(card, cardTextIndex) {
  if (!card || typeof card !== "object") return "";
  const own = String(card.text || card.effectText || "").replace(/<[^>]+>/g, " ").trim();
  if (own) return own;
  return String(resolveCardBasic(card.cardId || card.id || "", cardTextIndex).text || "")
    .replace(/<[^>]+>/g, " ").trim();
}

/** 法术伤害加成：显式字段 > 效果文本「法术伤害+N / Spell Damage +N」> 已核实牌兜底。 */
function extractSpellDamage(card, cardTextIndex = null) {
  if (!card || typeof card !== "object") return 0;
  const tags = card.tags && typeof card.tags === "object" ? card.tags : {};
  for (const raw of [card.spellDamage, card.spellPower, card.sp, tags.SPELLPOWER, tags.spellPower, tags.spellDamage]) {
    const n = positiveInt(raw);
    if (n > 0) return n;
  }
  const text = cardEffectText(card, cardTextIndex);
  const m = text.match(/法术伤害\s*[+＋]\s*\$?\s*(\d+)/) || text.match(/Spell Damage\s*\+\s*(\d+)/i);
  if (m) return positiveInt(m[1]);
  const id = stripCorePrefix(card.cardId || card.id || "");
  return SP_BY_ID.has(id) || SP_BY_NAME.has(String(card.name || "").trim()) ? 1 : 0;
}

/** 直伤法术：{ baseDamage, damage, canFace, randomSplit, needsEmptyBoard }。 */
function extractDirectSpellDamage(card, cardTextIndex = null) {
  const empty = { baseDamage: 0, damage: 0, canFace: false, randomSplit: false, needsEmptyBoard: false };
  if (!card || typeof card !== "object") return empty;
  const id = stripCorePrefix(card.cardId || card.id || "");
  const name = String(card.name || "").trim();
  const text = cardEffectText(card, cardTextIndex);
  const m = text.match(/造成\s*\$?\s*(\d+)\s*点伤害/) || text.match(/Deal\s+\$?(\d+)\s+damage/i);
  const baseDamage = positiveInt(m && m[1]) || BURN_FALLBACK[id] || BURN_FALLBACK[name] || 0;
  if (!baseDamage) return empty;
  const type = String(card.type || "").toUpperCase();
  if (type && !/^(S|SPELL)$/.test(type)) return empty;
  const randomSplit = /随机分配|随机对|randomly (?:split|divided)/i.test(text);
  const aoeAll = /所有(?:敌方)?(?:角色|敌人)|all enemies|all characters/i.test(text);
  const minionOnly = /对所有(?:其他)?随从|所有随从|all minions/i.test(text) && !aoeAll;
  const singleMinion = /对一个(?:敌方)?随从造成|deal\s+\d+\s+damage\s+to\s+a\s+minion/i.test(text) &&
    !/角色|英雄|enemy hero|any target/i.test(text);
  return { baseDamage, damage: baseDamage, canFace: !minionOnly && !singleMinion, randomSplit, needsEmptyBoard: randomSplit };
}

module.exports = {
  sanitizeText, stripCorePrefix, extractCardRace, resolveCardBasic,
  extractSpellDamage, extractDirectSpellDamage,
};
