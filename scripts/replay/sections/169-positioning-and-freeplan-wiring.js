"use strict";

const { assert } = require("../helpers");
const { buildPositioningHint } = require("../../../src/core/positioningHint");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");

/** 169. 轻量站位提示 + freePlan 接线（posture / drawOuts / positioning）。 */
module.exports = async function testPositioningAndFreePlanWiring() {
  // 1) 无敏感条件返回空串
  {
    const plain = {
      active: true,
      isMyTurn: true,
      turn: 4,
      mana: { avail: 4, max: 4, oppMax: 4 },
      me: {
        hp: 28,
        armor: 0,
        hand: [{ id: 1, cardId: "CS2_029", name: "火球术", cost: 4, text: "造成6点伤害。" }],
        minions: [
          { id: 11, name: "雪人", atk: 4, hp: 5 },
          { id: 12, name: "小精灵", atk: 1, hp: 1 },
        ],
      },
      opp: { hp: 28, armor: 0, minions: [] },
    };
    assert(buildPositioningHint(plain) === "", "无站位敏感条件时应返回空串");
    const prompt = buildFreePlanPrompt({ boardSnapshot: plain });
    assert(!prompt.includes("【站位】"), "无站位敏感时 freePlan Prompt 不应出现【站位】");
    assert(!prompt.includes("【牌库与疲劳】"), "无抽牌Outs/疲劳时不应出现【牌库与疲劳】");
    console.log("  [PASS] positioningHint：无敏感条件返回空且 freePlan 省略占位");
  }

  // 2) 相邻 Buff 场景（阿古斯 / 恐狼 / 兆示）
  {
    const argus = {
      active: true,
      isMyTurn: true,
      me: {
        hp: 25,
        hand: [{ id: 2, cardId: "EX1_093", name: "阿古斯防御者", cost: 4, text: "战吼：使相邻的随从获得+1/+1和嘲讽。" }],
        minions: [{ id: 21, name: "水元素", atk: 3, hp: 6 }],
      },
      opp: { hp: 25, minions: [] },
    };
    const h1 = buildPositioningHint(argus);
    assert(h1.includes("【站位】") && h1.includes("阿古斯") && h1.includes("相邻"), `相邻Buff应提醒放相邻：${h1}`);

    const idx = new Map([["CATA_565", "兆示：召奥拉基尔的士兵，相邻+1攻"]]);
    const herald = {
      active: true,
      isMyTurn: true,
      me: {
        hp: 25,
        hand: [{ id: 3, cardId: "CATA_565", name: "天空之墙哨兵", cost: 2 }],
        minions: [],
      },
      opp: { hp: 25, minions: [] },
    };
    const h2 = buildPositioningHint(herald, idx);
    assert(h2.includes("左侧") && h2.includes("相邻"), `兆示应提醒放左侧/相邻：${h2}`);
    console.log("  [PASS] positioningHint：相邻 Buff 与兆示左侧提醒");
  }

  // 3) 多怪防相邻伤害场景
  {
    const wide = {
      active: true,
      isMyTurn: true,
      me: {
        hp: 20,
        hand: [],
        minions: [
          { id: 31, name: "海巨人", atk: 8, hp: 8 },
          { id: 32, name: "盾牌卫士", atk: 1, hp: 4, taunt: true },
          { id: 33, name: "小鬼", atk: 1, hp: 1 },
        ],
      },
      opp: { hp: 25, minions: [] },
    };
    const h = buildPositioningHint(wide);
    assert(h.includes("核心怪") && h.includes("相邻伤害"), `≥3怪有核心怪应提醒防相邻伤害：${h}`);
    console.log("  [PASS] positioningHint：多怪防相邻伤害提醒");
  }

  // 4) freePlan 接入 posture / drawOuts / positioning
  {
    const board = {
      active: true,
      isMyTurn: true,
      turn: 9,
      displayTurn: 9,
      mana: { avail: 8, max: 9, oppMax: 8 },
      me: {
        hp: 8,
        armor: 0,
        deckCount: 2,
        handCount: 2,
        hand: [
          { id: 41, cardId: "EX1_162", name: "恐狼前锋", cost: 2, text: "相邻的随从获得+1攻击力。" },
          { id: 42, cardId: "CS2_023", name: "奥术智慧", cost: 3, text: "抽两张牌。" },
        ],
        minions: [
          { id: 51, name: "暴风城勇士", atk: 6, hp: 6 },
          { id: 52, name: "小精灵", atk: 1, hp: 1 },
          { id: 53, name: "嘲讽机器人", atk: 1, hp: 2, taunt: true },
        ],
        heroPower: { cost: 2, ready: true },
      },
      opp: { hp: 24, armor: 0, max: 8, classZh: "法师", minions: [{ id: 61, name: "水元素", atk: 3, hp: 6 }] },
    };
    const prompt = buildFreePlanPrompt({
      boardSnapshot: board,
      deckName: "节奏法",
      oppArchetype: "控制法",
      extraContext: {
        myDeck: {
          remainingTotal: 2,
          cards: [{ cardId: "CS2_029", name: "火球术", remainCopies: 1, text: "造成6点伤害。" }],
        },
      },
    });
    assert(prompt.includes("【战术 · 保命】"), `freePlan Prompt 应注入 posture 块：${prompt}`);
    assert(prompt.includes("【牌库与疲劳】") && prompt.includes("直伤"), `freePlan Prompt 应注入 drawOuts 块：${prompt}`);
    assert(prompt.includes("【站位】") && prompt.includes("相邻") && prompt.includes("核心怪"), `freePlan Prompt 应注入 positioning 块：${prompt}`);
    assert(prompt.length <= MAX_FREE_PROMPT_CHARS, `Prompt 超预算：${prompt.length}`);
    console.log("  [PASS] freePlan：posture / drawOuts / positioning 接线通过");
  }
};
