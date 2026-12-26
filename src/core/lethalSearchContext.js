"use strict";

// 斩杀搜索上下文构造、上界估计与无墙收尾辅助（从 lethalSearch.js 拆出以严守 <16KB 软线）。
const { getCardMetaName, getRemainingAttacks } = require("./boardSnapshot");
const { buildActions } = require("./lethalActions");
const { canHeroGainAttackAndHitFace } = require("./lethalSolver");
const { findRightmostMinion } = require("./heraldCombat");

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function effHp(hero) {
  if (!hero) return 0;
  return Math.max(0, toNum(hero.health) - toNum(hero.damage) + toNum(hero.armor));
}

function buildContext(boardState, cardIdIndex, cardTextIndex = null) {
  const bs = boardState || {};
  const spellPower = Math.max(0, toNum(bs.spellPower));
  const rightMinion = findRightmostMinion(bs.friendlyMinions, bs.friendlyLocations);

  const attackers = [];
  for (const m of bs.friendlyMinions || []) {
    const cap = getRemainingAttacks(m, { isHero: false });
    if (cap.attacks <= 0) continue;
    const hp = Math.max(1, toNum(m.health) - toNum(m.damage));
    attackers.push({
      id: `m${m.id}`,
      name: getCardMetaName(m, cardIdIndex) || `${toNum(m.atk)}/${hp}随从`,
      atk: toNum(m.atk),
      hp,
      shield: Boolean(m.divineShield),
      poisonous: Boolean(m.poisonous),
      rem: cap.attacks,
      canHitFace: cap.canHitFace,
      isRightmost: Boolean(rightMinion && m.id === rightMinion.id),
    });
  }

  const actions = buildActions(bs, cardIdIndex, spellPower, cardTextIndex);
  const hasHeroBuff = actions.some((a) => a.kind === "heroBuff");
  const hero = bs.friendlyHero;
  let myHp = 30;
  let heroImmune = false;
  if (hero) {
    heroImmune = Boolean(hero.immune);
    const baseH = hero.health != null ? toNum(hero.health, 30) : 30;
    myHp = Math.max(0, baseH - toNum(hero.damage)) + Math.max(0, toNum(hero.armor));
    const cap = getRemainingAttacks(hero, { isHero: true });
    const heroAtk = toNum(hero.atk);
    const potRem = heroAtk > 0 ? cap.attacks : hasHeroBuff ? canHeroGainAttackAndHitFace(hero) : 0;
    if (potRem > 0) {
      attackers.push({
        id: "hero",
        name: "我方英雄",
        atk: Math.max(0, heroAtk),
        hp: Math.max(1, myHp),
        shield: heroImmune,
        poisonous: Boolean(hero.poisonous || (bs.friendlyWeapon && bs.friendlyWeapon.poisonous)),
        rem: potRem,
        canHitFace: heroAtk > 0 ? cap.canHitFace : true,
        isHero: true,
      });
    }
  }

  const taunts = [];
  for (const om of bs.opponentMinions || []) {
    if (!om || !om.taunt || om.stealth || om.immune || om.dormant) continue;
    const maxHp = toNum(om.health);
    const dmg = toNum(om.damage);
    const hp = maxHp - dmg;
    if (hp <= 0) continue;
    taunts.push({
      id: `t${om.id}`,
      name: getCardMetaName(om, cardIdIndex) || `${toNum(om.atk)}/${hp}嘲讽`,
      atk: toNum(om.atk),
      hp,
      maxHp,
      damaged: dmg > 0,
      shield: Boolean(om.divineShield),
      poisonous: Boolean(om.poisonous),
      reborn: Boolean(om.reborn),
    });
  }

  return {
    oppHp: effHp(bs.opponentHero),
    myHp,
    heroImmune,
    attackers,
    taunts,
    actions,
    mana: Math.max(0, toNum(bs.availableMana)),
    slots: Math.max(0, 7 - (bs.friendlyMinions || []).length - (bs.friendlyLocations || []).length),
    spellPower,
  };
}

/** 还能打出多少「到脸」的伤害（粗上界，只用于剪枝，不用于判定）。 */
function upperBound(state) {
  let board = 0;
  for (const a of state.attackers) board += a.atk * a.rem;

  let spellPower = state.spellPower;
  let spellBase = 0;
  let spellCount = 0;
  let other = 0;
  for (const act of state.actions) {
    if (act.used) continue;
    if (act.kind === "damage") {
      if (act.isHeroPower || act.spellScaling === false) {
        other += act.baseDamage;
      } else {
        spellBase += act.baseDamage;
        spellCount += 1;
      }
    } else if (act.kind === "aoe" && act.allCharacters) {
      spellBase += act.damage;
      spellCount += 1;
    } else if (act.kind === "charge") other += act.baseDamage;
    else if (act.kind === "heroBuff") other += act.baseDamage * 2;
    else if (act.kind === "buff") other += act.atk;
    else if (act.kind === "herald" && state.slots >= act.slotCost) {
      const maxRem = state.attackers.reduce((mx, a) => (!a.isHero && a.rem > mx ? a.rem : mx), 0);
      other += act.atk * maxRem;
    } else if (act.kind === "spellPower") spellPower += act.sp;
  }
  return board + spellBase + spellPower * spellCount + other;
}

function cloneState(state) {
  return {
    oppHp: state.oppHp,
    myHp: state.myHp,
    heroImmune: Boolean(state.heroImmune),
    mana: state.mana,
    slots: state.slots,
    spellPower: state.spellPower,
    rightmostCovered: Boolean(state.rightmostCovered),
    attackers: state.attackers.map((a) => ({ ...a })),
    taunts: state.taunts.map((t) => ({ ...t })),
    actions: state.actions.map((a) => ({ ...a })),
    steps: state.steps,
  };
}

const aliveTaunts = (state) => state.taunts.filter((t) => t.hp > 0);

function facePotential(state) {
  let total = 0;
  for (const a of state.attackers) {
    if (a.canHitFace && a.rem > 0) total += a.atk * a.rem;
  }
  return total;
}

function tryFinish(state) {
  const face = facePotential(state);
  const need = state.oppHp - face;
  if (need <= 0) {
    return { ok: true, face, spells: [] };
  }
  const pool = state.actions
    .filter((a) => !a.used && a.kind === "damage" && a.bypassTaunt)
    .map((a) => ({
      ...a,
      dmg: a.baseDamage + (a.isHeroPower || a.spellScaling === false ? 0 : state.spellPower),
    }))
    .filter((a) => a.dmg > 0)
    .sort((a, b) => b.dmg / Math.max(1, a.cost) - a.dmg / Math.max(1, b.cost));
  let mana = state.mana;
  let total = 0;
  const picked = [];
  for (const a of pool) {
    if (a.cost > mana) continue;
    mana -= a.cost;
    total += a.dmg;
    picked.push(a);
    if (face + total >= state.oppHp) return { ok: true, face, spells: picked };
  }
  return { ok: false };
}

function describeAttack(attacker, taunt, killed, hadShield) {
  if (hadShield) return `${attacker.name} 破 ${taunt.name}(圣盾)`;
  if (attacker.poisonous) return `${attacker.name} 剧毒撞 ${taunt.name}(击杀)`;
  return `${attacker.name} 撞 ${taunt.name}${killed ? "(击杀)" : ""}`;
}

module.exports = {
  toNum,
  buildContext,
  upperBound,
  cloneState,
  aliveTaunts,
  tryFinish,
  describeAttack,
};
