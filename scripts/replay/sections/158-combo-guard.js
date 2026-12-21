"use strict";

const { assert } = require("../helpers");
const { analyzeComboGuard, buildComboGuardLine } = require("../../../src/core/comboGuard");
const { planCoachRequest, MODE_JUDGE, MODE_FULL } = require("../../../src/main/coachDispatch");

/** 158. 组合技组件健康度与防破坏护栏：组件追踪 · 垫子/防爆 · 零注入 · judge/full 接线。 */

const K1 = { cardId: "K1", name: "组件甲", type: "MINION" };
const K2 = { cardId: "K2", name: "组件乙", type: "SPELL" };
const PAD = { cardId: "PAD", name: "垫子随从", type: "MINION" };

function snap(hand = [], over = {}) {
  const base = {
    active: true,
    isMyTurn: true,
    turn: 6,
    mana: { avail: 4, max: 4 },
    me: { hp: 30, armor: 0, hand, minions: [] },
    opp: { hp: 30, armor: 0, minions: [] },
  };
  return { ...base, ...over, me: { ...base.me, ...(over.me || {}) } };
}

function testComponentHealth() {
  // a) 1 张在手、1 张在牌库（另有非核心随从垫子，不触发垫子告警）
  const a = buildComboGuardLine(snap([K1, PAD]), {
    keyCards: [K1, K2],
    myDeck: { cards: [{ cardId: "K2", remain: 1 }, { cardId: "PAD", remain: 1 }] },
  });
  assert(a.includes("组件手1/库1"), `a) 应含组件手1/库1: ${a}`);
  assert(!a.includes("无随从垫子"), `a) 有垫子不应报警: ${a}`);

  // b) 组件已交（playedCards）/ 已不在手牌且不在剩余牌库
  const b1 = buildComboGuardLine(snap([]), {
    keyCards: [K1, K2],
    myDeck: { cards: [{ cardId: "K2", remain: 1 }] },
    playedCards: [{ cardId: "K1" }],
  });
  assert(b1.includes("缺组件") && b1.includes("切PlanB") && b1.includes("组件甲"), `b) 已交组件异常: ${b1}`);
  const b2 = buildComboGuardLine(snap([]), {
    keyCards: [K1, K2],
    myDeck: { cards: [{ cardId: "K2", remain: 1 }] },
  });
  assert(b2.includes("缺组件") && b2.includes("切PlanB") && b2.includes("组件甲"), `b) 丢失组件异常: ${b2}`);

  // c) 手牌唯一随从是核心组件 → 无随从垫子
  const c = buildComboGuardLine(snap([K1]), {
    keyCards: [K1, K2],
    myDeck: { cards: [{ cardId: "K2", remain: 1 }] },
  });
  assert(c.includes("无随从垫子(防拉/吃)"), `c) 应含无随从垫子(防拉/吃): ${c}`);
  const cInfo = analyzeComboGuard(snap([K1]), { keyCards: [K1, K2], myDeck: { cards: [{ cardId: "K2", remain: 1 }] } });
  assert(cInfo.active && cInfo.handMinions === 1 && cInfo.coreMinionsInHand === 1 && cInfo.noMinionPad, "c) analyze 字段异常");

  // 8 张且含核心组件 → 防爆标记；9 张 → 手牌N防爆
  const eight = snap([K1, PAD, K2, K2, K2, K2, K2, K2]);
  const c8 = buildComboGuardLine(eight, { keyCards: [K1, K2], myDeck: { cards: [{ cardId: "K2", remain: 1 }] } });
  assert(c8.includes("手牌8防爆"), `c) 8 张应标防爆: ${c8}`);
}

function testHandCapAndZeroInjection() {
  // d) 手牌 9 张且无 keyCards → 防爆牌行
  const nine = snap(Array.from({ length: 9 }, (_, i) => ({ cardId: `C${i}`, name: `牌${i}`, type: "SPELL" })));
  const d = buildComboGuardLine(nine, {});
  assert(d === "【防爆牌】手牌9张，注意下回合抽牌上限", `d) 防爆牌行异常: ${d}`);

  // e) 非组合技且手牌 <= 7 → 零注入
  const seven = snap(Array.from({ length: 7 }, (_, i) => ({ cardId: `C${i}`, name: `牌${i}`, type: "SPELL" })));
  assert(buildComboGuardLine(seven, {}) === "", "e) 非组合技 <=7 应零注入");
  assert(buildComboGuardLine(seven, { deckProfile: { speed: "aggro" }, oppArchetype: "快攻" }) === "", "e) 非组合技画像应零注入");
  const noDeck = buildComboGuardLine(snap([K1]), { keyCards: [K1] });
  assert(noDeck.includes("组件手1/库0") && !noDeck.includes("缺组件"), `e) 无牌库信息时不应误报缺组件: ${noDeck}`);
  // deckProfile 组合技标记也应触发追踪
  const comboProfile = analyzeComboGuard(seven, { deckProfile: { speed: "combo" } });
  assert(comboProfile.active, "e) combo 画像应激活追踪");

  // 截断补 …
  const clipped = buildComboGuardLine(nine, {}, 10);
  assert(clipped.length === 10 && clipped.endsWith("…"), `e) 截断异常: ${clipped}`);
}

function testWiring() {
  // f) planCoachRequest 的 judge 与 full 均注入 comboLine
  const s = snap([K1, PAD]);
  const opts = {
    boardSnapshot: s,
    tactical: { hasLethal: false },
    myDeck: { cards: [{ cardId: "K2", remain: 1 }] },
    keyCards: [K1, K2],
  };
  const full = planCoachRequest({ ctx: opts });
  assert(full.mode === MODE_FULL, `f) 应走 full，实际 ${full.mode}`);
  assert(full.prompt.includes("【组合技】组件手1/库1"), "f) full 应注入 comboLine");

  const lineCompare = { primary: { id: "A" }, alternative: { id: "B" }, promptBlock: "【备选对比】A=铺场；B=留牌。" };
  const judged = planCoachRequest({ ctx: opts, lineCompare });
  assert(judged.mode === MODE_JUDGE, `f) 应走 judge，实际 ${judged.mode}`);
  assert(judged.prompt.includes("【组合技】组件手1/库1"), "f) judge 应注入 comboLine");

  // 零注入：无组合技且手牌少时 full / judge 均零字符变化
  const plain = { boardSnapshot: snap([PAD]), tactical: { hasLethal: false } };
  const plainDeck = { ...plain, myDeck: { cards: [{ cardId: "K2", remain: 1 }] } };
  assert(planCoachRequest({ ctx: plain }).prompt === planCoachRequest({ ctx: plainDeck }).prompt, "f) full 零注入应零字符变化");
  assert(
    planCoachRequest({ ctx: plain, lineCompare }).prompt === planCoachRequest({ ctx: plainDeck, lineCompare }).prompt,
    "f) judge 零注入应零字符变化"
  );
}

module.exports = async function testComboGuard() {
  testComponentHealth();
  testHandCapAndZeroInjection();
  testWiring();
  console.log("  [PASS] 组合技组件健康度/垫子/防爆 · 零注入 · judge+full 注入");
};
