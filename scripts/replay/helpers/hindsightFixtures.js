"use strict";

// 76 节赛后复盘夹具：局内快照、整局采集器数据与保留幸运币/硬失误场景。

const { createHindsightCollector } = require("../../../src/core/postGameHindsightReview");
const { rawBoard, play, lineDivergenceFixture } = require("./boardFixtures");

function mkHindsightSnap(turn, { myHp, oppHp, myAtk = 0, oppAtk = 0, myHand = [], oppPlayed = [] }) {
  const mkMinions = (n, atk) => Array.from({ length: n }, (_, i) => ({ id: `m${turn}-${i}`, atk, hp: 2 }));
  return {
    active: true,
    phase: "IN_GAME",
    displayTurn: turn,
    boardSnapshot: {
      active: true,
      displayTurn: turn,
      isMyTurn: turn % 2 === 1,
      mana: { avail: 2, max: 2 },
      me: {
        hp: myHp,
        armor: 0,
        minions: mkMinions(myAtk ? 1 : 0, myAtk),
        hand: myHand.map((n, i) => ({ id: `h${turn}-${i}`, cardId: `C_${n}`, name: n })),
      },
      opp: { hp: oppHp, armor: 0, minions: mkMinions(oppAtk ? 1 : 0, oppAtk) },
    },
    opponent: {
      playedCards: oppPlayed.map((n, i) => ({ cardId: `O_${n}`, name: n, cost: 3 })),
      prediction: { best: { archetype: "快攻猎" } },
    },
    oppDeckInference: { topArchetype: { name: "快攻猎" }, confidence: 0.82 },
  };
}

function fullHindsightGame() {
  const c = createHindsightCollector();
  const steps = [
    [4, { myHp: 30, oppHp: 28, myAtk: 1, oppAtk: 4, myHand: ["女巫的学徒", "火球术", "奥术智慧"], myPlays: ["女巫的学徒"], oppPlayed: ["血沼迅猛龙"] }],
    [5, { myHp: 18, oppHp: 28, myAtk: 1, oppAtk: 8, myHand: ["火球术", "奥术智慧", "寒冰箭"], myPlays: ["火球术"], oppPlayed: ["血沼迅猛龙", "杀戮命令"] }],
    [6, { myHp: 18, oppHp: 12, myAtk: 5, oppAtk: 3, myHand: ["奥术智慧", "寒冰箭", "烈焰风暴"], myPlays: ["奥术智慧"], oppPlayed: ["血沼迅猛龙", "杀戮命令", "动物伙伴"] }],
    [7, { myHp: 6, oppHp: 12, myAtk: 2, oppAtk: 9, myHand: ["寒冰箭", "烈焰风暴", "火球术"], myPlays: ["寒冰箭"], oppPlayed: ["血沼迅猛龙", "杀戮命令", "动物伙伴", "鹰角弓"] }],
    [8, { myHp: 0, oppHp: 12, myAtk: 0, oppAtk: 9, myHand: ["烈焰风暴", "火球术", "地狱烈焰"], myPlays: ["烈焰风暴"], oppPlayed: ["血沼迅猛龙", "杀戮命令", "动物伙伴", "鹰角弓"] }],
  ];
  for (const [turn, s] of steps) {
    c.recordSnapshot(mkHindsightSnap(turn, s));
    for (const n of s.myPlays) c.recordPlay({ name: n, cardId: `C_${n}`, turn });
  }
  return c.buildGame(
    { result: "loss", turns: 8, fingerprint: "seed:hindsight-1", friendlyClassZh: "萨满", oppClassZh: "猎人" },
    {
      myDeckName: "丸子小圣光#5822 的卡组 C:\\Users\\secret\\deck",
      oppArchetype: "快攻猎",
      localIssues: [{ type: "missed_lethal", turn: 6, detail: "本回合可斩（场攻+火球），但回合末对手仍有 12 血" }],
    }
  );
}

/** T1 保留幸运币单出学徒 / 微弱静态分差 / 大分差硬分歧三类场景。 */
function coinRetentionCase() {
  const idx = new Map([
    ["GIL_531", { name: "女巫的学徒", cost: 0, type: "M" }],
    ["CS2_172", { name: "血沼迅猛龙", cost: 2, type: "M" }],
    ["GAME_005", { name: "幸运币", cost: 0, type: "S" }],
  ]);
  const hand = [
    { id: 1, cardId: "GIL_531", name: "女巫的学徒", cost: 0, cardType: "MINION", atk: 1, health: 1 },
    { id: 2, cardId: "GAME_005", name: "幸运币", cost: 0, cardType: "SPELL", isCoinCard: true },
    { id: 3, cardId: "CS2_172", name: "血沼迅猛龙", cost: 2, cardType: "MINION", atk: 3, health: 2 },
  ];
  const raw = rawBoard({ mana: 1, turn: 3, hand });
  const tac = {
    hasLethal: false,
    oppEffectiveHp: 30,
    playSuggestion: {
      summary: "交币铺场",
      steps: ["打出 幸运币", "打出 女巫的学徒", "打出 血沼迅猛龙"],
      plan: {
        plays: [
          { name: "幸运币", cardId: "GAME_005", cost: 0, type: "S", isTempMana: true },
          { name: "女巫的学徒", cardId: "GIL_531", cost: 0, type: "M", atk: 1, hp: 1 },
          { name: "血沼迅猛龙", cardId: "CS2_172", cost: 2, type: "M", atk: 3, hp: 2 },
        ],
      },
      alternatives: [],
    },
  };
  // 玩家保留幸运币、只单出 0 费女巫的学徒（与引擎推荐交币铺 2 费随从分差 33 分）
  const turn = { turn: 3, rawBoard: raw, plays: [play("女巫的学徒", "GIL_531", 0, 3)], oppEffHpAtEnd: 30 };

  // 微弱静态分差（1/2 火羽 vs 1/1 学徒，分差 3 < 22）同样过滤
  const weakRaw = rawBoard({
    mana: 2,
    turn: 3,
    hand: [
      { id: 1, cardId: "GIL_531", name: "女巫的学徒", cost: 0, cardType: "MINION", atk: 1, health: 1 },
      { id: 2, cardId: "CS2_172", name: "火羽精灵", cost: 1, cardType: "MINION", atk: 1, health: 2 },
    ],
  });
  const weakTac = {
    hasLethal: false,
    oppEffectiveHp: 30,
    playSuggestion: {
      summary: "出火羽",
      steps: ["打出 火羽精灵"],
      plan: { plays: [{ name: "火羽精灵", cardId: "CS2_172", cost: 1, type: "M", atk: 1, hp: 2 }] },
      alternatives: [{ summary: "出学徒", plan: { plays: [{ name: "女巫的学徒", cardId: "GIL_531", cost: 0, type: "M", atk: 1, hp: 1 }] } }],
    },
  };
  const weakTurn = { turn: 3, rawBoard: weakRaw, plays: [play("女巫的学徒", "GIL_531", 0, 3)], oppEffHpAtEnd: 30 };

  const { raw: hardRaw, tac: hardTac } = lineDivergenceFixture();
  const hardTurn = { turn: 5, rawBoard: hardRaw, plays: [play("火球术", "CS2_029", 4, 5)], oppEffHpAtEnd: 20 };
  return { idx, tac, turn, weakTurn, weakTac, hardTac, hardTurn };
}

/** T2 确定性逆序场景：先拍随从再放对称 AOE。 */
function aoeOrderCase() {
  const idx = new Map([
    ["GIL_531", { name: "女巫的学徒", cost: 0, type: "M" }],
    ["CS2_062", { name: "地狱烈焰", cost: 4, type: "S" }],
  ]);
  const raw = rawBoard({
    mana: 4,
    turn: 3,
    hand: [
      { id: 1, cardId: "GIL_531", name: "女巫的学徒", cost: 0, cardType: "MINION" },
      { id: 2, cardId: "CS2_062", name: "地狱烈焰", cost: 4, cardType: "SPELL" },
    ],
  });
  return { idx, raw };
}

module.exports = { mkHindsightSnap, fullHindsightGame, coinRetentionCase, aoeOrderCase };
