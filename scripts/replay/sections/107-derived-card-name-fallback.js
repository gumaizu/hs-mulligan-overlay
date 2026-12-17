"use strict";

// 107. 衍生/抉择牌中文名双层解析：精确命中优先，未命中按后缀回查主卡，复盘出牌不再裸露英文 ID。
const assert = require("assert");
const openDb = require("../../../src/core/openCardDb");
const { parseDerivedCardId, resolveCardNameZh } = require("../../../src/core/cardNameResolver");
const { createHindsightCollector, extractTurningPoints, buildHindsightPrompt } = require("../../../src/core/postGameHindsightReview");

const eq = assert.strictEqual;
const ok = assert.ok;

function sampleIndex() {
  return {
    _meta: { source: "offline-test" },
    cards: {
      EDR_820: { id: "EDR_820", name: "飞龙之眠", type: "SPELL" },
      EDR_840: { id: "EDR_840", name: "恐怖收割", type: "SPELL" },
      CS2_029: { id: "CS2_029", name: "火球术", type: "SPELL" },
      TEST_1: { id: "TEST_1", name: "主卡", type: "SPELL" },
      EXACT_1: { id: "EXACT_1", name: "主卡甲", type: "SPELL" },
      EXACT_1a: { id: "EXACT_1a", name: "精确命中名", type: "SPELL" },
    },
  };
}

module.exports = async function section107() {
  openDb.setOpenDbIndex(sampleIndex());
  try {
    // 1) 后缀识别
    assert.deepStrictEqual(parseDerivedCardId("EDR_820a"), { baseId: "EDR_820", kind: "choice" });
    assert.deepStrictEqual(parseDerivedCardId("EDR_840t"), { baseId: "EDR_840", kind: "token" });
    assert.deepStrictEqual(parseDerivedCardId("EDR_840t1"), { baseId: "EDR_840", kind: "token" });
    assert.deepStrictEqual(parseDerivedCardId("TEST_1e1"), { baseId: "TEST_1", kind: "other" });
    eq(parseDerivedCardId("CS2_029"), null);

    // 2) 第一层精确命中不变（含已有中文名的衍生条目优先于主卡回退）
    eq(resolveCardNameZh("CS2_029"), "火球术");
    eq(resolveCardNameZh("EXACT_1a"), "精确命中名");
    eq(openDb.getCardNameZh("CS2_029"), "火球术");
    eq(openDb.getCardNameZh("EXACT_1a"), "精确命中名");

    // 3) 第二层回退：抉择 a/b/c/d、衍生 t/t1/t2、其它 e/e1/p
    eq(resolveCardNameZh("EDR_820a"), "飞龙之眠（抉择）");
    eq(resolveCardNameZh("EDR_820b"), "飞龙之眠（抉择）");
    eq(openDb.getCardNameZh("EDR_820a"), "飞龙之眠（抉择）");
    eq(openDb.getCardNameZh("EDR_820b"), "飞龙之眠（抉择）");
    eq(resolveCardNameZh("EDR_840t"), "恐怖收割（衍生）");
    eq(resolveCardNameZh("EDR_840t1"), "恐怖收割（衍生）");
    eq(openDb.getCardNameZh("EDR_840t"), "恐怖收割（衍生）");
    eq(openDb.getCardNameZh("EDR_840t1"), "恐怖收割（衍生）");
    eq(resolveCardNameZh("EDR_840t2"), "恐怖收割（衍生）");
    eq(resolveCardNameZh("TEST_1a"), "主卡（抉择）");
    eq(resolveCardNameZh("TEST_1d"), "主卡（抉择）");
    eq(resolveCardNameZh("TEST_1t"), "主卡（衍生）");
    eq(resolveCardNameZh("TEST_1e"), "主卡");
    eq(resolveCardNameZh("TEST_1e1"), "主卡");
    eq(resolveCardNameZh("TEST_1p"), "主卡");

    // 4) 未知/空 ID 安全兜底；主卡未命中回退原 cardId；lookup 异常不抛出
    eq(resolveCardNameZh("NO_SUCH_ID"), "NO_SUCH_ID");
    eq(resolveCardNameZh("NOPE_a"), "NOPE_a");
    eq(resolveCardNameZh("NOPE_t1"), "NOPE_t1");
    eq(resolveCardNameZh(""), "");
    eq(resolveCardNameZh(null), "");
    eq(resolveCardNameZh(undefined), "");
    eq(openDb.getCardNameZh(""), "");
    eq(openDb.getCardNameZh(null), "");
    eq(resolveCardNameZh("EDR_820a", { getCardMeta: () => { throw new Error("boom"); } }), "EDR_820a");

    // 5) 复盘关键回合出牌列表不再裸露 EDR_820a / EDR_840t1 等英文 ID
    const col = createHindsightCollector();
    col.recordPlay({ turn: 2, cardId: "EDR_820a", name: "" });
    col.recordPlay({ turn: 2, cardId: "EDR_840t1", name: "EDR_840t1" });
    col.recordPlay({ turn: 2, cardId: "CS2_029", name: "火球术" });
    col.recordPlay({ turn: 2, cardId: "EDR_820b", name: "EDR_820b" });
    const game = col.buildGame({ result: "win", fingerprint: "derived-name-test", turns: 2 });
    const pts = extractTurningPoints(game);
    ok(pts.length >= 1, "应提取到转折回合");
    const plays = pts[0].myPlays.join("、");
    ok(plays.includes("飞龙之眠（抉择）"), `应含抉择主卡名: ${plays}`);
    ok(plays.includes("恐怖收割（衍生）"), `应含衍生物主卡名: ${plays}`);
    ok(plays.includes("火球术"), `精确命中应保持不变: ${plays}`);
    ok(!/EDR_820a|EDR_820b|EDR_840t1/.test(plays), `不应裸露英文 ID: ${plays}`);
    const prompt = buildHindsightPrompt(game, pts);
    ok(prompt.includes("飞龙之眠（抉择）") && !prompt.includes("EDR_820a"), "复盘 prompt 不应裸露英文 ID");
  } finally {
    openDb.setOpenDbIndex(null);
  }
  console.log("  [107] derived-card-name-fallback OK");
};
