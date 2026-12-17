"use strict";

const { normalizeCardId } = require("./constants");

const DISCOVER_COUNT = 3;
const DISCOVER_WINRATE_MIN_N = 100;
const DISCOVER_LOW_SAMPLE_MIN_N = 30;
const DISCOVER_IMPACT_MIN_N = 300;
const DRAW_STATS_MIN_N = 30;
const DRAW_IMPACT_MIN_ABS = 2.0;
const DRAW_TIEBREAK_MIN = -0.3;
const DRAW_TIEBREAK_MAX = 0.4;
const DRAW_TIEBREAK_PER_PP = 0.04;

const TYPE_TAG = { S: "法术", M: "随从", W: "武器", H: "英雄", L: "地标" };

function toNum(value) {
  if (value == null || value === "" || value === "-") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isNum(value) {
  return toNum(value) !== null;
}

function formatImpact(value) {
  const n = toNum(value);
  if (n === null) return "";
  if (n === 0) return "0.0%";
  return `${n > 0 ? "+" : "-"}${Math.abs(n).toFixed(1)}%`;
}

function impactTone(value) {
  const n = toNum(value);
  if (n === null || n === 0) return "flat";
  return n > 0 ? "up" : "down";
}

function buildDiscoverStatsIndex(deck) {
  const list = (deck && deck["发现牌胜率"]) || [];
  const byId = new Map();
  for (const row of Array.isArray(list) ? list : []) {
    const key = normalizeCardId(row["卡牌ID"]);
    if (!key) continue;
    const next = {
      games: Number(row["发现次数"] || 0),
      winrate: toNum(row["发现胜率(%)"]),
      impact: toNum(row["胜率增益(%)"]),
    };
    const prev = byId.get(key);
    if (prev && prev.games >= next.games) continue;
    byId.set(key, next);
  }
  return byId;
}

function cardStatsTieBreak(stat) {
  const impact = stat && stat.drawnImpact;
  if (!Number.isFinite(impact)) return 0;
  return Math.max(DRAW_TIEBREAK_MIN, Math.min(DRAW_TIEBREAK_MAX, impact * DRAW_TIEBREAK_PER_PP));
}

function formatDrawnImpactTag(stat) {
  const impact = stat && stat.drawnImpact;
  if (!Number.isFinite(impact) || Math.abs(impact) < DRAW_IMPACT_MIN_ABS) return "";
  return `${impact > 0 ? "+" : "-"}${Math.abs(impact).toFixed(1)}%抽到`;
}

function formatMulliganRef(card) {
  if (card.oppOverride && card.oppOverride.direction) {
    const dir = card.oppOverride.direction === "keep" ? "留" : "换";
    const impact = formatImpact(card.oppOverride.impact);
    return impact ? `对位${dir} ${impact}` : `对位${dir}`;
  }
  if (isNum(card.keepRate)) return `留率 ${Math.round(Number(card.keepRate))}%`;
  if (isNum(card.baseWinrate)) return `胜率 ${Math.round(Number(card.baseWinrate))}%`;
  return "";
}

function formatDiscoverStatFields(stat) {
  const games = stat ? stat.games : 0;
  const normalOk = Boolean(stat) && games >= DISCOVER_WINRATE_MIN_N && stat.winrate !== null;
  const lowSampleOk = !normalOk && Boolean(stat) && games >= DISCOVER_LOW_SAMPLE_MIN_N && stat.winrate !== null;
  const discoverSource = normalOk ? "deck" : lowSampleOk ? "deck_low" : "";
  const discoverWinrate = normalOk || lowSampleOk ? `${Math.round(stat.winrate)}%` : "";
  const discoverLabel = normalOk ? `发现 ${discoverWinrate}` : lowSampleOk ? `发现 ${discoverWinrate}·${games}` : "";
  const discoverImpact = normalOk && games >= DISCOVER_IMPACT_MIN_N ? formatImpact(stat.impact) : "";
  return {
    discoverSource, discoverLowSample: lowSampleOk, discoverLabel, discoverWinrate, discoverImpact,
    discoverTone: impactTone(discoverImpact ? stat.impact : null), discoverGames: games,
  };
}

function formatRecommendReason(rec) {
  if (!rec) return "";
  return rec.lethalTag && !String(rec.reason || "").includes(rec.lethalTag)
    ? `${rec.lethalTag}${rec.reason || ""}` : rec.reason;
}

function buildScorerCandidates(infos) {
  return infos.map((i) => ({
    cardId: i.cardId, name: i.name, cost: i.costNum, type: i.type, text: i.text,
    atk: i.entity && i.entity.atk != null ? i.entity.atk : i.meta && i.meta.atk,
    bonuses: i.enh ? i.enh.bonuses : [],
    flags: i.entity ? { taunt: Boolean(i.entity.taunt), rush: Boolean(i.entity.rush) } : null,
  }));
}

module.exports = {
  DISCOVER_COUNT,
  DISCOVER_WINRATE_MIN_N,
  DISCOVER_LOW_SAMPLE_MIN_N,
  DISCOVER_IMPACT_MIN_N,
  DRAW_STATS_MIN_N,
  DRAW_IMPACT_MIN_ABS,
  DRAW_TIEBREAK_MIN,
  DRAW_TIEBREAK_MAX,
  DRAW_TIEBREAK_PER_PP,
  TYPE_TAG,
  toNum,
  isNum,
  formatImpact,
  impactTone,
  buildDiscoverStatsIndex,
  cardStatsTieBreak,
  formatDrawnImpactTag,
  formatMulliganRef,
  formatDiscoverStatFields,
  formatRecommendReason,
  buildScorerCandidates,
};
