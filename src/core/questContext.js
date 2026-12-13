"use strict";

/**
 * 任务进度、任务条件硬约束、防爆牌与减费联动提示（纯 Node/JS 单点模块）。
 *
 * 供 `discoverCoach`、`aiCoach`、`freePlan` 共用，避免三处各自维护一份逻辑，同时
 * 保住各 Prompt 文件的 20KB 体积红线。所有输出均为按需条件注入：无激活任务且
 * 手牌 < 8 且无减费牌时返回空串，对既有预算守卫单测零字节影响。
 */

const { getCardEffectText } = require("./cardTextIndex");
const { stripCardText, trimEllipsis } = require("./coachContext");

const HAND_OVERFLOW_THRESHOLD = 8;
const DISCOUNT_TEXT_RE = /法力值消耗(?:减少|变为|为[（(]0[）)]|为0)|费用减少/;
const GROUNDING_RULE =
  "严格以本次提供的实时费用、身材与中文原文为准，严禁沿用旧版本记忆、严禁自己编效果；标了[效果未知]的牌只谈费用身材类型；当规则模拟方案与牌面特殊异能冲突时，以牌面原文收益为准。";
const COIN_DISCIPLINE_RULE =
  "严禁无意义交幸运币，当前水晶够用时不要空打激活或幸运币：若其余出牌总费用≤本回合原本可用法力且无连击/法术迸发/刷法术需求，必须保留幸运币。";

function normalizeQuestList(boardSnapshot) {
  const me = (boardSnapshot && boardSnapshot.me) || {};
  if (Array.isArray(me.activeQuestDetails) && me.activeQuestDetails.length > 0) {
    return me.activeQuestDetails.slice(0, 2);
  }
  if (Array.isArray(me.activeQuests) && me.activeQuests.length > 0) {
    return me.activeQuests.slice(0, 2).map((cardId) => ({
      cardId: String(cardId || "").trim(),
      name: "",
      progress: 0,
      total: 0,
      isSideQuest: false,
    }));
  }
  return [];
}

/**
 * 格式化当前激活的主任务 / 支线任务一行：
 * `【当前任务】禁忌序列 (3/8)：任务：发现8张牌。奖励：源生之石。`
 */
function buildActiveQuestLine(boardSnapshot, cardTextIndex = null) {
  const quests = normalizeQuestList(boardSnapshot);
  if (!quests.length) return "";
  const parts = quests
    .map((q) => {
      const cardId = String((q && q.cardId) || "").trim();
      const name = trimEllipsis(String((q && q.name) || cardId || "任务").trim(), 14);
      const prefix = q && q.isSideQuest ? "支线:" : "";
      const total = Number(q && q.total) || 0;
      const progress = Math.max(0, Number(q && q.progress) || 0);
      const prog = total > 0 ? ` (${progress}/${total})` : "";
      const text = cardId ? stripCardText(getCardEffectText(cardId, cardTextIndex), 48) : "";
      return `${prefix}${name}${prog}${text ? `：${text}` : ""}`;
    })
    .filter(Boolean);
  return parts.length ? `【当前任务】${parts.join(" | ")}` : "";
}

/** 有激活任务时注入条件硬约束，防止 AI 把旧版本记忆（如普通法术/随机衍生算任务）套进来。 */
function buildQuestRuleLine(boardSnapshot) {
  if (!normalizeQuestList(boardSnapshot).length) return "";
  return "任务进度严格按【当前任务】原文判定：若要求「发现」，仅真正的发现动作推进进度，普通法术/随机衍生（如亡语给法术）均不计入。";
}

/** 手牌 ≥ 8 张时注入防爆牌提示，按场景给出发现/出牌动作约束。 */
function buildHandOverflowWarning(boardSnapshot, { mode = "play" } = {}) {
  const me = (boardSnapshot && boardSnapshot.me) || {};
  const handCount = Number(
    me.handCount != null ? me.handCount : Array.isArray(me.hand) ? me.hand.length : 0
  );
  if (!Number.isFinite(handCount) || handCount < HAND_OVERFLOW_THRESHOLD) return "";
  if (mode === "discover") {
    return `【防爆牌】当前手牌 ${handCount}/10，严防补牌/衍生爆牌，优先低费当回合能出或带减费的牌。`;
  }
  return `【防爆牌】当前手牌 ${handCount}/10，先打低费或减费牌腾手牌位，再打发现/抽牌防爆牌。`;
}

/** 手牌存在减费牌或已减费牌时提示先后手联动。 */
function buildDiscountHint(boardSnapshot, cardTextIndex = null) {
  const hand = (boardSnapshot && boardSnapshot.me && boardSnapshot.me.hand) || [];
  if (!Array.isArray(hand) || !hand.length) return "";
  const hasDiscount = hand.some((c) => {
    if (!c) return false;
    const curCost = Number(c.cost);
    const baseCost = c.base && c.base.cost != null ? Number(c.base.cost) : NaN;
    if (Number.isFinite(curCost) && Number.isFinite(baseCost) && curCost < baseCost) return true;
    const text = c.cardId ? getCardEffectText(c.cardId, cardTextIndex) : "";
    return Boolean(text && DISCOUNT_TEXT_RE.test(text));
  });
  if (!hasDiscount) return "";
  return "【减费联动】手牌含减费或已减费牌：先触发减费/发现条件再打受益牌，充分利用0费与低费联动。";
}

module.exports = {
  HAND_OVERFLOW_THRESHOLD,
  DISCOUNT_TEXT_RE,
  GROUNDING_RULE,
  COIN_DISCIPLINE_RULE,
  buildActiveQuestLine,
  buildQuestRuleLine,
  buildHandOverflowWarning,
  buildDiscountHint,
};
