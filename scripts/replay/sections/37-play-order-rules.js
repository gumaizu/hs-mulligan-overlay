"use strict";

const { assert } = require("../helpers");
const { sortPlayActions, planTurnPlay } = require("../../../src/core/playAdvisor");

/**
 * 37. D64 出牌顺序铁律。
 *
 * 在 D60「抽牌技能前置 / 普通技能末位 / 同档费用升序」之上补两档：
 *   ① 不爆牌（handCount<10）时过牌/发现前置；手牌已满则取消前置，先打别的腾位；
 *   ② 法强/减费源排在伤害法术之前（先铺增益再打直伤）。
 * 本段钉四条：未满前置、满手取消、法强先于伤害法术、与 D60 技能末位共存不冲突。
 * 另用 planTurnPlay 端到端确认 planInputs 的标记确实透传到排序链。
 */

// ---------- ① 手牌未满：过牌/发现前置 ----------
function testDrawFrontWhenHandNotFull() {
  const draw = { name: "奥术智慧", cost: 3, isDrawOrDiscover: true };
  const spell = { name: "寒冰箭", cost: 2, isDamage: true };
  const minion = { name: "随从甲", cost: 4 };

  const ordered = sortPlayActions([spell, minion, draw], 6);
  assert(ordered[0] === draw, `handCount=6 未爆牌，过牌应排 01，实际 ${ordered.map((x) => x.name).join(">")}`);
  // 寒冰箭是伤害法术，按 D64 统一口径排在普通随从之后（法强先手档的下游）
  assert(ordered[1] === minion && ordered[2] === spell, "伤害法术排在普通随从之后");
}

// ---------- ② 手牌 10 张：爆牌闸生效，取消过牌前置 ----------
function testDrawNotFrontWhenHandFull() {
  const draw = { name: "奥术智慧", cost: 3, isDrawOrDiscover: true };
  const spell = { name: "寒冰箭", cost: 2, isDamage: true };
  const minion = { name: "随从甲", cost: 1 };

  // 满手：过牌不再前置，回落到普通档；按费用升序应排在 1 费随从/2 费法术之后
  const ordered = sortPlayActions([draw, spell, minion], 10);
  assert(ordered[0] !== draw, `handCount=10 应取消过牌前置，实际 ${ordered.map((x) => x.name).join(">")}`);
  assert(ordered[0] === minion, "满手时应先打低费随从腾位（过牌不再占 01）");
  assert(ordered.indexOf(draw) > 0, "满手时过牌落在 01 之后");

  // 9 张仍未爆牌，前置照旧
  const nine = sortPlayActions([spell, draw], 9);
  assert(nine[0] === draw, "handCount=9 未满，过牌仍应前置");
}

// ---------- ③ 法强/减费源排在伤害法术之前 ----------
function testSpellPowerBeforeDamage() {
  const sp = { name: "狗头人地卜师", cost: 1, isSpellPowerOrDiscount: true };
  const dmg = { name: "寒冰箭", cost: 2, isDamage: true };
  const plain = { name: "随从甲", cost: 3 };

  const ordered = sortPlayActions([dmg, plain, sp], 5);
  assert(ordered[0] === sp, `法强源应排在伤害法术之前，实际 ${ordered.map((x) => x.name).join(">")}`);
  const spPos = ordered.findIndex((x) => x === sp);
  const dmgPos = ordered.findIndex((x) => x === dmg);
  assert(spPos < dmgPos, "法强位置必须在伤害法术之前");

  // 减费源同档：同样先于伤害法术
  const disc = { name: "符文秘银杖", cost: 3, isSpellPowerOrDiscount: true };
  const ordered2 = sortPlayActions([dmg, disc], 5);
  assert(ordered2[0] === disc, "减费源也应排在伤害法术之前");

  // 满手时：过牌前置取消，但法强先于伤害法术这条不受影响
  const ordered3 = sortPlayActions([dmg, sp], 10);
  assert(ordered3[0] === sp, "满手不改变法强先于伤害法术的顺序");
}

// ---------- ④ 与 D60 普通英雄技能末位共存不冲突 ----------
function testCoexistWithHeroPowerRule() {
  const draw = { name: "奥术智慧", cost: 3, isDrawOrDiscover: true };
  const sp = { name: "狗头人地卜师", cost: 1, isSpellPowerOrDiscount: true };
  const dmg = { name: "寒冰箭", cost: 2, isDamage: true };
  const hp = { isHeroPower: true, name: "稳固射击", cost: 2 };
  const tap = { isHeroPower: true, name: "生命分流", cost: 2 };

  const ordered = sortPlayActions([hp, dmg, draw, sp], 5);
  const last = ordered[ordered.length - 1];
  assert(last === hp, `普通技能仍须末位，实际 ${ordered.map((x) => x.name).join(">")}`);
  assert(ordered[0] === draw, "过牌仍应前置到 01");
  assert(ordered.indexOf(sp) < ordered.indexOf(dmg), "法强仍须在伤害法术之前");

  // D60 抽牌技能前置仍在最前，压过过牌牌
  const withTap = sortPlayActions([hp, tap, draw, dmg], 5);
  assert(withTap[0] === tap, "D60 抽牌技能仍应压在最前（高于过牌牌）");
  assert(withTap[withTap.length - 1] === hp, "普通技能仍在末位");
}

// ---------- ⑤ 端到端：planInputs 标记透传到 planTurnPlay 的 sort 链 ----------
function testPlanInputsTagFlow() {
  const idx = new Map([
    ["CS2_023", { cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" }],
    ["CORE_CS2_142", { cardId: "CORE_CS2_142", name: "狗头人地卜师", cost: 1, type: "M" }],
    ["CS2_024", { cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S", isDamage: true }],
  ]);
  const board = {
    availableMana: 6,
    friendlyHand: [
      { id: "h1", cardId: "CS2_024", cardType: "SPELL", name: "寒冰箭", cost: 2 },
      { id: "h2", cardId: "CS2_023", cardType: "SPELL", name: "奥术智慧", cost: 3 },
      { id: "h3", cardId: "CORE_CS2_142", cardType: "MINION", name: "狗头人地卜师", cost: 1 },
    ],
    handCount: 3,
    friendlyMinions: [],
    friendlyLocations: [],
    friendlyHeroPower: null,
    opponentHero: { health: 30, damage: 0, armor: 0 },
    opponentMinions: [],
    activeQuestCardIds: [],
    hasActiveQuest: false,
  };
  const res = planTurnPlay(board, { cardIdIndex: idx });
  const names = (res.plan && res.plan.plays || []).map((p) => p.name);
  const drawPos = names.indexOf("奥术智慧");
  const spPos = names.indexOf("狗头人地卜师");
  const dmgPos = names.indexOf("寒冰箭");
  assert(drawPos === 0, `端到端：奥术智慧应前置到 01，实际 ${names.join(">")}`);
  assert(spPos >= 0 && dmgPos >= 0 && spPos < dmgPos, `端到端：法强应在伤害法术之前，实际 ${names.join(">")}`);

  // 满手时端到端取消前置：把 handCount 改 10，过牌不应再是 01
  const full = planTurnPlay({ ...board, handCount: 10 }, { cardIdIndex: idx });
  const fullNames = (full.plan && full.plan.plays || []).map((p) => p.name);
  assert(fullNames[0] !== "奥术智慧", `端到端：满手时应取消过牌前置，实际 ${fullNames.join(">")}`);
}

module.exports = async function testPlayOrderRules() {
  console.log("\n=== 37. D64 出牌顺序铁律（前置 / 爆牌闸 / 法强先手 / 技能末位共存）断言 ===");
  testDrawFrontWhenHandNotFull();
  testDrawNotFrontWhenHandFull();
  testSpellPowerBeforeDamage();
  testCoexistWithHeroPowerRule();
  testPlanInputsTagFlow();
  console.log("  [PASS] 未满前置 + 满手取消 + 法强先于伤害法术 + D60 技能末位共存 + 标记端到端透传");
};
