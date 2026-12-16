"use strict";

// 73 节夹具：斩杀预检、发现 [可斩杀] 与控制器锁定斩杀所用的盘面与候选牌。

const { makeSnap } = require("./coachFixtures");

const FIREBALL_TEXT = { cardId: "CS2_029", name: "火球术", cost: 4, type: "S", text: "造成6点伤害。" };
const BLANK_TEXT = { cardId: "X_BLANK", name: "白板", cost: 2, type: "M", text: "" };

function tauntBoard(mana = 4) {
  return makeSnap({
    oppHp: 8,
    mana,
    hand: [{ id: 401, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
    minions: [
      { id: 1, name: "甲", atk: 3, hp: 2, rem: 1, canHitFace: true },
      { id: 2, name: "乙", atk: 2, hp: 2, rem: 1, canHitFace: true },
    ],
    oppMinions: [{ id: 9, name: "嘲讽墙", atk: 0, hp: 3, taunt: true }],
  });
}

const bypassBoard = () => makeSnap({
  oppHp: 6,
  mana: 4,
  hand: [{ id: 401, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
  oppMinions: [{ id: 9, name: "巨墙", atk: 0, hp: 10, taunt: true }],
});

const spellPowerBoard = () => makeSnap({
  oppHp: 4,
  mana: 2,
  hand: [{ id: 402, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }],
  minions: [{ id: 3, name: "狗头人", atk: 1, hp: 2, sp: 1, rem: 0 }],
});

const heroOnlyBoard = () => makeSnap({ oppHp: 3, mana: 0, hand: [], minions: [], oppMinions: [] });

function weaponBoard() {
  const snap = makeSnap({ oppHp: 3, mana: 0, hand: [], oppMinions: [] });
  snap.me.atk = 3;
  snap.me.rem = 1;
  snap.me.weapon = { atk: 2, durability: 1 };
  return snap;
}

const heroPowerBoard = () => makeSnap({
  oppHp: 1,
  mana: 2,
  hand: [],
  oppMinions: [],
  heroPower: { cardId: "HERO_08bp", name: "火焰冲击", cost: 2, ready: true },
});

const rushBoard = () => makeSnap({
  oppHp: 5,
  mana: 0,
  hand: [],
  minions: [{ id: 4, name: "突袭兵", atk: 5, hp: 2, rem: 1, rush: true, canHitFace: false }],
  oppMinions: [],
});

const dormantBoard = () => makeSnap({
  oppHp: 5,
  mana: 0,
  hand: [],
  minions: [{ id: 5, name: "休眠怪", atk: 5, hp: 2, rem: 1, dormant: true, canHitFace: true }],
  oppMinions: [],
});

const normalBoard = () => makeSnap({
  oppHp: 5,
  mana: 0,
  hand: [],
  minions: [{ id: 6, name: "正常兵", atk: 5, hp: 2, rem: 1, canHitFace: true }],
  oppMinions: [],
});

function notMyTurnBoard() {
  const snap = makeSnap({ oppHp: 1, mana: 0, hand: [] });
  snap.isMyTurn = false;
  return snap;
}

const discoverLethalBoard = () => makeSnap({
  oppHp: 9,
  mana: 4,
  hand: [],
  minions: [{ id: 7, name: "甲", atk: 4, hp: 3, rem: 1, canHitFace: true }],
  oppMinions: [],
});

const discoverBypassBoard = () => makeSnap({
  oppHp: 6,
  mana: 4,
  hand: [],
  minions: [{ id: 8, name: "小兵", atk: 1, hp: 1, rem: 1, canHitFace: true }],
  oppMinions: [{ id: 9, name: "巨墙", atk: 0, hp: 10, taunt: true }],
});

const singleDiscoverBoard = () => makeSnap({ oppHp: 5, mana: 5, hand: [], oppMinions: [] });

const lethalCoachBoard = () => makeSnap({
  turn: 7,
  displayTurn: 7,
  oppHp: 6,
  mana: 4,
  hand: [{ id: 501, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
  minions: [{ id: 601, name: "甲", atk: 3, hp: 2, rem: 1, canHitFace: true }],
  oppMinions: [{ id: 701, name: "墙", atk: 0, hp: 3, taunt: true }],
});

const discoverCandidates = () => [
  { cardId: "X_AOE", name: "群解", cost: 4, type: "S", text: "对所有敌方随从造成4点伤害。" },
  { ...FIREBALL_TEXT },
  { ...BLANK_TEXT },
];

module.exports = {
  FIREBALL_TEXT,
  BLANK_TEXT,
  tauntBoard,
  bypassBoard,
  spellPowerBoard,
  heroOnlyBoard,
  weaponBoard,
  heroPowerBoard,
  rushBoard,
  dormantBoard,
  normalBoard,
  notMyTurnBoard,
  discoverLethalBoard,
  discoverBypassBoard,
  singleDiscoverBoard,
  lethalCoachBoard,
  discoverCandidates,
};
