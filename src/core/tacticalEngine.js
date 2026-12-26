"use strict";

const {
  getCardMetaName,
  calcDurability,
  getRemainingAttacks,
  buildBoardSnapshot,
} = require("./boardSnapshot");
const {
  canHeroGainAttackAndHitFace,
  solveTauntClear,
  resolveHeroPowerAction,
  collectHandActions,
  optimizeSpendableDamage,
  searchLethal,
} = require("./lethalSolver");
const { planTurnPlay } = require("./playAdvisor");
const { findRightmostMinion } = require("./heraldCombat");

function formatBoardContext(bs, cardIdIndex) {
  if (!bs || !bs.active) return "";
  const avail = Math.max(0, Number(bs.availableMana || 0));
  const maxMana = Math.max(avail, Number(bs.resources || 0));
  const parts = [`法力 ${avail}/${maxMana}`];
  if (bs.overloadOwed > 0) parts.push(`下回合过载 ${bs.overloadOwed}`);
  if (bs.friendlyWeapon) {
    const dur = calcDurability(bs.friendlyWeapon);
    if (dur > 0) {
      parts.push(`刀 ${Number(bs.friendlyWeapon.atk) || 0}/${dur}`);
    }
  }
  const readyLocs = (bs.friendlyLocations || []).filter(
    (loc) => loc && !loc.dormant && !loc.exhausted && !(Number(loc.locationCooldown) > 0) && calcDurability(loc) > 0
  );
  if (readyLocs.length > 0) {
    const locName = getCardMetaName(readyLocs[0], cardIdIndex) || "地标";
    parts.push(
      readyLocs.length > 1 ? `地标就绪×${readyLocs.length}` : `地标就绪：${locName}`
    );
  }
  if (bs.opponentWeapon) {
    const odur = calcDurability(bs.opponentWeapon);
    if (odur > 0) {
      parts.push(`敌刀 ${Number(bs.opponentWeapon.atk) || 0}/${odur}`);
    }
  }
  return parts.join(" · ");
}

/**
 * Evaluate current board state for lethal, optimal taunt clears, mana-tempo
 * turn planning, and mill/board-context cues.
 */
function evaluateBoard(boardState, { cardIdIndex = null, cardStats = null, cardTextIndex = null } = {}) {
  const bs = boardState || {};
  const handCount = Number(bs.handCount != null ? bs.handCount : (bs.friendlyHand || []).length) || 0;
  const warnings = [];
  if (handCount >= 10) {
    warnings.push({ code: "mill_risk", severity: "high", label: "10张满手爆牌" });
  } else if (handCount === 9) {
    warnings.push({ code: "mill_risk", severity: "warn", label: "9张防爆牌" });
  }

  const oppHero = bs.opponentHero || null;
  const oppHp = oppHero ? Math.max(0, (Number(oppHero.health) || 0) - (Number(oppHero.damage) || 0)) : 0;
  const oppArmor = oppHero ? Math.max(0, Number(oppHero.armor) || 0) : 0;
  const oppEffectiveHp = oppHp + oppArmor;

  if (!bs.active) {
    return {
      active: false,
      isMyTurn: false,
      availableMana: 0,
      spellPower: 0,
      handCount,
      oppEffectiveHp,
      boardFaceDamage: 0,
      handAndPowerDamage: 0,
      maxTotalDamage: 0,
      hasLethal: false,
      tauntsCleared: true,
      lethalSteps: [],
      playSuggestion: null,
      boardContext: "",
      warnings: [],
    };
  }

  const boardContext = formatBoardContext(bs, cardIdIndex);

  if (oppHero && oppHero.immune) {
    warnings.push({ code: "opp_immune", severity: "info", label: "敌方免疫" });
    return {
      active: true,
      isMyTurn: Boolean(bs.isMyTurn),
      availableMana: Number(bs.availableMana || 0),
      spellPower: Number(bs.spellPower || 0),
      handCount,
      oppEffectiveHp,
      boardFaceDamage: 0,
      handAndPowerDamage: 0,
      maxTotalDamage: 0,
      hasLethal: false,
      tauntsCleared: false,
      lethalSteps: [],
      playSuggestion: bs.isMyTurn
        ? planTurnPlay(bs, {
            cardIdIndex,
            attackers: [],
            opponentMinions: bs.opponentMinions,
            cardStats,
          })
        : null,
      boardContext,
      warnings,
    };
  }

  const rightMinion = findRightmostMinion(bs.friendlyMinions, bs.friendlyLocations);
  const attackers = [];
  for (const m of bs.friendlyMinions || []) {
    const atkCap = getRemainingAttacks(m, { isHero: false });
    if (atkCap.attacks <= 0) continue;
    const hp = Math.max(1, (Number(m.health) || 0) - (Number(m.damage) || 0));
    attackers.push({
      id: m.id,
      isHero: false,
      name: getCardMetaName(m, cardIdIndex) || `${m.atk}/${hp}随从`,
      atk: m.atk,
      hp,
      shield: Boolean(m.divineShield),
      poisonous: Boolean(m.poisonous),
      lifesteal: Boolean(m.lifesteal),
      reborn: Boolean(m.reborn),
      rem: atkCap.attacks,
      canHitFace: atkCap.canHitFace,
      isRightmost: Boolean(rightMinion && m.id === rightMinion.id),
    });
  }

  const friendlyHero = bs.friendlyHero || null;
  if (friendlyHero) {
    const heroCap = getRemainingAttacks(friendlyHero, { isHero: true });
    if (heroCap.attacks > 0) {
      const heroBaseHp = friendlyHero.health != null ? Number(friendlyHero.health) : 30;
      const heroEffHp =
        Math.max(0, heroBaseHp - (Number(friendlyHero.damage) || 0)) +
        Math.max(0, Number(friendlyHero.armor) || 0);
      attackers.push({
        id: friendlyHero.id,
        isHero: true,
        name: "我方英雄",
        atk: friendlyHero.atk,
        hp: Math.max(1, heroEffHp),
        shield: Boolean(friendlyHero.immune),
        poisonous: Boolean(friendlyHero.poisonous || (bs.friendlyWeapon && bs.friendlyWeapon.poisonous)),
        lifesteal: Boolean(friendlyHero.lifesteal || (bs.friendlyWeapon && bs.friendlyWeapon.lifesteal)),
        reborn: false,
        rem: heroCap.attacks,
        canHitFace: heroCap.canHitFace,
      });
    }
  }

  const taunts = [];
  for (const om of bs.opponentMinions || []) {
    if (!om.taunt || om.stealth || om.immune || om.dormant) continue;
    const hp = (Number(om.health) || 0) - (Number(om.damage) || 0);
    if (hp <= 0) continue;
    taunts.push({
      id: om.id,
      name: getCardMetaName(om, cardIdIndex) || `${om.atk}/${hp}嘲讽`,
      atk: Number(om.atk) || 0,
      hp,
      shield: Boolean(om.divineShield),
      poisonous: Boolean(om.poisonous),
      reborn: Boolean(om.reborn),
    });
  }

  const clearRes = solveTauntClear(attackers, taunts);
  const availableMana = Math.max(0, Number(bs.availableMana || 0));
  const spellPower = Math.max(0, Number(bs.spellPower || 0));
  const freeBoardSlots = Math.max(
    0,
    7 - (bs.friendlyMinions || []).length - (bs.friendlyLocations || []).length
  );

  const spendable = [];
  const hpAction = resolveHeroPowerAction(bs.friendlyHeroPower, friendlyHero, cardIdIndex);
  if (hpAction) spendable.push(hpAction);
  spendable.push(
    ...collectHandActions(bs.friendlyHand, cardIdIndex, spellPower, {
      boardState: bs,
      cardTextIndex,
      remainingAttackers: clearRes.remainingAttackers,
    })
  );

  const heroEntryInRem = clearRes.remainingAttackers.find((a) => a.isHero);
  const heroFaceSwings = clearRes.cleared
    ? heroEntryInRem && heroEntryInRem.canHitFace
      ? heroEntryInRem.rem
      : friendlyHero && !(friendlyHero.atk > 0)
        ? canHeroGainAttackAndHitFace(friendlyHero)
        : 0
    : 0;

  let chosenPlan = { damage: 0, spentMana: 0, chosen: [] };
  let boardFaceDamage = clearRes.cleared ? clearRes.faceDamage : 0;
  let useBoard = clearRes.cleared;

  if (clearRes.cleared) {
    chosenPlan = optimizeSpendableDamage(spendable, {
      manaBudget: availableMana,
      freeBoardSlots,
      heroFaceSwings,
    });
  }

  const bypassOnly = spendable.filter((a) => a.bypassTaunt);
  const bypassPlan = optimizeSpendableDamage(bypassOnly, {
    manaBudget: availableMana,
    freeBoardSlots,
    heroFaceSwings: 0,
  });

  if (!clearRes.cleared || bypassPlan.damage > boardFaceDamage + chosenPlan.damage) {
    useBoard = false;
    boardFaceDamage = 0;
    chosenPlan = bypassPlan;
  }

  let maxTotalDamage = boardFaceDamage + chosenPlan.damage;
  let hasLethal = oppEffectiveHp > 0 && maxTotalDamage >= oppEffectiveHp;

  const heraldActs = useBoard ? chosenPlan.chosen.filter((act) => act.kind === "herald_buff") : [];
  const otherActs = chosenPlan.chosen.filter((act) => act.kind !== "herald_buff");
  const heraldFaceGain = heraldActs.reduce((s, act) => s + (Number(act.effectiveDamage) || 0), 0);
  let lethalSteps = [];
  if (useBoard) {
    for (const act of heraldActs) lethalSteps.push(act.stepText);
    for (const ts of clearRes.tradeSteps) lethalSteps.push(ts);
    const totalBoardFace = boardFaceDamage + heraldFaceGain;
    if (totalBoardFace > 0) {
      const remFaceUnits = clearRes.remainingAttackers.filter((a) => a.canHitFace && a.rem > 0);
      if (remFaceUnits.length === 1 && remFaceUnits[0].rem === 1) {
        lethalSteps.push(`${remFaceUnits[0].name} 打脸 (${totalBoardFace}伤)`);
      } else {
        lethalSteps.push(
          `${clearRes.tradeSteps.length ? "其余单位" : "场上全员"}打脸 (${totalBoardFace}伤)`
        );
      }
    }
  }
  for (const act of otherActs) {
    if (act.kind === "hero_buff") {
      lethalSteps.push(`${act.name} + 英雄打脸 (+${act.effectiveDamage}伤)`);
    } else if (act.kind === "charge") {
      lethalSteps.push(`拍下冲锋 ${act.name} 打脸 (${act.effectiveDamage}伤)`);
    } else {
      lethalSteps.push(`${act.name} 打脸 (${act.effectiveDamage}伤)`);
    }
  }

  // D42：两段式（先清墙→再补伤）算不出时，用有界 DFS 把「贴 Buff / 下法强 / 跳费 / 解墙」
  // 和攻击交错着再搜一次。只有真的构造出一条能赢的线才覆盖结果；
  // 预算（3000 节点 / 15ms）耗尽时按「没找到」处理，不阻塞 100ms 推送。
  if (bs.isMyTurn && !hasLethal && oppEffectiveHp > 0) {
    try {
      const found = searchLethal(bs, { cardIdIndex, cardTextIndex, oppEffectiveHp });
      if (found && found.found && found.steps.length) {
        hasLethal = true;
        lethalSteps = found.steps;
        maxTotalDamage = Math.max(maxTotalDamage, oppEffectiveHp);
      }
    } catch {
      // 搜索失败绝不能把战术面板带崩
    }
  }

  const playSuggestion =
    bs.isMyTurn && !hasLethal
      ? planTurnPlay(bs, {
          cardIdIndex,
          attackers,
          opponentMinions: bs.opponentMinions,
          cardStats,
        })
      : null;

  return {
    active: true,
    isMyTurn: Boolean(bs.isMyTurn),
    availableMana,
    spellPower,
    handCount,
    oppEffectiveHp,
    boardFaceDamage,
    handAndPowerDamage: chosenPlan.damage,
    heraldFaceGain,
    maxTotalDamage,
    hasLethal,
    tauntsCleared: useBoard,
    lethalSteps,
    playSuggestion,
    boardContext,
    warnings,
  };
}

module.exports = {
  evaluateBoard,
  buildBoardSnapshot,
};
