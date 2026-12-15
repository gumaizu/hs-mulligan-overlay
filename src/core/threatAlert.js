"use strict";

/**
 * 定点亮灯威胁引擎（纯 Node，零 Electron）：
 *   1. 结合 cardTextIndex + cardIdIndex 解析锁定/疑似对手原型的 keyCards（费用 + aoe/lethal/swing）；
 *   2. 追踪对手已打出张数，打满 copies 自动剔除（熄灯）；
 *   3. 仅当对手下回合可用法力（含手握幸运币 GAME_005 额外 +1）触达或覆盖未交完威胁时点亮 1 条极简预警。
 */

const { isCoinCardId } = require("./constants");
const { normCardKey } = require("./metaFeedClient");
const { buildCardNameIndex } = require("./combatInsightsGuide");

const CATEGORY_LABELS = { aoe: "清场", lethal: "斩杀", swing: "展开" };
const CATEGORY_PRIORITY = { lethal: 3, aoe: 2, swing: 1 };

const LETHAL_NAME_RE = /克苏恩|炎爆|火球|嗜血|野蛮咆哮|火车王|奥拉基尔/;
const AOE_THREAT_RE =
  /所有敌方随从|所有随从|所有其他随从|所有角色|消灭所有|冻结所有敌方随从|对所有敌人造成\d+点伤害|全场.*伤害|对其相邻的随从造成/;
const LETHAL_THREAT_RE =
  /克苏恩|冲锋|风怒|额外回合|跳过.*回合|随机分配到所有敌人|对敌方英雄造成\d+点伤害|造成(?:[5-9]|\d{2,})点伤害/;

function isAlertEligibleThreat(cost, category) {
  if (cost == null || !Number.isFinite(cost) || cost <= 2) return false;
  if (cost === 3) return category === "aoe" || category === "lethal";
  return cost >= 4;
}

function classifyThreatCard(name, text = "") {
  const n = String(name || "");
  const t = String(text || "");
  if (LETHAL_NAME_RE.test(n)) return "lethal";
  if (AOE_THREAT_RE.test(t)) return "aoe";
  if (LETHAL_THREAT_RE.test(t)) return "lethal";
  return "swing";
}

function resolveThreatTable(keyCards, cardCatalog = null) {
  if (!Array.isArray(keyCards) || !keyCards.length) return [];
  const out = [];
  for (const item of keyCards) {
    const rawName = Array.isArray(item) ? item[0] : item && item.name;
    const rawCopies = Array.isArray(item) ? item[1] : item && item.copies;
    const name = String(rawName || "").trim();
    if (!name) continue;
    const copies = Math.max(1, Math.round(Number(rawCopies) || 1));

    const meta =
      cardCatalog && typeof cardCatalog.get === "function"
        ? cardCatalog.get(normCardKey(name)) || cardCatalog.get(name) || null
        : null;
    const fallbackCost = !Array.isArray(item) && item && item.cost != null ? Number(item.cost) : null;
    const cost =
      meta && meta.cost != null && Number.isFinite(Number(meta.cost))
        ? Number(meta.cost)
        : Number.isFinite(fallbackCost)
          ? fallbackCost
          : null;
    if (cost === null) continue;

    const text = String((meta && meta.text) || (!Array.isArray(item) && item && item.text) || "").trim();
    const category = classifyThreatCard(name, text);
    if (!isAlertEligibleThreat(cost, category)) continue;
    out.push({
      name,
      copies,
      cost,
      category,
      categoryLabel: CATEGORY_LABELS[category] || "展开",
      text,
    });
  }
  return out;
}

function countPlayedCopies(oppPlayedCards) {
  const counts = new Map();
  for (const card of Array.isArray(oppPlayedCards) ? oppPlayedCards : []) {
    if (!card || card.isCreated) continue;
    const nk = normCardKey(card.name || card.entityName || "");
    if (!nk) continue;
    const n = Math.max(1, Number(card.count) || 1);
    counts.set(nk, (counts.get(nk) || 0) + n);
  }
  return counts;
}

function hasOpponentCoin(oppHand) {
  for (const h of Array.isArray(oppHand) ? oppHand : []) {
    if (!h) continue;
    if (h.isCoin || h.isCoinCard || isCoinCardId(h.cardId)) return true;
  }
  return false;
}

/**
 * 评估当前局面的定点亮灯预警。
 */
function evaluateThreatAlert({
  detection = null,
  oppMaxMana = 0,
  oppHasCoin = false,
  oppHand = [],
  oppPlayedCards = [],
  cardCatalog = null,
  cardIdIndex = null,
  cardTextIndex = null,
} = {}) {
  if (!detection || detection.state === "unknown" || !detection.deck) {
    return {
      state: "unknown",
      slug: null,
      name: "",
      label: "",
      alert: null,
      remainingThreats: [],
      nextMana: 0,
      effectiveNextMana: 0,
      hasCoin: false,
    };
  }

  const catalog = cardCatalog || (cardIdIndex ? buildCardNameIndex({ cardIdIndex, cardTextIndex }) : null);
  const curMana = Math.max(0, Math.min(10, Number(oppMaxMana) || 0));
  const nextMana = Math.min(10, curMana + 1);
  const hasCoin = Boolean(oppHasCoin) || hasOpponentCoin(oppHand);
  const effectiveNextMana = hasCoin ? Math.min(10, nextMana + 1) : nextMana;

  const threats = resolveThreatTable(detection.deck.keyCards, catalog);
  const playedCounts = countPlayedCopies(oppPlayedCards);

  const remainingThreats = [];
  for (const t of threats) {
    const used = playedCounts.get(normCardKey(t.name)) || 0;
    const remaining = Math.max(0, t.copies - used);
    if (remaining > 0) {
      remainingThreats.push({ ...t, remaining, used });
    }
  }

  const reachable = remainingThreats.filter(
    (t) => isAlertEligibleThreat(t.cost, t.category) && t.cost <= effectiveNextMana
  );
  let alert = null;
  if (reachable.length > 0) {
    const isThresholdHit = (t) => t.cost === nextMana || (hasCoin && t.cost === effectiveNextMana);
    reachable.sort((a, b) => {
      const hitDiff = (isThresholdHit(b) ? 1 : 0) - (isThresholdHit(a) ? 1 : 0);
      if (hitDiff !== 0) return hitDiff;
      const prioDiff = (CATEGORY_PRIORITY[b.category] || 0) - (CATEGORY_PRIORITY[a.category] || 0);
      if (prioDiff !== 0) return prioDiff;
      if (b.cost !== a.cost) return b.cost - a.cost;
      const aCoin = a.cost > nextMana ? 1 : 0;
      const bCoin = b.cost > nextMana ? 1 : 0;
      return aCoin - bCoin;
    });

    const top = reachable[0];
    const viaCoin = top.cost > nextMana;
    alert = {
      name: top.name,
      cost: top.cost,
      category: top.category,
      categoryLabel: top.categoryLabel,
      viaCoin,
      remaining: top.remaining,
      copies: top.copies,
      text: `${viaCoin ? "含硬币防" : "下回合防"} ${top.cost} 费 ${top.name}(${top.categoryLabel})`,
    };
  }

  const prefix = detection.state === "locked" ? "已锁定" : "疑似";
  return {
    state: detection.state,
    slug: detection.slug,
    name: detection.name,
    label: `${prefix}：${detection.name}`,
    alert,
    remainingThreats,
    nextMana,
    effectiveNextMana,
    hasCoin,
  };
}

module.exports = {
  CATEGORY_LABELS,
  isAlertEligibleThreat,
  classifyThreatCard,
  resolveThreatTable,
  countPlayedCopies,
  hasOpponentCoin,
  evaluateThreatAlert,
};
