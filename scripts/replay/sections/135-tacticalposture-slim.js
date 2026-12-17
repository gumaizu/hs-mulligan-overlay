"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const tp = require("../../../src/core/tacticalPosture");
const tph = require("../../../src/core/tacticalPostureHelpers");

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;

function testGuards() {
  const tpPath = path.join(ROOT, "src/core/tacticalPosture.js");
  const tphPath = path.join(ROOT, "src/core/tacticalPostureHelpers.js");
  const tpSize = fs.statSync(tpPath).size;
  const tphSize = fs.statSync(tphPath).size;
  const selfSize = fs.statSync(__filename).size;
  assert(tpSize <= 13000, `tacticalPosture.js size ${tpSize} > 13000`);
  assert(tphSize <= 5500, `tacticalPostureHelpers.js size ${tphSize} > 5500`);
  assert(selfSize <= 3500, `section 135 size ${selfSize} > 3500`);

  const allSrc = fs.readFileSync(tpPath, "utf8") + "\n" + fs.readFileSync(tphPath, "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(allSrc), "zero electron dependency");

  assert(tp.effectiveHp === tph.effectiveHp && tp.nextMana === tph.nextMana);
  assert(tp.POSTURE_LABEL === tph.POSTURE_LABEL && tp.MY_HP_DANGER === tph.MY_HP_DANGER);
  assert(typeof tp.derivePosture === "function" && typeof tp.deriveBeatdown === "function");
  assert(typeof tp.buildKeyTurnWarning === "function" && typeof tp.attachPosture === "function");
}

function testHelpers() {
  eq(tph.toNum("12"), 12);
  eq(tph.toNum("bad", 5), 5);
  eq(tph.effectiveHp({ hp: 18, armor: 7 }), 25);
  eq(tph.effectiveHp(null), 0);

  eq(tph.nextMana({ mana: { max: 4, avail: 2 } }, "me"), 5);
  eq(tph.nextMana({ mana: { max: 4, oppMax: 6 } }, "opp"), 7);
  eq(tph.nextMana({ mana: { max: 10, oppMax: 10 } }, "opp"), 10);

  eq(tph.normalizeSpeed("aggro"), "aggro");
  eq(tph.normalizeSpeed("unknown"), "tempo");

  const agg = tph.scoreBeatdown({ mySpeed: "aggro", oppSpeed: "control", myHp: 30, oppHp: 20 });
  eq(agg.role, tph.ROLE_AGGRESSOR);
  assert(agg.score >= 3, `aggro vs control + hp lead score=${agg.score}`);

  const def = tph.scoreBeatdown({ mySpeed: "combo", oppSpeed: "aggro", myHp: 8, oppHp: 28, oppAtk: 10 });
  eq(def.role, tph.ROLE_DEFENDER);
  assert(def.score <= -4, `combo vs aggro + lethal threat score=${def.score}`);

  const even = tph.scoreBeatdown({ mySpeed: "tempo", oppSpeed: "tempo", myHp: 25, oppHp: 25 });
  eq(even.role, tph.ROLE_EVEN);

  const bd = tp.deriveBeatdown({
    boardSnapshot: {
      active: true,
      me: { hp: 30, armor: 0, handCount: 5, minions: [{ atk: 6 }] },
      opp: { hp: 15, armor: 0, handCount: 2, minions: [] },
    },
    mySpeed: "aggro",
    oppSpeed: "control",
  });
  eq(bd.role, tph.ROLE_AGGRESSOR);
  assert(tp.buildBeatdownLine(bd).includes("进攻方"));

  assert(tph.matchClassKeyTurn("法师", 6).includes("烈焰风暴"));
  assert(tph.matchClassKeyTurn("法师", 7).includes("炎爆"));
  eq(tph.matchClassKeyTurn("法师", 5), "");
  eq(tph.matchClassKeyTurn("未知职业", 10), "");
}

module.exports = async function section135() {
  console.log("\n=== 135. tacticalPosture slim ===");
  testGuards();
  testHelpers();
  console.log("  [PASS] tacticalPosture <= 13KB + tacticalPostureHelpers <= 5.5KB + helpers ok");
};
