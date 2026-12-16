"use strict";

// 79 节夹具：1-Ply 反打评估盘面、指标、清场候选与亡语残局对手盘面。

function mkClapbackSnap(over = {}) {
  return {
    active: true, isMyTurn: true, turn: 8, displayTurn: 5,
    mana: { avail: 5, max: 5, oppMax: 5 },
    me: {
      hp: 8, armor: 0, handCount: 2,
      hand: [{ id: "h1", cardId: "CS2_182", name: "小兵", cost: 1, type: "M", atk: 1, hp: 2 }],
      minions: [{ id: "m1", cardId: "CS2_182", name: "小兵", atk: 1, hp: 2 }],
    },
    opp: {
      classZh: "法师", hp: 20, armor: 0, handCount: 4,
      minions: [{ id: "o1", cardId: "CS2_182", name: "石拳食人魔", atk: 8, hp: 8 }],
      weapon: null,
    },
    ...over,
  };
}

const clapbackMetrics = (over = {}) => ({
  oppHp: 20, meHp: 8, oppBoardAtk: 0, meBoardAtk: 1, oppMinions: 0, meMinions: 1, handLeft: 2, manaLeft: 1, lethal: false,
  ...over,
});

function killAllCandidate(over = {}) {
  return {
    id: "kill", label: "解场", attack: "trade", score: 50,
    plays: [{ name: "火球术", cardId: "CS2_029", cost: 4, type: "S" }],
    metrics: clapbackMetrics({ meHp: 30, oppMinions: 0, oppBoardAtk: 0, meMinions: 1, meBoardAtk: 3 }),
    ...over,
  };
}

function oppMinionSnap(minions) {
  return mkClapbackSnap({
    me: { hp: 30, armor: 0, handCount: 1, hand: [], minions: [{ id: "m1", cardId: "CS2_182", name: "小兵", atk: 3, hp: 3 }] },
    opp: { classZh: "法师", hp: 20, armor: 0, handCount: 3, minions, weapon: null },
  });
}

function myAoeSnap() {
  return mkClapbackSnap({
    me: { hp: 30, armor: 0, handCount: 1, hand: [], minions: [{ id: "m1", cardId: "TLC_EVENT_402", name: "末日使者之杖", atk: 1, hp: 5 }] },
    opp: { classZh: "法师", hp: 20, armor: 0, handCount: 3, minions: [{ id: "o1", cardId: "X1", name: "小怪A", atk: 2, hp: 2 }, { id: "o2", cardId: "X2", name: "小怪B", atk: 2, hp: 2 }], weapon: null },
  });
}

/** AOE 折价场景：对手疑余烈焰风暴且下回合 7 费。 */
function aoeDiscountCase() {
  const snap = mkClapbackSnap({
    mana: { avail: 5, max: 5, oppMax: 6 },
    me: {
      hp: 30, armor: 0, handCount: 1,
      hand: [{ id: "h1", cardId: "CS2_182", name: "小兵", cost: 1, type: "M", atk: 1, hp: 2 }],
      minions: [{ id: "m1", cardId: "CS2_182", name: "小兵", atk: 1, hp: 2 }, { id: "m2", cardId: "CS2_182", name: "小兵", atk: 2, hp: 3 }],
    },
    opp: { classZh: "法师", hp: 20, armor: 0, handCount: 4, minions: [], weapon: null },
  });
  const flood = {
    id: "flood", label: "铺场", attack: "trade", score: 50,
    plays: [{ name: "小兵", cardId: "CS2_182", cost: 1, type: "M" }],
    metrics: clapbackMetrics({ meHp: 30, oppMinions: 0, oppBoardAtk: 0, meMinions: 3, meBoardAtk: 4 }),
  };
  const ctx = {
    oppDeckInference: { remainingKeyCards: [{ name: "烈焰风暴", cardId: "CS2_032", cost: 7, remain: 1 }] },
    cardTextIndex: new Map([["CS2_032", "对所有随从造成4点伤害。"]]),
  };
  return { snap, flood, ctx };
}

module.exports = {
  mkClapbackSnap,
  clapbackMetrics,
  killAllCandidate,
  oppMinionSnap,
  myAoeSnap,
  aoeDiscountCase,
};
