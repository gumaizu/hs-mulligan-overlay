"use strict";
// 115. aiCoach full 模式 myDeck 透传：turnIntelligence.myDeck → drawOutsAdvisor 分类抽牌 Outs。
const fs = require("fs"), path = require("path"), assert = require("assert");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { planCoachRequest, MODE_FULL } = require("../../../src/main/coachDispatch");
const runner = require("../index");
const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual, ok = assert.ok;
const card = (text, id = "X", extra = {}) => ({ cardId: id, text, remainCopies: 1, ...extra });
const TI = new Map([["DEF6", ["治疗术", 1, "恢复4点生命值"]]]);
const MY_DECK = {
  remainingTotal: 8,
  cards: [card("造成3点伤害"), card("造成4点伤害"), card("造成5点伤害"), { cardId: "DEF6", remainCopies: 1 }, card("白板随从")],
};
// 安全盘面：无叫杀威胁、双牌库厚、无疲劳 → 除 Outs 外不该冒噪声。
const safeSnap = () => ({
  active: true, isMyTurn: true, displayTurn: 3, turn: 3,
  mana: { avail: 3, max: 10 },
  me: { hp: 30, armor: 0, hand: [], handCount: 0, minions: [], locations: [], deckCount: 20 },
  opp: { classZh: "法师", hp: 30, armor: 0, atk: 0, handCount: 0, minions: [], deckCount: 20 },
});
const TAC = { hasLethal: false }; // 无 playSuggestion.steps → buildFallbackSteps 为空，不短路，进 full

function testSizes() {
  const own = path.relative(ROOT, __filename).replace(/\\/g, "/");
  for (const [rel, max] of [["src/core/aiCoach.js", 19500], [own, 5000]]) {
    const n = fs.statSync(path.join(ROOT, rel)).size;
    ok(n <= max, `${rel} ${n}>${max}`);
  }
  ok(runner.listSections().some((f) => f.startsWith("115-")), "115 not discovered");
}

// ① buildCoachPrompt 直接传 myDeck + cardTextIndex → 输出分类 Outs。
function testDirectBuild() {
  let prompt = "";
  assert.doesNotThrow(() => {
    prompt = buildCoachPrompt({ boardSnapshot: safeSnap(), tactical: TAC, myDeck: MY_DECK, cardTextIndex: TI });
  }, "带 myDeck 不抛错");
  ok(prompt.includes("抽牌Outs(剩8张)") && prompt.includes("直伤3张"), "分类 Outs 注入: " + prompt.slice(0, 300));
  ok(prompt.includes("保命1张"), "DEF6 经索引命中保命分类: " + prompt.slice(0, 300));
}

// ② 实战 full 链路：ctx.turnIntelligence.myDeck 解包后透传给 buildCoachPrompt。
function testDispatchWiring() {
  const plan = planCoachRequest({
    ctx: { boardSnapshot: safeSnap(), tactical: TAC, turnIntelligence: { myDeck: MY_DECK }, cardTextIndex: TI },
  });
  eq(plan.mode, MODE_FULL, "无分歧 + 无落步骤应进 full 模式");
  ok(plan.prompt.includes("抽牌Outs(剩8张)"), "turnIntelligence.myDeck 透传命中 Outs: " + plan.prompt.slice(0, 300));
  // 顶层 myDeck 字段同样兼容。
  const direct = planCoachRequest({ ctx: { boardSnapshot: safeSnap(), tactical: TAC, myDeck: MY_DECK, cardTextIndex: TI } });
  ok(direct.prompt.includes("抽牌Outs(剩8张)"), "顶层 myDeck 字段命中 Outs");
}

// ③ 不传 myDeck：不抛错；厚牌库安全局面不输出 Outs / 疲劳噪声。
function testNoMyDeckSafe() {
  let prompt = "";
  assert.doesNotThrow(() => {
    prompt = buildCoachPrompt({ boardSnapshot: safeSnap(), tactical: TAC, cardTextIndex: TI });
  }, "不传 myDeck 不抛错");
  ok(!prompt.includes("抽牌Outs") && !prompt.includes("疲劳"), "无 myDeck 安全局面无 Outs/疲劳噪声: " + prompt.slice(0, 300));
  const plan = planCoachRequest({ ctx: { boardSnapshot: safeSnap(), tactical: TAC, cardTextIndex: TI } });
  ok(!plan.prompt.includes("抽牌Outs"), "dispatch 无 myDeck 同样无噪声");
}

module.exports = async function section115() {
  console.log("\n=== 115. aiCoach myDeck 透传 ===");
  testSizes(); testDirectBuild(); testDispatchWiring(); testNoMyDeckSafe();
  console.log("  [115] aicoach-mydeck-wiring OK");
};
