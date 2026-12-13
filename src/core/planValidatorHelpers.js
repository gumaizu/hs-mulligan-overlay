"use strict";

/**
 * D87：自由规划校验器的纯辅助函数与规则归一化（从 `planValidator` 拆出，纯 Node）。
 */

const { lookupCardMeta } = require("./cardMeta");
const { isCoinCardId, normalizeCardId } = require("./constants");
const { getCardEffectText } = require("./cardTextIndex");

const MAX_ACTIONS = 6;
const MAX_BOARD = 7;
const DEFAULT_HERO_POWER_COST = 2;
const FORGE_COST = 2;
const TRADE_COST = 1;

const HERO_UNIT_RE = /^(?:hero|英雄|我方英雄|己方英雄|主角|脸)$/i;
const OPP_FACE_RE = /^(?:face|hero|脸|英雄|对方英雄|敌方英雄)$/i;
const AOE_TEXT_RE = /所有|全体|随机|每个|其余/;
const COIN_SYNERGY_RE = /连击|法术迸发|施放[^。；]{0,6}法术|每施放|本回合已施法|压轴|流放/;
const MEGA_WINDFURY_GRANT_RE = /(?:使|让)[^。；]*超级风怒|获得[^。；]*超级风怒/;
const WINDFURY_GRANT_RE = /(?:使|让)[^。；]*风怒|获得[^。；]*风怒/;
const ZH_NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5 };

function num(value, fallback = 0) {
  if (value == null || value === "") return fallback;
  const v = Number(value);
  return Number.isFinite(v) ? v : fallback;
}

function label(value, fallback = "") {
  const s = String(value == null ? "" : value).trim();
  return s || fallback;
}

function parseCount(token) {
  return ZH_NUM[token] || Number(token) || 0;
}

function refOf(action, keys = ["entityId", "id", "cardId", "name", "target"]) {
  for (const key of keys) {
    const v = action && action[key];
    if (v != null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function matchesRef(entity, ref) {
  if (!entity || !ref) return false;
  const want = String(ref).trim();
  for (const key of ["id", "entityId", "cardId", "name", "card", "entityName"]) {
    const v = entity[key];
    if (v != null && String(v).trim() === want) return true;
  }
  return false;
}

function isCoinLike(card) {
  if (!card) return false;
  const name = String(card.name || "");
  return Boolean(
    card.isCoin ||
      card.isCoinCard ||
      isCoinCardId(card.cardId) ||
      /幸运币|硬币|伪造的硬币/.test(name)
  );
}

function cardTextOf(card, cardTextIndex) {
  if (!card) return "";
  return (
    getCardEffectText(String(card.cardId || ""), cardTextIndex) ||
    label(card.text, "")
  );
}

function costOf(card, action, cardIdIndex) {
  const direct = num(card && card.cost, NaN);
  if (Number.isFinite(direct)) return Math.max(0, direct);
  const lastKnown = num(card && card.lastKnownCost, NaN);
  if (Number.isFinite(lastKnown)) return Math.max(0, lastKnown);
  const given = num(action && action.cost, NaN);
  if (Number.isFinite(given)) return Math.max(0, given);
  const meta = lookupCardMeta(
    String((card && card.cardId) || ""),
    cardIdIndex,
    String((card && card.name) || "")
  );
  return meta && Number.isFinite(meta.numericCost) && meta.numericCost < 999
    ? meta.numericCost
    : null;
}

function manaGainOf(card, cardTextIndex) {
  if (!card) return { gain: 0, refresh: 0 };
  if (isCoinLike(card)) return { gain: 1, refresh: 0 };
  const baseId = normalizeCardId(card.cardId).toUpperCase();
  const name = label(card.name);
  if (baseId === "EX1_169" || name === "激活") return { gain: 1, refresh: 0 };
  if (name === "雷霆绽放") return { gain: 2, refresh: 0 };
  if (name === "法力饼干") return { gain: 0, refresh: 2 };
  const text = cardTextOf(card, cardTextIndex);
  if (!text) return { gain: 0, refresh: 0 };
  const refMatch = text.match(/复原\s*(\d+|[一两二三四五])\s*个法力水晶/);
  if (refMatch) return { gain: 0, refresh: parseCount(refMatch[1]) };
  const gainMatch = text.match(/获得\s*(\d+|[一两二三四五])\s*个(?:临时的)?法力水晶/);
  if (gainMatch) return { gain: parseCount(gainMatch[1]), refresh: 0 };
  return { gain: 0, refresh: 0 };
}

function discountOf(card, cardTextIndex) {
  if (!card) return null;
  const baseId = normalizeCardId(card.cardId).toUpperCase();
  const name = label(card.name);
  if (baseId === "EX1_145" || name === "伺机待发") {
    return { amount: 2, scope: "next_spell" };
  }
  const text = cardTextOf(card, cardTextIndex);
  if (!text) return null;
  const nextSpell = text.match(/下一个法术.*?法力值消耗减少[（(]?(\d+)[）)]?/);
  if (nextSpell) return { amount: Number(nextSpell[1]) || 0, scope: "next_spell" };
  const nextAny = text.match(/下一张.*?法力值消耗减少[（(]?(\d+)[）)]?/);
  if (nextAny) return { amount: Number(nextAny[1]) || 0, scope: "next_any" };
  const auraSpell = text.match(/法术的法力值消耗减少[（(]?(\d+)[）)]?/);
  if (auraSpell) return { amount: Number(auraSpell[1]) || 0, scope: "aura_spell" };
  const auraAny = text.match(/手牌.*?法力值消耗减少[（(]?(\d+)[）)]?/);
  if (auraAny) return { amount: Number(auraAny[1]) || 0, scope: "aura_any" };
  return null;
}

function windfuryGrantOf(card, cardTextIndex) {
  if (!card) return 0;
  const text = cardTextOf(card, cardTextIndex);
  if (text && MEGA_WINDFURY_GRANT_RE.test(text)) return 4;
  if ((text && WINDFURY_GRANT_RE.test(text)) || label(card.name) === "风怒") return 2;
  return 0;
}

function normalizeKind(raw) {
  const s = String(raw == null ? "" : raw).trim().toLowerCase();
  if (/^(?:hero|hero_power|heropower|技能|英雄技能)$/.test(s)) return "hero_power";
  if (/^(?:attack|攻击|撞|解)$/.test(s)) return "attack";
  if (/^(?:location|activate|use_location|地标|激活地标|启用地标|点地标|激活|启用)$/.test(s)) {
    return "location";
  }
  if (/^(?:forge|锻造)$/.test(s)) return "forge";
  if (/^(?:trade|tradeable|交易|可交易)$/.test(s)) return "trade";
  return "play";
}

function normalizeTarget(raw, targetId) {
  const tid = label(targetId, "");
  if (raw != null && typeof raw === "object") {
    const ref = refOf(raw, ["entityId", "id", "cardId", "name", "target"]);
    const id = refOf(raw, ["targetId", "entityId", "id"]) || tid;
    const resolved = ref || id;
    if (!resolved) return null;
    const face = raw.face === true || OPP_FACE_RE.test(resolved);
    return { ref: resolved, id, face };
  }
  const ref = label(raw, "");
  const resolved = ref || tid;
  if (!resolved) return null;
  return { ref: resolved, id: tid, face: OPP_FACE_RE.test(resolved) };
}

function normalizeAction(raw, index) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const kind = normalizeKind(raw.kind || raw.type || raw.action);
    return {
      kind,
      ref: refOf(raw),
      target: normalizeTarget(raw.target, raw.targetId),
      useCoin: Boolean(raw.useCoin),
      cost: raw.cost,
      name: label(raw.name || raw.cardName || raw.attacker || raw.entityName, ""),
      reason: label(raw.reason, ""),
    };
  }
  const text = label(raw, "");
  if (!text) return { kind: "invalid", index, ref: "", target: null, reason: "" };
  if (/英雄技能/.test(text)) {
    return { kind: "hero_power", ref: "英雄技能", target: { ref: "face", face: true }, reason: "" };
  }
  const loc = text.match(/^(?:激活|启用|点)地标\s*[:：]?\s*(.+)$/);
  if (loc) return { kind: "location", ref: loc[1].trim(), target: null, useCoin: false, reason: "" };
  const forge = text.match(/^锻造\s*[:：]?\s*(.+)$/);
  if (forge) return { kind: "forge", ref: forge[1].trim(), target: null, useCoin: false, reason: "" };
  const trade = text.match(/^交易\s*[:：]?\s*(.+)$/);
  if (trade) return { kind: "trade", ref: trade[1].trim(), target: null, useCoin: false, reason: "" };
  const atk = text.match(/^(.+?)\s*(?:解|撞|攻击|打)\s*(.+)$/);
  if (atk) {
    const targetRef = atk[2].trim();
    return {
      kind: "attack",
      ref: atk[1].trim(),
      target: { ref: targetRef, id: "", face: OPP_FACE_RE.test(targetRef) },
      reason: "",
    };
  }
  return {
    kind: "play",
    ref: text.replace(/^(?:打出|使用|施放)\s+/, "").trim(),
    target: null,
    useCoin: false,
    reason: "",
  };
}

function displayStep(action, refs = {}) {
  if (action.kind === "hero_power") return "点英雄技能";
  if (action.kind === "location") return `启用地标 ${refs.locationName || action.ref}`;
  if (action.kind === "forge") return `锻造 ${refs.cardName || action.ref}`;
  if (action.kind === "trade") return `交易 ${refs.cardName || action.ref}`;
  if (action.kind === "attack") {
    const target = action.target && action.target.face
      ? "脸"
      : refs.targetName || (action.target && action.target.ref) || "目标";
    return `${refs.attackerName || action.ref} 攻击 ${target}`;
  }
  return `打出 ${refs.cardName || action.ref}`;
}

function maxAttacksOf(unit) {
  if (!unit) return 1;
  if (unit.megaWindfury || unit.windfury >= 3) return 4;
  return unit.windfury ? 2 : 1;
}

function resolveTargetMinion(list, target, preferPredicate = null) {
  const arr = Array.isArray(list) ? list : [];
  if (!target) return null;
  if (target.id) {
    const byId = arr.find((m) => m && String(m.id) === String(target.id));
    if (byId) return byId;
  }
  const hits = arr.filter((m) => matchesRef(m, target.ref));
  if (!hits.length) return null;
  if (typeof preferPredicate === "function") {
    const preferred = hits.find(preferPredicate);
    if (preferred) return preferred;
  }
  return hits[0];
}

function checkPointlessCoin({
  initialMana,
  totalNonCoinSpent,
  usedCoin,
  keptActions,
  hand,
  myBoard,
  cardTextIndex,
}) {
  if (!usedCoin || totalNonCoinSpent > initialMana) return "";
  for (const act of keptActions || []) {
    if (!act || act.kind !== "play") continue;
    const c = (hand || []).find((h) => h && String(h.id) === String(act.resolvedId));
    if (!c || isCoinLike(c)) continue;
    if (COIN_SYNERGY_RE.test(cardTextOf(c, cardTextIndex))) return "";
  }
  for (const m of myBoard || []) {
    if (m && COIN_SYNERGY_RE.test(cardTextOf(m, cardTextIndex))) return "";
  }
  if ((hand || []).length >= 10) {
    for (const act of keptActions || []) {
      if (!act || act.kind !== "play") continue;
      const c = (hand || []).find((h) => h && String(h.id) === String(act.resolvedId));
      if (c && !isCoinLike(c) && /发现|抽/.test(cardTextOf(c, cardTextIndex))) return "";
    }
  }
  return `无意义交幸运币：其余操作共耗${totalNonCoinSpent}费 ≤ 当前可用${initialMana}费，无需交币，请保留幸运币`;
}

module.exports = {
  MAX_ACTIONS,
  MAX_BOARD,
  DEFAULT_HERO_POWER_COST,
  FORGE_COST,
  TRADE_COST,
  HERO_UNIT_RE,
  OPP_FACE_RE,
  AOE_TEXT_RE,
  COIN_SYNERGY_RE,
  num,
  matchesRef,
  isCoinLike,
  cardTextOf,
  costOf,
  manaGainOf,
  discountOf,
  windfuryGrantOf,
  normalizeAction,
  displayStep,
  maxAttacksOf,
  resolveTargetMinion,
  checkPointlessCoin,
};
