"use strict";
const assert = require("assert");
const { createHindsightCollector, extractTurningPoints } = require("../../../src/core/postGameHindsightReview");

module.exports = async function () {
  const c = createHindsightCollector();
  const base = (hp, plays, summary) => ({
    snap: {
      active: true,
      phase: "IN_GAME",
      displayTurn: 8,
      boardSnapshot: {
        active: true,
        displayTurn: 8,
        me: { hp, armor: 0, hand: [], minions: [{ atk: 5, hp: 4 }] },
        opp: { hp: 7, armor: 0, minions: [{ atk: 16, hp: 8 }] },
      },
    },
    tactical: {
      playSuggestion: {
        plays,
        summary,
      },
    },
  });

  // 回合初记录完整推荐
  const s1 = base(18, ["跑路狂猪", "女巫的学徒", "治疗之雨"], "铺场兼顾回血");
  c.recordSnapshot(s1.snap, s1.tactical);
  // 回合中只剩最后一张牌，不得覆盖回合初推荐
  const s2 = base(18, ["治疗之雨"], "打治疗之雨");
  c.recordSnapshot(s2.snap, s2.tactical);
  // 回合末空过，不得把 aiSummary 覆盖成“空过 / 结束回合”
  const s3 = base(30, [], "空过 / 结束回合");
  c.recordSnapshot(s3.snap, s3.tactical);

  c.recordPlay({ turn: 8, name: "跑路狂猪" });
  const game = c.buildGame({ result: "win", turns: 8 });
  const pts = extractTurningPoints(game);
  assert.strictEqual(pts.length, 1);
  assert.deepStrictEqual(pts[0].aiPlays, ["跑路狂猪", "女巫的学徒", "治疗之雨"]);
  assert.strictEqual(pts[0].aiSummary, "铺场兼顾回血");

  const end = { result: "loss", turns: 8, fingerprint: "review-mode" };
  const standard = {
    ...s1.snap,
    opponent: { prediction: { best: { archetype: "预测猎" } } },
    oppDeckInference: { topArchetype: { name: "推断猎" }, confidence: 0.39 },
  };
  c.recordSnapshot(standard);
  assert.strictEqual(c.buildGame(end).oppArchetype, "预测猎");
  standard.oppDeckInference.confidence = 0.4;
  c.recordSnapshot(standard);
  assert.strictEqual(c.buildGame(end, { oppArchetype: "" }).oppArchetype, "");
  assert.strictEqual(c.buildGame(end, { oppArchetype: "已确认" }).oppArchetype, "已确认");
  assert.strictEqual(c.buildGame(end, { isArena: true }).oppArchetype, "");
  assert.strictEqual(c.buildGame(end, { isArena: true, oppArchetype: "残留" }).oppArchetype, "");
  assert.strictEqual(c.buildGame(end, { isArena: false }).oppArchetype, "推断猎");

  // 迟到的竞技场标志也要清掉旧原型，保留真实出牌和 AI 推荐。
  const arena = {
    ...s1.snap, isArena: true,
    opponent: {
      playedCards: [{ cardId: "TEST_001", name: "已出随从" }],
      get prediction() { throw new Error("竞技场复盘读取了标准预测"); },
    },
    get oppDeckInference() { throw new Error("竞技场复盘读取了标准推断"); },
  };
  c.recordSnapshot(arena, s1.tactical);
  assert.strictEqual(c.buildGame(end).oppArchetype, "");
  c.reset();
  c.recordSnapshot(arena, s1.tactical);
  const review = c.buildGame(end, { isArena: true });
  assert.strictEqual(review.oppArchetype, "");
  assert.deepStrictEqual(review.turns[0].oppPlays, ["已出随从"]);
  assert.strictEqual(review.turns[0].myHp, 18);
  assert.strictEqual(review.turns[0].aiSummary, "铺场兼顾回血");
  assert.strictEqual(review.oppRevealed[0].name, "已出随从");
  c.reset();
  c.recordSnapshot(standard);
  assert.strictEqual(c.buildGame(end).oppArchetype, "推断猎");
  console.log("  [174] hindsight-ai-lock OK");
};
