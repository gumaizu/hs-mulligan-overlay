"use strict";

const { SITE_ORIGIN, isCoinCardId } = require("./constants");
const { decodeDeckstring } = require("./deckDetector");
const { getAoeSpec, describeAoe } = require("./aoeSpec");

const KEY_CARD_NAMES = new Set([
  // Removal / AOE / Board clears
  "绝命乱斗",
  "乱斗",
  "剑刃风暴",
  "盾牌猛击",
  "斩杀",
  "清理污染",
  "影焰晕染",
  "暴风雪",
  "烈焰风暴",
  "冰霜新星",
  "群羊变形",
  "变羊术",
  "变形术",
  "陨石术",
  "呼啦",
  "扭曲虚空",
  "亵渎",
  "地狱烈焰",
  "灵魂虹吸",
  "毁灭之焰",
  "多米诺效应",
  "尸爆",
  "血沸",
  "邪爆",
  "血液沸腾",
  "凋零打击",
  "闪电风暴",
  "妖术",
  "喷发火山",
  "奉献",
  "生而平等",
  "炎术士",
  "暗言术：毁",
  "圣光炸弹",
  "灵魂之镜",
  "群体狂乱",
  "星辰排列",
  "横扫",
  "屠灭",
  "刀扇",
  "消失",
  // Disruption & Iconic finishers
  "卑劣的脏鼠",
  "孤胆游侠雷诺",
  "雷诺·杰克逊",
  "奇利亚斯",
  "奇利亚斯豪华版3000型",
  "尤格-萨隆",
  "脱困古神尤格-萨隆",
  "灭世者死亡之翼",
  "死亡之翼",
  "恩佐斯",
  "克苏恩",
  "摄影师菲兹尔",
  "无界空宇",
  "伊瑟拉",
]);

const KEY_CARD_KEYWORDS_RE =
  /(?:乱斗|暴风雪|烈焰风暴|扭曲虚空|亵渎|尸爆|闪电风暴|妖术|奉献|生而平等|斩杀|雷诺|脏鼠|死亡之翼|奇利亚斯|尤格-萨隆|圣光炸弹|灵魂虹吸|清理污染|影焰晕染|无界空宇)/;

function buildWaitingPrediction() {
  return {
    status: "waiting",
    totalRevealed: 0,
    best: null,
    secondary: null,
    keyCards: [],
  };
}

function findDbfIdByCardId(cardId, cardIdIndex, dbfIdIndex) {
  if (!cardId) return null;
  if (cardIdIndex && typeof cardIdIndex.get === "function") {
    const meta = cardIdIndex.get(cardId);
    if (meta && Number.isFinite(meta.dbfId) && meta.dbfId > 0) {
      return meta.dbfId;
    }
  }
  if (dbfIdIndex && typeof dbfIdIndex.entries === "function") {
    for (const [dbfId, meta] of dbfIdIndex.entries()) {
      if (meta && meta.cardId === cardId) return dbfId;
    }
  }
  return null;
}

function scoreKeyThreat(meta, initCount) {
  if (!meta || !meta.cardId || meta.isQuest) return null;
  const name = String(meta.name || meta.cardId);
  const rawCost = meta.cost === "-" || meta.cost == null ? 99 : Number(meta.cost);
  const numericCost = Number.isFinite(rawCost) ? rawCost : 99;

  // 群体解牌优先查生成的规格表：它按卡牌文本分类，新版本卡也能覆盖。
  // 下面那张手写牌名表降级为兜底，只管规格表没收录的老卡与非常规措辞。
  const aoeSpec = getAoeSpec(meta.cardId);
  if (aoeSpec) {
    return {
      threatScore: 100,
      tag: "解牌",
      numericCost,
      aoe: aoeSpec,
      aoeLabel: describeAoe(aoeSpec),
    };
  }

  if (KEY_CARD_NAMES.has(name) || KEY_CARD_KEYWORDS_RE.test(name)) {
    return { threatScore: 100, tag: "解牌", numericCost, aoe: null, aoeLabel: "" };
  }
  if (meta.type === "H") {
    return { threatScore: 80, tag: "英雄", numericCost, aoe: null, aoeLabel: "" };
  }
  if (meta.type === "S" && meta.isDamage && numericCost >= 2) {
    return { threatScore: 60, tag: "伤害", numericCost, aoe: null, aoeLabel: "" };
  }
  if (meta.type === "S" && numericCost >= 4) {
    return { threatScore: 55, tag: "法术", numericCost, aoe: null, aoeLabel: "" };
  }
  if (initCount === 1 && numericCost >= 5) {
    return { threatScore: 40, tag: "核心", numericCost, aoe: null, aoeLabel: "" };
  }
  return null;
}

/**
 * Predict opponent's archetype & remaining key threats using non-created revealed cards.
 */
function predictOpponent({
  oppClassZh,
  oppPlayedCards = [],
  decks = [],
  cardIdIndex = null,
  dbfIdIndex = null,
  origin = SITE_ORIGIN,
  maxKeyCards = 6,
} = {}) {
  if (!oppClassZh || !Array.isArray(oppPlayedCards) || oppPlayedCards.length === 0) {
    return buildWaitingPrediction();
  }

  const seenByDbfId = new Map();
  const seenByCardId = new Map();
  let totalRevealed = 0;

  for (const card of oppPlayedCards) {
    if (!card || card.isCreated || !card.cardId || isCoinCardId(card.cardId)) {
      continue;
    }
    const cnt = Math.max(1, Number(card.count || 1));
    totalRevealed += cnt;
    seenByCardId.set(card.cardId, (seenByCardId.get(card.cardId) || 0) + cnt);

    const dbfId = findDbfIdByCardId(card.cardId, cardIdIndex, dbfIdIndex);
    if (dbfId != null) {
      seenByDbfId.set(dbfId, (seenByDbfId.get(dbfId) || 0) + cnt);
    }
  }

  if (totalRevealed === 0) {
    return buildWaitingPrediction();
  }

  if (!Array.isArray(decks) || decks.length === 0 || seenByDbfId.size === 0) {
    return {
      status: "unknown",
      totalRevealed,
      best: null,
      secondary: null,
      keyCards: [],
    };
  }

  const scored = [];
  for (const deck of decks) {
    if (!deck || deck["职业"] !== oppClassZh || !deck["卡组代码"]) continue;
    const decoded = decodeDeckstring(deck["卡组代码"]);
    if (!decoded || !decoded.cards || decoded.totalCards <= 0) continue;

    let hits = 0;
    for (const [dbfId, seenCnt] of seenByDbfId.entries()) {
      const refCnt = decoded.cards.get(dbfId) || 0;
      if (refCnt > 0) {
        hits += Math.min(seenCnt, refCnt);
      }
    }
    if (hits <= 0) continue;

    const hitRate = hits / totalRevealed;
    scored.push({
      deck,
      decoded,
      archetype: String(deck["卡组原型"] || deck["卡组原型英文"] || "未知形态"),
      archetypeEn: String(deck["卡组原型英文"] || ""),
      deckCode: String(deck["卡组代码"] || ""),
      hits,
      hitRate,
      games: Number(deck["总场次"] || 0),
    });
  }

  if (scored.length === 0) {
    return {
      status: "unknown",
      totalRevealed,
      best: null,
      secondary: null,
      keyCards: [],
    };
  }

  scored.sort((a, b) => {
    if (b.hits !== a.hits) return b.hits - a.hits;
    if (Math.abs(b.hitRate - a.hitRate) > 1e-6) return b.hitRate - a.hitRate;
    return b.games - a.games;
  });

  const top = scored[0];
  const confidence =
    top.hits >= 3 && top.hitRate >= 0.75
      ? "high"
      : top.hits >= 2 || top.hitRate >= 0.5
        ? "medium"
        : "low";

  const best = {
    archetype: top.archetype,
    archetypeEn: top.archetypeEn,
    deckCode: top.deckCode,
    hits: top.hits,
    totalRevealed,
    hitRate: Number(top.hitRate.toFixed(3)),
    games: top.games,
    confidence,
  };

  let secondary = null;
  for (let i = 1; i < scored.length; i++) {
    const cand = scored[i];
    if (cand.hits > 0 && cand.archetype !== top.archetype) {
      secondary = {
        archetype: cand.archetype,
        hits: cand.hits,
        totalRevealed,
        hitRate: Number(cand.hitRate.toFixed(3)),
      };
      break;
    }
  }

  const cleanOrigin = String(origin || SITE_ORIGIN).replace(/\/+$/, "");
  const candidates = [];
  if (dbfIdIndex && typeof dbfIdIndex.get === "function") {
    for (const [dbfId, initCount] of top.decoded.cards.entries()) {
      const meta = dbfIdIndex.get(dbfId);
      if (!meta || !meta.cardId || meta.isQuest) continue;

      const played = seenByDbfId.get(dbfId) || seenByCardId.get(meta.cardId) || 0;
      const remaining = Math.max(0, initCount - played);
      if (remaining <= 0) continue;

      const threat = scoreKeyThreat(meta, initCount);
      if (!threat) continue;

      candidates.push({
        cardId: meta.cardId,
        dbfId,
        name: String(meta.name || meta.cardId),
        cost: meta.cost != null ? meta.cost : "-",
        numericCost: threat.numericCost,
        remaining,
        initial: initCount,
        tag: threat.tag,
        threatScore: threat.threatScore,
        aoe: threat.aoe || null,
        aoeLabel: threat.aoeLabel || "",
        artUrl: `${cleanOrigin}/card-art/${encodeURIComponent(meta.cardId)}.jpg`,
      });
    }
  }

  candidates.sort((a, b) => {
    if (b.threatScore !== a.threatScore) return b.threatScore - a.threatScore;
    if (b.numericCost !== a.numericCost) return b.numericCost - a.numericCost;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });

  const limit = Math.max(1, Number(maxKeyCards || 6));
  const selected = candidates.slice(0, limit).map(({ threatScore, ...rest }) => rest);
  selected.sort((a, b) => {
    if (a.numericCost !== b.numericCost) return a.numericCost - b.numericCost;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });

  return {
    status: "matched",
    totalRevealed,
    best,
    secondary,
    keyCards: selected,
  };
}

module.exports = {
  buildWaitingPrediction,
  predictOpponent,
};
