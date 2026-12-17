"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");

const R = (p) => require(`../../../src/${p}`);
const cch = R("main/coachControllerHelpers"), { CoachController } = R("main/coachController");
const pvh = R("core/parserViewsHelpers"), { parserViewMethods } = R("core/parserViews");
const sah = R("core/slotAdvisorHelpers"), sa = R("core/slotAdvisor");
const cph = R("core/choiceParserHelpers"), { choiceMethods } = R("core/choiceParser");

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;

const CAPS = [
  ["main/coachController", 13500], ["main/coachControllerHelpers", 4500],
  ["core/parserViews", 13500], ["core/parserViewsHelpers", 4500],
  ["core/slotAdvisor", 13500], ["core/slotAdvisorHelpers", 4500],
  ["core/choiceParser", 13500], ["core/choiceParserHelpers", 4500],
];

function testGuards() {
  for (const [sub, cap] of CAPS) {
    const abs = path.join(ROOT, `src/${sub}.js`), sz = fs.statSync(abs).size;
    assert(sz <= cap, `${sub} (${sz}) > ${cap}`);
    const src = fs.readFileSync(abs, "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src) && !/\bnew\s+BrowserWindow\b/.test(src), `${sub} electron`);
  }
  assert(fs.statSync(__filename).size <= 4000, "section 138 <= 4000 B");
  for (const k of ["formatImpact", "impactTone", "cardStatsTieBreak", "formatDrawnImpactTag", "DISCOVER_COUNT", "DISCOVER_WINRATE_MIN_N"]) eq(sa[k], sah[k]);
  assert(typeof CoachController.prototype.onBoardUpdate === "function" && typeof parserViewMethods.getBoardState === "function" && typeof choiceMethods._handleEntityChoices === "function");
}

function testPureHelpers() {
  const cfg = cch.normalizeCoachConfig({ aiCoachEnabled: false, aiCoachModel: " qwen " }, {});
  eq(cfg.enabled, false); eq(cfg.model, "qwen");
  eq(cch.resolveActiveEngine({ provider: "gemini" }, true), "gemini");
  eq(cch.resolveActiveEngine({ provider: "gemini" }, false), "ollama");
  const l = cch.buildLethalReadyState("s1", cfg, { steps: ["a"], totalDamage: 12, remainingMana: 1 });
  eq(l.lethal, true); assert(l.reason.includes("12伤"));
  const c = new Map();
  cch.putBoundedCache(c, "a", 1, 2); cch.putBoundedCache(c, "b", 2, 2); cch.putBoundedCache(c, "c", 3, 2);
  eq(c.has("a"), false); eq(c.get("c"), 3);

  eq(pvh.extractManaState({ resources: 5, tempResources: 1, resourcesUsed: 2, overloadLocked: 1 }).availableMana, 3);
  eq(pvh.isSpellPowerCarrier({ cardType: "MINION", spellPower: 1 }), true);
  eq(pvh.isSpellPowerCarrier({ cardType: "SPELL", spellPower: 1 }), false);
  const m = { id: 9 }; pvh.applyDormantOverlay(m, { id: 9, dormantTurns: 0 }, new Map([[9, 2]]));
  eq(m.dormant, true); eq(m.dormantTurns, 2);

  eq(sah.toNum("-"), null); eq(sah.formatImpact(1.25), "+1.3%"); eq(sah.impactTone(-0.5), "down");
  eq(sah.cardStatsTieBreak({ drawnImpact: 20 }), sah.DRAW_TIEBREAK_MAX);
  eq(sah.formatDrawnImpactTag({ drawnImpact: 2.5 }), "+2.5%抽到");
  eq(sah.formatMulliganRef({ oppOverride: { direction: "keep", impact: 3 } }), "对位留 +3.0%");
  eq(sah.formatDiscoverStatFields({ games: 50, winrate: 54.4, impact: 2 }).discoverLabel, "发现 54%·50");
  eq(sah.formatRecommendReason({ lethalTag: "[斩杀]", reason: "直伤" }), "[斩杀]直伤");

  eq(cph.parseChoiceHeaderLine("id=7 Player=Me TaskList=0 ChoiceType=GENERAL CountMin=1 CountMax=1").choiceId, 7);
  eq(cph.isChoicesHideLine("  HideChosen=TRUE"), true);
  const cand = cph.normalizeChoiceCandidate(cph.parseChoiceEntityLine("  Entities[0]=[entityName=火球 id=12 zone=SETASIDE zonePos=0 cardId=CS2_029 player=1]"), null, 1);
  eq(cand.card.cardId, "CS2_029"); eq(cand.card.zonePos, 1);
  eq(cph.buildDiscoverSourcePayload({ sourceEntityId: 9, sourceCardId: "TLC_442" }).sourceCardId, "TLC_442");
}

module.exports = async function section138() {
  console.log("\n=== 138. src slimming batch 4 ===");
  testGuards();
  testPureHelpers();
  console.log("  [PASS] batch-4 size caps + zero Electron + helpers ok");
};
