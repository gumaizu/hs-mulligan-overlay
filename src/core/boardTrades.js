"use strict";

const { getCardMetaName, unitDisplayName } = require("./boardSnapshot");

/**
 * Evaluate high-value board trades ("白吃" / "剧毒换大" / "解威胁").
 */
function suggestBoardTrades(attackers, opponentMinions, cardIdIndex) {
  const enemies = [];
  for (const om of opponentMinions || []) {
    if (!om || om.stealth || om.immune || om.dormant) continue;
    const hp = (Number(om.health) || 0) - (Number(om.damage) || 0);
    if (hp <= 0) continue;
    enemies.push({
      id: om.id,
      name: getCardMetaName(om, cardIdIndex) || `${Number(om.atk) || 0}/${hp}随从`,
      atk: Number(om.atk) || 0,
      hp,
      shield: Boolean(om.divineShield),
      taunt: Boolean(om.taunt),
      poisonous: Boolean(om.poisonous),
      lifesteal: Boolean(om.lifesteal),
      reborn: Boolean(om.reborn),
      spellPower: Number(om.spellPower) || 0,
      killed: false,
    });
  }
  if (!enemies.length || !(attackers || []).length) {
    return { tradeSteps: [], killedEnemyIds: new Set() };
  }

  enemies.sort(
    (a, b) =>
      (b.taunt ? 1 : 0) - (a.taunt ? 1 : 0) ||
      b.atk +
        (b.taunt ? 2 : 0) +
        b.spellPower * 2 +
        (b.lifesteal ? 1.5 : 0) +
        (b.poisonous ? 1.5 : 0) -
        (b.reborn ? 0.5 : 0) -
        (a.atk +
          (a.taunt ? 2 : 0) +
          a.spellPower * 2 +
          (a.lifesteal ? 1.5 : 0) +
          (a.poisonous ? 1.5 : 0) -
          (a.reborn ? 0.5 : 0))
  );

  const unitLeft = (attackers || []).map((a) => ({ ...a }));
  const tradeSteps = [];
  const killedEnemyIds = new Set();

  for (const enemy of enemies) {
    if (tradeSteps.length >= 2 || enemy.killed || enemy.shield) continue;
    const hasAliveTaunt = enemies.some((e) => e.taunt && !e.killed);
    if (hasAliveTaunt && !enemy.taunt) continue;

    let bestValueIdx = -1;
    let bestValueScore = -1;
    let bestThreatIdx = -1;
    let bestThreatScore = -1;

    const isThreat =
      enemy.atk >= 4 || enemy.spellPower > 0 || enemy.taunt || enemy.poisonous || enemy.lifesteal;
    const isMeaningful =
      enemy.atk >= 2 ||
      enemy.hp >= 3 ||
      enemy.taunt ||
      enemy.spellPower > 0 ||
      enemy.poisonous ||
      enemy.lifesteal;

    for (let i = 0; i < unitLeft.length; i++) {
      const a = unitLeft[i];
      if (a.rem <= 0 || a.atk <= 0) continue;
      const canKill = a.atk >= enemy.hp || Boolean(a.poisonous);
      if (!canKill) continue;
      if (a.isHero && (enemy.atk > 2 || enemy.poisonous)) continue;

      const enemyPoisonKills = Boolean(enemy.poisonous && enemy.atk > 0);
      const survives = a.shield || (!enemyPoisonKills && enemy.atk < a.hp);
      if (survives && isMeaningful) {
        const poisonBonus = a.poisonous && enemy.hp > a.atk ? 25 : 0;
        const rebornPenalty = enemy.reborn ? -5 : 0;
        const s =
          (a.canHitFace ? 0 : 50) + (100 - a.atk) + enemy.atk * 2 + poisonBonus + rebornPenalty;
        if (s > bestValueScore) {
          bestValueScore = s;
          bestValueIdx = i;
        }
      } else if (
        !a.isHero &&
        isThreat &&
        (!a.canHitFace ||
          Boolean(a.poisonous && enemy.hp > a.atk) ||
          a.atk + a.hp <= enemy.atk + enemy.hp + 1)
      ) {
        const poisonTradeUpBonus = a.poisonous && enemy.hp > a.atk ? 35 : 0;
        const preservePenalty = (a.lifesteal ? -10 : 0) + (a.reborn ? 6 : 0);
        const s =
          (a.canHitFace ? 0 : 60) +
          (40 - a.atk) +
          enemy.atk * 2 +
          poisonTradeUpBonus +
          preservePenalty;
        if (s > bestThreatScore) {
          bestThreatScore = s;
          bestThreatIdx = i;
        }
      }
    }

    const chosenIdx = bestValueIdx !== -1 ? bestValueIdx : bestThreatIdx;
    if (chosenIdx === -1) continue;

    const att = unitLeft[chosenIdx];
    const isValue = bestValueIdx !== -1;
    att.rem -= 1;
    if (!att.isHero) {
      if (att.shield) att.shield = false;
      else {
        att.hp -= enemy.atk;
        if ((enemy.poisonous && enemy.atk > 0) || att.hp <= 0) {
          att.hp = 0;
          att.rem = 0;
        }
      }
    }
    enemy.killed = true;
    killedEnemyIds.add(enemy.id);
    const verb = isValue ? "白吃" : att.poisonous && enemy.hp > att.atk ? "剧毒换" : "解";
    tradeSteps.push(`${unitDisplayName(att)} ${verb} ${enemy.name}`);
  }

  return { tradeSteps, killedEnemyIds };
}

module.exports = {
  suggestBoardTrades,
};
