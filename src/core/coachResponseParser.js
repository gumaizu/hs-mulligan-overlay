"use strict";

/**
 * 教练响应解析（D41 起点，D77 按职责拆出）。
 *
 * 从 `aiCoach.js` 搬出：出牌建议的容错解析（JSON / 围栏 JSON / 旧 order 形态）、
 * 方案 C 的费用闸、空场反幻觉兜底，以及 D77 的「取舍句」抽取。
 * 搬家的第一原则是不改口径——所有判废条件、字数上限、降级顺序逐条保持原样，
 * `aiCoach` 只做 re-export，旧引用与测试不用改。
 *
 * 纯 Node，无 Electron 依赖（AGENTS.md §2）。
 */

const {
  trimNatural,
  isPlaceholderReason,
  OPP_MINION_TALK_RE,
} = require("./coachContext");
const {
  sanitizeCoachSteps,
  fitStepsText,
  fallbackStepsFromAlternatives,
} = require("./coachSteps");
const { handManaBudget } = require("./cardLineFormat");
const { extractTradeoff } = require("./tradeoffLine");
const { isCoinPlay, hasCoinSynergy } = require("./tempoDiscipline");

const MAX_REASON_CHARS = 22;
const MAX_TOTAL_DISPLAY_CHARS = 60;
const COACH_PICKS = ["A", "B", "C"];

/**
 * 方案 C 的费用闸。
 *
 * order 里点名的手牌按「同名的第 N 张」计费（编重复牌不重复计），英雄技能就绪也算它自己的费用；
 * 总花费超过「剩余水晶 + 幸运币 1 费」即判超费。
 * 只校验「明确出现的手牌」，不猜隐含动作 —— 宁可放过，也不误杀模型的好方案。
 */
function planCostWithinBudget(steps, { boardSnapshot = null, cardTextIndex = null } = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const { avail, budget } = handManaBudget(snap.mana, me.hand);

  const pool = new Map();
  const handByName = new Map();
  for (const c of me.hand || []) {
    const name = String((c && c.name) || "").trim();
    if (!name) continue;
    const cost = c.cost != null ? Number(c.cost) : 0;
    if (!pool.has(name)) pool.set(name, { costs: [], used: 0 });
    pool.get(name).costs.push(Number.isFinite(cost) ? cost : 0);
    if (!handByName.has(name)) handByName.set(name, c);
  }
  const names = [...pool.keys()].sort((a, b) => b.length - a.length);

  const list = Array.isArray(steps) ? steps : String(steps || "").split(/\s*(?:→|->)\s*/);
  const parsed = list.map((s) => String(s || "").trim()).filter(Boolean);

  let spent = 0;
  let heroPowerCounted = false;
  let usedCoin = false;
  const playedCards = [];
  for (const step of parsed) {
    if (!heroPowerCounted && /英雄技能/.test(step)) {
      heroPowerCounted = true;
      const hpCost = me.heroPower && me.heroPower.cost != null ? Number(me.heroPower.cost) : 0;
      spent += Number.isFinite(hpCost) ? hpCost : 0;
      continue;
    }
    const name = names.find((n) => step.includes(n));
    if (!name) {
      if (/幸运币|跳币|硬币/.test(step)) usedCoin = true;
      continue;
    }
    const slot = pool.get(name);
    if (slot.used >= slot.costs.length) continue;
    const cardObj = handByName.get(name);
    if (isCoinPlay(cardObj) || /幸运币|跳币|硬币/.test(name)) usedCoin = true;
    else if (cardObj) playedCards.push(cardObj);
    spent += slot.costs[slot.used];
    slot.used += 1;
  }

  const pointlessCoin =
    usedCoin &&
    spent <= avail &&
    !hasCoinSynergy(playedCards, { cardTextIndex, boardSnapshot: snap });
  return { ok: spent <= budget && !pointlessCoin, spent, budget, pointlessCoin };
}

/**
 * D79 具体性硬校验：本回合有可出手牌或可攻击随从时，steps 里必须出现一张真实牌名，
 * 或写出带身材的具体交换（「寒冰箭 解 3/2 海盗」）。全是「优先解场 / 稳住血线 /
 * 合理分配费用」这类抽象空话就判废，交给 coachController 切 Line A 硬算具体线。
 * 场面未知（没传 boardSnapshot）时不拦，口径同空场反幻觉。
 */
function hasConcreteStep(steps, boardSnapshot) {
  if (!boardSnapshot) return true;
  const me = boardSnapshot.me || {};
  const opp = boardSnapshot.opp || {};
  const avail = Number(boardSnapshot.mana && boardSnapshot.mana.avail) || 0;
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const mine = Array.isArray(me.minions) ? me.minions : [];
  const foes = Array.isArray(opp.minions) ? opp.minions : [];
  const hasPlayable = hand.some(
    (c) => c && c.name && Number(c.cost) >= 0 && Number(c.cost) <= avail
  );
  const hasAttacker = mine.some(
    (m) => m && m.name && Number(m.atk) > 0 && (m.rem == null || Number(m.rem) > 0)
  );
  if (!hasPlayable && !hasAttacker) return true;

  const names = new Set();
  for (const c of [...hand, ...mine, ...foes]) {
    if (c && c.name) names.add(String(c.name).trim());
  }
  if (!names.size) return true;
  const list = Array.isArray(steps) ? steps : [];
  return list.some((raw) => {
    const text = String(raw || "");
    for (const name of names) if (name && text.includes(name)) return true;
    // 没写牌名但写清了「解 3/2」这种具体目标也算具体（场面里不一定带名字）
    return /解|撞|交换|吃掉|换掉|过墙/.test(text) && /\d+\s*\/\s*\d+/.test(text);
  });
}

/**
 * Tolerant parser for Ollama JSON / fenced JSON response, capped to <= 60 display chars.
 *
 * D77：多一个 `tradeoff`（取舍句）。模型可能写在字段里，也可能混进 steps / reason，
 * 三种来源统一交给 `tradeoffLine.extractTradeoff` 收口；抽取失败留空，
 * 由 `coachController` 用纯规则兜底补齐，绝不在这里硬编一句话。
 */
function parseCoachResponse(
  rawInput,
  { maxTotalChars = MAX_TOTAL_DISPLAY_CHARS, boardSnapshot = null, alternatives = null } = {}
) {
  if (rawInput == null) return null;
  let obj = null;

  if (typeof rawInput === "object") {
    obj = rawInput;
  } else {
    let text = String(rawInput).trim();
    if (!text) return null;
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      text = text.slice(start, end + 1);
    }
    try {
      obj = JSON.parse(text);
    } catch {
      return null;
    }
  }

  if (!obj || typeof obj !== "object") return null;
  const rawPick = String(obj.pick || "").trim();
  const pick = COACH_PICKS.includes(rawPick) ? rawPick : "custom";

  // 新协议读 steps 数组；模型偶发退回旧的 order 字符串也接住（D41 兼容）
  const rawSteps = Array.isArray(obj.steps)
    ? obj.steps
    : obj.order != null
      ? String(obj.order)
      : "";
  let reason = String(obj.reason || "").replace(/\s+/g, " ").trim();
  const hasRaw = Array.isArray(rawSteps) ? rawSteps.length > 0 : Boolean(rawSteps.trim());
  if (!hasRaw) return null;
  // 模型把模板占位说明当理由返回时，宁可不显示理由，也不展示"22字内一句大白话"
  if (isPlaceholderReason(reason)) reason = "";

  let steps = sanitizeCoachSteps(rawSteps, { boardSnapshot, alternatives, pick });
  if (!steps.length) return null;

  // D77：取舍句先抠出来，别让它占掉一条 steps（steps 只放操作命令）。
  const cleaned = extractTradeoff({ tradeoff: obj.tradeoff, steps, reason });
  steps = cleaned.steps;
  reason = cleaned.reason;
  const tradeoff = cleaned.tradeoff;

  steps = fitStepsText(steps);
  if (!steps.length) return null;
  // D79：抽象空话直接判废（模型失败由 coachController 换 Line A 具体线）。
  if (!hasConcreteStep(steps, boardSnapshot)) return null;

  // 自主方案 C 超费就静默降级回本地方案 A：理由一并清空，
  // 否则会出现「A 的步骤配 C 的说法」，比不给理由更误导。
  if (pick === "C") {
    const cost = planCostWithinBudget(steps, { boardSnapshot });
    if (!cost.ok) {
      const fallback = fitStepsText(fallbackStepsFromAlternatives(alternatives, "A"));
      if (!fallback.length) return null;
      return { pick: "A", steps: fallback, reason: "", tradeoff };
    }
  }

  // 空场反幻觉兜底：敌方没有随从时，「解怪/清场/冻怪」这类话一定是模型脑补的，
  // 整句清空比留着误导强（宁可少一行理由，也不给错理由）。
  const oppCount = boardSnapshot ? ((boardSnapshot.opp && boardSnapshot.opp.minions) || []).length : -1;
  if (oppCount === 0 && OPP_MINION_TALK_RE.test(reason)) reason = "";

  const usedChars = steps.join("").length;
  const remainBudget = Math.max(8, maxTotalChars - usedChars);
  reason = trimNatural(reason, Math.min(MAX_REASON_CHARS, remainBudget));

  return { pick, steps, reason, tradeoff };
}

module.exports = {
  MAX_REASON_CHARS,
  MAX_TOTAL_DISPLAY_CHARS,
  COACH_PICKS,
  planCostWithinBudget,
  hasConcreteStep,
  parseCoachResponse,
};
