"use strict";

// 79 节夹具：奥秘实战帧差分纯函数场景。

const HUNTER_SECRETS = [{ entityId: "s1", classEnum: "HUNTER", cost: 2 }];

function frameOf(me, oppHp, oppMinions = [{ id: "o1", hp: 4 }]) {
  return {
    active: true,
    opponent: { secrets: { active: HUNTER_SECRETS } },
    boardSnapshot: { me, opp: { hp: oppHp, armor: 0, minions: oppMinions } },
  };
}

function secretFrameCases() {
  const me = { rem: 2, hand: [{ id: "h1", type: "M" }, { id: "h2", type: "S" }], minions: [{ id: "m1", rem: 1, exhausted: false }] };
  const base = frameOf(me, 30);
  const hitFrame = frameOf({ ...me, minions: [{ id: "m1", rem: 0, exhausted: true }] }, 30, [{ id: "o1", hp: 2 }]);
  const curOpp = {
    active: true,
    opponent: { secrets: { active: HUNTER_SECRETS } },
    boardSnapshot: { me: { rem: 2, hand: [], minions: [{ id: "m1", rem: 0, exhausted: true }] }, opp: { hp: 27, armor: 0, minions: [{ id: "o1", hp: 4 }] } },
  };
  // 新挂奥秘那一帧不记录动作
  const addedFrame = {
    active: true,
    opponent: { secrets: { active: [{ entityId: "s2", classEnum: "HUNTER", cost: 2 }, { entityId: "s3", classEnum: "HUNTER", cost: 2 }] } },
    boardSnapshot: curOpp.boardSnapshot,
  };
  return { base, hitFrame, curOpp, addedFrame };
}

module.exports = { secretFrameCases };
