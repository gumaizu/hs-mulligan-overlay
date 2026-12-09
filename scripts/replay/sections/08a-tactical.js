"use strict";

const H = require("../helpers");
const { assert, evaluateBoard } = H;

module.exports = async function (ctx) {
  const { offlineCardIdx } = ctx;
  console.log("\n=== 8. TacticalEngine 斩杀与盘面计算断言 (Plan A) ===");
  const makeHero = (id, hp, armor = 0, atk = 0, extra = {}) => ({
    id,
    cardType: "HERO",
    health: hp,
    damage: 0,
    armor,
    atk,
    ...extra,
  });
  const makeMinion = (id, atk, health, extra = {}) => ({
    id,
    cardType: "MINION",
    atk,
    health,
    damage: 0,
    ...extra,
  });

  // 8A: Ordinary board lethal (2 minions + hero attack >= opp HP + armor)
  const tac8A = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 3),
    opponentHero: makeHero(66, 10, 4, 0),
    friendlyMinions: [makeMinion(101, 5, 4), makeMinion(102, 6, 3)],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8A.oppEffectiveHp, 14);
  assert.strictEqual(tac8A.boardFaceDamage, 14);
  assert.strictEqual(tac8A.hasLethal, true, "普通随从+英雄场攻应刚好斩杀 14 有效血甲");

  // 8B: Divine Shield Taunt clearing + leftover face lethal
  const tac8B = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 7, 0, 0),
    friendlyMinions: [
      makeMinion(101, 1, 1, { entityName: "小精灵" }),
      makeMinion(102, 3, 2, { entityName: "迅猛龙" }),
      makeMinion(103, 7, 7, { entityName: "作战傀儡" }),
    ],
    opponentMinions: [
      makeMinion(201, 4, 3, { entityName: "圣盾嘲讽", taunt: true, divineShield: true }),
    ],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8B.tauntsCleared, true);
  assert.strictEqual(tac8B.boardFaceDamage, 7, "1/1破盾 + 3/2击杀3血嘲讽 + 7/7打脸应保留7点最大场攻");
  assert.strictEqual(tac8B.hasLethal, true);
  assert.ok(tac8B.lethalSteps.some((s) => s.includes("圣盾")));

  // 8C: Windfury double attack + Windfury dying on 1st attack loses 2nd swing
  const tac8C1 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 10, 0, 0),
    friendlyMinions: [makeMinion(101, 5, 5, { windfury: 1 })],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8C1.boardFaceDamage, 10);
  assert.strictEqual(tac8C1.hasLethal, true, "5攻风怒打两次应计为10点伤害");

  const tac8C2 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 5, 0, 0),
    friendlyMinions: [makeMinion(101, 5, 5, { windfury: 1 })],
    opponentMinions: [makeMinion(201, 5, 5, { taunt: true })],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8C2.boardFaceDamage, 0, "风怒随从第一击撞5/5嘲讽阵亡后不应再计入第二次攻击");
  assert.strictEqual(tac8C2.hasLethal, false);

  // 8D: Rush minion (justPlayed=true, rush=true) clears taunt but cannot hit face
  const tac8D1 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 6, 0, 0),
    friendlyMinions: [
      makeMinion(101, 4, 4, { entityName: "突袭随从", rush: true, justPlayed: true }),
      makeMinion(102, 6, 6, { entityName: "主力随从" }),
    ],
    opponentMinions: [makeMinion(201, 2, 4, { entityName: "低攻嘲讽", taunt: true })],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8D1.boardFaceDamage, 6, "突袭随从应无损换掉嘲讽并保留6/6打脸");
  assert.strictEqual(tac8D1.hasLethal, true);

  const tac8D2 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 4, 0, 0),
    friendlyMinions: [makeMinion(101, 4, 4, { rush: true, justPlayed: true })],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8D2.boardFaceDamage, 0, "纯突袭随从在空场时不可打脸");
  assert.strictEqual(tac8D2.hasLethal, false);

  // 8E: Spell Power (+1) + Fireball (7) + Mage Hero Power (1) within availableMana=6 + bypass taunt
  const tac8E = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 6,
      spellPower: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 8, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [makeMinion(101, 2, 2, { spellPower: 1, exhausted: true, justPlayed: true })],
      opponentMinions: [makeMinion(201, 5, 10, { taunt: true })],
      friendlyHand: [{ id: 301, cardId: "CORE_CS2_029", cost: 4, entityName: "火球术" }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8E.maxTotalDamage, 8, "法强+1火球术(7)+火焰冲击(1)应无视嘲讽凑齐8伤");
  assert.strictEqual(tac8E.hasLethal, true);

  // 8F: 9-card and 10-card mill warnings
  const tac8F9 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    friendlyHero: makeHero(64, 30),
    opponentHero: makeHero(66, 30),
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: new Array(9).fill({ id: 1, cardId: "BE_558" }),
    handCount: 9,
  });
  assert.ok(tac8F9.warnings.some((w) => w.label.includes("9张防爆牌")));
  const tac8F10 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    friendlyHero: makeHero(64, 30),
    opponentHero: makeHero(66, 30),
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: new Array(10).fill({ id: 1, cardId: "BE_558" }),
    handCount: 10,
  });
  assert.ok(tac8F10.warnings.some((w) => w.label.includes("10张满手爆牌")));

  Object.assign(ctx, { makeHero, makeMinion });
};
