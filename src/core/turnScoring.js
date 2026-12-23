"use strict";

/**
 * D80：推演打分与量化（从 `turnSimulator` 拆出）。
 *
 * 拆出来有两个原因：① `turnSimulator` 已 19.6KB，权重接入再塞就破 20KB；
 * ② 打分系数是**唯一可学习**的部分，和「怎么结算」分开后，学习器只碰这里读的数。
 *
 * 铁律不进权重表：斩杀置顶 `LETHAL_SCORE`、己方阵亡判负、法力不够的动作跳过。
 */

const { getWeights } = require("./weightStore");

const LETHAL_SCORE = 100000;

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function heroEffectiveHp(side) {
  return Math.max(0, num(side && side.hp) + num(side && side.armor));
}

/** 回合末量化结果（D77 双路线对比用）：血线 / 场攻 / 随从数 / 剩余手牌与法力。 */
function lineMetrics(state) {
  const alive = (list) => (Array.isArray(list) ? list : []).filter((m) => m && m.hp > 0);
  const oppMinions = alive(state.opp.minions);
  const meMinions = alive(state.me.minions);
  return {
    oppHp: heroEffectiveHp(state.opp),
    meHp: heroEffectiveHp(state.me),
    oppBoardAtk: oppMinions.reduce((sum, m) => sum + num(m.atk), 0),
    meBoardAtk: meMinions.reduce((sum, m) => sum + num(m.atk), 0),
    oppMinions: oppMinions.length,
    meMinions: meMinions.length,
    handLeft: (state.hand || []).length,
    manaLeft: num(state.mana),
    lethal: heroEffectiveHp(state.opp) <= 0,
  };
}

/**
 * 回合末打分（权重全部来自 `weightStore`，默认值与旧版逐项相同）：
 *   敌方死亡(必杀) +100000 压倒一切（**不可学**）
 *   > 双方存活场面攻血差 × simBoardDiff
 *   > 压低敌方血线 × simFacePressure
 *   > 法力利用率 × simManaEff
 */
function scoreEndOfTurn(state, weights = null) {
  const w = weights || getWeights("");
  const oppDead = heroEffectiveHp(state.opp) <= 0;
  const meDead = heroEffectiveHp(state.me) <= 0;
  if (oppDead) return LETHAL_SCORE + (meDead ? 0 : 1000);
  if (meDead) return -LETHAL_SCORE;

  const pref = (k) => num(w[k], 1);
  const hpCap = num(w.simHpCap, 6);
  const hpWeight = num(w.simHpWeight, 0.25) * pref("prefPresence");
  const spWeight = num(w.simSpWeight, 1.5);
  const tauntWeight = num(w.simTauntWeight, 1.5) * pref("prefPresence");
  const sidePower = (minions) =>
    minions.reduce((sum, u) => {
      if (!u || u.hp <= 0 || num(u.atk) <= 0) return sum;
      const threat = num(u.atk) + Math.min(num(u.hp), hpCap) * hpWeight + num(u.spellPower) * spWeight;
      return sum + threat + (u.taunt ? tauntWeight : 0);
    }, 0);
  const boardDiff = (sidePower(state.me.minions) - sidePower(state.opp.minions)) * num(w.simBoardDiff, 12) * pref("prefBoard");

  const oppHpLeft = heroEffectiveHp(state.opp);
  const facePressure = (30 - Math.min(30, oppHpLeft)) * num(w.simFacePressure, 1.5) * pref("prefFace");
  const manaUsed = num(state._manaStart) - num(state.mana);
  // 偏好特征 mana=余费（越高越省），与「打满法力」方向相反，所以偏好系数要反向施加。
  const manaEff =
    num(state._manaStart) > 0 ? (manaUsed / state._manaStart) * num(w.simManaEff, 4) * (2 - pref("prefMana")) : 0;

  return Math.round(boardDiff + facePressure + manaEff);
}

module.exports = {
  LETHAL_SCORE,
  heroEffectiveHp,
  lineMetrics,
  scoreEndOfTurn,
};
