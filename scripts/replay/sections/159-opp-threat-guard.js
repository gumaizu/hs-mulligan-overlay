"use strict";

const { assert } = require("../helpers");
const { analyzeOppThreat, buildOppThreatLine } = require("../../../src/core/oppThreatGuard");
const { packIntelLines } = require("../../../src/main/coachDispatch");

/** 159. 对手明面斩杀/危险阈值护栏：场攻+刀+技能 vs 血甲 · 嘲讽缓冲 · 风怒/冻结 · 零注入 · 情报预算。 */

function snap(me = {}, opp = {}, over = {}) {
  const base = {
    active: true,
    isMyTurn: true,
    turn: 6,
    me: { hp: 30, armor: 0, minions: [], ...me },
    opp: { hp: 30, armor: 0, minions: [], ...opp },
  };
  return { ...base, ...over };
}

function testLethalNoTaunt() {
  // a) 场攻 10 + 刀 2 + 猎人技能 2 = 14 ≥ 血 12 + 甲 2，无墙
  const s = snap(
    { hp: 12, armor: 2 },
    { heroClass: "HUNTER", weapon: { atk: 2, durability: 2 }, minions: [{ atk: 5, hp: 4 }, { atk: 5, hp: 3 }] }
  );
  const info = analyzeOppThreat(s);
  assert(info.oppBoardAtk === 10 && info.oppWeaponAtk === 2 && info.oppHeroDmg === 2, "a) 伤害分项异常");
  assert(info.oppVisibleDmg === 14 && info.myEffHp === 14 && info.myTauntHp === 0, "a) 汇总异常");
  const line = buildOppThreatLine(s);
  assert(line.includes("危!") && line.includes("无墙"), `a) 应含危!/无墙: ${line}`);
  assert(line === "【防斩杀】危!敌明面14(场10/刀2/技2)≥我14且无墙", `a) 文案异常: ${line}`);
}

function testLethalWithTaunt() {
  // b) 同伤害但有嘲讽随从（3/5）→ 墙 5 血缓冲
  const s = snap(
    { hp: 12, armor: 2, minions: [{ atk: 1, hp: 5, taunt: true }] },
    { heroClass: "HUNTER", weapon: { atk: 2, durability: 2 }, minions: [{ atk: 5, hp: 4 }, { atk: 5, hp: 3 }] }
  );
  const line = buildOppThreatLine(s);
  assert(line.includes("缓冲") && line.includes("墙5血缓冲"), `b) 应含缓冲: ${line}`);
  assert(line === "【防斩杀】敌明面14≥我14(我有墙5血缓冲)", `b) 文案异常: ${line}`);
}

function testNearLethal() {
  // c) 差 3 血：法师技能 1 + 场攻 11 = 12 vs 我 15
  const s = snap({ hp: 15, armor: 0 }, { heroClass: "mage", minions: [{ atk: 11, hp: 6 }] });
  const line = buildOppThreatLine(s);
  assert(line.includes("差3血进敌明面斩杀"), `c) 应含差3血进敌明面斩杀: ${line}`);
  assert(line === "【防斩杀】差3血进敌明面斩杀(敌12 vs 我15)", `c) 文案异常: ${line}`);
}

function testWindfuryAndDisabled() {
  // d) 风怒 3 攻算 2 次；冻结 / 休眠随从不计入
  const s = snap(
    { hp: 30 },
    {
      minions: [
        { atk: 3, hp: 5, mechanics: ["WINDFURY"] },
        { atk: 7, hp: 5, frozen: true },
        { atk: 6, hp: 4, sleeping: true },
        { atk: 4, hp: 2, isFrozen: true },
      ],
    }
  );
  const info = analyzeOppThreat(s);
  assert(info.oppBoardAtk === 6, `d) 风怒/冻结统计异常: ${info.oppBoardAtk}`);
  // 风怒随从也可被冻结排除
  const frozenWf = snap({ hp: 30 }, { minions: [{ atk: 5, hp: 5, windfury: true, frozen: true }] });
  assert(analyzeOppThreat(frozenWf).oppBoardAtk === 0, "d) 冻结风怒不应计入");
}

function testSafeAndZeroInjection() {
  // e) 安全局面零注入；非我方回合 / 血量耗尽同样零注入
  const safe = snap({ hp: 30, armor: 2 }, { heroClass: "HUNTER", minions: [{ atk: 2, hp: 2 }] });
  assert(buildOppThreatLine(safe) === "", "e) 安全局面应返回空串");
  assert(buildOppThreatLine(snap({ hp: 20 }, { minions: [{ atk: 10, hp: 5 }] }, { isMyTurn: false })) === "", "e) 非我方回合应返回空串");
  assert(buildOppThreatLine(snap({ hp: 0, armor: 0 }, { minions: [{ atk: 5, hp: 5 }] })) === "", "e) 血甲<=0 应返回空串");
  // 截断补 …
  const danger = snap({ hp: 5 }, { heroClass: "HUNTER", minions: [{ atk: 5, hp: 5 }] });
  const clipped = buildOppThreatLine(danger, { maxChars: 10 });
  assert(clipped.length === 10 && clipped.endsWith("…"), `e) 截断异常: ${clipped}`);
}

function testPackIntelLines() {
  // f) 超预算时优先保留前排高危预警
  const threat = "【防斩杀】危!敌明面14(场10/刀2/技2)≥我14且无墙";
  const combo = "【组合技】组件手1/库1";
  const twoTurn = "【二段斩杀】差2血(理想总伤10 vs 敌12)";
  const tutor = "【导师】下回合优先留解牌";
  const draw = "【牌库Outs】余12 | 直伤3张(25%)";
  const budget = threat.length + combo.length + 1 + 5;
  const packed = packIntelLines([threat, combo, twoTurn, tutor, draw], budget);
  assert(packed.includes(threat) && packed.includes(combo), `f) 应保留前排: ${packed}`);
  assert(!packed.includes("【二段斩杀】") && !packed.includes("【导师】") && !packed.includes("【牌库Outs】"), `f) 应丢弃后排: ${packed}`);
  const judgePacked = packIntelLines([threat, combo, twoTurn], 999, "；");
  assert(judgePacked === [threat, combo, twoTurn].join("；"), `f) judge 分隔符异常: ${judgePacked}`);
  const fullPacked = packIntelLines(["", threat, "", combo], 999);
  assert(fullPacked === `${threat}\n${combo}`, `f) full 过滤/分隔异常: ${fullPacked}`);
}

module.exports = async function testOppThreatGuard() {
  testLethalNoTaunt();
  testLethalWithTaunt();
  testNearLethal();
  testWindfuryAndDisabled();
  testSafeAndZeroInjection();
  testPackIntelLines();
  console.log("  [PASS] 对手明面斩杀护栏 · 嘲讽缓冲/风怒冻结 · 零注入 · 情报预算封顶");
};
