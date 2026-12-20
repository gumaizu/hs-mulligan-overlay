"use strict";
const { lookupTokenFallback } = require("./tokenCardFallback");
const { getCardEffectText } = require("./cardTextIndex");
const BT_RE = /[A-Za-z0-9\u4e00-\u9fff_.\-]{1,24}#\d{1,8}/g;
const PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|root)\/)[^\s|｜,，;；)）]*/g;
const sanitizeText = (t) => String(t == null ? "" : t).replace(BT_RE, "玩家").replace(PATH_RE, "[路径]");
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const cid = (c) => String((c && (c.cardId || c.id)) || "");
const cname = (c) => String((c && (c.name || c.entityName || c.cardId)) || "").trim();
function stripCorePrefix(cardId) {
  const raw = String(cardId == null ? "" : cardId).trim();
  return raw ? raw.replace(/^(?:CORE[_-]?|LEGACY[_-])/i, "").replace(/_20\d{2}$/i, "").toUpperCase() : "";
}
const RACE_ENUM = new Set("BEAST ELEMENTAL MURLOC DRAGON MECHANICAL DEMON PIRATE TOTEM UNDEAD NAGA QUILBOAR ALL SPELL".split(" "));
const RACE_ZH = { 野兽: "BEAST", 元素: "ELEMENTAL", 鱼人: "MURLOC", 龙: "DRAGON", 机械: "MECHANICAL", 恶魔: "DEMON", 海盗: "PIRATE", 图腾: "TOTEM", 亡灵: "UNDEAD", 纳迦: "NAGA", 野猪人: "QUILBOAR" };
const RACE_NUM = { 11: "UNDEAD", 14: "MURLOC", 15: "DEMON", 17: "MECHANICAL", 18: "ELEMENTAL", 20: "BEAST", 21: "TOTEM", 23: "PIRATE", 24: "DRAGON", 26: "ALL" };
const RACE_BY_ID = { WC_042: "ELEMENTAL", UNG_809: "ELEMENTAL", UNG_809T1: "ELEMENTAL", GIL_531: "BEAST" };
function raceToken(raw) {
  if (raw == null) return "";
  if (Array.isArray(raw)) { for (const x of raw) { const h = raceToken(x); if (h) return h; } return ""; }
  if (typeof raw === "number") return RACE_NUM[raw] || "";
  const s = String(raw).trim(), u = s.toUpperCase();
  return !s ? "" : RACE_ENUM.has(u) ? u : RACE_ZH[s] || "";
}
function extractCardRace(card) {
  if (!card || typeof card !== "object") return "";
  const tg = card.tags && typeof card.tags === "object" ? card.tags : {};
  for (const src of [card.race, card.races, card.cardRace, card.CARDRACE, tg.CARDRACE, tg.race]) { const h = raceToken(src); if (h) return h; }
  return RACE_BY_ID[stripCorePrefix(card.cardId)] || "";
}
const indexValue = (ix, id) => (!ix ? undefined : typeof ix.get === "function" ? ix.get(id) : ix[id]);
function resolveCardBasic(cardId, ix = null) {
  const id = stripCorePrefix(cardId);
  if (!id) return { cardId: "", name: "", cost: null, text: "", type: "" };
  const tk = lookupTokenFallback(cardId) || lookupTokenFallback(id) || null;
  const raw = indexValue(ix, cardId) || indexValue(ix, id);
  let name = "", cost = null, text = "", type = "";
  if (typeof raw === "string") text = raw;
  else if (Array.isArray(raw) && raw.length) { name = String(raw[0] || ""); cost = num(raw[1]); text = String(raw[2] || ""); }
  else if (raw && typeof raw === "object") { name = String(raw.name || ""); cost = num(raw.cost); text = String(raw.text || ""); type = String(raw.type || ""); }
  if (!text) text = getCardEffectText(id, ix);
  return { cardId: id, name: (tk && tk.name) || name, cost: tk && Number.isFinite(Number(tk.cost)) ? Number(tk.cost) : cost, text: (tk && tk.text) || text, type: (tk && tk.type) || type };
}
const SP_BY_ID = new Set(["EX1_012", "CS2_142", "EX1_284", "CATA_EVENT_401"]);
const SP_BY_NAME = new Set(["血法师萨尔诺斯", "狗头人地卜师", "碧蓝幼龙"]);
const BURN_FALLBACK = { CS2_029: 6, CS2_024: 3, EX1_277: 3, 火球术: 6, 寒冰箭: 3, 奥术弹幕: 3 };
const positiveInt = (raw) => { const n = Number(raw); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
const cleanText = (s) => String(s || "").replace(/<[^>]+>/g, " ").trim();
function cardEffectText(card, ix) {
  if (!card || typeof card !== "object") return "";
  return cleanText(card.text || card.effectText) || cleanText(resolveCardBasic(cid(card), ix).text);
}
function extractSpellDamage(card, ix = null) {
  if (!card || typeof card !== "object") return 0;
  const tg = card.tags && typeof card.tags === "object" ? card.tags : {};
  for (const raw of [card.spellDamage, card.spellPower, card.sp, tg.SPELLPOWER, tg.spellPower, tg.spellDamage]) { const n = positiveInt(raw); if (n > 0) return n; }
  const text = cardEffectText(card, ix), m = text.match(/法术伤害\s*[+＋]\s*\$?\s*(\d+)/) || text.match(/Spell Damage\s*\+\s*(\d+)/i);
  if (m) return /受伤时/.test(text) && !(positiveInt(card.damage) > 0 || (card.maxHp != null && Number(card.hp) < Number(card.maxHp))) ? 0 : positiveInt(m[1]);
  return SP_BY_ID.has(stripCorePrefix(cid(card))) || SP_BY_NAME.has(cname(card)) ? 1 : 0;
}
function tagOn(card, id) {
  const t = card && card.tags;
  if (!t || typeof t !== "object") return false;
  return Array.isArray(t) ? t.some((x) => Array.isArray(x) && Number(x[0]) === id && Number(x[1]) === 1) : Number(t[id]) === 1;
}
const hasFissionKeyword = (card, ix = null) => Boolean(card && typeof card === "object" && (card.fission || tagOn(card, 4239) || /^裂变/.test(cardEffectText(card, ix))));
function isFissionCopyCard(card, ix = null) {
  if (!card || typeof card !== "object") return false;
  if (card.fissionCopy || card.isFissionCopy || tagOn(card, 4240) || /^已裂变/.test(cardEffectText(card, ix))) return true;
  const m = cid(card).trim().match(/^(.+?)t\d*$/i);
  return Boolean(m && hasFissionKeyword({ cardId: m[1] }, ix));
}
function extractDirectSpellDamage(card, ix = null) {
  const empty = { baseDamage: 0, damage: 0, canFace: false, randomSplit: false, needsEmptyBoard: false, isAoeDamage: false, aoeDamage: 0, isRandomSplitDamage: false };
  if (!card || typeof card !== "object") return empty;
  const id = stripCorePrefix(cid(card)), raw = cardEffectText(card, ix), clean = raw.split("@")[0].trim() || raw;
  const first = clean.split(/[。；;]/)[0] || clean;
  const m = clean.match(/造成\s*\$?\s*(\d+)\s*点伤害/) || clean.match(/Deal\s+\$?(\d+)\s+damage/i);
  const baseDamage = positiveInt(m && m[1]) || BURN_FALLBACK[id] || BURN_FALLBACK[cname(card)] || 0;
  if (!baseDamage) return empty;
  const tp = String(card.type || "").toUpperCase();
  if (tp && !/^(S|SPELL)$/.test(tp)) return empty;
  const isRandomSplitDamage = id === "EX1_277" || cname(card) === "奥术飞弹" || /随机分配|randomly (?:split|divided)|随机对[^。；]*?(?:发射|飞弹)/i.test(clean);
  const randomSplit = isRandomSplitDamage;
  const minionOnly = !/所有(?:敌方)?(?:角色|敌人)|all enemies|all characters/i.test(clean) && /对所有(?:敌方|其他)?随从|所有随从|all minions/i.test(first);
  const singleMinion = /对一个(?:敌方)?随从造成|deal\s+\d+\s+damage\s+to\s+a\s+minion/i.test(first) && !/角色|英雄|enemy hero|any target/i.test(first);
  const canFace = !minionOnly && !singleMinion;
  const am = clean.match(/对所有敌人造成\s*\$?\s*(\d+)\s*点伤害/);
  const aoe = canFace && am && am.index > (m ? m.index : -1) ? positiveInt(am[1]) : 0;
  const em = clean.match(/对所有敌方随从造成\s*\$?\s*(\d+)\s*点伤害/);
  const cm = clean.match(/对所有角色造成\s*\$?\s*(\d+)\s*点伤害/);
  const mm = clean.match(/对所有随从造成\s*\$?\s*(\d+)\s*点伤害/);
  const multi = clean.match(/对一个敌人造成\s*\$?\s*\d+\s*点伤害[，,]\s*并随机对[^。；]*?敌人造成\s*\$?\s*(\d+)\s*点伤害/);
  const aoeDamage = (am ? positiveInt(am[1]) : 0) || (em ? positiveInt(em[1]) : 0) || (cm ? positiveInt(cm[1]) : 0) || (mm ? positiveInt(mm[1]) : 0) || (multi ? positiveInt(multi[1]) : 0);
  const isAoeDamage = aoeDamage > 0;
  const bm = clean.match(/(?:再|额外)造成\s*\$?\s*(\d+)\s*点/), bonus = bm ? positiveInt(bm[1]) : 0;
  const out = { baseDamage, damage: baseDamage + aoe, canFace, randomSplit, needsEmptyBoard: randomSplit, isAoeDamage, aoeDamage, isRandomSplitDamage };
  if (bonus > 0) out.bonusDamage = bonus;
  if (isFissionCopyCard(card, ix)) { out.fission = out.fissionCopy = true; return out; }
  if (hasFissionKeyword(card, ix)) {
    const sc = Number(card.splitCost != null ? card.splitCost : card.cost != null ? card.cost : resolveCardBasic(cid(card), ix).cost);
    const cp = aoe > 0 ? [baseDamage, aoe] : [baseDamage];
    Object.assign(out, { fission: true, splitCount: 2, splitCost: Number.isFinite(sc) && sc >= 0 ? Math.floor(sc) : 0, fissionCopyDamages: cp, fissionCopyDamage: cp.reduce((a, b) => a + b, 0) });
  }
  return out;
}
function hasPrepareKeyword(card, ix = null) {
  if (!card || typeof card !== "object") return false;
  if (tagOn(card, 1743) || card.prepare || card.hasPrepare) return true;
  const tg = card.tags;
  if (tg && !Array.isArray(tg) && (tg.PREPARE === 1 || tg.PREPARE === true || tg.prepare === true)) return true;
  const text = cardEffectText(card, ix);
  return Boolean(text) && !/获得\s*预备|当你.*预备|手中时\s*预备/.test(text) && /^预备(?:[。.\s]|$)|^\s*Prepare\b/i.test(text);
}
const prepareReady = (c) => Boolean(c && (c.prepareReady || c.ready || c.prepared || /已经就绪/.test(String(c.text || "")) || (Number.isFinite(Number(c.base && c.base.cost)) && Number.isFinite(Number(c.cost)) && Number(c.cost) < Number(c.base.cost))));
function scanZones(snapshot, pick) {
  const me = (snapshot && (snapshot.me || snapshot.self)) || {};
  const scan = (list, zone) => (Array.isArray(list) ? list : []).map((c) => pick(c, zone)).filter(Boolean);
  return { hand: scan(me.hand, "hand"), board: scan(me.minions || me.board, "board") };
}
function summarizePrepareCards(snapshot, ix = null) {
  const { hand, board } = scanZones(snapshot, (c, zone) => {
    const name = hasPrepareKeyword(c, ix) ? cname(c) : "";
    return name ? { name, cardId: cid(c), cost: num(c.cost), zone, ready: prepareReady(c) } : null;
  });
  return { count: hand.length + board.length, ready: hand.concat(board).some((x) => x.ready), hand, board };
}
function summarizeFissionCards(snapshot, ix = null) {
  const { hand, board } = scanZones(snapshot, (c, zone) => {
    const base = hasFissionKeyword(c, ix), copy = !base && isFissionCopyCard(c, ix), name = base || copy ? cname(c) : "";
    return name ? { name, cardId: cid(c), cost: num(c.cost), zone, copy } : null;
  });
  const all = hand.concat(board);
  return { count: all.length, copyCount: all.filter((x) => x.copy).length, hand, board };
}
module.exports = {sanitizeText,stripCorePrefix,extractCardRace,resolveCardBasic,extractSpellDamage,extractDirectSpellDamage,hasPrepareKeyword,summarizePrepareCards,hasFissionKeyword,isFissionCopyCard,summarizeFissionCards};
