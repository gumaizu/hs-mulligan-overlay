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

/** 在基础特征之上补齐 65 维模型所需的 16 个派生特征（返回新对象，不修改入参）。 */
function withDerivedFeatures(features) {
  if (!features || typeof features !== "object") return features;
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
  return f;
}

module.exports = { DERIVED_FEATURE_KEYS, withDerivedFeatures };
