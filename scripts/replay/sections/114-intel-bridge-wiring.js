"use strict";
// 114. 情报桥接实战接线：opts/overlayIntel 上下文统一 + 保命/抽牌 guard 触发 + freePlan 透传。
const fs = require("fs"), path = require("path"), assert = require("assert");
const B = require("../../../src/core/decisionIntelBridge");
const { buildFreePlanPrompt } = require("../../../src/core/freePlan");
const runner = require("../index");
const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual, ok = assert.ok;
const card = (text, id = "X", extra = {}) => ({ cardId: id, text, remainCopies: 1, ...extra });
const state = (me = {}, opp = {}, extra = {}) => ({
  me: { hp: 30, armor: 0, hand: [], minions: [], mana: { avail: 10 }, ...me },
  opp: { hp: 30, atk: 0, armor: 0, minions: [], ...opp },
  ...extra,
});

function testSizes() {
  const own = path.relative(ROOT, __filename).replace(/\\/g, "/");
  for (const [rel, max] of [
    ["src/core/decisionIntelBridge.js", 9500],
    ["src/core/aiCoach.js", 19500],
    [own, 6500],
  ]) {
    const n = fs.statSync(path.join(ROOT, rel)).size;
    ok(n <= max, `${rel} ${n}>${max}`);
  }
  ok(runner.listSections().some((f) => f.startsWith("114-")), "114 not discovered");
}

// ① overlayIntel 为空、opts 只给 { state }：明牌叫杀触发 survivalGuard。
function testSurvivalFromOptsState() {
  const doomed = state({ hp: 12 }, { minions: [{ atk: 8, hp: 8 }, { atk: 6, hp: 6 }] });
  const out = B.formatCoachContextSnippet(null, [], { state: doomed });
  ok(out.includes("【明牌叫杀警戒】"), "opts.state 应触发保命: " + out);
  ok(out.includes("14") && out.includes("12"), "伤害/血量口径");
  // 同一 state 塞进 overlayIntel 也应触发（回退读取）。
  const viaIntel = B.formatCoachContextSnippet({ state: doomed }, [], {});
  ok(viaIntel.includes("【明牌叫杀警戒】"), "overlayIntel.state 应触发保命: " + viaIntel);
}

// ② overlayIntel 为空、opts 给 { state, myDeck, cardTextIndex }：分类 Outs + 疲劳都触发。
function testDrawOutsFromOpts() {
  const ti = new Map([["DEF6", ["治疗术", 1, "恢复4点生命值"]]]);
  const myDeck = {
    remainingTotal: 8,
    cards: [card("造成3点伤害"), card("造成4点伤害"), card("造成5点伤害"), { cardId: "DEF6", remainCopies: 1 }, card("白板随从")],
  };
  const normal = state({}, { deckCount: 20 });
  const out = B.formatCoachContextSnippet(null, [], { state: normal, myDeck, cardTextIndex: ti });
  ok(out.includes("抽牌Outs(剩8张)") && out.includes("直伤3张"), "分类 Outs 注入: " + out);
  ok(out.includes("保命1张"), "分类 Outs 含保命: " + out);
  // 疲劳：myDeck.remainingTotal<=3 触发我方疲劳倒计时。
  const thinDeck = { remainingTotal: 2, cards: [card("造成3点伤害")] };
  const fatigue = B.formatCoachContextSnippet(null, [], { state: normal, myDeck: thinDeck, cardTextIndex: ti });
  ok(fatigue.includes("下次疲劳伤1"), "疲劳注入: " + fatigue);
  // 逆向：字段全塞 overlayIntel、opts 为空，同样触发。
  const viaIntel = B.formatCoachContextSnippet({ state: normal, myDeck, cardTextIndex: ti }, [], {});
  ok(viaIntel.includes("抽牌Outs(剩8张)"), "overlayIntel 回退触发: " + viaIntel);
}

// ③ 信息缺失 / 安全局面：干净、不误报、不抛错。
function testSafeAndMissing() {
  const thick = state({ deckCount: 20 }, { deckCount: 20 });
  const clean = B.formatCoachContextSnippet(null, [], { state: thick });
  ok(!clean.includes("抽牌Outs") && !clean.includes("疲劳") && !clean.includes("叫杀"), "厚牌库安全局面干净: " + clean);
  ok(clean.includes(B.COACH_SYNERGY_GUARD_RULE), "guard rule 保留");
  eq(B.formatCoachContextSnippet(null, []), B.COACH_SYNERGY_GUARD_RULE, "无任何上下文保持原输出");
  for (const bad of [null, undefined, 5, "x", {}, []]) {
    let r;
    assert.doesNotThrow(() => { r = B.formatCoachContextSnippet(bad, bad, bad); }, "脏输入不抛错");
    ok(typeof r === "string", "脏输入返回字符串");
  }
  // opts 里有 myDeck 但 state 缺失 → guard 不触发，不抛错。
  let r;
  assert.doesNotThrow(() => { r = B.formatCoachContextSnippet(null, [], { myDeck: { remainingTotal: 8, cards: [] } }); });
  ok(!r.includes("抽牌Outs"), "无 state 不出 Outs");
}

// ④ freePlan 调用路径：extraContext.myDeck 透传进 prompt，不抛错且命中 Outs。
function testFreePlanPath() {
  const myDeck = { remainingTotal: 8, cards: [card("造成3点伤害"), card("造成4点伤害"), card("造成5点伤害")] };
  const boardSnapshot = {
    displayTurn: 3, isMyTurn: true, active: true,
    mana: { avail: 3, max: 3 },
    me: { hp: 30, armor: 0, hand: [], minions: [], deckCount: 8 },
    opp: { hp: 30, armor: 0, minions: [], deckCount: 20 },
  };
  let prompt = "";
  assert.doesNotThrow(() => {
    // 实战链路：freePlanCoach 把 myDeck 装在 turnIntelligence 里透传。
    prompt = buildFreePlanPrompt({
      boardSnapshot,
      extraContext: { overlayIntel: null, turnIntelligence: { myDeck }, cardTextIndex: new Map() },
    });
  }, "freePlan 透传不抛错");
  ok(typeof prompt === "string" && prompt.length > 0, "prompt 非空");
  ok(prompt.includes("抽牌Outs(剩8张)"), "turnIntelligence.myDeck 命中分类 Outs: " + prompt.slice(0, 400));
  // 直接 myDeck 字段同样兼容。
  const direct = buildFreePlanPrompt({ boardSnapshot, extraContext: { myDeck, cardTextIndex: new Map() } });
  ok(direct.includes("抽牌Outs(剩8张)"), "直接 myDeck 字段命中分类 Outs");
  ok(!prompt.includes("明牌叫杀警戒"), "安全局面 freePlan 无误报保命");
}

module.exports = async function section114() {
  console.log("\n=== 114. 情报桥接实战接线 ===");
  testSizes(); testSurvivalFromOptsState(); testDrawOutsFromOpts(); testSafeAndMissing(); testFreePlanPath();
  console.log("  [114] intel-bridge-wiring OK");
};
