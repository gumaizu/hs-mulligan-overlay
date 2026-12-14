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
const AOE_FEAR_HIGH = 0.65;
const AOE_FEAR_BASE = 0.25;

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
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
 *
 * 复用 `incoming` 口径，但额外给出攻击频率与墙数：Prompt 要判断的是
 * 「墙能不能挡住多频率围殴」，不是「墙的血量能不能吸收伤害」——
 * 0/2 嘲讽只挡 1 次攻击，挡不住 3 只怪的 3 次频率。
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
 *   `{ meHp, oppHp, myMinions:[{atk,hp,taunt}], oppMinions:[{atk,hp}], handLeft, manaLeft, lethal }`
 * @param {object} oppContext `{ oppNextMana, oppHandCount, oppSpeed, expectAoeThreat }`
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

  // ---- 反手 A：下回合被反杀 ----
  const tauntHp = myMinions.filter((m) => m && m.taunt).reduce((s, m) => s + num(m.hp), 0);
  const oppAtk = oppMinions.reduce((s, m) => s + num(m.atk), 0);
  const incoming = oppAtk + burstBuffer(oppSpeed, oppHandCount);
  const throughTaunt = Math.max(0, incoming - tauntHp);
  const lethalRisk = myHp > 0 && throughTaunt >= myHp ? LETHAL_RISK_BASE + throughTaunt - myHp : 0;

  // ---- 反手 A2：白吃交换（对手怪吃掉我方怪且自身存活） ----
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

  // ---- 反手 B：AOE 清场预期 ----
  let aoeLoss = 0;
  const aoeDmg = virtualAoeDamage(oppNextMana);
  if (aoeDmg > 0 && oppHandCount >= 2 && myMinions.length > 0) {
    const killed = myMinions.filter((m) => num(m.hp) <= aoeDmg);
    if (killed.length) {
      const highRisk =
        Boolean(oppContext.expectAoeThreat) || oppSpeed === "control" || oppSpeed === "combo";
      let rate = (highRisk ? AOE_FEAR_HIGH : AOE_FEAR_BASE) * aoeFear;
      if (myMinions.length >= 3 && num(post.handLeft) <= 1) rate *= ALL_IN_MULTIPLIER;
      const lost = killed.reduce((s, m) => s + minionValue(m), 0);
      aoeLoss = Math.round((killed.length * AOE_PER_MINION + lost) * rate * counterRate);
    }
  }

  // ---- 反手 C：单核折损（全部资源压在一只高费/高攻随从上） ----
  let singleLoss = 0;
  const core = myMinions.length === 1 ? myMinions[0] : null;
  if (core && num(core.atk) >= 5 && oppNextMana >= 3 && oppHandCount >= 2) {
    const rate = oppSpeed === "control" || oppSpeed === "combo" ? 1.3 : 1;
    singleLoss = Math.round(SINGLE_CORE_BASE * rate * counterRate);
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
  MAX_COUNTER_PENALTY,
  LETHAL_RISK_BASE,
  AOE_FEAR_HIGH,
  AOE_FEAR_BASE,
  virtualAoeDamage,
  burstBuffer,
  oppIncomingThreat,
  simulateOppCounter,
};
