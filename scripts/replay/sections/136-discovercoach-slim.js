"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const dc = require("../../../src/core/discoverCoach");
const dcf = require("../../../src/core/discoverCoachFormat");

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;

function testGuards() {
  const dcP = path.join(ROOT, "src/core/discoverCoach.js");
  const dcfP = path.join(ROOT, "src/core/discoverCoachFormat.js");
  assert(fs.statSync(dcP).size <= 13000 && fs.statSync(dcfP).size <= 5500, "core size");
  assert(fs.statSync(__filename).size <= 3500, "section 136 <= 3500 B");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(dcP, "utf8") + "\n" + fs.readFileSync(dcfP, "utf8")), "no electron");
  assert(dc.parseDiscoverResponse === dcf.parseDiscoverResponse && dc.MAX_EFFECT_CHARS === dcf.MAX_EFFECT_CHARS);
  assert(typeof dc.stripCardText === "function" && typeof dc.buildDiscoverSchema === "function");
  assert(typeof dc.enrichDiscoverCandidates === "function" && typeof dc.buildDiscoverPrompt === "function");
}

function testFormatters() {
  const deck = { 发现牌胜率: [
    { 卡牌ID: "L", 发现次数: 20, "发现胜率(%)": 60, "胜率增益(%)": 5 },
    { 卡牌ID: "M", 发现次数: 120, "发现胜率(%)": 55.6, "胜率增益(%)": 4 },
    { 卡牌ID: "H", 发现次数: 350, "发现胜率(%)": 58.4, "胜率增益(%)": 3.2 },
  ] };
  eq(dcf.lookupDeckDiscoverRate("L", deck), null);
  const mid = dcf.lookupDeckDiscoverRate("M", deck), high = dcf.lookupDeckDiscoverRate("H", deck);
  assert(mid && mid.winrate === 56 && mid.impact === null && high && high.winrate === 58 && high.impact === 3.2);
  eq(dcf.formatDiscoverRate(mid), "发现56%");
  assert(dcf.formatDiscoverRate(high).includes("发现58%"));

  eq(dcf.buildSynthesizedEffect({}), "通用牌");
  const syn = dcf.buildSynthesizedEffect({ entity: { atk: 3, health: 4, taunt: true, spellPower: 1 }, meta: { isDamage: true }, stats: mid });
  assert(syn.includes("直伤") && syn.includes("3/4") && syn.includes("嘲讽") && syn.includes("法强+1"));

  eq(dcf.formatBriefBoard([]), "空(无随从)");
  const bd = dcf.formatBriefBoard([{ atk: 1, hp: 2, taunt: true }, { atk: 2, hp: 3 }, { atk: 3, hp: 3 }, { atk: 4, hp: 4 }, { atk: 5, hp: 5 }, { atk: 6, hp: 6 }]);
  assert(bd.startsWith("1/2盾,2/3") && bd.endsWith("+1"));

  eq(dcf.formatHandList([]), "无");
  eq(dcf.formatHandList([{ name: "A", cost: 0 }, { name: "B", cost: 4 }], 1), "A(0费) 等2张");
  eq(dcf.buildSourceLine({ sourceCardId: "C1", sourceEntityName: "源" }, new Map([["C1", "抽牌"]])), "【发现来源】源：抽牌");

  const p = dcf.parseDiscoverResponse('```json\n{"pick":2,"reason":"30字内一句大白话"}\n```', { candidateCount: 3, candidates: [{ name: "A" }, { name: "B" }] });
  assert(p && p.pick === 2 && p.cardName === "B" && p.reason === "");
  eq(dcf.parseDiscoverResponse('{"pick":4,"reason":"x"}', { candidateCount: 3 }), null);
  const eo = dcf.parseDiscoverResponse('{"pick":1,"reason":"解场稳血"}', { candidateCount: 3, candidates: [{ name: "A" }], boardSnapshot: { opp: { minions: [] } } });
  assert(eo && eo.pick === 1 && eo.reason === "");
}

module.exports = async function section136() {
  console.log("\n=== 136. discoverCoach slim ===");
  testGuards();
  testFormatters();
  console.log("  [PASS] discoverCoach <= 13KB + discoverCoachFormat <= 5.5KB + format ok");
};
