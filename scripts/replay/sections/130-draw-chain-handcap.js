"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { analyzeDrawChainOuts: A } = require("../../../src/core/drawChainAdvisor");
const eq = assert.strictEqual;
const ok = assert.ok;

const idx = new Map([
  ["DR1", ["抽一", 1, "抽一张牌"]],
  ["DR2", ["抽二", 2, "抽两张牌"]],
  ["DR3", ["抽三", 3, "抽三张牌"]],
]);
const deck = {
  remainingTotal: 10,
  cards: [
    { cardId: "B1", name: "火球术", text: "造成3点伤害", remainCopies: 2 },
  ],
};
const fill = (n) => Array.from({ length: n }, (_, i) => ({ cardId: "F" + i, cost: 1 }));
const run = (hand, o = {}, meExtra = {}) =>
  A({ me: { hand, ...meExtra } }, { myDeck: deck, cardTextIndex: idx, ...o });

function testSize() {
  const bytes = fs.statSync(path.join(__dirname, "../../../src/core/drawChainAdvisor.js")).size;
  ok(bytes <= 5500, `drawChainAdvisor.js 须 <= 5500 B（兼容 122 节），实际 ${bytes} B`);
  ok(bytes <= 5800);
}

function testDefaultAndExtendedCaps() {
  // 默认 10 张上限
  const def = run([...fill(9), { cardId: "DR2", cost: 2 }]);
  eq(def.maxHandSize, 10);
  eq(def.extraDraws, 1);
  eq(def.millRisk, true);
  eq(def.chainedPct, 37.8);

  // maxHandSize = 11（如音响扩音机）
  const cap11At10 = run([...fill(9), { cardId: "DR2", cost: 2 }], { maxHandSize: 11 });
  eq(cap11At10.maxHandSize, 11);
  eq(cap11At10.extraDraws, 2);
  eq(cap11At10.millRisk, false);
  eq(cap11At10.chainedPct, 53.3);
  ok(!cap11At10.summary.includes("防爆上限"));

  const cap11At11 = run([...fill(10), { cardId: "DR2", cost: 2 }], { maxHandSize: 11 });
  eq(cap11At11.extraDraws, 1);
  eq(cap11At11.millRisk, true);

  // maxHandSize = 12（如瓦迪瑞斯）
  const cap12At10 = run([...fill(9), { cardId: "DR3", cost: 3 }], { maxHandSize: 12 });
  eq(cap12At10.maxHandSize, 12);
  eq(cap12At10.extraDraws, 3);
  eq(cap12At10.millRisk, false);

  const cap12At11 = run([...fill(10), { cardId: "DR2", cost: 2 }], { maxHandSize: 12 });
  eq(cap12At11.extraDraws, 2);
  eq(cap12At11.millRisk, false);

  const cap12At12 = run([...fill(11), { cardId: "DR2", cost: 2 }], { maxHandSize: 12 });
  eq(cap12At12.extraDraws, 1);
  eq(cap12At12.millRisk, true);
}

function testPrecedenceAndClamping() {
  // state.me.maxHandSize 回退 & opts.maxHandSize 优先
  const fromState = run([...fill(9), { cardId: "DR3", cost: 3 }], {}, { maxHandSize: 12 });
  eq(fromState.maxHandSize, 12);
  eq(fromState.extraDraws, 3);

  const optWins = run(
    [...fill(9), { cardId: "DR3", cost: 3 }],
    { maxHandSize: 11 },
    { maxHandSize: 12 }
  );
  eq(optWins.maxHandSize, 11);
  eq(optWins.extraDraws, 2);
  eq(optWins.millRisk, true);

  // 合法范围钳制 10~12 与字符串/小数规范化
  for (const low of [9, 0, -5]) {
    eq(run([{ cardId: "DR1", cost: 1 }], { maxHandSize: low }).maxHandSize, 10);
  }
  for (const high of [13, 20, 99]) {
    eq(run([{ cardId: "DR1", cost: 1 }], { maxHandSize: high }).maxHandSize, 12);
  }
  eq(run([{ cardId: "DR1", cost: 1 }], { maxHandSize: "11" }).maxHandSize, 11);
  eq(run([{ cardId: "DR1", cost: 1 }], { maxHandSize: 11.8 }).maxHandSize, 11);

  // 非法值回退到 state 或 10 且不抛错
  for (const bad of [null, "", "   ", "bad", NaN, Infinity, -Infinity, true, false, {}]) {
    eq(run([{ cardId: "DR1", cost: 1 }], { maxHandSize: bad }).maxHandSize, 10);
    eq(run([{ cardId: "DR1", cost: 1 }], { maxHandSize: bad }, { maxHandSize: 12 }).maxHandSize, 12);
  }

  // throwing getter 不抛错且安全降级
  const badOpts = { myDeck: deck, cardTextIndex: idx };
  Object.defineProperty(badOpts, "maxHandSize", { get() { throw new Error("boom"); } });
  let r;
  assert.doesNotThrow(() => { r = A({ me: { hand: [{ cardId: "DR1", cost: 1 }] } }, badOpts); });
  eq(r.summary, "");
  eq(r.maxHandSize, 10);
}

module.exports = async function section130() {
  console.log("\n=== 130. drawChainAdvisor maxHandSize (10~12) 上限扩展 ===");
  testSize();
  testDefaultAndExtendedCaps();
  testPrecedenceAndClamping();
  console.log("  [130] draw-chain-handcap OK");
};
