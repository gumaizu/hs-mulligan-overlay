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
const { getCardEffectText } = require("./cardTextIndex");
const { tagCard, TAG_VALUE_CHAIN, TAG_SURVIVE, TAG_FACE_DMG, TAG_AOE, TAG_REMOVAL, isFullFreeze } = require("./cardRoleTagger");
const { predictWinRate, resetGbdtStats, recordGbdtRoute } = require("./winRateGbdt");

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
    lethal: heroEffectiveHp(state.opp) <= 0 && heroEffectiveHp(state.me) > 0,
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
  // 己方阵亡（含同归于尽自杀 AOE）一律判负，严禁按 +LETHAL_SCORE 诱导自爆。
  if (meDead) return -LETHAL_SCORE;
  if (oppDead) return LETHAL_SCORE + 1000;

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

  const baseScore = Math.round(boardDiff + facePressure + manaEff);
  const winRate = predictWinRate(extractGbdtFeatures(state));
  if (winRate === null || !Number.isFinite(winRate)) return baseScore;
  // s0 分支不变性：W0 与 holdWinRate 都在回合初算一次（state._gbdtCtx），本回合所有路线共用。
  const ctx = state._gbdtCtx;
  state._gbdtWin = winRate;
  const hold = ctx ? ctx.hold : 0.5;
  const w0 = ctx ? ctx.w0 * (num(w.simGbdtWeight, 8) / 8) : num(w.simGbdtWeight, 8);
  return baseScore + Math.round((winRate - hold) * w0);
}

/**
 * 回合初（s0）建 GBDT 上下文并重置遥测：holdWinRate = 空过(不出牌不攻击)胜率；
 * W0 = 6 + round(ramp * (6 + boardTerm * 0.5))，ramp 随法力上限 T2→T7 线性解锁，
 * boardTerm 随回合初双方场攻血总和上浮（封顶 24）。模型缺失返回 null → 回退旧口径。
 */
function buildGbdtContext(state0, manaMax) {
  resetGbdtStats();
  if (!state0) return null;
  const hold = predictWinRate(extractGbdtFeatures({ ...state0, _manaStart: state0.mana }));
  if (hold === null || !Number.isFinite(hold)) return null;
  const alive = (l) => (Array.isArray(l) ? l : []).filter((m) => m && num(m.hp) > 0);
  const stats = [...alive(state0.me.minions), ...alive(state0.opp.minions)].reduce(
    (s, m) => s + num(m.atk) + num(m.hp),
    0
  );
  const mm = num(manaMax) || num(state0.turn, 1);
  const ramp = Math.min(1, Math.max(0, (mm - 2) / 5));
  const boardTerm = Math.min(24, stats * 0.45);
  const w0 = 6 + Math.round(ramp * (6 + boardTerm * 0.5));
  recordGbdtRoute({ hold });
  return { hold, w0 };
}

/** 从推演 state 提取与 assets/v3_meta.json featureKeys 对齐的特征（缺失项留 undefined 按 NaN 分支）。 */
function extractGbdtFeatures(state) {
  const me = state && state.me ? state.me : {};
  const opp = state && state.opp ? state.opp : {};
  const alive = (list) => (Array.isArray(list) ? list : []).filter((m) => m && num(m.hp) > 0);
  const myM = alive(me.minions);
  const oppM = alive(opp.minions);
  const hand = Array.isArray(state && state.hand) ? state.hand : [];
  const manaCur = num(state && state.mana);
  const myHp = num(me.hp, 30);
  const myArmor = num(me.armor);
  const oppHp = num(opp.hp, 30);
  const oppArmor = num(opp.armor);
  const myBoardAtk = myM.reduce((s, m) => s + num(m.atk), 0);
  const oppBoardAtk = oppM.reduce((s, m) => s + num(m.atk), 0);
  const myBoardHp = myM.reduce((s, m) => s + num(m.hp), 0);
  const oppBoardHp = oppM.reduce((s, m) => s + num(m.hp), 0);
  const countKw = (list, k) => list.reduce((s, m) => s + (m[k] ? 1 : 0), 0);
  const myTaunt = countKw(myM, "taunt");
  const oppTaunt = countKw(oppM, "taunt");
  const myHandCostSum = hand.reduce((s, c) => s + num(c && c.cost), 0);
  const playable = hand.filter((c) => c && num(c.cost) <= manaCur);
  const myEhp = Math.max(1, myHp + myArmor);
  const oppEhp = Math.max(1, oppHp + oppArmor);
  return {
    myHp,
    myArmor,
    oppHp,
    oppArmor,
    manaCur,
    manaMax: state && state._manaStart != null ? num(state._manaStart) : undefined,
    overload: me.overload != null ? num(me.overload) : undefined,
    spellPower: myM.reduce((s, m) => s + num(m.spellPower), 0),
    myHandCount: hand.length,
    myDeckCount: me.deckCount != null ? num(me.deckCount) : undefined,
    oppHandCount: opp.handCount != null ? num(opp.handCount) : undefined,
    oppDeckCount: opp.deckCount != null ? num(opp.deckCount) : undefined,
    myBoardCount: myM.length,
    myBoardAtk,
    myBoardHp,
    myHasTaunt: myTaunt > 0 ? 1 : 0,
    oppBoardCount: oppM.length,
    oppBoardAtk,
    oppBoardHp,
    oppHasTaunt: oppTaunt > 0 ? 1 : 0,
    myWeaponAtk: me.weapon && me.weapon.atk != null ? num(me.weapon.atk) : 0,
    myWeaponDur: me.weapon && me.weapon.dur != null ? num(me.weapon.dur) : 0,
    myLethalFlag: myBoardAtk >= oppHp + oppArmor ? 1 : 0,
    oppLethalFlag: oppBoardAtk >= myHp + myArmor ? 1 : 0,
    isThreatened: oppBoardAtk >= myEhp - 4 ? 1 : 0,
    myBoardAtkVsOppHp: myBoardAtk / oppEhp,
    oppBoardAtkVsMyHp: oppBoardAtk / myEhp,
    myTauntCount: myTaunt,
    oppTauntCount: oppTaunt,
    myDivineShieldCount: countKw(myM, "divineShield"),
    oppDivineShieldCount: countKw(oppM, "divineShield"),
    myWindfuryCount: countKw(myM, "windfury"),
    oppWindfuryCount: countKw(oppM, "windfury"),
    myStealthCount: countKw(myM, "stealth"),
    oppStealthCount: countKw(oppM, "stealth"),
    myLifestealCount: countKw(myM, "lifesteal"),
    oppLifestealCount: countKw(oppM, "lifesteal"),
    myRebornCount: countKw(myM, "reborn"),
    oppRebornCount: countKw(oppM, "reborn"),
    myHandCostSum,
    myHandAvgCost: hand.length > 0 ? myHandCostSum / hand.length : 0,
    myPlayableCount: playable.length,
    myPlayableCostSum: playable.reduce((s, c) => s + num(c.cost), 0),
    myMaxAtk: myM.reduce((s, m) => Math.max(s, num(m.atk)), 0),
    oppMaxAtk: oppM.reduce((s, m) => Math.max(s, num(m.atk)), 0),
    myBoardHpSum: myBoardHp,
    oppBoardHpSum: oppBoardHp,
    myClassId: me.classId != null ? num(me.classId) : undefined,
    oppClassId: opp.classId != null ? num(opp.classId) : undefined,
  };
}

/**
 * 通用卡面效果估分（复用 cardRoleTagger，零手写卡表）：
 *   · VALUE_CHAIN（抽牌/发现/复制/衍生）：手牌不爆时给小额资源正分；
 *   · SURVIVE（回血/叠甲/全冻）：满血纯回血扣分防空过，残血/受威胁按有效回复量给分。
 */
function scoreCardEffects(plays, boardSnapshot, opts = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.length || !boardSnapshot) return 0;
  const cardTextIndex = (opts && opts.cardTextIndex) || null;
  const me = boardSnapshot.me || {};
  const opp = boardSnapshot.opp || {};
  const myHp = num(me.hp != null ? me.hp : me.health, 30);
  const myEhp = heroEffectiveHp({ hp: myHp, armor: me.armor });
  const missingHp = Math.max(0, 30 - myHp);
  const handCount = Array.isArray(me.hand) ? me.hand.length : num(me.handCount, 0);
  const oppAtk = (Array.isArray(opp.minions) ? opp.minions : []).reduce(
    (s, m) => (m && num(m.hp != null ? m.hp : m.health, 1) > 0 ? s + Math.max(0, num(m.atk)) : s),
    0
  );
  const threatened = oppAtk > 0 && oppAtk >= myEhp - 4;
  let bonus = 0;
  for (const p of list) {
    if (!p) continue;
    const text = String(p.text || "") || getCardEffectText(String(p.cardId || ""), cardTextIndex);
    if (!text) continue;
    const info = tagCard({ cardId: p.cardId, cost: p.cost, type: p.type, text });
    const tags = info.tags || [];
    if (tags.includes(TAG_VALUE_CHAIN) && handCount < 9) bonus += 5;
    if (tags.includes(TAG_SURVIVE)) {
      const hasArmor = /护甲/.test(text);
      const hasHeal = /恢复\s*\d+\s*点生命|治疗/.test(text);
      const isSpell = /^(S|SPELL|法术)$/i.test(String(p.type || p.cardType || ""));
      const hasOtherEffect =
        tags.includes(TAG_FACE_DMG) || tags.includes(TAG_AOE) || tags.includes(TAG_REMOVAL) ||
        tags.includes(TAG_VALUE_CHAIN) || hasArmor || /免疫/.test(text) || isFullFreeze(text);
      if (isSpell && hasHeal && !hasOtherEffect && missingHp <= 1) {
        bonus -= 12;
      } else {
        const eff = hasArmor ? info.surviveAmount : Math.min(missingHp, info.surviveAmount);
        if (eff > 0) {
          const base = Math.min(18, Math.round(eff * 1.2));
          bonus += threatened ? Math.min(28, Math.round(base * 1.5)) : base;
        }
      }
    }
  }
  return bonus;
}

module.exports = {
  LETHAL_SCORE,
  heroEffectiveHp,
  lineMetrics,
  scoreEndOfTurn,
  scoreCardEffects,
  buildGbdtContext,
  recordGbdtRoute,
  extractGbdtFeatures,
};
