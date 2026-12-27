"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const { assessSurvivalThreat } = require("../../../src/core/survivalGuard");
const bridge = require("../../../src/core/decisionIntelBridge");
const { auditCoachPlan } = require("../../../src/core/coachPlanGuard");
const openDb = require("../../../src/core/openCardDb");
const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual, ok = assert.ok, deep = assert.deepStrictEqual;
function snap({ hp = 30, armor = 0, mana = 10, hand = [], taunts = [], oppMinions = [], oppAtk = 0, weapon = null } = {}) {
  return {
    mana: { avail: mana, max: mana },
    me: { hp, armor, hand, minions: taunts, mana: { avail: mana } },
    opp: { hp: 30, atk: oppAtk, weapon, minions: oppMinions },
  };
}
const assess = (v) => assessSurvivalThreat(snap(v));
function testBasics() {
  for (const [rel, max] of [
    ["src/core/survivalGuard.js", 6500],
    ["src/core/decisionIntelBridge.js", 9500],
    ["src/core/coachPlanGuard.js", 7500],
    [path.relative(ROOT, __filename).replace(/\\/g, "/"), 7000],
  ]) {
    const n = fs.statSync(path.join(ROOT, rel)).size;
    ok(n <= max, `${rel} ${n} > ${max}`);
  }
  ok(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(path.join(ROOT, "src/core/survivalGuard.js"), "utf8")), "core 禁 electron");
  ok(require("../index").listSections().some((f) => f.startsWith("110-")), "110 未发现");
}
function testThreatAndWindfury() {
  let r = assess({ hp: 12, oppMinions: [{ atk: 8, hp: 8 }, { atk: 6, hp: 6 }] });
  eq(r.isThreatened, true);
  eq(r.incomingDamage, 14);
  eq(r.myEhp, 12);
  ok(r.summary.includes("【明牌叫杀警戒】") && r.summary.includes("14") && r.summary.includes("12"));
  r = assess({ hp: 10, armor: 2, oppMinions: [{ atk: 12, hp: 12 }] });
  eq(r.myEhp, 12);
  eq(r.isThreatened, true);
  r = assess({ hp: 12, oppMinions: [{ atk: 8, hp: 8 }, { atk: 6, hp: 6, frozen: true }] });
  eq(r.incomingDamage, 8);
  eq(r.isThreatened, false);
  r = assess({ hp: 5, oppMinions: [{ atk: 2, hp: 2 }], oppAtk: 2, weapon: { atk: 1, durability: 2 } });
  eq(r.incomingDamage, 4, "英雄面板含武器");
  eq(r.isThreatened, false);
  r = assess({ hp: 10, oppMinions: [{ atk: 5, hp: 5, windfury: true }] });
  eq(r.incomingDamage, 10);
  eq(r.isThreatened, true);
  r = assess({ hp: 12, oppMinions: [{ atk: 3, hp: 3, megaWindfury: true }] });
  eq(r.incomingDamage, 12);
  eq(r.isThreatened, true);
  r = assess({ hp: 15, oppMinions: [{ atk: 5, hp: 5, windfury: 1 }] });
  eq(r.incomingDamage, 10);
  eq(r.isThreatened, false);
}
function testTauntWall() {
  let r = assess({ hp: 10, oppMinions: [{ atk: 8, hp: 5 }], taunts: [{ taunt: true, hp: 8, atk: 1 }] });
  eq(r.tauntAbsorb, 8);
  eq(r.isThreatened, false);
  r = assess({ hp: 8, oppMinions: [{ atk: 6, hp: 6 }, { atk: 6, hp: 6 }], taunts: [{ taunt: true, hp: 2, shield: true }] });
  eq(r.tauntAbsorb, 8);
  eq(r.isThreatened, false);
  r = assess({ hp: 8, oppMinions: [{ atk: 8, hp: 8 }], taunts: [{ hp: 5, atk: 2 }] });
  eq(r.tauntAbsorb, 0);
  eq(r.isThreatened, true);
  r = assess({ hp: 8, oppMinions: [{ atk: 8, hp: 8 }], taunts: [{ taunt: true, hp: 5, stealth: true }, { taunt: true, hp: 5, dormant: true }] });
  eq(r.tauntAbsorb, 0);
  eq(r.isThreatened, true);
  r = assess({ hp: 8, oppMinions: [{ atk: 1, hp: 1 }, { atk: 10, hp: 10 }], taunts: [{ taunt: true, hp: 2, shield: true }] });
  eq(r.tauntAbsorb, 3);
  eq(r.isThreatened, false, "1攻破盾，10攻撞墙，伤害不溢出");
  for (const reborn of [true, false]) {
    r = assessSurvivalThreat(snap({ hp: 5, taunts: [{ taunt: true, hp: 1, reborn }],
      oppMinions: [{ hp: 3, atk: 5, windfury: true }] }));
    eq(r.isThreatened, !reborn);
  }
}
function testBridgeAndGuard() {
  openDb.setOpenDbIndex({
    _meta: { count: 2 },
    cards: {
      G: { id: "G", name: "铁壁卫士", cost: 2, text: "<b>嘲讽</b>" },
      H: { id: "H", name: "治疗波", cost: 3, text: "恢复8点生命值" },
    },
  });
  try {
    const threatState = snap({ hp: 12, mana: 2, hand: [{ cardId: "G", cost: 2 }], oppMinions: [{ atk: 14, hp: 14 }] });
    const safeState = snap({ hp: 12, mana: 2, hand: [], oppMinions: [{ atk: 2, hp: 2 }] });
    const r = assessSurvivalThreat(threatState);
    eq(r.isThreatened, true);
    deep(r.defenseHints, ["铁壁卫士"]);
    ok(r.summary.includes("铁壁卫士"), "摘要附带保命牌提示");
    const ctx = bridge.formatCoachContextSnippet(null, [], { state: threatState });
    ok(ctx.includes("【明牌叫杀警戒】") && ctx.includes("场攻14") && ctx.includes("我方12血") && ctx.includes("铁壁卫士"));
    eq(bridge.formatCoachContextSnippet(null, [], { state: safeState }), bridge.formatCoachContextSnippet(null, []));
    ok(!bridge.formatCoachContextSnippet(null, [], { state: safeState }).includes("叫杀警戒"));
    let a = auditCoachPlan({ steps: ["结束回合"] }, threatState);
    ok(a.flags.includes("MISSED_DEFENSE"), "结束回合应拦截");
    eq(a.severity, "high");
    ok(a.warnings.some((w) => w.includes("场攻14") && w.includes("12血")), "告警含叫杀数值");
    a = auditCoachPlan({ steps: ["打出 火球术 → 敌方英雄"] }, threatState);
    ok(a.flags.includes("MISSED_DEFENSE"), "纯走脸应拦截");
    eq(a.severity, "high");
    a = auditCoachPlan({ steps: ["解场：用随从交换敌方随从"] }, threatState);
    ok(!a.flags.includes("MISSED_DEFENSE"), "解场方案应放行");
    a = auditCoachPlan({ steps: ["打出 铁壁卫士"] }, threatState);
    ok(!a.flags.includes("MISSED_DEFENSE"), "架墙方案应放行");
    a = auditCoachPlan({ steps: ["回血：打出 治疗波"] }, threatState);
    ok(!a.flags.includes("MISSED_DEFENSE"), "回血方案应放行");
  } finally {
    openDb.setOpenDbIndex(null);
  }
}
function testMalformed() {
  for (const bad of [
    null,
    undefined,
    {},
    "x",
    5,
    { me: null, opp: null },
    { me: { hp: 0 }, opp: { minions: [{ atk: 99, hp: 99 }] } },
    { me: { hp: 5, armor: 5, hand: [null, 5] }, opp: { minions: [null, "x", {}] } },
  ]) {
    const r = assessSurvivalThreat(bad);
    ok(r && r.isThreatened === false && Array.isArray(r.defenseHints) && typeof r.summary === "string", "畸形输入安全返回");
  }
  const boom = {};
  Object.defineProperty(boom, "me", { get() { throw new Error("boom"); } });
  const rb = assessSurvivalThreat(boom);
  eq(rb.isThreatened, false);
  ok(Array.isArray(rb.defenseHints));
  const dbThrow = assessSurvivalThreat(snap({ hp: 10, mana: 0, hand: [{ cardId: "G", cost: 0 }] }), {
    db: { getCardMeta() { throw new Error("db"); } },
  });
  eq(dbThrow.isThreatened, false);
  deep(dbThrow.defenseHints, []);
}
module.exports = async function section110() {
  testBasics();
  testThreatAndWindfury();
  testTauntWall();
  testBridgeAndGuard();
  testMalformed();
  console.log("  [110] survival-guard OK");
};
