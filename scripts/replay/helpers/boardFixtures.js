"use strict";

// 公共盘面/动作夹具：39 与 76 共用的原始盘面构造器、出牌记录与路线分歧场景。

function rawBoard({ oppHp = 20, mine = [], enemy = [], hand = [], mana = 6, turn = 5 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    availableMana: mana,
    spellPower: 0,
    friendlyHand: hand,
    friendlyMinions: mine,
    friendlyLocations: [],
    friendlyHero: { health: 30, damage: 0, armor: 0 },
    friendlyHeroPower: null,
    opponentHero: { health: oppHp, damage: 0, armor: 0 },
    opponentMinions: enemy,
  };
}

function play(name, cardId, cost, turn = 5) {
  return { name, cardId, cost, turn };
}

/** 39/76 共用的路线分歧场景：推荐先过牌+换怪，玩家先打火球术。 */
function lineDivergenceFixture() {
  const raw = rawBoard({
    hand: [
      { cardId: "CS2_023", name: "奥术智慧", cost: 3 },
      { cardId: "CS2_029", name: "火球术", cost: 4 },
    ],
    mine: [{ id: 1, cardId: "M", name: "3/3", atk: 3, health: 3, damage: 0 }],
    enemy: [{ id: 2, cardId: "E", name: "2/3", atk: 2, health: 3, damage: 0 }],
  });
  const tac = {
    hasLethal: false,
    oppEffectiveHp: 20,
    playSuggestion: {
      summary: "过牌+随从换怪",
      steps: ["打出 奥术智慧", "3/3 撞 2/3"],
      plan: {
        plays: [
          { name: "奥术智慧", cardId: "CS2_023", cost: 3, type: "S" },
          { name: "3/3", atk: 3, hp: 3, cost: 3, type: "M" },
        ],
      },
      alternatives: [],
    },
  };
  return { raw, tac };
}

/** 39 节本地卡表端到端链路：带嘲讽墙的盘面，用于真实 evaluateBoard 分歧检出。 */
function localIndexBoard() {
  return rawBoard({
    hand: [
      { cardId: "CS2_023", cardType: "SPELL", name: "奥术智慧", cost: 3 },
      { cardId: "CS2_029", cardType: "SPELL", name: "火球术", cost: 4 },
    ],
    mine: [{ id: 1, cardId: "M", name: "3/3", atk: 3, health: 3, damage: 0 }],
    enemy: [{ id: 2, cardId: "E", name: "4/3嘲讽", atk: 4, health: 3, damage: 0, taunt: true }],
  });
}

/** 39 节确定性错斩场景：T5 可 9 伤斩杀 7 血对手。 */
function missedLethalCase() {
  const tac = { hasLethal: true, maxTotalDamage: 9, oppEffectiveHp: 7, lethalSteps: ["场攻+火球斩杀"] };
  const turn = { turn: 5, rawBoard: rawBoard({ oppHp: 7 }), plays: [play("火球术", "CS2_029", 4)], oppEffHpAtEnd: 7 };
  return { tac, turn };
}

/** 39 节顺序门禁场景：节奏过牌不指责 / 先伤害后法强应检出。 */
function orderIssueCases() {
  const tac = { hasLethal: false };
  const lateDraw = {
    turn: 5,
    rawBoard: rawBoard(),
    plays: [play("火球术", "CS2_029", 4), play("奥术智慧", "CS2_023", 3)],
    oppEffHpAtEnd: 20,
  };
  const dmgBeforeSp = {
    turn: 5,
    rawBoard: rawBoard(),
    plays: [play("寒冰箭", "CS2_024", 2), play("狗头人地卜师", "CS2_142", 1)],
    oppEffHpAtEnd: 20,
  };
  return { tac, lateDraw, dmgBeforeSp };
}

/** 39 节完美回合：先过牌站场，与引擎推荐一致，不应报任何硬失误。 */
function cleanTurnFixture() {
  const raw = rawBoard({
    hand: [{ cardId: "CS2_023", name: "奥术智慧", cost: 3 }],
    mine: [{ id: 1, cardId: "M", name: "3/3", atk: 3, health: 3, damage: 0 }],
  });
  const tac = {
    hasLethal: false,
    oppEffectiveHp: 20,
    playSuggestion: {
      summary: "过牌站场",
      plan: { plays: [{ name: "奥术智慧", cardId: "CS2_023", cost: 3, type: "S" }] },
      alternatives: [],
    },
  };
  const turn = {
    turn: 5,
    rawBoard: raw,
    plays: [play("奥术智慧", "CS2_023", 3)], // 先过牌，与推荐一致
    oppEffHpAtEnd: 20,
  };
  return { tac, turn };
}

/** 39 节引擎空过护栏场景。 */
function emptyPassCase() {
  const tac = {
    hasLethal: false,
    playSuggestion: { summary: "空过 / 结束回合", steps: [], plan: { plays: [] } },
  };
  const turn = { turn: 1, rawBoard: rawBoard(), plays: [play("奥术智慧", "CS2_023", 3)], oppEffHpAtEnd: 20 };
  return { tac, turn };
}

module.exports = {
  rawBoard,
  play,
  lineDivergenceFixture,
  localIndexBoard,
  missedLethalCase,
  orderIssueCases,
  cleanTurnFixture,
  emptyPassCase,
};
