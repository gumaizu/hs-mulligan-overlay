"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const { analyzeOpponentThreats } = require("../../../src/core/oppThreatProfile");
const ROOT = path.join(__dirname, "../../.."), eq = assert.strictEqual, ok = assert.ok;
const T = ["aoe", "removal", "heal", "freeze", "burn"];

function sizes() {
  const own = path.relative(ROOT, __filename).replace(/\\/g, "/");
  for (const [r, m] of [["src/core/oppThreatProfile.js", 5500], [own, 4500]]) {
    const n = fs.statSync(path.join(ROOT, r)).size;
    ok(n <= m, `${r} ${n}>${m}`);
  }
}

function classify() {
  const r = analyzeOpponentThreats({ remainingKeyCards: [
    { cardId: "A1", name: "烈焰风暴", cost: 7, remain: 1 },
    { cardId: "R1", name: "变羊术", cost: 4, remain: 1, text: "使一个随从变形为1/1的绵羊" },
    { cardId: "H1", name: "治疗之触", cost: 3, remain: 2, text: "恢复8点生命值" },
    { cardId: "F1", name: "冰霜新星", cost: 3, remain: 1, text: "冻结所有敌方随从" },
    { cardId: "B1", name: "火球术", cost: 4, remain: 1, text: "造成6点伤害" },
    { cardId: "B2", name: "炎爆术", cost: 10, remain: 1, text: "造成10点伤害" },
    { cardId: "Z1", name: "寒冰箭", cost: 2, remain: 0, text: "造成3点伤害并使其冻结" },
    { cardId: "U1", name: "未知牌", cost: 2, remain: 1 },
  ] }, { nextMana: 7 });
  eq(r.nextMana, 7);
  eq(r.threats.length, 5);
  for (const t of T) eq(r.byType[t].length, 1, t);
  eq(r.byType.aoe[0].name, "烈焰风暴");
  eq(r.byType.removal[0].name, "变羊术");
  eq(r.byType.heal[0].name, "治疗之触");
  eq(r.byType.freeze[0].name, "冰霜新星");
  eq(r.byType.burn[0].name, "火球术");
  ok(!r.threats.some((x) => ["炎爆术", "寒冰箭", "未知牌"].includes(x.name)), "超费/已交/未知牌过滤");
  ok(r.summary.startsWith("敌下回合(7费)未交："), r.summary);
  for (const w of ["清场", "单解/变形", "回血", "冰冻/锁场", "直伤/斩杀"]) ok(r.summary.includes(w), w);
  ok(!r.summary.includes("\n"));
}

function textAndFallback() {
  const db = { D1: { text: "获得5点护甲" }, D2: { text: "对所有敌方随从造成2点伤害" } };
  const idx = { I1: "沉默一个随从", I2: "冻结一个角色" };
  const r = analyzeOpponentThreats({ remainingKeyCards: [
    { cardId: "D1", name: "某甲牌", cost: 2, remain: 1 },
    { cardId: "D2", name: "某清场", cost: 4, remain: 1 },
    { cardId: "I1", name: "某沉默", cost: 1, remain: 1 },
    { cardId: "I2", name: "某冰冻", cost: 2, remain: 1 },
    { cardId: "T1", name: "变羊术", cost: 4, remain: 1, text: "造成6点伤害" },
  ] }, { cardTextIndex: idx, db });
  ok(r.byType.heal.some((x) => x.name === "某甲牌"), "db heal");
  ok(r.byType.aoe.some((x) => x.name === "某清场"), "db aoe");
  ok(r.byType.removal.some((x) => x.name === "某沉默"), "idx removal");
  ok(r.byType.freeze.some((x) => x.name === "某冰冻"), "idx freeze");
  ok(r.byType.burn.some((x) => x.name === "变羊术") && !r.byType.removal.some((x) => x.name === "变羊术"), "文本优先");
  const all = analyzeOpponentThreats({ remainingKeyCards: [{ name: "炎爆术", cost: 10, remain: 1, text: "造成10点伤害" }] });
  eq(all.nextMana, null);
  ok(all.byType.burn.length === 1 && all.summary.startsWith("敌下回合未交："), "缺 nextMana 不过滤费用");
}

function malformed() {
  const bads = [null, undefined, 0, "x", [], {}, { remainingKeyCards: "bad" }, { remainingKeyCards: [null, 1, "x", {}, { name: 123 }] }];
  for (const bad of bads) {
    let r;
    assert.doesNotThrow(() => { r = analyzeOpponentThreats(bad); }, String(bad));
    eq(r.summary, "", "零噪声: " + String(bad));
    eq(r.threats.length, 0);
    for (const t of T) eq(r.byType[t].length, 0);
  }
  for (const opts of [null, undefined, "x", 1, { nextMana: "bad" }]) {
    let r;
    assert.doesNotThrow(() => { r = analyzeOpponentThreats({ remainingKeyCards: [{ name: "火球术", cost: 4, remain: 1, text: "造成6点伤害" }] }, opts); }, String(opts));
    ok(r && Array.isArray(r.threats));
  }
  const empty = analyzeOpponentThreats({ remainingKeyCards: [{ name: "无关牌", cost: 1, remain: 1, text: "抽一张牌" }] }, { nextMana: 3 });
  eq(empty.summary, "");
  eq(empty.threats.length, 0);
}

module.exports = async function () {
  sizes(); classify(); textAndFallback(); malformed();
  console.log("  [119] opp-threat-profile OK");
};
