"use strict";

// 73 节夹具：教练盘面快照、寒冰箭手牌快照、复用器播种与控制器装配。

const { CoachController } = require("../../../src/main/coachController");
const { createPlanReuser } = require("../../../src/core/planStepReuser");

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const FROSTBOLT = { id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" };

function makeSnap({ turn = 5, displayTurn = 5, mana = 5, hand = null, minions = [], oppHp = 30, oppMinions = [], heroPower = null, spellPower = 0 } = {}) {
  const cards = hand || [
    { id: 301, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" },
    { id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
  ];
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn,
    mana: { avail: mana, max: 10 },
    me: {
      hp: 20,
      armor: 0,
      spellPower,
      handCount: cards.length,
      hand: cards,
      minions,
      locations: [],
      heroPower,
    },
    opp: { classZh: "法师", hp: oppHp, armor: 0, handCount: 5, minions: oppMinions },
  };
}

function frostboltSnap(over = {}) {
  return makeSnap({ mana: 2, hand: [{ ...FROSTBOLT }], ...over });
}

function seededReuser(ctx, { turn = 5, steps = ["打出 火球术", "打出 寒冰箭"], source = "local_baseline" } = {}) {
  const reuser = createPlanReuser();
  reuser.remember({ turn, steps, source, ctx });
  return reuser;
}

function createCoachHarness({ client, autoDelayMs = 5, handDelayMs = 10, discoverDelayMs = 5 } = {}) {
  const emitted = [];
  const ctrl = new CoachController({
    configStore: { getAll: () => ({}) },
    ollamaClient: client,
    onStateChange: (s) => emitted.push(s),
    autoDelayMs,
    handDelayMs,
    discoverDelayMs,
  });
  return { ctrl, emitted };
}

module.exports = { tick, makeSnap, frostboltSnap, seededReuser, createCoachHarness, FROSTBOLT };
