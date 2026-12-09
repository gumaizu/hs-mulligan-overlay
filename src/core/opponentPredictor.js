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
    triggeredInDeck: [],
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

/**
 * 这张牌算不算「关键牌」。
 *
 * 对手侧用它判解牌，我方侧用它决定要不要标抽到概率——同一条规矩只写这一处。
 * 只认现成两张表（AOE 规格表 + 手写解牌名单）；个人关注名单由调用方自己追加。
 */
function isKeyThreatCard(meta) {
  if (!meta) return false;
  const cardId = meta.cardId || meta.id || "";
  if (cardId && getAoeSpec(cardId)) return true;
  const name = String(meta.name || cardId);
  return KEY_CARD_NAMES.has(name) || KEY_CARD_KEYWORDS_RE.test(name);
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

  if (isKeyThreatCard(meta)) {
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
  maxPlayedCards = 2,
  oppConsumedMap = null,
  oppKnownHandMap = null,
  discardCount = 0,
  locked = null,
  triggeredSecretCounts = null,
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

  // 原型抖动抑制（D10）：锁定后只有「新原型 hits ≥3 且至少高出 2」才换。
  // 纯锁定会在第一次判错时永远错下去；纯重算会让表在 T3-T5 抖三次。
  const lockedScore =
    locked && locked.deckCode
      ? scored.find((s) => s.deckCode === locked.deckCode) || null
      : null;
  let chosen = top;
  let lockedHeld = false;
  if (lockedScore && lockedScore.deckCode !== top.deckCode) {
    if (top.hits >= 3 && top.hits - lockedScore.hits >= 2) {
      chosen = top;
    } else {
      chosen = lockedScore;
      lockedHeld = true;
    }
  }

  const confidence =
    chosen.hits >= 3 && chosen.hitRate >= 0.75
      ? "high"
      : chosen.hits >= 2 || chosen.hitRate >= 0.5
        ? "medium"
        : "low";

  const best = {
    archetype: chosen.archetype,
    archetypeEn: chosen.archetypeEn,
    deckCode: chosen.deckCode,
    hits: chosen.hits,
    totalRevealed,
    hitRate: Number(chosen.hitRate.toFixed(3)),
    games: chosen.games,
    confidence,
    // 低置信度或观测到弃牌/爆牌时，剩余数只能当上限看（D9）。
    lowConfidence: confidence === "low",
    upperBound: confidence === "low" || Number(discardCount) > 0,
  };

  // 锁定状态由这里判定，调用方只负责持久化（换不换原型的规矩只留一处）。
  const lockNext =
    lockedHeld || confidence !== "low"
      ? { archetype: chosen.archetype, deckCode: chosen.deckCode, hits: chosen.hits }
      : null;

  let secondary = null;
  for (let i = 0; i < scored.length; i++) {
    const cand = scored[i];
    if (cand.hits > 0 && cand.archetype !== best.archetype) {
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
  const hasZoneData = Boolean(oppConsumedMap || oppKnownHandMap);
  const candidates = [];
  if (dbfIdIndex && typeof dbfIdIndex.get === "function") {
    for (const [dbfId, initCount] of chosen.decoded.cards.entries()) {
      const meta = dbfIdIndex.get(dbfId);
      if (!meta || !meta.cardId || meta.isQuest) continue;

      let consumed;
      let inHand;
      if (hasZoneData) {
        // 「已消耗」与「明牌在手」分开算：明牌在手不是已出，扣错会让整行消失。
        consumed = (oppConsumedMap && oppConsumedMap.get(meta.cardId)) || 0;
        inHand = (oppKnownHandMap && oppKnownHandMap.get(meta.cardId)) || 0;
      } else {
        // 兼容只传 oppPlayedCards 的旧调用：全部按已消耗处理。
        consumed = seenByDbfId.get(dbfId) || seenByCardId.get(meta.cardId) || 0;
        inHand = 0;
      }

      // 触发过的奥秘（D19）：循环本身只在构筑牌上跑，所以「命中才扣」是天然成立的——
      // 生成型奥秘的 cardId 不在这套构筑里，永远不会被加到 consumed 上。
      if (triggeredSecretCounts) {
        consumed += triggeredSecretCounts.get(meta.cardId) || 0;
      }

      const left = Math.max(0, initCount - consumed - inHand);

      const threat = scoreKeyThreat(meta, initCount);
      if (!threat) continue;

      candidates.push({
        cardId: meta.cardId,
        dbfId,
        name: String(meta.name || meta.cardId),
        cost: meta.cost != null ? meta.cost : "-",
        numericCost: threat.numericCost,
        remaining: left,
        left,
        consumed,
        inHand,
        state: inHand > 0 ? "inHand" : left > 0 ? "unseen" : "played",
        initial: initCount,
        tag: threat.tag,
        threatScore: threat.threatScore,
        aoe: threat.aoe || null,
        aoeLabel: threat.aoeLabel || "",
        artUrl: `${cleanOrigin}/card-art/${encodeURIComponent(meta.cardId)}.jpg`,
      });
    }
  }

  // 三态排序：在手 → 未露面 → 已出（沉底）。同组内按费用升序，保持「下回合能出什么」的直觉。
  const STATE_ORDER = { inHand: 0, unseen: 1, played: 2 };
  candidates.sort((a, b) => {
    const sa = STATE_ORDER[a.state] ?? 1;
    const sb = STATE_ORDER[b.state] ?? 1;
    if (sa !== sb) return sa - sb;
    if (a.numericCost !== b.numericCost) return a.numericCost - b.numericCost;
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  });

  // 行数上限（D11）：活跃 ≤6，已出 ≤2，其余收成「+N」。
  const activeLimit = Math.max(1, Number(maxKeyCards || 6));
  const playedLimit = Math.max(0, Number(maxPlayedCards || 2));
  const active = candidates.filter((c) => c.state !== "played");
  const played = candidates.filter((c) => c.state === "played");
  const shown = [...active.slice(0, activeLimit), ...played.slice(0, playedLimit)];
  const hiddenCount =
    Math.max(0, active.length - activeLimit) + Math.max(0, played.length - playedLimit);
  const selected = shown.map(({ threatScore, ...rest }) => rest);

  // 触发过、且确实在这套构筑里的奥秘：调用方要把它们并进「已出」，
  // 否则威胁区少一行、底部计数却没变，两个区域对不上（D19）。
  const triggeredInDeck = [];
  if (triggeredSecretCounts && triggeredSecretCounts.size > 0) {
    for (const [cardId, cnt] of triggeredSecretCounts.entries()) {
      const dbfId = findDbfIdByCardId(cardId, cardIdIndex, dbfIdIndex);
      if (dbfId != null && chosen.decoded.cards.has(dbfId)) {
        triggeredInDeck.push({ cardId, count: cnt });
      }
    }
  }

  return {
    status: "matched",
    totalRevealed,
    best,
    secondary,
    keyCards: selected,
    hiddenCount,
    lockNext,
    triggeredInDeck,
  };
}

module.exports = {
  buildWaitingPrediction,
  predictOpponent,
  isKeyThreatCard,
};
