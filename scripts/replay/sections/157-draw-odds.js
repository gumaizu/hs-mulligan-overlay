"use strict";

const { assert } = require("../helpers");
const { buildDrawOddsLine } = require("../../../src/core/drawOdds");
const { planCoachRequest, MODE_JUDGE, MODE_FULL } = require("../../../src/main/coachDispatch");

/** 157. 牌库关键 Outs 抽牌率：AOE/单解/直伤/嘲讽 · 零注入 · 截断 · judge/full 接线。 */

const META = {
  AOE: { name: "烈焰风暴", type: "SPELL", cost: 7, text: "对所有敌人造成4点伤害。" },
  REMOVE: { name: "刺杀", type: "SPELL", cost: 5, text: "消灭一个随从。" },
  BURN: { name: "火球术", type: "SPELL", cost: 4, text: "造成6点伤害。" },
  BATTLECRY_BURN: { name: "火焰元素", type: "MINION", cost: 5, attack: 4, mechanics: ["BATTLECRY"], text: "战吼：造成3点伤害。" },
  TAUNT: { name: "嘲讽随从", type: "MINION", cost: 3, attack: 2, mechanics: ["TAUNT"], text: "嘲讽" },
  TAUNT_TEXT: { name: "文字嘲讽", type: "MINION", cost: 2, attack: 1, text: "嘲讽" },
  CHARGE: { name: "冲锋怪", type: "MINION", cost: 4, attack: 3, mechanics: ["CHARGE"], text: "冲锋" },
  VANILLA: { name: "白板随从", type: "MINION", cost: 3, attack: 2, text: "白板" },
  VANILLA_BURN_TEXT: { name: "伪直伤随从", type: "MINION", cost: 3, attack: 2, text: "造成2点伤害。" },
};
const db = { getCardMeta: (id) => META[id] || null };
const nullDb = { getCardMeta: () => null };

function snap(over = {}) {
  const base = {
    active: true,
    isMyTurn: true,
    turn: 6,
    mana: { avail: 0, max: 0 },
    me: { hp: 30, armor: 0, atk: 0, rem: 0, spellPower: 0, hand: [], minions: [], weapon: null, heroPower: null },
    opp: { hp: 30, armor: 0, minions: [] },
  };
  return {
    ...base,
    ...over,
    mana: { ...base.mana, ...(over.mana || {}) },
    me: { ...base.me, ...(over.me || {}) },
    opp: { ...base.opp, ...(over.opp || {}) },
  };
}

function testBasicLine() {
  // a) 残牌 10 张（1 AOE + 2 嘲讽 + 7 白板）
  const deck = { cards: [{ cardId: "AOE", remain: 1 }, { cardId: "TAUNT", remain: 2 }, { cardId: "VANILLA", remain: 7 }] };
  const line = buildDrawOddsLine(snap(), { myDeck: deck, db });
  assert(line.includes("余10"), `a) 应含余10: ${line}`);
  assert(line.includes("AOE1张(10%)"), `a) 应含 AOE1张(10%): ${line}`);
  assert(line.includes("嘲讽2张(20%)"), `a) 应含 嘲讽2张(20%): ${line}`);
  assert(line === "【牌库Outs】余10 | AOE1张(10%)；直伤1张(10%)；嘲讽2张(20%)", `a) 整行异常: ${line}`);
  // 兼容数组 / remaining / count / remainCopies
  const asArray = buildDrawOddsLine(snap(), { myDeck: [{ cardId: "TAUNT", count: 2 }, { cardId: "VANILLA", remainCopies: 8 }], db });
  assert(asArray === "【牌库Outs】余10 | 嘲讽2张(20%)", `a) 数组/计数字段兼容异常: ${asArray}`);
  const asRemaining = buildDrawOddsLine(snap(), { myDeck: { remaining: [{ cardId: "REMOVE", remain: 1 }, { cardId: "VANILLA", remain: 3 }] }, db });
  assert(asRemaining === "【牌库Outs】余4 | 单解1张(25%)", `a) remaining 兼容异常: ${asRemaining}`);
  // 直伤仅计法术/战吼/冲锋；白板随从带伤害文本不计
  const direct = buildDrawOddsLine(snap(), {
    myDeck: [
      { cardId: "BURN", remain: 1 },
      { cardId: "BATTLECRY_BURN", remain: 1 },
      { cardId: "CHARGE", remain: 1 },
      { cardId: "VANILLA_BURN_TEXT", remain: 1 },
    ],
    db,
  });
  assert(direct === "【牌库Outs】余4 | 直伤3张(75%)", `a) 直伤门控异常: ${direct}`);
  // 最多 3 类且按优先级
  const all = buildDrawOddsLine(snap(), {
    myDeck: [
      { cardId: "TAUNT", remain: 1 },
      { cardId: "BURN", remain: 1 },
      { cardId: "REMOVE", remain: 1 },
      { cardId: "AOE", remain: 1 },
    ],
    db,
  });
  // AOE 法术同时满足直伤（同张牌可计入多类），嘲讽因只取 3 类被截掉
  assert(all === "【牌库Outs】余4 | AOE1张(25%)；单解1张(25%)；直伤2张(50%)", `a) 三类上限/排序异常: ${all}`);
}

function testZeroInjection() {
  // b) 空牌库 / 无 myDeck / 全部查不到 meta → ""
  assert(buildDrawOddsLine(snap(), { myDeck: { cards: [] }, db }) === "", "b) 空牌库应零注入");
  assert(buildDrawOddsLine(snap(), { db }) === "", "b) 无 myDeck 应零注入");
  assert(buildDrawOddsLine(snap(), { myDeck: [{ cardId: "UNKNOWN", remain: 5 }], db: nullDb }) === "", "b) 无 meta 应零注入");
  assert(buildDrawOddsLine(snap(), { myDeck: [{ cardId: "UNKNOWN", remain: 0 }], db }) === "", "b) 零残牌应零注入");
  assert(buildDrawOddsLine(null, { myDeck: [{ cardId: "UNKNOWN", remain: 3 }], db: nullDb }) === "", "b) 异常盘面零注入");
}

function testCategoryFilterAndTruncate() {
  // c) count===0 类别不输出；超 maxChars 截断补 …
  const onlyTaunt = buildDrawOddsLine(snap(), { myDeck: [{ cardId: "TAUNT_TEXT", remain: 1 }, { cardId: "VANILLA", remain: 1 }], db });
  assert(onlyTaunt === "【牌库Outs】余2 | 嘲讽1张(50%)", `c) 零计数类别不应输出: ${onlyTaunt}`);
  const full = buildDrawOddsLine(snap(), {
    myDeck: [{ cardId: "AOE", remain: 1 }, { cardId: "TAUNT", remain: 2 }, { cardId: "VANILLA", remain: 7 }],
    db,
  });
  const clipped = buildDrawOddsLine(snap(), {
    myDeck: [{ cardId: "AOE", remain: 1 }, { cardId: "TAUNT", remain: 2 }, { cardId: "VANILLA", remain: 7 }],
    db,
    maxChars: 16,
  });
  assert(clipped.length === 16 && clipped.endsWith("…") && full.startsWith(clipped.slice(0, 15)), `c) maxChars 截断异常: ${clipped}`);
  const allZero = buildDrawOddsLine(snap(), { myDeck: [{ cardId: "VANILLA", remain: 4 }], db });
  assert(allZero === "", `c) 全 0 应返回空串: ${allZero}`);
}

function testWiring() {
  // d) judge 与 full 均注入 drawOddsLine；无命中零字符变化
  const deck = { cards: [{ cardId: "AOE", remain: 1 }, { cardId: "TAUNT", remain: 2 }, { cardId: "VANILLA", remain: 7 }] };
  const expected = "【牌库Outs】余10 | AOE1张(10%)；直伤1张(10%)；嘲讽2张(20%)";
  const s = snap({ tactical: null });
  const full = planCoachRequest({ ctx: { boardSnapshot: s, tactical: { hasLethal: false }, myDeck: deck, db } });
  assert(full.mode === MODE_FULL, `d) 应走 full，实际 ${full.mode}`);
  assert(full.prompt.includes(expected), "d) full 模式应注入 drawOddsLine");

  const lineCompare = { primary: { id: "A" }, alternative: { id: "B" }, promptBlock: "【备选对比】A=打脸；B=解场。" };
  const judged = planCoachRequest({ ctx: { boardSnapshot: s, tactical: { hasLethal: false }, myDeck: deck, db }, lineCompare });
  assert(judged.mode === MODE_JUDGE, `d) 应走 judge，实际 ${judged.mode}`);
  assert(judged.prompt.includes(expected), "d) judge 模式应注入 drawOddsLine");

  const plainFull = planCoachRequest({ ctx: { boardSnapshot: s, tactical: { hasLethal: false } } });
  const plainDeckFull = planCoachRequest({
    ctx: { boardSnapshot: s, tactical: { hasLethal: false }, myDeck: { cards: [{ cardId: "VANILLA", remain: 4 }] }, db },
  });
  assert(plainFull.prompt === plainDeckFull.prompt, "d) full 无命中应零字符变化");
  const plainJudge = planCoachRequest({ ctx: { boardSnapshot: s, tactical: { hasLethal: false } }, lineCompare });
  const plainDeckJudge = planCoachRequest({
    ctx: { boardSnapshot: s, tactical: { hasLethal: false }, myDeck: { cards: [{ cardId: "VANILLA", remain: 4 }] }, db },
    lineCompare,
  });
  assert(plainJudge.prompt === plainDeckJudge.prompt, "d) judge 无命中应零字符变化");
}

module.exports = async function testDrawOdds() {
  testBasicLine();
  testZeroInjection();
  testCategoryFilterAndTruncate();
  testWiring();
  console.log("  [PASS] 牌库Outs：AOE/单解/直伤/嘲讽单抽率 · 零注入 · 三类上限/截断 · full+judge 注入");
};
