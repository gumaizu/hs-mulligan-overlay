"use strict";

/**
 * 贴牌条每个槽位显示什么（D24/D25）。
 *
 * 几何在 `choiceSlots.js`，这里只负责「从现有数据里挑出能本地判定的那几项」：
 * - 起手：留/换徽章 + 起手胜率增益 + 一行对位参考（延续 D1 的信息克制，最多两行）
 * - 发现：费用 + AOE/解牌标签 + 关键牌星标，**不给推荐结论**（D25）
 *
 * 不做任何推测：查不到就留空，界面自然变矮，而不是拿牌名硬凑一个结论。
 */

const { getAoeSpec, describeAoe } = require("./aoeSpec");
const { isKeyThreatCard } = require("./opponentPredictor");
const { normalizeCardId } = require("./constants");

const DISCOVER_COUNT = 3;

/**
 * 发现牌胜率的样本门槛（D28）。
 *
 * 站点 shard 里每套卡组带一张 `发现牌胜率` 表（按发现次数降序 top-80），字段是
 * `发现次数 / 发现胜率(%) / 胜率增益(%)`。样本太少时那个百分比只是噪声，
 * 所以胜率要 100 次、增益要 300 次才显示——300 与 matcher 的显著性门槛对齐。
 */
const DISCOVER_WINRATE_MIN_N = 100;
const DISCOVER_LOW_SAMPLE_MIN_N = 30;
const DISCOVER_IMPACT_MIN_N = 300;

const TYPE_TAG = {
  S: "法术",
  M: "随从",
  W: "武器",
  H: "英雄",
  L: "地标",
};

/**
 * 转成数字，转不了就 null。
 *
 * 不能用 `Number(v)` 直接判：`Number(null)` 和 `Number("")` 都是 0，
 * 会把「没有数据」写成「0.0%」，凭空给用户一个看起来精确的结论。
 */
function toNum(value) {
  if (value == null || value === "" || value === "-") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 起手胜率增益的统一写法：+1.2% / -0.8% / 空。 */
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

function isNum(value) {
  return toNum(value) !== null;
}

/**
 * 把卡组的 `发现牌胜率` 表整理成「归一化 cardId」-> { games, winrate, impact }。
 *
 * 表里和日志里的印刷版本可能不同（`CORE_CS2_029` vs `CS2_029`），所以两边都过
 * `normalizeCardId`。同一张牌两种前缀都在表里时，取样本大的那一条——拼不了胜率，
 * 但至少不会因为先遇到小样本那条就把大样本盖掉。
 */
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

/**
 * 起手槽位：一行徽章 + 一行参考。
 *
 * `ref` 只给一条，优先级＝对位参考 > 留牌率 > 胜率。三条一起塞会撑到三行，
 * 贴牌条就要顶到「起始手牌」横幅了。
 */
function buildMulliganSlots(cards = []) {
  return (Array.isArray(cards) ? cards : []).map((card, index) => {
    const verdict = card.verdict || {};
    let ref = "";
    if (card.oppOverride && card.oppOverride.direction) {
      const dir = card.oppOverride.direction === "keep" ? "留" : "换";
      const impact = formatImpact(card.oppOverride.impact);
      ref = impact ? `对位${dir} ${impact}` : `对位${dir}`;
    } else if (isNum(card.keepRate)) {
      ref = `留率 ${Math.round(Number(card.keepRate))}%`;
    } else if (isNum(card.baseWinrate)) {
      ref = `胜率 ${Math.round(Number(card.baseWinrate))}%`;
    }

    return {
      slot: Number(card.slot) || index + 1,
      kind: "mulligan",
      name: card.name || card.cardId || "",
      badge: verdict.label || "无数据",
      tone: verdict.tone || "unknown",
      delta: formatImpact(card.baseImpact),
      deltaTone: impactTone(card.baseImpact),
      ref,
    };
  });
}

/**
 * 发现槽位：费用 + 标签 + 关键牌星标 + 发现胜率。
 *
 * 标签只取「本地能判定」的两种：AOE 规格表里有它 → 群体解牌描述；
 * 否则退回卡牌类型（法术/随从/武器…）。都不命中就留空。
 *
 * 发现胜率只查当前卡组的 `发现牌胜率`（D28 第六轮）：
 * ① 本套查到且样本 `≥100` → `发现 56%`，`≥300` 附增益；
 * ② 本套查到且样本 `30~99` → 小样本档 `发现 52%·38`，不出增益；
 * ③ 本套查不到或样本 `<30` → 留空，渲染层显示 `无统计`。
 */
function buildDiscoverSlots(
  cards = [],
  { cardIdIndex = null, focusCards = [], deck = null } = {}
) {
  const focus = new Set((Array.isArray(focusCards) ? focusCards : []).map(String));
  const statsById = buildDiscoverStatsIndex(deck);

  return (Array.isArray(cards) ? cards : []).slice(0, DISCOVER_COUNT).map((card, index) => {
    const cardId = String(card.cardId || "");
    const meta = (cardIdIndex && cardIdIndex.get(cardId)) || null;
    const spec = getAoeSpec(cardId);
    const name = (meta && meta.name) || card.entityName || cardId;
    const cost = meta && isNum(meta.cost) ? String(Number(meta.cost)) : "-";
    const label = spec
      ? describeAoe(spec)
      : TYPE_TAG[(meta && meta.type) || ""] || "";
    const key =
      focus.has(name) ||
      isKeyThreatCard({ cardId, name, cost: meta && isNum(meta.cost) ? meta.cost : "-" });

    const normId = normalizeCardId(cardId);
    const stat = statsById.get(normId) || null;
    const games = stat ? stat.games : 0;
    const normalOk = Boolean(stat) && games >= DISCOVER_WINRATE_MIN_N && stat.winrate !== null;
    const lowSampleOk =
      !normalOk && Boolean(stat) && games >= DISCOVER_LOW_SAMPLE_MIN_N && stat.winrate !== null;

    const discoverSource = normalOk ? "deck" : lowSampleOk ? "deck_low" : "";
    const discoverLowSample = lowSampleOk;
    const discoverWinrate =
      normalOk || lowSampleOk ? `${Math.round(stat.winrate)}%` : "";
    const discoverLabel = normalOk
      ? `发现 ${discoverWinrate}`
      : lowSampleOk
        ? `发现 ${discoverWinrate}·${games}`
        : "";
    const discoverImpact =
      normalOk && games >= DISCOVER_IMPACT_MIN_N ? formatImpact(stat.impact) : "";

    return {
      slot: index + 1,
      kind: "discover",
      cardId,
      name,
      cost,
      label,
      aoe: Boolean(spec),
      key,
      discoverSource,
      discoverLowSample,
      discoverLabel,
      discoverWinrate,
      discoverImpact,
      discoverTone: impactTone(discoverImpact ? stat.impact : null),
      discoverGames: games,
    };
  });
}

/**
 * 统一入口：给渲染层一份「可以贴」的数据，或者 null（不贴）。
 *
 * 张数对不上布局就返回 null——贴牌条的槽位是量出来的固定坐标，
 * 张数不匹配时贴上去只会误导点击。
 */
function buildStripData({
  kind,
  mulliganAdvice = null,
  discoverCards = [],
  cardIdIndex = null,
  focusCards = [],
  deck = null,
} = {}) {
  if (kind === "discover") {
    const slots = buildDiscoverSlots(discoverCards, {
      cardIdIndex,
      focusCards,
      deck,
    });
    return slots.length === DISCOVER_COUNT ? { kind: "discover", slots } : null;
  }

  const cards = (mulliganAdvice && mulliganAdvice.cards) || [];
  const slots = buildMulliganSlots(cards);
  if (slots.length < 3) return null;
  return { kind: "mulligan", slots };
}

module.exports = {
  buildMulliganSlots,
  buildDiscoverSlots,
  buildStripData,
  formatImpact,
  impactTone,
  DISCOVER_COUNT,
  DISCOVER_WINRATE_MIN_N,
  DISCOVER_LOW_SAMPLE_MIN_N,
  DISCOVER_IMPACT_MIN_N,
  TYPE_TAG,
};
