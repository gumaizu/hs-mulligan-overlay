"use strict";

/**
 * D79：模型超时 / 判废时的「硬算具体线」兜底。
 *
 * 绝不回退成「使用英雄技能」或「优先解场」这类空话：只要 `turnSimulator` 给出了 Line A，
 * 就把它的出牌序列翻成一条一张牌的命令；交换目标取本地战术建议里带目标的那几条。
 * 纯 Node、不读盘、不联网；没有具体牌时返回空数组，由调用方保留原错误态。
 */

const { extractDirectSpellDamage } = require("./cardNormalize");
const { filterFallbackPlays } = require("./spellTargetGuards");

const MAX_FALLBACK_STEPS = 6;
const PLAY_PREFIX_RE = /^(?:打出|使用|挂任务[:：]?|点英雄技能|使用英雄技能)/;
// 仅匹配明确的随从交换/攻击动作模式，严禁匹配卡名中间单字「解」（如「被破解的安保机器人」）。
const TRADE_RE =
  /^(?:场上)?全员(?:打脸|走脸)|(?:撞|白吃|剧毒吃掉|吃掉|换掉|交换|过墙|走脸|打脸|解掉)|->|→|\s解\s|用\S+解/;

function cleanStep(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function stripPlayNote(text) {
  return cleanStep(text)
    .replace(/\s*\(\d+费[^)]*\)(?:\s*[+-]?\d+(?:\.\d+)?%[^\s]*)?$/, "")
    .replace(/\s*[+-]?\d+(?:\.\d+)?%抽到$/, "")
    .trim();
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
  const plays = filterFallbackPlays(best && Array.isArray(best.plays) ? best.plays : [], tactical, turnSim);
  const playSteps = [];
  let hpUsed = false;

  const sug = tactical && tactical.playSuggestion;
  const localSteps = sug && Array.isArray(sug.steps) ? sug.steps : [];

  for (const p of plays) {
    const name = stripPlayNote(p && p.name);
    if (!name) continue;
    const isHp = String(p.type || "").toUpperCase() === "HP";
    if (isHp) {
      if (hpUsed) continue;
      hpUsed = true;
    }
    const isQuest =
      Boolean(p && p.isQuest) ||
      localSteps.some((s) => typeof s === "string" && s.includes(`挂任务：${name}`));
    const step = isHp ? "点英雄技能" : isQuest ? `挂任务：${name}` : `打出 ${name}`;
    playSteps.push({ step, rand: Boolean(extractDirectSpellDamage(p, null).isRandomSplitDamage) });
  }

  // AOE 已清掉目标且无存活嘲讽：原「白吃/解掉」纠偏为直接打脸。
  let info = plays.map((p) => p && p._aoeOrder).find(Boolean) || null;
  if (!info && turnSim && turnSim.bestLine && Array.isArray(turnSim.bestLine.plays)) {
    const sigOf = (arr) => arr.map((p) => `${(p && (p.cardId || p.name)) || ""}`).sort().join("|");
    if (sigOf(turnSim.bestLine.plays) === sigOf(plays)) {
      info = turnSim.bestLine.plays.map((p) => p && p._aoeOrder).find(Boolean) || null;
    }
  }
  const cleared = info && info.remainingTaunts === 0 && Array.isArray(info.cleared)
    ? info.cleared.filter(Boolean)
    : [];

  // 交换目标只有本地战术步骤里有，推演只记策略（trade/face），补回来才算「具体交换」。
  const tradeSeen = new Set();
  const tradeSteps = [];
  for (const raw of localSteps) {
    const step = stripPlayNote(raw);
    if (!step || PLAY_PREFIX_RE.test(step)) continue;
    if (!TRADE_RE.test(step) || tradeSeen.has(step)) continue;
    let finalStep = step;
    if (cleared.length && !/打脸|走脸/.test(step) && cleared.some((n) => step.includes(n))) {
      const m = step.match(/^(\S+)\s*(?:剧毒吃掉|白吃|吃掉|撞|换掉|交换|过墙|解掉)/);
      finalStep = `${(m && m[1]) || step.split(/\s+/)[0]} 打脸`;
      if (tradeSeen.has(finalStep)) continue;
    }
    tradeSeen.add(finalStep);
    tradeSteps.push({ step: finalStep, converted: finalStep !== step });
  }

  // 仅当 AOE 清不掉目标（或没有 AOE）时，白吃/补刀才排在随机分配伤害法术之前。
  const randIdx = playSteps.findIndex((x) => x.rand);
  const before = tradeSteps.filter((x) => !x.converted);
  const after = tradeSteps.filter((x) => x.converted);
  const out = [];
  if (randIdx >= 0 && before.length) {
    for (const x of playSteps.slice(0, randIdx)) out.push(x.step);
    for (const x of before) out.push(x.step);
    for (const x of playSteps.slice(randIdx)) out.push(x.step);
    for (const x of after) out.push(x.step);
  } else {
    for (const x of playSteps) out.push(x.step);
    for (const x of tradeSteps) out.push(x.step);
  }
  return out.slice(0, MAX_FALLBACK_STEPS);
}

module.exports = { MAX_FALLBACK_STEPS, buildFallbackSteps };
