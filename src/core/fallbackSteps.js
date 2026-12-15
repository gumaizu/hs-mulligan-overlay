"use strict";

/**
 * D79：模型超时 / 判废时的「硬算具体线」兜底。
 *
 * 绝不回退成「使用英雄技能」或「优先解场」这类空话：只要 `turnSimulator` 给出了 Line A，
 * 就把它的出牌序列翻成一条一张牌的命令；交换目标取本地战术建议里带目标的那几条。
 * 纯 Node、不读盘、不联网；没有具体牌时返回空数组，由调用方保留原错误态。
 */

const MAX_FALLBACK_STEPS = 6;
const TRADE_RE = /撞|解|交换|吃掉|换掉|走脸|过墙/;

function cleanStep(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

/**
 * @param {object} turnSim `turnSimulator` 的结果（读 `bestLine.plays` / `bestLine.attack`）
 * @param {object} tactical `tacticalEngine` 结果（读 `playSuggestion.steps` 里的交换命令）
 */
function buildFallbackSteps(turnSim, tactical, lineId = "") {
  // D80：裁判模式可能选 Line B —— 按 id 从全部已结算路线里取那一条，缺省仍用 bestLine。
  let best = turnSim && turnSim.bestLine;
  if (lineId) {
    const hit = (turnSim && Array.isArray(turnSim.lines) ? turnSim.lines : []).find(
      (l) => l && String(l.id) === String(lineId)
    );
    if (hit) best = hit;
  }
  const plays = best && Array.isArray(best.plays) ? best.plays : [];
  const out = [];
  const seen = new Set();

  const sug = tactical && tactical.playSuggestion;
  const localSteps = sug && Array.isArray(sug.steps) ? sug.steps : [];

  for (const p of plays) {
    const name = cleanStep(p && p.name);
    if (!name) continue;
    const isQuest =
      Boolean(p && p.isQuest) ||
      localSteps.some((s) => typeof s === "string" && s.includes(`挂任务：${name}`));
    const step =
      String(p.type).toUpperCase() === "HP"
        ? "点英雄技能"
        : isQuest
          ? `挂任务：${name}`
          : `打出 ${name}`;
    if (seen.has(step)) continue;
    seen.add(step);
    out.push(step);
  }

  // 交换目标只有本地战术步骤里有，推演只记策略（trade/face），补回来才算「具体交换」。
  for (const raw of localSteps) {
    const step = cleanStep(raw);
    if (!TRADE_RE.test(step) || seen.has(step)) continue;
    seen.add(step);
    out.push(step);
  }
  return out.slice(0, MAX_FALLBACK_STEPS);
}

module.exports = { MAX_FALLBACK_STEPS, buildFallbackSteps };
