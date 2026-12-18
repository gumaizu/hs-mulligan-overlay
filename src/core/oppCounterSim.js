"use strict";

/**
 * D81：纯本地 2 层反推（Expected Minimax）——对手下回合反杀 / 白吃交换 / AOE 清场。
 *
 * 1 层 `turnSimulator` 只看「我打完这回合场面多好」，于是「贪脸」「铺满」这类线会虚高。
 * 这里在 1 层 Top-K 之上再算一层：**假设对手下回合把能动的随从全动了**，量化三类预期损失。
 *
 * 输出 `{ counterPenalty, lethalRisk, aoeLoss, tradeLoss, counterRiskTag }`：
 *   · `lethalRisk` 是铁律（被反杀），**不乘任何可学习系数**；
 *   · `aoeLoss` / `tradeLoss` / 单核折损乘 `simCounterRisk`，AOE 再单独乘 `simAoeFear`；
 *   · 缺省对手上下文（`oppContext` 为空）一律 0 惩罚，老单测行为不变。
 *
 * 纯 Node、零 Electron、零网络。
 */

const { getWeights } = require("./weightStore");

/** 单条线最多扣多少分（防止一条线被扣穿，永远选不出东西）。 */
const MAX_COUNTER_PENALTY = 90;
/** 被反杀的重罚基数：远高于场面分差，逼引擎去解场 / 架墙 / 回血。 */
const LETHAL_RISK_BASE = 70;
/** 白吃交换：每点被白吃的场面价值折算。 */
const TRADE_VALUE_RATE = 4;
/** AOE：每只被清随从的基础折损。 */
const AOE_PER_MINION = 8;
/** 单核折损基数。 */
const SINGLE_CORE_BASE = 8;
/** 铺满（≥3 只）+ 打空手牌（≤1 张）时的放大倍数。 */
const ALL_IN_MULTIPLIER = 1.5;
const DEFAULT_OPP_DECK_SIZE = 20;

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, num(v, 0)));
}

/**
 * 超几何分布近似：已知对手手牌数 h、剩余牌池总量 D（含手牌）、关键牌张数 c，
 * 计算对手手牌中至少持有 1 张的概率（单调平滑，绝不硬跳档）。
 */
function holdProb(handCount, deckTotal, copies) {
  const h = Math.max(0, Math.floor(num(handCount)));
  const c = Math.max(0, num(copies));
  if (h === 0 || c === 0) return 0;
  const total = Math.max(h + c, Math.round(num(deckTotal, DEFAULT_OPP_DECK_SIZE)));
  let miss = 1;
  for (let i = 0; i < h; i++) {
    const denom = total - i;
    if (denom <= 0) break;
    miss *= Math.max(0, denom - c) / denom;
  }
  return clamp01(1 - miss);
}

function estimateAoeProb(oppContext) {
  if (oppContext.aoeProb != null && Number.isFinite(Number(oppContext.aoeProb))) {
    return clamp01(oppContext.aoeProb);
  }
  const h = Math.max(0, num(oppContext.oppHandCount));
  if (h < 2) return 0;
  const speed = String(oppContext.oppSpeed || "");
  const copies =
    num(oppContext.aoeCopies) > 0
      ? num(oppContext.aoeCopies)
      : oppContext.expectAoeThreat
        ? 3.2
        : speed === "control" || speed === "combo"
          ? 2.6
          : speed === "aggro"
            ? 0.8
            : 1.4;
  return holdProb(h, oppContext.oppDeckCount || DEFAULT_OPP_DECK_SIZE, copies);
}

function estimateRemovalProb(oppContext) {
  if (oppContext.singleRemovalProb != null && Number.isFinite(Number(oppContext.singleRemovalProb))) {
    return clamp01(oppContext.singleRemovalProb);
  }
  const h = Math.max(0, num(oppContext.oppHandCount));
  if (h < 2) return 0;
  const speed = String(oppContext.oppSpeed || "");
  const copies =
    num(oppContext.removalCopies) > 0
      ? num(oppContext.removalCopies)
      : speed === "control" || speed === "combo"
        ? 3
        : speed === "aggro"
          ? 1
          : 2;
  return holdProb(h, oppContext.oppDeckCount || DEFAULT_OPP_DECK_SIZE, copies);
}

function alive(list) {
  return (Array.isArray(list) ? list : []).filter((m) => m && num(m.hp, 1) > 0);
}

/** 随从的场面价值：攻 + 半血，和 `turnScoring` 的威胁口径同源，避免两套尺子。 */
function minionValue(m) {
  return num(m && m.atk) + Math.min(num(m && m.hp), 6) * 0.5;
}

/** 对手下回合的虚拟群解伤害档：4–5 费打 2、6–7 费打 3、8 费+打 4。 */
function virtualAoeDamage(oppNextMana) {
  if (oppNextMana >= 8) return 4;
  if (oppNextMana >= 6) return 3;
  if (oppNextMana >= 4) return 2;
  return 0;
}

/** 对手明面爆发缓冲：快攻 / 有牌时预留直伤，连击再抬一档。 */
function burstBuffer(oppSpeed, oppHandCount) {
  const perCard = oppSpeed === "aggro" ? 2 : oppSpeed === "combo" ? 1.5 : 1;
  const base = oppHandCount * perCard;
  return Math.min(9, base + (oppSpeed === "aggro" ? 2 : 0));
}

/**
 * 下回合敌方明面进攻（供 Prompt 层复用，不参与评分）。
 */
function oppIncomingThreat({
  myMinions = [],
  oppMinions = [],
  myHp = 0,
  oppWeaponAtk = 0,
  oppHandCount = 0,
  oppSpeed = "",
} = {}) {
  const foes = alive(oppMinions);
  const weaponAtk = Math.max(0, num(oppWeaponAtk));
  const boardAtk = foes.reduce((s, m) => s + num(m.atk), 0) + weaponAtk;
  const attackFreq =
    foes.reduce((s, m) => s + (m.megaWindfury ? 3 : m.windfury ? 2 : 1), 0) + (weaponAtk > 0 ? 1 : 0);
  const tauntCount = alive(myMinions).filter((m) => m && m.taunt).length;
  const hp = Math.max(0, num(myHp));
  return {
    boardAtk: Math.round(boardAtk),
    incoming: Math.round(boardAtk + burstBuffer(oppSpeed, oppHandCount)),
    attackFreq,
    tauntCount,
    lethal: hp > 0 && boardAtk >= hp,
    wallHolds: tauntCount >= attackFreq,
  };
}

function emptyResult() {
  return { counterPenalty: 0, lethalRisk: 0, aoeLoss: 0, tradeLoss: 0, counterRiskTag: "" };
}

/**
 * @param {object} post 我方走完这条线后的盘面
 * @param {object} oppContext `{ oppNextMana, oppHandCount, oppDeckCount, oppSpeed, expectAoeThreat, aoeProb, aoeCopies, aoeDmgOverride, singleRemovalProb }`
 * @param {object} weights 该原型桶权重（缺省读 `weightStore`）
 */
function simulateOppCounter(post = {}, oppContext = null, weights = null) {
  if (!oppContext || !post || post.lethal) return emptyResult();
  const w = weights || getWeights("");
  const counterRate = num(w.simCounterRisk, 1);
  const aoeFear = num(w.simAoeFear, 1);

  const myMinions = alive(post.myMinions);
  const oppMinions = alive(post.oppMinions);
  const myHp = Math.max(0, num(post.meHp));
  const oppNextMana = Math.max(0, num(oppContext.oppNextMana));
  const oppHandCount = Math.max(0, num(oppContext.oppHandCount));
  const oppSpeed = String(oppContext.oppSpeed || "");

  // ---- 反手 A：下回合被反杀（铁律，不吃系数） ----
  const tauntHp = myMinions.filter((m) => m && m.taunt).reduce((s, m) => s + num(m.hp), 0);
  const oppAtk = oppMinions.reduce((s, m) => s + num(m.atk), 0);
  const incoming = oppAtk + burstBuffer(oppSpeed, oppHandCount);
  const throughTaunt = Math.max(0, incoming - tauntHp);
  const lethalRisk = myHp > 0 && throughTaunt >= myHp ? LETHAL_RISK_BASE + throughTaunt - myHp : 0;

  // ---- 反手 A2：白吃交换 ----
  let tradeValue = 0;
  for (const foe of oppMinions) {
    let best = 0;
    for (const mine of myMinions) {
      const eats = num(foe.atk) >= num(mine.hp) && num(foe.hp) > num(mine.atk);
      if (eats) best = Math.max(best, minionValue(mine));
    }
    tradeValue += best;
  }
  const tradeLoss = Math.round(tradeValue * TRADE_VALUE_RATE * counterRate);

  // ---- 反手 B：概率加权 AOE 预期损失（替换原 0.65 / 0.25 硬分档） ----
  let aoeLoss = 0;
  const aoeDmg = num(oppContext.aoeDmgOverride) > 0 ? num(oppContext.aoeDmgOverride) : virtualAoeDamage(oppNextMana);
  if (aoeDmg > 0 && myMinions.length > 0) {
    const killed = myMinions.filter((m) => num(m.hp) <= aoeDmg);
    if (killed.length) {
      const pAoe = estimateAoeProb(oppContext);
      let rate = pAoe * aoeFear;
      if (myMinions.length >= 3 && num(post.handLeft) <= 1) rate *= ALL_IN_MULTIPLIER;
      const lost = killed.reduce((s, m) => s + minionValue(m), 0);
      aoeLoss = Math.round((killed.length * AOE_PER_MINION + lost) * rate * counterRate);
    }
  }

  // ---- 反手 C：概率加权单核折损 ----
  let singleLoss = 0;
  const core = myMinions.length === 1 ? myMinions[0] : null;
  if (core && num(core.atk) >= 5 && oppNextMana >= 3) {
    const pRemoval = estimateRemovalProb(oppContext);
    singleLoss = Math.round(SINGLE_CORE_BASE * pRemoval * counterRate);
  }

  const counterPenalty = Math.min(
    MAX_COUNTER_PENALTY,
    Math.round(lethalRisk + tradeLoss + aoeLoss + singleLoss)
  );

  let tag = "";
  if (lethalRisk > 0) tag = "下回合有被反杀风险";
  else if (aoeLoss > 0) tag = `${oppNextMana}费易吃群解`;
  else if (tradeLoss > 0) tag = "随从会被白吃";
  else if (singleLoss > 0) tag = "单核易被解";

  return { counterPenalty, lethalRisk, aoeLoss, tradeLoss, counterRiskTag: tag };
}

module.exports = {
  virtualAoeDamage,
  holdProb,
  oppIncomingThreat,
  simulateOppCounter,
};
