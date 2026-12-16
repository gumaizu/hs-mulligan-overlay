"use strict";

/**
 * 非 collectible 衍生/梦境/技能/巨型部件本地兜底字典（纯 Node，零 Electron）。
 *
 * 当兄弟仓库缺少 `.preview/cards.all.json` 时，保证核心衍生牌仍有中文名、基础费用与效果，
 * 并仅对已明牌且日志文件省略 `COST` 的可打牌类型安全推导 0 费，绝不误伤敌方暗牌。
 */

const { normalizeCardId } = require("./constants");
const { DARK_GIFT_CARDS, lookupDarkGift } = require("./darkGiftMeta");
const { lookupStandardToken, mergeStandardTokenNames } = require("./standardTokenFallback");

const PLAYABLE_ZERO_COST_TYPES = new Set(["MINION", "SPELL", "WEAPON", "HERO", "LOCATION"]);

const TOKEN_CARD_FALLBACK = {
  DREAM_01: { name: "欢笑的姐妹", cost: 2, type: "M", text: "魔免。" },
  DREAM_02: {
    name: "伊瑟拉苏醒",
    cost: 2,
    type: "S",
    text: "对除了伊瑟拉之外的所有角色造成5点伤害。",
  },
  DREAM_03: { name: "翡翠幼龙", cost: 4, type: "M", text: "" },
  DREAM_04: { name: "梦境", cost: 0, type: "S", text: "使一个随从移回其拥有者的手牌。" },
  DREAM_05: {
    name: "梦魇",
    cost: 0,
    type: "S",
    text: "使一个随从获得+4/+4。在你的下个回合开始时，消灭该随从。",
  },
  CATA_565T: {
    name: "奥拉基尔的士兵",
    cost: 1,
    type: "M",
    text: "相邻的随从获得+1攻击力（随兆示升级为+2/+4）。",
  },
  CATA_153T: { name: "奥拉基尔的灌能之手", cost: 1, type: "M", text: "奥拉基尔巨型部件。" },
  CATA_153T1: { name: "奥拉基尔的灌能之手", cost: 1, type: "M", text: "奥拉基尔巨型部件。" },
  CATA_154T: { name: "希奈丝特拉之翼", cost: 1, type: "M", text: "希奈丝特拉巨型部件。" },
  CATA_154T1: { name: "希奈丝特拉之翼", cost: 1, type: "M", text: "希奈丝特拉巨型部件。" },
  CATA_190P: { name: "无情", cost: 2, type: "HP", text: "英雄技能：对敌人造成伤害。" },
  JAIL_800HP2: {
    name: "兹伊的力量",
    cost: 0,
    type: "HP",
    text: "被动：你每使用5张随从牌，你的下一个战吼触发两次。",
  },
  UNG_809T1: { name: "烈焰元素", cost: 1, type: "M", text: "元素衍生物。" },
  BE_349T: { name: "震颤元素", cost: 2, type: "M", text: "突袭。" },
  JAIL_511T: { name: "破坏魔渗透者", cost: 9, type: "M", text: "恶魔衍生物。" },
  JAIL_399T1: { name: "小鬼奶奶", cost: 8, type: "M", text: "嘲讽，吸血。" },
  BE_013T5: { name: "无面狂热者", cost: 2, type: "M", text: "嘲讽。" },
};

function lookupTokenFallback(rawId) {
  const id = String(rawId || "").trim();
  if (!id) return null;
  const upper = id.toUpperCase();
  if (TOKEN_CARD_FALLBACK[upper]) return TOKEN_CARD_FALLBACK[upper];
  const norm = String(normalizeCardId(id) || "").toUpperCase();
  return (
    (norm && TOKEN_CARD_FALLBACK[norm]) ||
    lookupDarkGift(id) ||
    lookupStandardToken(id) ||
    null
  );
}

function mergeTokenFallbackNames(extraNames) {
  if (!extraNames || typeof extraNames.set !== "function") return extraNames;
  for (const dict of [TOKEN_CARD_FALLBACK, DARK_GIFT_CARDS]) {
    for (const [id, entry] of Object.entries(dict)) {
      if (!entry || !entry.name) continue;
      if (!extraNames.has(id)) extraNames.set(id, entry.name);
      const norm = normalizeCardId(id);
      if (norm && !extraNames.has(norm)) extraNames.set(norm, entry.name);
    }
  }
  return mergeStandardTokenNames(extraNames);
}

/** 仅对已明牌且无已知更高基础费用的可打牌，把日志省略的 COST 推导为 0 费。 */
function inferRevealedZeroCost(card, meta) {
  if (!card || !String(card.cardId || "").trim()) return null;
  const cardType = String(card.cardType || "").trim().toUpperCase();
  if (!PLAYABLE_ZERO_COST_TYPES.has(cardType)) return null;
  const metaCost = meta && meta.cost != null ? Number(meta.cost) : NaN;
  if (Number.isFinite(metaCost) && metaCost >= 0) return metaCost;
  return 0;
}

module.exports = {
  PLAYABLE_ZERO_COST_TYPES,
  TOKEN_CARD_FALLBACK,
  lookupTokenFallback,
  mergeTokenFallbackNames,
  inferRevealedZeroCost,
};
