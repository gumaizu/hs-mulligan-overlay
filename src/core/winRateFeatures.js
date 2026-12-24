"use strict";

const num = (v) => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const DERIVED_FEATURE_KEYS = [
  "effHpDiff", "boardAtkDiff", "boardHpDiff", "boardCountDiff", "cardAdv", "handDiff",
  "myBoardPower", "oppBoardPower", "boardPowerDiff", "myTempoRatio", "myTurnsToKill", "oppTurnsToKill",
  "ttkDiff", "boardAtkHpRatioDiff", "handCostPressure", "boardTauntValueDiff",
];

const V4_FEATURE_KEYS = [
  "myHandPlayableNextTurn", "myHandMaxSpendableNextTurn", "myHandAvgCost",
  "myHandBoardClearCount", "myHandHealOrArmorCount", "cardAdvantageDiff",
  "oppCardsHeldTurnsAvg", "deckRemainingDiff", "effectiveBoardAttackDiff", "stickyMinionDiff",
];

const CROSS85_FEATURE_KEYS = [
  "turnXboardPowerDiff", "turnXeffHpDiff", "turnXcardAdv", "hpBalanceRatio", "manaSpendRatioNext",
  "lethalPressureDiff", "tempoPerHand", "stickyXboard", "clearVsOppBoard", "healVsLowHp",
];

/** 对齐 export_v4_dataset.py 的 0/1 背包最大可花费费用。 */
function maxSpendable(costs, budget) {
  if (budget <= 0 || !costs.length) return 0;
  const reach = new Set([0]);
  for (const c of costs) {
    if (c < 0 || c > budget) continue;
    for (const s of Array.from(reach)) {
      if (s + c <= budget) reach.add(s + c);
    }
  }
  return Math.max(...reach);
}

/** 在基础特征之上补齐 65 维 16 个派生特征与 75 维新增 v4 特征（返回新对象，缺失兜底 0，不改入参）。 */
function withDerivedFeatures(features) {
  if (!features || typeof features !== "object" || Array.isArray(features)) return features;
  const f = { ...features };
  const myEhp = num(f.myHp) + num(f.myArmor);
  const oppEhp = num(f.oppHp) + num(f.oppArmor);
  const myBoardAtk = num(f.myBoardAtk), oppBoardAtk = num(f.oppBoardAtk);
  const myBoardHp = num(f.myBoardHp), oppBoardHp = num(f.oppBoardHp);
  const myBoardCount = num(f.myBoardCount), oppBoardCount = num(f.oppBoardCount);
  const myHandCount = num(f.myHandCount), oppHandCount = num(f.oppHandCount);
  const myDeckCount = num(f.myDeckCount), oppDeckCount = num(f.oppDeckCount);
  const myTauntCount = num(f.myTauntCount), oppTauntCount = num(f.oppTauntCount);
  const manaMax = num(f.manaMax);
  const myBoardPower = myBoardAtk + myBoardHp;
  const oppBoardPower = oppBoardAtk + oppBoardHp;
  const myTurnsToKill = Math.max(oppEhp, 1) / Math.max(myBoardAtk, 1);
  const oppTurnsToKill = Math.max(myEhp, 1) / Math.max(oppBoardAtk, 1);

  Object.assign(f, {
    effHpDiff: myEhp - oppEhp,
    boardAtkDiff: myBoardAtk - oppBoardAtk,
    boardHpDiff: myBoardHp - oppBoardHp,
    boardCountDiff: myBoardCount - oppBoardCount,
    cardAdv: (myHandCount + myDeckCount) - (oppHandCount + oppDeckCount),
    handDiff: myHandCount - oppHandCount,
    myBoardPower,
    oppBoardPower,
    boardPowerDiff: myBoardPower - oppBoardPower,
    myTempoRatio: myBoardAtk / Math.max(manaMax, 1),
    myTurnsToKill,
    oppTurnsToKill,
    ttkDiff: oppTurnsToKill - myTurnsToKill,
    boardAtkHpRatioDiff: myBoardAtk / Math.max(myBoardHp, 1) - oppBoardAtk / Math.max(oppBoardHp, 1),
    handCostPressure: num(f.myHandCostSum) / Math.max(manaMax, 1),
    boardTauntValueDiff: (myBoardAtk + myTauntCount) - (oppBoardAtk + oppTauntCount),
  });

  // 75 维相对 65 维新增 10 键：v4 中尚未在基础/派生特征里的 9 键 + __isCoin。
  const nextMana = Math.max(0, Math.min(10, num(f.manaMax) + 1) - Math.max(0, num(f.overload)));
  const costs = Array.isArray(f.myHandCosts) ? f.myHandCosts.map((c) => Math.max(0, num(c))) : null;
  Object.assign(f, {
    myHandPlayableNextTurn: costs ? costs.filter((c) => c <= nextMana).length : num(f.myHandPlayableNextTurn),
    myHandMaxSpendableNextTurn: costs ? maxSpendable(costs, nextMana) : num(f.myHandMaxSpendableNextTurn),
    myHandAvgCost: num(f.myHandAvgCost),
    myHandBoardClearCount: num(f.myHandBoardClearCount),
    myHandHealOrArmorCount: num(f.myHandHealOrArmorCount),
    cardAdvantageDiff: (myHandCount + myBoardCount) - (oppHandCount + oppBoardCount),
    oppCardsHeldTurnsAvg: num(f.oppCardsHeldTurnsAvg),
    deckRemainingDiff: myDeckCount - oppDeckCount,
    effectiveBoardAttackDiff: num(f.effectiveBoardAttackDiff),
    stickyMinionDiff: num(f.stickyMinionDiff),
    __isCoin: num(f.__isCoin != null ? f.__isCoin : f.isCoin === true ? 1 : f.isCoin),
  });

  // 85 维新增 10 个交叉特征（复用上面已算好的派生值，缺失字段兜底 0）。
  const turnRaw = num(f.turn != null ? f.turn : f.displayTurn);
  const tNorm = Math.min(20, Math.max(1, turnRaw)) / 10;
  const effHpDiff = f.effHpDiff;
  const boardPowerDiff = f.boardPowerDiff;
  const boardAtkDiff = f.boardAtkDiff;
  const myHeroHp = num(f.myHeroHp != null ? f.myHeroHp : f.myHp);
  Object.assign(f, {
    turnXboardPowerDiff: boardPowerDiff / (tNorm + 0.5),
    turnXeffHpDiff: effHpDiff * tNorm,
    turnXcardAdv: f.cardAdv * tNorm,
    hpBalanceRatio: effHpDiff / (Math.abs(effHpDiff) + 30),
    manaSpendRatioNext: f.myHandMaxSpendableNextTurn / Math.max(manaMax + 1, 1),
    lethalPressureDiff: (boardAtkDiff + f.effectiveBoardAttackDiff) * 0.5,
    tempoPerHand: boardPowerDiff / Math.max(myHandCount + oppHandCount, 1),
    stickyXboard: f.stickyMinionDiff * Math.sign(boardPowerDiff),
    clearVsOppBoard: f.myHandBoardClearCount * Math.max(oppBoardCount, 0),
    healVsLowHp: f.myHandHealOrArmorCount * Math.max(20 - myHeroHp, 0) / 20,
  });
  return f;
}

module.exports = { DERIVED_FEATURE_KEYS, V4_FEATURE_KEYS, CROSS85_FEATURE_KEYS, withDerivedFeatures };
