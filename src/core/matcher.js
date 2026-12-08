"use strict";

const { SITE_ORIGIN, classifyQuestCard } = require("./constants");

const ADVICE_MIN_N = 300;
const ADVICE_Z = 3;

/**
 * Exact standard error formula from hs-mulligan.pages.dev (deploy/index.html):
 *   impact = (n0 / N) * (p1 - p0)
 *   SE     = (n0 / N) * sqrt( p1*(1-p1)/n1 + p0*(1-p0)/n0 ) * 100  (in pp)
 */
function seOfImpact(p1pct, n1, baseObj) {
  if (p1pct === null || p1pct === undefined || !baseObj) return null;
  const N = Number(baseObj["场次"] || 0);
  const pAllPct = Number(baseObj["胜率(%)"]);
  const n = Number(n1 || 0);
  if (!(N > 0) || !(n > 0) || !(N > n) || !Number.isFinite(pAllPct)) return null;
  const p1 = Number(p1pct) / 100;
  const pAll = pAllPct / 100;
  if (!(p1 > 0 && p1 < 1)) return null;
  const n0 = N - n;
  const p0 = (N * pAll - n * p1) / n0;
  if (!(p0 > 0 && p0 < 1)) return null;
  return (n0 / N) * Math.sqrt((p1 * (1 - p1)) / n + (p0 * (1 - p0)) / n0) * 100;
}

const VERDICT_META = {
  strong_keep: { code: "strong_keep", label: "强留", tone: "strong-keep" },
  keep: { code: "keep", label: "留", tone: "keep" },
  flex: { code: "flex", label: "酌情", tone: "flex" },
  drop: { code: "drop", label: "换", tone: "drop" },
  strong_drop: { code: "strong_drop", label: "必换", tone: "strong-drop" },
  unknown: { code: "unknown", label: "无数据", tone: "unknown" },
};

/**
 * 结论只由基准决定，对位数据只作参考。
 *
 * 曾经的做法是：只要对位表里有这一行，就直接改判（「对恶魔瞎特化：换」）。
 * 但那一层的样本通常只有 140~300 场，标准误 ±8pp 量级，却可以推翻 1000~2000 场
 * 的通用结论——实测出现过「基准 +0.26 判成必换」「同一张牌基准 +1.43，一个对位
 * 判强留、另一个对位判必换」的情况。两层证据的权重给反了，所以对位值降级为提示。
 */
function resolveVerdict({ baseImpact, keepRate, isSig }) {
  if (baseImpact === null || baseImpact === undefined) {
    return VERDICT_META.unknown;
  }

  if (isSig && baseImpact > 0) return VERDICT_META.strong_keep;
  if (baseImpact >= 1.0 || (baseImpact >= 0 && keepRate !== null && keepRate >= 60)) {
    return VERDICT_META.keep;
  }
  if (isSig && baseImpact < 0) return VERDICT_META.strong_drop;
  if (baseImpact <= -1.0) return VERDICT_META.drop;
  return VERDICT_META.flex;
}

/**
 * Evaluate opening hand cards against selected deck's Play/Coin baseline + Opponent-specific overrides.
 */
function evaluateMulligan({
  deck,
  opponentClassZh,
  isCoin,
  handCards = [],
  cardIdIndex = null,
}) {
  const sideLabel = isCoin ? "后手" : "先手";
  const cpMap = (deck && deck["先后手留牌"]) || {};
  const sideObj = cpMap[sideLabel] || null;
  const sideCards = (sideObj && sideObj["卡牌列表"]) || [];
  const sideByCardId = new Map(sideCards.map((c) => [String(c["卡牌ID"] || ""), c]));

  const oppMap = (deck && deck["对手留牌"]) || {};
  const oppObj = opponentClassZh ? oppMap[opponentClassZh] || null : null;
  const oppKeepById = new Map();
  const oppDropById = new Map();

  if (oppObj) {
    for (const r of oppObj["留"] || []) {
      if (Array.isArray(r) && r[0]) oppKeepById.set(String(r[0]), r);
    }
    for (const r of oppObj["换"] || []) {
      if (Array.isArray(r) && r[0]) oppDropById.set(String(r[0]), r);
    }
  }

  let matchupSummary = null;
  const dist = (deck && deck["对阵分布"]) || [];
  if (opponentClassZh && Array.isArray(dist)) {
    const m = dist.find((x) => x["对手职业"] === opponentClassZh);
    if (m) {
      matchupSummary = {
        opponentClassZh,
        games: Number(m["场次"] || 0),
        winrate: m["胜率(%)"] != null ? Number(m["胜率(%)"]) : null,
        sideGames: Number(isCoin ? m["后手场次"] || 0 : m["先手场次"] || 0),
        sideWinrate:
          (isCoin ? m["后手胜率(%)"] : m["先手胜率(%)"]) != null
            ? Number(isCoin ? m["后手胜率(%)"] : m["先手胜率(%)"])
            : null,
      };
    }
  }

  const seenKeptQuestCardIds = new Set();

  const cards = handCards.map((handCard, index) => {
    const cardId = String(handCard.cardId || "");
    const base = sideByCardId.get(cardId) || null;
    const oppKeepRow = oppKeepById.get(cardId) || null;
    const oppDropRow = oppDropById.get(cardId) || null;
    const fallbackMeta =
      cardIdIndex && typeof cardIdIndex.get === "function"
        ? cardIdIndex.get(cardId) || null
        : null;

    let oppOverride = null;
    if (oppKeepRow) {
      oppOverride = {
        direction: "keep",
        advisory: true,
        label: `对${opponentClassZh}参考：留`,
        keepRate: Number(oppKeepRow[2] || 0),
        impact: Number(oppKeepRow[3] || 0),
        sample: Number(oppKeepRow[4] || 0),
      };
    } else if (oppDropRow) {
      oppOverride = {
        direction: "drop",
        advisory: true,
        label: `对${opponentClassZh}参考：换`,
        keepRate: Number(oppDropRow[2] || 0),
        impact: Number(oppDropRow[3] || 0),
        sample: Number(oppDropRow[4] || 0),
      };
    }

    const baseImpact =
      base && base["起手胜率增益(%)"] != null ? Number(base["起手胜率增益(%)"]) : null;
    const baseWinrate =
      base && base["起手胜率(%)"] != null ? Number(base["起手胜率(%)"]) : null;
    const keepRate = base && base["留牌率(%)"] != null ? Number(base["留牌率(%)"]) : null;
    const sample = base ? Number(base["换牌后在手次数"] || 0) : 0;
    const se = base ? seOfImpact(baseWinrate, sample, sideObj) : null;
    const isSig =
      baseImpact !== null &&
      se !== null &&
      sample >= ADVICE_MIN_N &&
      Math.abs(baseImpact) > ADVICE_Z * se;

    const { isQuestLike } = classifyQuestCard(handCard, fallbackMeta);
    let verdict = resolveVerdict({ baseImpact, keepRate, isSig });
    let contrarian =
      (verdict.code === "drop" || verdict.code === "strong_drop") &&
      keepRate !== null &&
      keepRate >= 70;
    let overrideReason = null;

    // Two identical Quests / Sidequests cannot be active at the same time:
    // keep the first copy and force any duplicate copy to drop.
    if (isQuestLike && cardId && (verdict.code === "strong_keep" || verdict.code === "keep")) {
      if (seenKeptQuestCardIds.has(cardId)) {
        verdict = VERDICT_META.drop;
        overrideReason = "重复任务";
        contrarian = false;
      } else {
        seenKeptQuestCardIds.add(cardId);
      }
    }

    const name =
      (base && base["卡牌名称"]) ||
      (oppKeepRow && oppKeepRow[1]) ||
      (oppDropRow && oppDropRow[1]) ||
      (fallbackMeta && fallbackMeta.name) ||
      handCard.entityName ||
      cardId;

    const cost =
      base && base["费用"] !== "" && base["费用"] != null
        ? base["费用"]
        : fallbackMeta && fallbackMeta.cost != null
          ? fallbackMeta.cost
          : "-";

    return {
      slot: index + 1,
      entityId: handCard.entityId || null,
      zonePos: handCard.zonePos || index + 1,
      cardId,
      name,
      cost,
      artUrl: `${SITE_ORIGIN}/card-art/${encodeURIComponent(cardId)}.jpg`,
      verdict,
      baseImpact,
      baseWinrate,
      keepRate,
      sample,
      se: se !== null ? Number(se.toFixed(2)) : null,
      isSig,
      oppOverride,
      contrarian,
      overrideReason,
      fromFallbackIndex: !base && !oppOverride && Boolean(fallbackMeta),
    };
  });

  return {
    deckMeta: deck
      ? {
          code: deck["卡组代码"] || "",
          archetype: deck["卡组原型"] || "",
          archetypeEn: deck["卡组原型英文"] || "",
          classZh: deck["职业"] || "",
          classEn: deck["职业英文"] || "",
          games: Number(deck["总场次"] || 0),
          winrate: deck["总胜率(%)"] != null ? Number(deck["总胜率(%)"]) : null,
        }
      : null,
    sideLabel,
    isCoin: Boolean(isCoin),
    opponentClassZh: opponentClassZh || null,
    matchupSummary,
    cards,
  };
}

/**
 * Summarize top keep/drop cards for Play and Coin when the overlay is opened outside mulligan.
 */
function getDeckOverviewTips(deck) {
  if (!deck || !deck["先后手留牌"]) return null;
  const summarizeSide = (sideLabel) => {
    const obj = deck["先后手留牌"][sideLabel];
    if (!obj || !Array.isArray(obj["卡牌列表"])) return { keep: [], drop: [], games: 0, winrate: null };
    const list = obj["卡牌列表"].filter((c) => Number(c["换牌后在手次数"] || 0) >= 100);
    const sorted = [...list].sort(
      (a, b) => Number(b["起手胜率增益(%)"] || 0) - Number(a["起手胜率增益(%)"] || 0)
    );
    const keep = sorted
      .filter((c) => Number(c["起手胜率增益(%)"] || 0) > 0.5)
      .slice(0, 4)
      .map((c) => ({
        cardId: c["卡牌ID"],
        name: c["卡牌名称"],
        impact: Number(c["起手胜率增益(%)"]),
      }));
    const drop = [...sorted]
      .reverse()
      .filter((c) => Number(c["起手胜率增益(%)"] || 0) < -1.0)
      .slice(0, 3)
      .map((c) => ({
        cardId: c["卡牌ID"],
        name: c["卡牌名称"],
        impact: Number(c["起手胜率增益(%)"]),
      }));
    return {
      games: Number(obj["场次"] || 0),
      winrate: obj["胜率(%)"] != null ? Number(obj["胜率(%)"]) : null,
      keep,
      drop,
    };
  };

  return {
    play: summarizeSide("先手"),
    coin: summarizeSide("后手"),
  };
}

module.exports = {
  seOfImpact,
  evaluateMulligan,
  getDeckOverviewTips,
};
