"use strict";
// 111. 出牌顺序防呆护栏：法强/加攻 Buff/发现过牌顺序检测与 coachPlanGuard 合并。
const fs = require("fs"), path = require("path"), assert = require("assert");
const openDb = require("../../../src/core/openCardDb");
const { auditPlaySequence } = require("../../../src/core/sequenceGuard");
const { auditCoachPlan } = require("../../../src/core/coachPlanGuard");
const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual, ok = assert.ok, deep = assert.deepStrictEqual;
const NONE = { flags: [], warnings: [], severity: "none" };
const CARDS = {
  FB: { id: "FB", name: "火球术", type: "S", text: "造成6点伤害" },
  SP: { id: "SP", name: "法强学徒", type: "M", text: "你的法术伤害+1" },
  ATK: { id: "ATK", name: "力量祝福", type: "S", text: "使一个随从获得+3/+3" },
  HP: { id: "HP", name: "真言术盾", type: "S", text: "使一个随从获得+2生命值" },
  DRAW: { id: "DRAW", name: "奥术智慧", type: "S", text: "抽两张牌" },
  DISC: { id: "DISC", name: "发现法术", type: "S", text: "发现一张法术牌" },
  COIN: { id: "COIN", name: "幸运币", type: "S", text: "在本回合中获得1个法力水晶" },
  RED: { id: "RED", name: "减费", type: "S", text: "你的法术牌法力值消耗减少（1）" },
  YETI: { id: "YETI", name: "冰风雪人", type: "M", text: "嘲讽" },
};
const hand = (...ids) => ids.map((id) => ({ id, cardId: id, name: CARDS[id].name, type: CARDS[id].type }));
const stateOf = (h) => ({ displayTurn: 5, me: { hp: 25, hand: h }, opp: { hp: 30, minions: [] } });

function testBasics() {
  for (const [rel, max] of [
    ["src/core/sequenceGuard.js", 6000],
    ["src/core/coachPlanGuard.js", 8500],
    [path.relative(ROOT, __filename).replace(/\\/g, "/"), 7000],
  ]) {
    const n = fs.statSync(path.join(ROOT, rel)).size;
    ok(n <= max, `${rel} ${n} > ${max}`);
  }
  ok(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(path.join(ROOT, "src/core/sequenceGuard.js"), "utf8")), "core 禁 electron");
  ok(require("../index").listSections().some((f) => f.startsWith("111-")), "111 未发现");
}

function testSpellPower() {
  const s = stateOf(hand("FB", "SP"));
  let r = auditPlaySequence({ steps: ["打出 火球术", "打出 法强学徒"] }, s);
  deep(r.flags, ["SPELL_BEFORE_SPELLPOWER"]);
  eq(r.severity, "high");
  ok(r.warnings.includes("顺序倒置：应先下法强随从，再打伤害法术"));
  // 正确顺序不误报
  deep(auditPlaySequence({ steps: ["打出 法强学徒", "打出 火球术"] }, s), NONE);
  // 结构化步骤同样识别
  r = auditPlaySequence({ steps: [{ kind: "play", ref: "火球术" }, { kind: "play", ref: "法强学徒" }] }, s);
  ok(r.flags.includes("SPELL_BEFORE_SPELLPOWER"), "结构化步骤应触发");
}

function testAttackBuff() {
  const s = stateOf(hand("ATK"));
  let r = auditPlaySequence({ steps: ["攻击 敌方英雄", "打出 力量祝福"] }, s);
  deep(r.flags, ["ATTACK_BEFORE_BUFF"]);
  eq(r.severity, "high");
  ok(r.warnings.includes("顺序倒置：应先打加攻 Buff，再进行攻击"));
  // 正确顺序不误报
  deep(auditPlaySequence({ steps: ["打出 力量祝福", "攻击 敌方英雄"] }, s), NONE);
  // 纯加血 Buff 不误报
  deep(auditPlaySequence({ steps: ["打脸", "打出 真言术盾"] }, stateOf(hand("HP"))), NONE);
}

function testDrawDiscover() {
  const s = stateOf(hand("YETI", "DRAW"));
  let r = auditPlaySequence({ steps: ["打出 冰风雪人", "打出 奥术智慧"] }, s);
  deep(r.flags, ["DRAW_OR_DISCOVER_LATE"]);
  eq(r.severity, "medium");
  ok(r.warnings.includes("顺序建议：优先打发现/过牌获取信息，再决定后续出牌"));
  // 发现牌同样触发
  r = auditPlaySequence({ steps: ["打出 冰风雪人", "打出 发现法术"] }, stateOf(hand("YETI", "DISC")));
  ok(r.flags.includes("DRAW_OR_DISCOVER_LATE"), "发现应触发");
  // 幸运币/减费牌先手不误报
  deep(auditPlaySequence({ steps: ["打出 幸运币", "打出 奥术智慧"] }, stateOf(hand("COIN", "DRAW"))), NONE);
  deep(auditPlaySequence({ steps: ["打出 减费", "打出 奥术智慧"] }, stateOf(hand("RED", "DRAW"))), NONE);
  // 先过牌再出怪不误报
  deep(auditPlaySequence({ steps: ["打出 奥术智慧", "打出 冰风雪人"] }, s), NONE);
  // 英雄技能不算普通手牌
  deep(auditPlaySequence({ steps: ["使用 英雄技能", "打出 奥术智慧"] }, stateOf(hand("DRAW"))), NONE);
}

function testEndToEnd() {
  const r = auditCoachPlan({ steps: ["打出 火球术", "打出 法强学徒"] }, stateOf(hand("FB", "SP")));
  ok(r.flags.includes("SPELL_BEFORE_SPELLPOWER"), "应合并顺序护栏 flag");
  eq(r.severity, "high");
  ok(r.warnings.includes("顺序倒置：应先下法强随从，再打伤害法术"));
  const m = auditCoachPlan({ steps: ["打出 冰风雪人", "打出 奥术智慧"] }, stateOf(hand("YETI", "DRAW")));
  ok(m.flags.includes("DRAW_OR_DISCOVER_LATE"), "中危应合并");
  eq(m.severity, "medium");
  // 已有缺失卡告警保持 high 并合并顺序告警
  const h = auditCoachPlan({ steps: ["打出 火球术", "打出 法强学徒"] }, stateOf(hand("FB")));
  ok(h.flags.includes("MISSING_CARD") && h.flags.includes("SPELL_BEFORE_SPELLPOWER"));
  eq(h.severity, "high");
  // 正常顺序不新增告警
  const good = auditCoachPlan({ steps: ["打出 法强学徒", "打出 火球术"] }, stateOf(hand("FB", "SP")));
  eq(good.severity, "none");
  deep(good.flags, []);
}

function testMalformed() {
  for (const p of [null, undefined, {}, 5, { steps: null }, { steps: [null, 123, {}, "", " "] }, []]) {
    for (const s of [null, undefined, {}, { me: null }, { boardSnapshot: null }]) {
      deep(auditPlaySequence(p, s), NONE);
    }
  }
  const boom = {};
  Object.defineProperty(boom, "steps", { get() { throw new Error("boom"); } });
  deep(auditPlaySequence(boom, null), NONE);
  // db 抛错仍安全返回
  const r = auditPlaySequence(
    { steps: ["打出 火球术"] },
    { me: { hand: [{ name: "火球术", cardId: "FB" }] } },
    { db: { getCardMeta() { throw new Error("db"); }, listOpenCards() { throw new Error("db"); } } }
  );
  deep(r, NONE);
}

module.exports = async function section111() {
  openDb.setOpenDbIndex({ _meta: { count: Object.keys(CARDS).length }, cards: CARDS });
  try {
    testBasics();
    testSpellPower();
    testAttackBuff();
    testDrawDiscover();
    testEndToEnd();
    testMalformed();
  } finally {
    openDb.setOpenDbIndex(null);
  }
  console.log("  [111] sequence-guard OK");
};
