"use strict";

/**
 * 单回合结算辅助（从 `turnSettle.js` 无损拆出以严守 <16KB 软线）：
 *   - 手牌资产估值（含幸运币逐回合衰减跳费溢价）
 *   - 种族/法术联动识别与在场触发器加攻加血结算
 */
const { isCoinCardId } = require("./constants");
const { getCardEffectText } = require("./cardTextIndex");

function num(v, d = 0) {
  if (v == null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

const HAND_CARD_BASE = 2;
const HAND_CARD_COST_RATE = 1.8;
const HAND_CARD_COST_CAP = 8;
const COIN_HOLD_BONUS = 8;
const COIN_BONUS_DECAY = 0.14;
const COIN_BONUS_FLOOR = 0.15;

function isCoinCard(c) {
  if (!c) return false;
  if (c.isCoin || c.isCoinCard) return true;
  if (c.cardId && isCoinCardId(c.cardId)) return true;
  const n = String(c.name || c.entityName || "").replace(/\s+/g, "");
  return n === "幸运币" || n === "硬币";
}

/** 幸运币跳费权重：T1=1.0、T2=0.86、T3=0.72… 平滑衰减，下限 0.15。 */
function coinHoldWeight(turn) {
  const t = Math.max(1, num(turn, 1));
  return Math.max(COIN_BONUS_FLOOR, 1 - (t - 1) * COIN_BONUS_DECAY);
}

function cardHoldValue(card, turn) {
  const cost = Math.max(0, Math.min(HAND_CARD_COST_CAP, num(card && card.cost)));
  const base = HAND_CARD_BASE + cost * HAND_CARD_COST_RATE;
  return base + (isCoinCard(card) ? COIN_HOLD_BONUS * coinHoldWeight(turn) : 0);
}

/** 回合末手牌资产分：剩余手牌价值 - 起始手牌价值（负数=花掉的牌/币）。 */
function handAssetValue(state, weights = null) {
  const turn = Math.max(1, num(state && (state.turn || state.displayTurn), 1));
  const scale = weights && weights.simHandValue != null ? num(weights.simHandValue, 1) : 1;
  const sum = (list) =>
    (Array.isArray(list) ? list : []).reduce((acc, c) => acc + cardHoldValue(c, turn), 0);
  const remaining = sum(state && state.hand);
  const initial = sum(state && state._initialHand);
  return Math.round((remaining - initial) * scale);
}

// 种族联动：严格读真实 race/CARDRACE 字段（含已知牌号静态表兜底），绝不按牌名/文本猜种族。
const RACE_BY_CARD_ID = {
  WC_042: "ELEMENTAL",
  UNG_809: "ELEMENTAL",
  UNG_809T1: "ELEMENTAL",
  GIL_531: "BEAST",
};
const RACE_NUM = {
  11: "UNDEAD",
  14: "MURLOC",
  15: "DEMON",
  17: "MECHANICAL",
  18: "ELEMENTAL",
  20: "BEAST",
  21: "TOTEM",
  23: "PIRATE",
  24: "DRAGON",
  26: "ALL",
};
const RACE_ZH = {
  元素: "ELEMENTAL",
  野兽: "BEAST",
  鱼人: "MURLOC",
  龙: "DRAGON",
  机械: "MECHANICAL",
  恶魔: "DEMON",
  海盗: "PIRATE",
  图腾: "TOTEM",
  亡灵: "UNDEAD",
  纳迦: "NAGA",
  野猪人: "QUILBOAR",
  法术: "SPELL",
};
const SYNERGY_RE =
  /在你使用一张?(元素|野兽|鱼人|龙|机械|恶魔|海盗|图腾|亡灵|纳迦|野猪人|法术)牌?后[^。；]*?获得\+?(\d+)(?:\/\+?(\d+))?/;
const TRIGGER_SPEC_BY_ID = { WC_042: { race: "ELEMENTAL", atk: 1, hp: 0 } };

function raceOf(card) {
  if (!card) return "";
  const raw =
    card.race ||
    card.cardRace ||
    card.CARDRACE ||
    (Array.isArray(card.races) && card.races[0]) ||
    (card.tags && (card.tags.CARDRACE || card.tags.race)) ||
    "";
  if (Array.isArray(raw)) return String(raw[0] || "").toUpperCase();
  if (typeof raw === "number") return RACE_NUM[raw] || "";
  const text = String(raw || "").trim();
  if (text) return RACE_ZH[text] || text.toUpperCase();
  const id = String(card.cardId || "").replace(/^CORE_/i, "").toUpperCase();
  return RACE_BY_CARD_ID[id] || "";
}

function synergySpecOf(card, cardTextIndex = null) {
  if (!card) return null;
  const txt =
    String(card.text || "") ||
    (card.cardId ? getCardEffectText(String(card.cardId), cardTextIndex) : "");
  const m = txt ? txt.match(SYNERGY_RE) : null;
  if (m) {
    const race = RACE_ZH[m[1]] || "";
    if (race) return { race, atk: Number(m[2]) || 1, hp: Number(m[3]) || 0 };
  }
  const id = String(card.cardId || "").replace(/^CORE_/i, "").toUpperCase();
  return TRIGGER_SPEC_BY_ID[id] || null;
}

function isSynergySource(card, reqRace) {
  if (!card || !reqRace) return false;
  if (reqRace === "SPELL") {
    const t = String(card.type || card.cardType || "").toUpperCase();
    return t === "S" || t === "SPELL";
  }
  return raceOf(card) === reqRace;
}

/** 新牌触发场上「使用 X 牌后获得增益」随从（排除新入场者自身）。 */
function applySynergyBuffs(state, sourceCard, excludeUnit = null) {
  const list = state && state.me && Array.isArray(state.me.minions) ? state.me.minions : [];
  if (!list.length) return 0;
  let applied = 0;
  for (const m of list) {
    if (!m || m.hp <= 0 || m === excludeUnit) continue;
    const spec = synergySpecOf(m, state._cardTextIndex || null);
    if (!spec || !isSynergySource(sourceCard, spec.race)) continue;
    if (spec.atk) m.atk = num(m.atk) + spec.atk;
    if (spec.hp) m.hp = num(m.hp) + spec.hp;
    applied += 1;
  }
  return applied;
}

module.exports = {
  num,
  HAND_CARD_BASE,
  HAND_CARD_COST_RATE,
  HAND_CARD_COST_CAP,
  COIN_HOLD_BONUS,
  isCoinCard,
  coinHoldWeight,
  cardHoldValue,
  handAssetValue,
  raceOf,
  synergySpecOf,
  isSynergySource,
  applySynergyBuffs,
};
