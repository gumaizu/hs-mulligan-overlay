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

const DISCOVER_COUNT = 3;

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
 * 发现槽位：费用 + 标签 + 关键牌星标。
 *
 * 标签只取「本地能判定」的两种：AOE 规格表里有它 → 群体解牌描述；
 * 否则退回卡牌类型（法术/随从/武器…）。都不命中就留空。
 */
function buildDiscoverSlots(cards = [], { cardIdIndex = null, focusCards = [] } = {}) {
  const focus = new Set((Array.isArray(focusCards) ? focusCards : []).map(String));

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

    return {
      slot: index + 1,
      kind: "discover",
      cardId,
      name,
      cost,
      label,
      aoe: Boolean(spec),
      key,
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
} = {}) {
  if (kind === "discover") {
    const slots = buildDiscoverSlots(discoverCards, { cardIdIndex, focusCards });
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
  TYPE_TAG,
};
