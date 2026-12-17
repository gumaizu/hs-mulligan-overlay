"use strict";

const SITE_ORIGIN = "https://hs-mulligan.pages.dev";
/** 危急血量线：决胜档残血判定与出牌纪律的「活下来优先」共用同一口径。 */
const CRITICAL_HP = 12;

const CLASS_ENUM_TO_ZH = {
  DEATHKNIGHT: "死亡骑士",
  DEMONHUNTER: "恶魔猎手",
  DRUID: "德鲁伊",
  HUNTER: "猎人",
  MAGE: "法师",
  PALADIN: "圣骑士",
  PRIEST: "牧师",
  ROGUE: "潜行者",
  SHAMAN: "萨满祭司",
  WARLOCK: "术士",
  WARRIOR: "战士",
};

const CLASS_ENUM_TO_EN = {
  DEATHKNIGHT: "deathknight",
  DEMONHUNTER: "demonhunter",
  DRUID: "druid",
  HUNTER: "hunter",
  MAGE: "mage",
  PALADIN: "paladin",
  PRIEST: "priest",
  ROGUE: "rogue",
  SHAMAN: "shaman",
  WARLOCK: "warlock",
  WARRIOR: "warrior",
};

const HERO_PREFIX_TO_ENUM = {
  HERO_01: "WARRIOR",
  HERO_02: "SHAMAN",
  HERO_03: "ROGUE",
  HERO_04: "PALADIN",
  HERO_05: "HUNTER",
  HERO_06: "DRUID",
  HERO_07: "WARLOCK",
  HERO_08: "MAGE",
  HERO_09: "PRIEST",
  HERO_10: "DEMONHUNTER",
  HERO_11: "DEATHKNIGHT",
};

const CLASS_COLORS = {
  恶魔猎手: { bg: "#1c5e3c", border: "#22c55e", text: "#ecfdf5" },
  死亡骑士: { bg: "#1e4b63", border: "#38bdf8", text: "#f0f9ff" },
  德鲁伊: { bg: "#78441a", border: "#d97706", text: "#fffbeb" },
  猎人: { bg: "#2b632d", border: "#4ade80", text: "#f0fdf4" },
  法师: { bg: "#1f5a96", border: "#60a5fa", text: "#eff6ff" },
  圣骑士: { bg: "#8f6214", border: "#facc15", text: "#fefce8" },
  牧师: { bg: "#5a6678", border: "#cbd5e1", text: "#f8fafc" },
  潜行者: { bg: "#3d4451", border: "#eab308", text: "#fef9c3" },
  萨满祭司: { bg: "#1e40af", border: "#3b82f6", text: "#eff6ff" },
  术士: { bg: "#5b218a", border: "#c084fc", text: "#faf5ff" },
  战士: { bg: "#822020", border: "#f87171", text: "#fef2f2" },
};

const COIN_CARD_IDS = new Set(["GAME_005", "GAME_005e"]);
const COIN_NAME_RE = /幸运币|硬币|伪造的硬币/;
/** 交币配合牌（连击 / 法术迸发等）：跳费纪律与规划校验共用同一口径。 */
const COIN_SYNERGY_RE = /连击|法术迸发|施放[^。；]{0,6}法术|每施放|本回合已施法|压轴|流放/;

const SIDEQUEST_CARD_IDS = new Set(["TLC_EVENT_400"]);

function isSideQuestCardId(cardId) {
  if (!cardId) return false;
  const id = String(cardId).trim();
  return Boolean(id && SIDEQUEST_CARD_IDS.has(id));
}

function classifyQuestCard(card, meta = null) {
  const c = card || {};
  const m = meta || null;
  const cardId = String(c.cardId || (m && m.cardId) || "").trim();
  const isMainQuest = Boolean(c.isQuest || (m && m.isQuest));
  const isSideQuest = Boolean(
    c.isSideQuest || (m && m.isSideQuest) || isSideQuestCardId(cardId)
  );
  return {
    isMainQuest,
    isSideQuest,
    isQuestLike: isMainQuest || isSideQuest,
  };
}

function isCoinCardId(cardId) {
  if (!cardId) return false;
  const id = String(cardId).trim();
  if (!id) return false;
  if (COIN_CARD_IDS.has(id)) return true;
  return /(?:^|_)COIN\d*[a-z]?$/i.test(id);
}

/** 幸运币识别唯一口径：标记位 / 卡号 / 中文牌名（幸运币、硬币、伪造的硬币）。 */
function isCoinCard(card) {
  if (!card) return false;
  const name = String(card.name || card.entityName || "");
  return Boolean(card.isCoin || card.isCoinCard || isCoinCardId(card.cardId) || COIN_NAME_RE.test(name));
}

/**
 * 同一张牌的 id 归一化：`CORE_CS2_029` 与 `CS2_029` 是同一张火球术。
 *
 * 站点统计表用哪种前缀取决于当时抓到的印刷版本，而日志里出现的可能是另一种——
 * 用原始字符串直接匹配会在换版本时静默漏掉整批牌（实测任务法表里 14/80 行
 * 存在同名不同 id）。匹配前两边都过一遍这个函数，只剥 `CORE_` 前缀，不动其它段。
 */
function normalizeCardId(cardId) {
  return String(cardId || "").trim().replace(/^CORE_/i, "");
}

function resolveClassEnumFromCardId(cardId) {
  if (!cardId) return null;
  const upper = String(cardId).toUpperCase();
  const match = upper.match(/^(HERO_\d{2})/);
  if (match && HERO_PREFIX_TO_ENUM[match[1]]) {
    return HERO_PREFIX_TO_ENUM[match[1]];
  }
  return null;
}

module.exports = {
  SITE_ORIGIN,
  CRITICAL_HP,
  CLASS_ENUM_TO_ZH,
  CLASS_ENUM_TO_EN,
  CLASS_COLORS,
  COIN_SYNERGY_RE,
  isCoinCardId,
  isCoinCard,
  classifyQuestCard,
  normalizeCardId,
  resolveClassEnumFromCardId,
};
