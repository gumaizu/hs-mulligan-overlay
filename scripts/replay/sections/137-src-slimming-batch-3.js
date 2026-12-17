"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");

const th = require("../../../src/renderer/trackerHelpers");
const ctc = require("../../../src/core/cardTextClean");
const cti = require("../../../src/core/cardTextIndex");
const cch = require("../../../src/core/coachContextHelpers");
const cc = require("../../../src/core/coachContext");
const dsr = require("../../../src/core/discoverScorerRules");
const ds = require("../../../src/core/discoverScorer");

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;

const SIZE_LIMITS = [
  ["src/renderer/tracker.js", 14000], ["src/renderer/trackerHelpers.js", 4500],
  ["src/core/cardTextIndex.js", 13500], ["src/core/cardTextClean.js", 5000],
  ["src/core/coachContext.js", 13500], ["src/core/coachContextHelpers.js", 4500],
  ["src/core/discoverScorer.js", 13500], ["src/core/discoverScorerRules.js", 4500],
];

function testGuards() {
  for (const [rel, cap] of SIZE_LIMITS) {
    const abs = path.join(ROOT, rel);
    const sz = fs.statSync(abs).size;
    assert(sz <= cap, `${rel} (${sz}) > ${cap}`);
    const src = fs.readFileSync(abs, "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src) && !/\bnew\s+BrowserWindow\b/.test(src), `${rel} electron`);
  }
  assert(fs.statSync(__filename).size <= 4000, "section 137 <= 4000 B");
  const html = fs.readFileSync(path.join(ROOT, "src/renderer/tracker.html"), "utf8");
  const iH = html.indexOf("./trackerHelpers.js"), iM = html.indexOf("./tracker.js");
  assert(iH > 0 && iH < iM, "tracker.html order");
  assert(cti.buildCardTextMap === ctc.buildCardTextMap && cc.stripCardText === ctc.stripCardText);
  assert(cc.MAX_HAND_EFFECT_CHARS === ctc.MAX_HAND_EFFECT_CHARS && cc.clipText === cch.clipText);
  assert(cc.trimNatural === cch.trimNatural && cc.protectCommasInNames === cch.protectCommasInNames);
  assert(cc.isSuspiciousOrder === cch.isSuspiciousOrder && ds.WEIGHTS === dsr.WEIGHTS);
  assert(ds.LETHAL_SCORE === dsr.LETHAL_SCORE && ds.SITUATION_DEFEND === dsr.SITUATION_DEFEND);
  assert(ds.SITUATION_EVEN === dsr.SITUATION_EVEN);
}

function testPureHelpers() {
  eq(th.buildSecretsHtml({ active: [], triggered: [] }), "");
  const s = th.buildSecretsHtml({
    active: [{ classZh: "法", cost: 3, source: "deck", candidates: [{ name: "法反" }], hiddenCount: 1 }],
    triggered: [{ name: "异议" }],
  });
  assert(s.includes("法反") && s.includes("+1") && s.includes("已触发"));
  assert(th.buildOppHandBarHtml([{ isCoin: true }], 1).includes("奥秘 1"));
  assert(th.formatOppSummaryHtml({ handCount: 3, deckCount: 20, handSeries: [{ hand: 4 }, { hand: 3 }] }).includes("4→3"));
  eq(th.formatPlayerSummary({ deckCount: 10, draw1Prob: 20, draw2Prob: 38.9 }), "剩 10 张 · 1张 20.0% · 2张 38.9%");
  eq(ctc.stripCardText("战吼：&抽牌~GAMEPLAY ASPROXY CORE X1"), "战吼：抽牌");
  eq(ctc.normalizeCardType("MINION"), "M");
  eq(ctc.buildExtraNames([{ id: "E1", name: " 衍生 ", type: "SPELL", collectible: false, text: "抽" }]).get("E1"), "衍生");
  eq(cch.clipText("a\nb\nc", 4), "a\nb…");
  eq(cch.isPlaceholderReason("22字内一句大白话"), true);
  eq(cch.isSuspiciousOrder("1-2-3", "1-2-3", []), true);
  const p = cch.protectCommasInNames("打出 伊瑟拉，翡翠", ["伊瑟拉，翡翠"]);
  assert(!p.includes("，") && cch.restoreProtectedCommas(p) === "打出 伊瑟拉，翡翠");
  eq(dsr.toCost("?"), null);
  eq(dsr.toCost(3), 3);
  eq(dsr.hasOnCurveCard([{ cost: 4 }], 5), true);
  eq(dsr.isTrueSaveFor("恢复5点生命。", 8), false);
  eq(dsr.isTrueSaveFor("恢复8点生命。", 8), true);
  eq(dsr.buildReason({ lethal: false, bestTag: "SURVIVE" }, 3, dsr.SITUATION_DEFEND), "3费回血脱斩杀");
}

module.exports = async function section137() {
  console.log("\n=== 137. src slimming batch 3 ===");
  testGuards();
  testPureHelpers();
  console.log("  [PASS] batch-3 size caps + zero Electron + helpers ok");
};
