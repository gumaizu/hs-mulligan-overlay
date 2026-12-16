"use strict";

// 卡牌基础归一：前缀/种族/文本兜底/脱敏/法强与直伤/预备词条；纯 Node 零 Electron。
const { lookupTokenFallback } = require("./tokenCardFallback");
const { getCardEffectText } = require("./cardTextIndex");

const BATTLETAG_RE = /[A-Za-z0-9\u4e00-\u9fff_.\-]{1,24}#\d{1,8}/g;
const PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|root)\/)[^\s|｜,，;；)）]*/g;

function sanitizeText(text) {
  return String(text == null ? "" : text).replace(BATTLETAG_RE, "玩家").replace(PATH_RE, "[路径]");
}

function stripCorePrefix(cardId) {
  const raw = String(cardId == null ? "" : cardId).trim();
  if (!raw) return "";
  return raw.replace(/^(?:CORE[_-]?|LEGACY[_-])/i, "").replace(/_20\d{2}$/i, "").toUpperCase();
}

const RACE_ENUM = new Set(["BEAST", "ELEMENTAL", "MURLOC", "DRAGON", "MECHANICAL", "DEMON", "PIRATE", "TOTEM", "UNDEAD", "NAGA", "QUILBOAR", "ALL", "SPELL"]);
const RACE_ZH = { 野兽: "BEAST", 元素: "ELEMENTAL", 鱼人: "MURLOC", 龙: "DRAGON", 机械: "MECHANICAL", 恶魔: "DEMON", 海盗: "PIRATE", 图腾: "TOTEM", 亡灵: "UNDEAD", 纳迦: "NAGA", 野猪人: "QUILBOAR" };
const RACE_NUM = { 11: "UNDEAD", 14: "MURLOC", 15: "DEMON", 17: "MECHANICAL", 18: "ELEMENTAL", 20: "BEAST", 21: "TOTEM", 23: "PIRATE", 24: "DRAGON", 26: "ALL" };
const RACE_BY_ID = { WC_042: "ELEMENTAL", UNG_809: "ELEMENTAL", UNG_809T1: "ELEMENTAL", GIL_531: "BEAST" };

function raceToken(raw) {
  if (raw == null) return "";
  if (Array.isArray(raw)) { for (const item of raw) { const hit = raceToken(item); if (hit) return hit; } return ""; }
  if (typeof raw === "number") return RACE_NUM[raw] || "";
  const s = String(raw).trim();
  if (!s) return "";
  const upper = s.toUpperCase();
  return RACE_ENUM.has(upper) ? upper : RACE_ZH[s] || "";
}

function extractCardRace(card) {
  if (!card || typeof card !== "object") return "";
  const tags = card.tags && typeof card.tags === "object" ? card.tags : {};
  for (const src of [card.race, card.races, card.cardRace, card.CARDRACE, tags.CARDRACE, tags.race]) {
    const hit = raceToken(src);
    if (hit) return hit;
  }
  return RACE_BY_ID[stripCorePrefix(card.cardId)] || "";
}

function indexValue(index, id) {
  if (!index) return undefined;
  return typeof index.get === "function" ? index.get(id) : index[id];
}

function resolveCardBasic(cardId, cardTextIndex = null) {
  const id = stripCorePrefix(cardId);
  if (!id) return { cardId: "", name: "", cost: null, text: "", type: "" };
  const token = lookupTokenFallback(cardId) || lookupTokenFallback(id) || null;
  const raw = indexValue(cardTextIndex, cardId) || indexValue(cardTextIndex, id);
  let name = "", cost = null, text = "", type = "";
  if (typeof raw === "string") text = raw;
  else if (Array.isArray(raw) && raw.length) {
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
  return { cardId: id, name: (token && token.name) || name, cost: fee, text: (token && token.text) || text, type: (token && token.type) || type };
}

const SP_BY_ID = new Set(["EX1_012", "CS2_142", "EX1_284", "CATA_EVENT_401"]);
const SP_BY_NAME = new Set(["血法师萨尔诺斯", "狗头人地卜师", "碧蓝幼龙"]);
const BURN_FALLBACK = { CS2_029: 6, CS2_024: 3, EX1_277: 3, 火球术: 6, 寒冰箭: 3, 奥术弹幕: 3 };

function positiveInt(raw) { const n = Number(raw); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; }

function cardEffectText(card, cardTextIndex) {
  if (!card || typeof card !== "object") return "";
  const own = String(card.text || card.effectText || "").replace(/<[^>]+>/g, " ").trim();
  if (own) return own;
  return String(resolveCardBasic(card.cardId || card.id || "", cardTextIndex).text || "").replace(/<[^>]+>/g, " ").trim();
}

function extractSpellDamage(card, cardTextIndex = null) {
  if (!card || typeof card !== "object") return 0;
  const tags = card.tags && typeof card.tags === "object" ? card.tags : {};
  for (const raw of [card.spellDamage, card.spellPower, card.sp, tags.SPELLPOWER, tags.spellPower, tags.spellDamage]) {
    const n = positiveInt(raw);
    if (n > 0) return n;
  }
  const text = cardEffectText(card, cardTextIndex);
  const m = text.match(/法术伤害\s*[+＋]\s*\$?\s*(\d+)/) || text.match(/Spell Damage\s*\+\s*(\d+)/i);
  if (m) {
    if (/受伤时/.test(text) && !(positiveInt(card.damage) > 0 || (card.maxHp != null && Number(card.hp) < Number(card.maxHp)))) return 0;
    return positiveInt(m[1]);
  }
  const id = stripCorePrefix(card.cardId || card.id || "");
  return SP_BY_ID.has(id) || SP_BY_NAME.has(String(card.name || "").trim()) ? 1 : 0;
}

function extractDirectSpellDamage(card, cardTextIndex = null) {
  const empty = { baseDamage: 0, damage: 0, canFace: false, randomSplit: false, needsEmptyBoard: false };
  if (!card || typeof card !== "object") return empty;
  const id = stripCorePrefix(card.cardId || card.id || ""), name = String(card.name || "").trim();
  const raw = cardEffectText(card, cardTextIndex), clean = raw.split("@")[0].trim() || raw;
  const first = clean.split(/[。；;]/)[0] || clean;
  const m = clean.match(/造成\s*\$?\s*(\d+)\s*点伤害/) || clean.match(/Deal\s+\$?(\d+)\s+damage/i);
  const baseDamage = positiveInt(m && m[1]) || BURN_FALLBACK[id] || BURN_FALLBACK[name] || 0;
  if (!baseDamage) return empty;
  const type = String(card.type || "").toUpperCase();
  if (type && !/^(S|SPELL)$/.test(type)) return empty;
  const randomSplit = /随机分配|randomly (?:split|divided)/i.test(clean) || /随机对/.test(first);
  const minionOnly = !/所有(?:敌方)?(?:角色|敌人)|all enemies|all characters/i.test(clean) && /对所有(?:其他)?随从|所有随从|all minions/i.test(first);
  const singleMinion = /对一个(?:敌方)?随从造成|deal\s+\d+\s+damage\s+to\s+a\s+minion/i.test(first) && !/角色|英雄|enemy hero|any target/i.test(first);
  const canFace = !minionOnly && !singleMinion;
  let damage = baseDamage;
  const am = clean.match(/对所有敌人造成\s*\$?\s*(\d+)\s*点伤害/);
  if (canFace && am && am.index > (m ? m.index : -1)) damage += positiveInt(am[1]);
  const bm = clean.match(/(?:再|额外)造成\s*\$?\s*(\d+)\s*点/), bonusDamage = bm ? positiveInt(bm[1]) : 0;
  const out = { baseDamage, damage, canFace, randomSplit, needsEmptyBoard: randomSplit };
  if (bonusDamage > 0) out.bonusDamage = bonusDamage;
  return out;
}

function hasPrepareKeyword(card, cardTextIndex = null) {
  if (!card || typeof card !== "object") return false;
  const tags = card.tags;
  if (Array.isArray(tags) && tags.some((t) => Array.isArray(t) && Number(t[0]) === 1743 && Number(t[1]) === 1)) return true;
  if (tags && !Array.isArray(tags) && (Number(tags[1743]) === 1 || tags.PREPARE === 1 || tags.PREPARE === true || tags.prepare === true)) return true;
  if (card.prepare === true || card.hasPrepare === true) return true;
  const text = cardEffectText(card, cardTextIndex);
  if (!text || /获得\s*预备|当你.*预备|手中时\s*预备/.test(text)) return false;
  return /^预备(?:[。.\s]|$)|^\s*Prepare\b/i.test(text);
}

function prepareReady(card) {
  if (!card) return false;
  if (card.prepareReady === true || card.ready === true || card.prepared === true || /已经就绪/.test(String(card.text || ""))) return true;
  const base = Number(card.base && card.base.cost), cur = Number(card.cost);
  return Number.isFinite(base) && Number.isFinite(cur) && cur < base;
}

function summarizePrepareCards(snapshot, cardTextIndex = null) {
  const me = (snapshot && (snapshot.me || snapshot.self)) || {};
  const scan = (list, zone) => {
    const out = [];
    for (const c of Array.isArray(list) ? list : []) {
      if (!hasPrepareKeyword(c, cardTextIndex)) continue;
      const name = String(c.name || c.entityName || c.cardId || "").trim();
      if (!name) continue;
      out.push({ name, cardId: String(c.cardId || ""), cost: Number.isFinite(Number(c.cost)) ? Number(c.cost) : null, zone, ready: prepareReady(c) });
    }
    return out;
  };
  const hand = scan(me.hand, "hand"), board = scan(me.minions || me.board, "board");
  return { count: hand.length + board.length, ready: hand.concat(board).some((x) => x.ready), hand, board };
}

module.exports = { sanitizeText, stripCorePrefix, extractCardRace, resolveCardBasic, extractSpellDamage, extractDirectSpellDamage, hasPrepareKeyword, summarizePrepareCards };
