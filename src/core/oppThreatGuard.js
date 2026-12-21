"use strict";

/**
 * 对手明面斩杀 / 危险阈值护栏：纯 Node，零 Electron / IO。
 * 只统计当前快照里「看得见」的伤害：敌方未冻结随从场攻（风怒 ×2）、
 * 有耐久武器、职业保底英雄技能直伤；对照我方有效血量与明面嘲讽缓冲。
 * 仅在进入危险阈值时输出 1 行，安全回合零注入。
 */

const DEFAULT_MAX_CHARS = 68;
const HERO_POWER_DMG = { hunter: 2, mage: 1 };

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function mechOf(m) {
  const raw = m && (Array.isArray(m.mechanics) ? m.mechanics : Array.isArray(m.mech) ? m.mech : []);
  return raw.map((x) => String(x || "").toUpperCase());
}

function aliveMinion(m) {
  if (!m || typeof m !== "object") return false;
  if (m.dead === true) return false;
  const hpRaw = m.hp != null ? m.hp : m.rem != null ? m.rem : m.health != null ? m.health : 1;
  return num(hpRaw, 1) > 0;
}

function isDisabled(m) {
  return Boolean(
    m.frozen === true ||
      m.isFrozen === true ||
      m.sleeping === true ||
      m.dormant === true ||
      m.isDormant === true
  );
}

function hasWindfury(m) {
  if (m.windfury === true || m.hasWindfury === true) return true;
  return mechOf(m).includes("WINDFURY");
}

function isTaunt(m) {
  if (m.taunt === true || m.isTaunt === true) return true;
  return mechOf(m).includes("TAUNT");
}

function heroPowerDmgOf(opp, snap) {
  const hp = (opp && opp.heroPower) || (snap && snap.oppHeroPower) || null;
  const explicit = [
    opp && opp.heroPowerDamage,
    opp && opp.heroPowerDmg,
    opp && opp.hpDamage,
    hp && hp.damage,
    hp && hp.dmg,
    hp && hp.amount,
  ];
  for (const v of explicit) {
    if (v == null || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  const classTexts = [
    opp && opp.heroClass,
    opp && opp.class,
    opp && opp.playerClass,
    opp && opp.className,
    opp && opp.heroClassId,
    opp && opp.heroClassEn,
    opp && opp.classEn,
    hp && hp.heroClass,
    hp && hp.class,
    snap && snap.oppClass,
    snap && snap.opponentClass,
    snap && snap.oppHeroClass,
  ]
    .filter((v) => v != null && v !== "")
    .map((v) => String(v).toLowerCase());
  for (const t of classTexts) {
    if (/hunter|猎人|雷克萨|rexxar/.test(t)) return HERO_POWER_DMG.hunter;
    if (/mage|法师|吉安娜|jaina/.test(t)) return HERO_POWER_DMG.mage;
  }
  return 0;
}

function analyzeOppThreat(boardSnapshot) {
  const snap = boardSnapshot && typeof boardSnapshot === "object" ? boardSnapshot : null;
  const result = {
    myEffHp: 0,
    oppBoardAtk: 0,
    oppWeaponAtk: 0,
    oppHeroDmg: 0,
    oppVisibleDmg: 0,
    myTauntHp: 0,
    level: "",
    line: "",
  };
  if (!snap || snap.active === false || !snap.isMyTurn) return result;
  const me = snap.me || snap.player || {};
  const opp = snap.opp || snap.opponent || {};
  const myEffHp = num(me.hp) + num(me.armor);
  result.myEffHp = myEffHp;
  if (myEffHp <= 0) return result;

  let oppBoardAtk = 0;
  const oppMinions = Array.isArray(opp.minions) ? opp.minions : [];
  for (const m of oppMinions) {
    if (!aliveMinion(m) || isDisabled(m)) continue;
    const atk = num(m.atk != null ? m.atk : m.attack);
    if (atk <= 0) continue;
    oppBoardAtk += atk * (hasWindfury(m) ? 2 : 1);
  }

  let oppWeaponAtk = 0;
  const weapon = opp.weapon || null;
  if (weapon && typeof weapon === "object") {
    const atk = num(weapon.atk != null ? weapon.atk : weapon.attack);
    const durRaw =
      weapon.durability != null
        ? weapon.durability
        : weapon.dur != null
          ? weapon.dur
          : weapon.rem != null
            ? weapon.rem
            : weapon.durabilityLeft;
    const dur = durRaw == null ? (atk > 0 ? 1 : 0) : num(durRaw);
    if (atk > 0 && dur > 0) oppWeaponAtk = atk;
  }

  const oppHeroDmg = heroPowerDmgOf(opp, snap);
  const oppVisibleDmg = oppBoardAtk + oppWeaponAtk + oppHeroDmg;

  let myTauntHp = 0;
  const myMinions = Array.isArray(me.minions) ? me.minions : [];
  for (const m of myMinions) {
    if (!aliveMinion(m) || !isTaunt(m)) continue;
    const hpRaw = m.hp != null ? m.hp : m.rem != null ? m.rem : m.health;
    myTauntHp += Math.max(0, num(hpRaw));
  }

  result.oppBoardAtk = oppBoardAtk;
  result.oppWeaponAtk = oppWeaponAtk;
  result.oppHeroDmg = oppHeroDmg;
  result.oppVisibleDmg = oppVisibleDmg;
  result.myTauntHp = myTauntHp;

  if (oppVisibleDmg <= 0) return result;
  if (oppVisibleDmg >= myEffHp && myTauntHp === 0) {
    result.level = "lethal-no-taunt";
    result.line = `【防斩杀】危!敌明面${oppVisibleDmg}(场${oppBoardAtk}/刀${oppWeaponAtk}/技${oppHeroDmg})≥我${myEffHp}且无墙`;
  } else if (oppVisibleDmg >= myEffHp && myTauntHp > 0) {
    result.level = "lethal-taunt";
    result.line = `【防斩杀】敌明面${oppVisibleDmg}≥我${myEffHp}(我有墙${myTauntHp}血缓冲)`;
  } else if (oppVisibleDmg >= myEffHp - 4) {
    result.level = "near";
    result.line = `【防斩杀】差${myEffHp - oppVisibleDmg}血进敌明面斩杀(敌${oppVisibleDmg} vs 我${myEffHp})`;
  }
  return result;
}

function buildOppThreatLine(boardSnapshot, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  try {
    const line = analyzeOppThreat(boardSnapshot).line || "";
    if (!line) return "";
    const rawMax = Number(maxChars);
    const cap = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_CHARS;
    if (line.length <= cap) return line;
    return cap <= 1 ? "…" : `${line.slice(0, cap - 1)}…`;
  } catch (_) {
    return "";
  }
}

module.exports = { analyzeOppThreat, buildOppThreatLine };
