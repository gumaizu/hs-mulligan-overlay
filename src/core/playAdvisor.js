"use strict";

const { isCoinCardId, classifyQuestCard } = require("./constants");
const {
  stripCorePrefix,
  getCardMetaName,
  getCardCost,
  calcDurability,
  unitDisplayName,
} = require("./boardSnapshot");
const {
  HERO_POWER_EFFECTS,
  HERO_POWER_BY_ID,
  DIRECT_DAMAGE_BY_NAME,
} = require("./lethalSolver");

function trimSummary(text, maxLen = 18) {
  const s = String(text || "").trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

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

function scoreComboItem(item, { survivingEnemies }) {
  if (item.isHeroPower) return 1.6;
  if (item.type === "H") return 6.0 + item.cost * 0.8;
  if (item.type === "M" || item.type === "L" || item.type === "W") {
    return 4.5 + item.cost * 0.6;
  }
  if (item.isDamage) {
    return survivingEnemies > 0 ? 4.0 + item.cost * 0.5 : 1.5;
  }
  return 2.8 + item.cost * 0.4;
}

function searchBestCombo(
  items,
  manaBudget,
  freeBoardSlots,
  { handCount = 0, survivingEnemies = 0, usedCoin = false, baseMana = 0, maxCount = 3 } = {}
) {
  let best = { score: 0, spentMana: 0, chosen: [] };

  function dfs(startIdx, remMana, remSlots, curMana, chosen, curItemValue) {
    const validCoinUse =
      !usedCoin || (curMana > baseMana && chosen.some((x) => !x.isHeroPower));
    if (chosen.length > 0 && validCoinUse) {
      const cardPlays = chosen.filter((x) => !x.isHeroPower).length;
      const millBonus =
        handCount >= 10 ? cardPlays * 3.5 : handCount === 9 ? cardPlays * 2.2 : 0;
      const fullManaBonus = curMana === manaBudget && manaBudget >= 2 ? 1.5 : 0;
      const coinPenalty = usedCoin ? (handCount >= 9 ? -2.5 : -6.5) : 0;
      const totalScore = curMana * 3.0 + fullManaBonus + curItemValue + millBonus + coinPenalty;

      if (
        totalScore > best.score ||
        (totalScore === best.score && curMana > best.spentMana)
      ) {
        best = {
          score: totalScore,
          spentMana: curMana,
          chosen: [...chosen],
        };
      }
    }

    if (chosen.length >= maxCount || startIdx >= items.length) return;

    const seenAtDepth = new Set();
    for (let i = startIdx; i < items.length; i++) {
      const it = items[i];
      if (
        it.isQuestLike &&
        it.cardId &&
        chosen.some((x) => x.isQuestLike && x.cardId === it.cardId)
      ) {
        continue;
      }
      if (
        it.isMainQuest &&
        !it.isSideQuest &&
        chosen.some((x) => x.isMainQuest && !x.isSideQuest)
      ) {
        continue;
      }
      const sig = `${it.isHeroPower ? "HP" : it.cardId || it.name}:${it.cost}`;
      if (seenAtDepth.has(sig)) continue;
      if (it.cost > remMana) continue;
      const slotCost = it.needsBoardSlot ? 1 : 0;
      if (slotCost > remSlots) continue;

      seenAtDepth.add(sig);
      chosen.push(it);
      dfs(
        i + 1,
        remMana - it.cost,
        remSlots - slotCost,
        curMana + it.cost,
        chosen,
        curItemValue + scoreComboItem(it, { survivingEnemies })
      );
      chosen.pop();
    }
  }

  dfs(0, manaBudget, freeBoardSlots, 0, [], 0);
  return best;
}

function formatPlayStep(it) {
  if (it.isHeroPower) return `使用英雄技能：${it.name} (${it.cost}费)`;
  if (it.type === "M" || it.type === "L") return `打出 ${it.name} (${it.cost}费站场)`;
  return `打出 ${it.name} (${it.cost}费)`;
}

function toPlanItem(it) {
  const item = it || {};
  const cost = Number(item.cost);
  return {
    cardId: String(item.cardId || "").trim(),
    name: String(item.name || item.shortName || "").trim(),
    cost: Number.isFinite(cost) ? cost : null,
    isHeroPower: Boolean(item.isHeroPower),
  };
}

function buildPlan(plays, useCoin, tradeSteps) {
  return {
    plays: (plays || []).map(toPlanItem),
    useCoin: Boolean(useCoin),
    tradeSteps: (tradeSteps || []).map((s) => String(s)),
  };
}

function getReadyLocationNames(boardState, cardIdIndex) {
  const names = [];
  for (const loc of (boardState && boardState.friendlyLocations) || []) {
    if (!loc || loc.dormant || loc.exhausted || Number(loc.locationCooldown) > 0) continue;
    if (calcDurability(loc) <= 0) continue;
    names.push(getCardMetaName(loc, cardIdIndex) || String(loc.cardId || "地标"));
  }
  return names;
}

function planTurnPlay(boardState, { cardIdIndex = null, attackers = [], opponentMinions = [] } = {}) {
  const bs = boardState || {};
  const availableMana = Math.max(0, Number(bs.availableMana || 0));
  const handCount = Number(bs.handCount != null ? bs.handCount : (bs.friendlyHand || []).length) || 0;
  const freeBoardSlots = Math.max(
    0,
    7 - (bs.friendlyMinions || []).length - (bs.friendlyLocations || []).length
  );

  const readyLocations = getReadyLocationNames(bs, cardIdIndex);
  const locSteps = readyLocations.length > 0 ? [`可激活地标：${readyLocations.join("、")}`] : [];

  const { tradeSteps, killedEnemyIds } = suggestBoardTrades(attackers, opponentMinions, cardIdIndex);
  const aliveEnemies = (opponentMinions || []).filter(
    (om) => om && !om.stealth && !om.immune && !om.dormant && (om.health || 0) - (om.damage || 0) > 0
  );
  const survivingEnemies = Math.max(0, aliveEnemies.length - killedEnemyIds.size);

  let hasCoin = false;
  const handCandidates = [];
  let playableQuest = null;
  const activeQuestIds = new Set(
    (bs.activeQuestCardIds || []).map((id) => String(id || "").trim()).filter(Boolean)
  );

  for (const c of bs.friendlyHand || []) {
    if (!c) continue;
    const rawId = String(c.cardId || "").trim();
    const isCoin = Boolean(c.isCoinCard || (rawId && isCoinCardId(rawId)));
    if (isCoin) {
      hasCoin = true;
      continue;
    }

    const meta = rawId && cardIdIndex && typeof cardIdIndex.get === "function" ? cardIdIndex.get(rawId) : null;
    const name = getCardMetaName(c, cardIdIndex) || rawId || "手牌";
    const cost = getCardCost(c, null, cardIdIndex);
    if (cost === null || !Number.isFinite(cost)) continue;

    const { isMainQuest, isSideQuest, isQuestLike } = classifyQuestCard(c, meta);
    if (isQuestLike && rawId && activeQuestIds.has(rawId)) continue;
    if (isMainQuest && !isSideQuest && bs.hasActiveQuest) continue;

    const inferredType =
      (meta && meta.type) ||
      (c.cardType === "MINION"
        ? "M"
        : c.cardType === "WEAPON"
          ? "W"
          : c.cardType === "LOCATION"
            ? "L"
            : c.cardType === "HERO"
              ? "H"
              : "S");
    const isDamage = Boolean((meta && meta.isDamage) || DIRECT_DAMAGE_BY_NAME[name]);

    const candidate = {
      id: c.id,
      cardId: rawId,
      name,
      shortName: name,
      cost,
      type: inferredType,
      isQuest: isQuestLike,
      isMainQuest,
      isSideQuest,
      isQuestLike,
      isDamage,
      isHeroPower: false,
      needsBoardSlot: inferredType === "M" || inferredType === "L",
    };

    if (isQuestLike && cost <= availableMana && !playableQuest) {
      playableQuest = candidate;
    } else {
      handCandidates.push(candidate);
    }
  }

  let hpCandidate = null;
  if (bs.friendlyHeroPower && !bs.friendlyHeroPower.exhausted) {
    const hp = bs.friendlyHeroPower;
    const rawId = String(hp.cardId || "").trim();
    const baseId = stripCorePrefix(rawId);
    const hpName =
      getCardMetaName(hp, cardIdIndex) ||
      HERO_POWER_BY_ID[rawId] ||
      HERO_POWER_BY_ID[baseId] ||
      "英雄技能";
    const hpCost = getCardCost(hp, 2, cardIdIndex);
    hpCandidate = {
      id: hp.id || "hero_power",
      cardId: rawId,
      name: hpName,
      shortName: "技能",
      cost: hpCost,
      type: "HP",
      isQuest: false,
      isMainQuest: false,
      isSideQuest: false,
      isQuestLike: false,
      isDamage: Boolean(HERO_POWER_EFFECTS[hpName] && HERO_POWER_EFFECTS[hpName].kind === "spell_hp"),
      isHeroPower: true,
      needsBoardSlot: false,
    };
  }

  const allItems = hpCandidate ? [...handCandidates, hpCandidate] : [...handCandidates];

  if (playableQuest) {
    const remMana = Math.max(0, availableMana - playableQuest.cost);
    const followItems = allItems.filter((it) => {
      if (it.isQuestLike && it.cardId && playableQuest.cardId && it.cardId === playableQuest.cardId) {
        return false;
      }
      if (playableQuest.isMainQuest && !playableQuest.isSideQuest && it.isMainQuest && !it.isSideQuest) {
        return false;
      }
      return true;
    });
    const followNoCoin = searchBestCombo(followItems, remMana, freeBoardSlots, {
      handCount: Math.max(0, handCount - 1),
      survivingEnemies,
      usedCoin: false,
      baseMana: remMana,
      maxCount: 2,
    });
    const followWithCoin = hasCoin
      ? searchBestCombo(followItems, remMana + 1, freeBoardSlots, {
          handCount: Math.max(0, handCount - 2),
          survivingEnemies,
          usedCoin: true,
          baseMana: remMana,
          maxCount: 2,
        })
      : { score: -1, spentMana: 0, chosen: [] };

    const useCoinAfterQuest =
      followWithCoin.score > followNoCoin.score && followWithCoin.score > 0;
    const follow = useCoinAfterQuest ? followWithCoin : followNoCoin;

    const steps = [...locSteps, ...tradeSteps, `挂任务：${playableQuest.name} (${playableQuest.cost}费)`];
    if (useCoinAfterQuest) steps.push("打出幸运币 (+1费)");
    const orderedFollow = [...follow.chosen].sort(
      (a, b) => Number(a.isHeroPower) - Number(b.isHeroPower) || a.cost - b.cost
    );
    for (const f of orderedFollow) steps.push(formatPlayStep(f));

    const summary =
      orderedFollow.length > 0
        ? trimSummary(`挂任务：${playableQuest.name}+${orderedFollow[0].shortName}`, 18)
        : trimSummary(`挂任务：${playableQuest.name}`, 18);
    return {
      summary,
      steps,
      reason: "优先挂任务启动进度",
      plan: buildPlan([playableQuest, ...orderedFollow], useCoinAfterQuest, tradeSteps),
    };
  }

  const planNoCoin = searchBestCombo(allItems, availableMana, freeBoardSlots, {
    handCount,
    survivingEnemies,
    usedCoin: false,
    baseMana: availableMana,
    maxCount: 3,
  });
  const planWithCoin = hasCoin
    ? searchBestCombo(allItems, availableMana + 1, freeBoardSlots, {
        handCount: Math.max(0, handCount - 1),
        survivingEnemies,
        usedCoin: true,
        baseMana: availableMana,
        maxCount: 3,
      })
    : { score: -1, spentMana: 0, chosen: [] };

  const usedCoin = planWithCoin.score > planNoCoin.score && planWithCoin.score > 0;
  const bestPlan = usedCoin ? planWithCoin : planNoCoin;
  const orderedChosen = [...bestPlan.chosen].sort(
    (a, b) => Number(a.isHeroPower) - Number(b.isHeroPower) || a.cost - b.cost
  );

  if (orderedChosen.length === 0) {
    if (tradeSteps.length > 0) {
      return {
        summary: trimSummary(`换怪：${tradeSteps[0]}`, 18),
        steps: [...locSteps, ...tradeSteps],
        reason: "场面优势交换 / 解掉威胁",
        plan: buildPlan([], false, tradeSteps),
      };
    }
    if (readyLocations.length > 0) {
      return {
        summary: trimSummary(`点地标：${readyLocations[0]}`, 18),
        steps: locSteps,
        reason: "场上地标冷却就绪可免费激活",
        plan: buildPlan([], false, []),
      };
    }
    return {
      summary: "空过 / 结束回合",
      steps: ["当前费用无可打出的牌或技能，建议结束回合"],
      reason: "费用不足或暂无可打动作",
      plan: buildPlan([], false, []),
    };
  }

  const steps = [...locSteps, ...tradeSteps];
  if (usedCoin) steps.push("打出幸运币 (+1费)");
  for (const it of orderedChosen) steps.push(formatPlayStep(it));

  let rawSummary;
  if (usedCoin) {
    rawSummary =
      orderedChosen.length >= 2
        ? `跳币 → ${orderedChosen[0].shortName}+${orderedChosen[1].shortName}`
        : `跳币 → ${orderedChosen[0].shortName}`;
  } else if (tradeSteps.length > 0 && orderedChosen.length === 1) {
    rawSummary = `换怪 → ${orderedChosen[0].shortName}`;
  } else {
    rawSummary = orderedChosen.map((c) => c.shortName).join(" + ");
  }

  const budget = usedCoin ? availableMana + 1 : availableMana;
  let reason = "当前最优费用与铺场节奏";
  if (handCount >= 9) {
    reason = "手牌偏满，优先泄牌防爆牌";
  } else if (usedCoin) {
    reason = "跳币抢占当前回合费用节奏";
  } else if (tradeSteps.length > 0) {
    reason = "优势交换并最大化本回合节奏";
  } else if (bestPlan.spentMana === budget && budget > 0) {
    reason = "打满当前费用最大化节奏";
  }

  return {
    summary: trimSummary(rawSummary, 18),
    steps,
    reason,
    plan: buildPlan(orderedChosen, usedCoin, tradeSteps),
  };
}

module.exports = {
  suggestBoardTrades,
  planTurnPlay,
};
