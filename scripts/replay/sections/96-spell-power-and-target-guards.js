"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { extraPlayValueBonus, orderRaceSynergyPlays } = require("../../../src/core/turnSimCandidates");
const { buildFallbackSteps } = require("../../../src/core/fallbackSteps");
const { orderPlays } = require("../../../src/core/turnOrderRules");
const G = require("../../../src/core/spellTargetGuards");
const runner = require("../index");

// 96. 法强随从保护（裸卖重罚 -95）+ 伤害法术目标保护（友方禁指 / 空场过滤）。
const ROOT = path.join(__dirname, "../../..");
const TI = new Map([
  ["END_022", ["时光扭曲先知", 3, "受伤时拥有\n<b>法术伤害+2</b>。"]],
  ["CORE_SW_108", ["初火", 1, "对一个随从造成$2点伤害。将“传承之火”置入你的手牌。"]],
  ["SW_108t", ["传承之火", 1, "对一个随从造成$2点伤害。"]],
  ["CS2_029", ["火球术", 4, "造成$6点伤害。"]],
  ["CS2_142", ["狗头人地卜师", 2, "法术伤害+1"]],
]);

const end022 = { name: "时光扭曲先知", cardId: "END_022", type: "M", cost: 3, text: "受伤时拥有\n<b>法术伤害+2</b>。" };
const kobold = { name: "狗头人地卜师", cardId: "CS2_142", type: "M", cost: 2, text: "<b>法术伤害+1</b>" };
const fire = { name: "火球术", cardId: "CS2_029", type: "S", cost: 4, text: "造成$6点伤害。" };
const firstFlame = { name: "初火", cardId: "CORE_SW_108", type: "S", cost: 1, text: "对一个随从造成$2点伤害。将“传承之火”置入你的手牌。" };
const secondFlame = { name: "传承之火", cardId: "SW_108t", type: "S", cost: 1, text: "对一个随从造成$2点伤害。" };

function snap({ hp = 25, armor = 0, hand = [], oppMinions = [], myMinions = [] } = {}) {
  return {
    active: true, isMyTurn: true, turn: 8, displayTurn: 8,
    mana: { avail: 6, max: 6 },
    me: { hp, armor, spellPower: 0, hand, minions: myMinions, heroPower: null },
    opp: { hp: 20, armor: 0, handCount: 0, minions: oppMinions },
  };
}

function testSizesAndDiscovery() {
  const budget = [
    ["src/core/spellTargetGuards.js", 6000],
    ["src/core/turnSimCandidates.js", 15500],
    ["src/core/fallbackSteps.js", 15500],
    ["scripts/replay/sections/96-spell-power-and-target-guards.js", 10000],
  ];
  for (const [rel, max] of budget) {
    const p = path.join(ROOT, rel);
    const bytes = fs.statSync(p).size;
    assert(bytes <= max, `${rel} 应 <= ${max} B，实际 ${bytes}`);
    if (rel.startsWith("src/")) {
      assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(p, "utf8")), `${rel} 不应依赖 electron`);
    }
  }
  assert(runner.listSections().some((f) => f.startsWith("96-")), "第 96 节未被自动发现");
  assert.strictEqual(G.NAKED_SPELL_POWER_PENALTY, -95);
  assert(typeof G.guardPlayReason === "function" && typeof G.filterFallbackPlays === "function");
  console.log("  [PASS] 体积预算 / 零 Electron / 自动发现");
}

function testNakedSpellPowerBlocked() {
  assert(G.isSpellPowerMinion(end022, TI), "时光扭曲先知应按条件法强随从识别");
  assert(G.isSpellPowerMinion({ type: "M", text: "<b>法术伤害+2</b>" }, TI), "法术伤害+ 文本应识别");
  assert(G.isSpellPowerMinion(kobold, TI), "狗头人地卜师应识别");
  assert(!G.isSpellPowerMinion(fire, TI), "法术牌不应识别为法强随从");

  const s = snap();
  assert.strictEqual(G.nakedSpellPowerPenalty([end022], s, { cardTextIndex: TI }), -95);
  assert(extraPlayValueBonus([end022], s, { cardTextIndex: TI }) <= -95, "裸卖时光扭曲先知应重罚 -95");
  assert(extraPlayValueBonus([kobold], s, { cardTextIndex: TI }) <= -95, "裸卖普通法强随从同样重罚");

  assert.strictEqual(G.nakedSpellPowerPenalty([end022], snap({ hp: 8 }), { cardTextIndex: TI }), 0, "救命血线豁免");
  assert.strictEqual(
    G.nakedSpellPowerPenalty([end022], snap({ hp: 20, oppMinions: [{ id: 1, atk: 20, hp: 5 }] }), { cardTextIndex: TI }),
    0,
    "对手场攻致命豁免"
  );
  assert.strictEqual(
    G.nakedSpellPowerPenalty([end022], snap({ hand: Array.from({ length: 10 }, (_, i) => ({ id: i, cost: 1 })) }), { cardTextIndex: TI }),
    0,
    "爆牌豁免"
  );

  const steps = buildFallbackSteps(
    { bestLine: { plays: [end022] } },
    { boardSnapshot: s, playSuggestion: { steps: [] } }
  );
  assert(!steps.includes("打出 时光扭曲先知"), `裸卖不应进入兜底步骤：${JSON.stringify(steps)}`);
  console.log("  [PASS] 裸卖时光扭曲先知/普通法强随从被拦，救命与爆牌豁免");
}

function testSpellBurstAllowed() {
  const s = snap({ oppMinions: [{ id: 9, name: "小怪", atk: 1, hp: 5 }] });
  assert.strictEqual(G.nakedSpellPowerPenalty([end022, fire], s, { cardTextIndex: TI }), 0);
  assert(extraPlayValueBonus([end022, fire], s, { cardTextIndex: TI }) >= 0, "配伤害法术应放行");

  const ordered = orderRaceSynergyPlays(
    orderPlays([fire, end022], { snap: s, cardTextIndex: TI }),
    TI
  );
  assert.deepStrictEqual(ordered.map((p) => p.name), ["时光扭曲先知", "火球术"], "法强随从应在伤害法术之前且不被过滤");

  const steps = buildFallbackSteps(
    { bestLine: { plays: [end022, fire] } },
    { boardSnapshot: s, playSuggestion: { steps: [] } }
  );
  assert(steps.includes("打出 时光扭曲先知") && steps.includes("打出 火球术"), `配对路线应保留：${JSON.stringify(steps)}`);
  console.log("  [PASS] 配伤害法术爆发放行并保持法强随从先手");
}

function testEmptyBoardFirstFlameBlocked() {
  const empty = snap();
  assert(G.isMinionOnlyDamageSpell(secondFlame, TI), "传承之火应识别为仅限随从伤害法术");
  assert(G.isMinionOnlyDamageSpell(firstFlame, TI), "初火同样仅限随从");
  assert.strictEqual(G.guardPlayReason(secondFlame, empty, TI), "no-legal-target");
  assert.deepStrictEqual(G.filterGuardedPlays([secondFlame], empty, TI), []);
  assert(extraPlayValueBonus([secondFlame], empty, { cardTextIndex: TI }) <= -999, "敌方空场传承之火应重罚过滤");

  const ordered = orderRaceSynergyPlays(orderPlays([secondFlame], { snap: empty, cardTextIndex: TI }), TI);
  assert.strictEqual(ordered.length, 0, "空场传承之火应从候选路线过滤");

  const stealthSnap = snap({ oppMinions: [{ id: 3, name: "潜行怪", atk: 2, hp: 2, stealth: true }] });
  assert.strictEqual(G.guardPlayReason(secondFlame, stealthSnap, TI), "no-legal-target", "潜行随从不是合法目标");

  const steps = buildFallbackSteps(
    { bestLine: { plays: [secondFlame] } },
    { boardSnapshot: empty, playSuggestion: { steps: [] } }
  );
  assert(!steps.some((s) => s.includes("传承之火")), `空场传承之火不应进入兜底步骤：${JSON.stringify(steps)}`);

  const friendlyMinionSnap = snap({ myMinions: [{ id: 101, name: "水元素", atk: 3, hp: 5 }] });
  assert.strictEqual(G.guardPlayReason({ ...secondFlame, targetId: "101" }, friendlyMinionSnap, TI), "friendly-target");
  assert.strictEqual(G.guardPlayReason({ ...fire, target: "我方英雄" }, empty, TI), "friendly-target");
  assert.strictEqual(G.guardPlayReason({ ...fire, targetSide: "friendly" }, empty, TI), "friendly-target");
  assert.deepStrictEqual(G.filterGuardedPlays([{ ...fire, target: "友方英雄" }], empty, TI), [], "严禁指向友方英雄");
  console.log("  [PASS] 敌方空场/无合法随从时传承之火被过滤，友方目标被禁指");
}

function testEnemyMinionNormalClear() {
  const s = snap({ oppMinions: [{ id: 7, name: "森金持盾卫士", atk: 3, hp: 4 }] });
  const aimed = { ...secondFlame, targetId: "7", target: "森金持盾卫士" };
  assert.strictEqual(G.guardPlayReason(aimed, s, TI), "");
  assert.strictEqual(G.guardPlayReason(secondFlame, s, TI), "");
  assert.strictEqual(G.filterGuardedPlays([aimed], s, TI).length, 1);
  assert(extraPlayValueBonus([aimed], s, { cardTextIndex: TI }) > -999, "有合法目标不应按非法目标重罚");

  const ordered = orderRaceSynergyPlays(orderPlays([aimed], { snap: s, cardTextIndex: TI }), TI);
  assert.deepStrictEqual(ordered.map((p) => p.name), ["传承之火"]);

  const steps = buildFallbackSteps(
    { bestLine: { plays: [aimed] } },
    { boardSnapshot: s, playSuggestion: { steps: [] } }
  );
  assert(steps.includes("打出 传承之火"), `敌方有怪应正常解场：${JSON.stringify(steps)}`);
  console.log("  [PASS] 敌方有合法随从时传承之火正常解场");
}

module.exports = async function testSpellPowerAndTargetGuards() {
  console.log("\n=== 96. 法强随从保护 + 伤害法术目标保护 ===");
  testSizesAndDiscovery();
  testNakedSpellPowerBlocked();
  testSpellBurstAllowed();
  testEmptyBoardFirstFlameBlocked();
  testEnemyMinionNormalClear();
};
