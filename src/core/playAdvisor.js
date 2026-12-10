"use strict";

const { isCoinCardId, classifyQuestCard } = require("./constants");
const {
  stripCorePrefix,
  getCardMetaName,
  getCardCost,
  calcDurability,
} = require("./boardSnapshot");
const { suggestBoardTrades } = require("./boardTrades");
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

// 英雄技能只在「能补刀 / 抢血斩杀边缘 / 填补剩余法力」时有价值：
// 基础分压到 0.6，严格低于同费手牌（最低 1.5），避免为了点技能把手牌挤掉。
const HERO_POWER_BASE_SCORE = 0.6;
const HERO_POWER_FINISH_SCORE = 4.0;
const HERO_POWER_RACE_SCORE = 2.2;
const HERO_POWER_RACE_HP = 12;

// 0 费临时加费牌（D41）：幸运币 / 激活。它们本身不产出场面，
// 只有「差这 1 费才能打出关键牌」时才有价值，水晶够用时打出去纯属浪费手牌。
const TEMP_MANA_NAMES = new Set(["激活"]);
function isTempManaCard(cardId, name) {
  const baseId = stripCorePrefix(String(cardId || "").trim());
  if (baseId === "EX1_169") return true; // 激活（经典 / 核心 / 怀旧版同一个 baseId）
  return TEMP_MANA_NAMES.has(String(name || "").trim());
}

function heroPowerDamage(name) {
  const effect = HERO_POWER_EFFECTS[name];
  return effect && effect.kind === "spell_hp" ? Number(effect.damage) || 0 : 0;
}

function scoreHeroPower(item, { survivingEnemyList = [], oppEffectiveHp = 99 } = {}) {
  const dmg = heroPowerDamage(item.name);
  if (
    dmg > 0 &&
    survivingEnemyList.some((om) => (Number(om.health) || 0) - (Number(om.damage) || 0) <= dmg)
  ) {
    return HERO_POWER_FINISH_SCORE + item.cost * 0.4;
  }
  if (dmg > 0 && oppEffectiveHp <= HERO_POWER_RACE_HP) {
    return HERO_POWER_RACE_SCORE + item.cost * 0.2;
  }
  return HERO_POWER_BASE_SCORE;
}

function scoreComboItem(item, ctx = {}) {
  if (item.isHeroPower) return scoreHeroPower(item, ctx);
  const { survivingEnemies = 0 } = ctx;
  if (item.type === "H") return 6.0 + item.cost * 0.8;
  if (item.type === "M" || item.type === "L" || item.type === "W") {
    return 4.5 + item.cost * 0.6;
  }
  if (item.isDamage) {
    return survivingEnemies > 0 ? 4.0 + item.cost * 0.5 : 1.5;
  }
  return 2.8 + item.cost * 0.4;
}

function comboSignature(chosen) {
  return (chosen || [])
    .map((x) => `${x.isHeroPower ? "HP" : x.cardId || x.name}:${x.cost}`)
    .join("|");
}

function searchBestCombo(
  items,
  manaBudget,
  freeBoardSlots,
  {
    handCount = 0,
    survivingEnemies = 0,
    survivingEnemyList = [],
    oppEffectiveHp = 99,
    usedCoin = false,
    baseMana = 0,
    maxCount = 3,
  } = {}
) {
  let best = { score: 0, spentMana: 0, chosen: [] };
  let secondBest = null;
  const scoreCtx = { survivingEnemies, survivingEnemyList, oppEffectiveHp };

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
      const sig = comboSignature(chosen);
      const bestSig = comboSignature(best.chosen);

      if (
        totalScore > best.score ||
        (totalScore === best.score && curMana > best.spentMana)
      ) {
        if (best.chosen.length > 0 && sig !== bestSig) {
          secondBest = best;
        }
        best = {
          score: totalScore,
          spentMana: curMana,
          chosen: [...chosen],
        };
      } else if (
        totalScore > 0 &&
        sig !== bestSig &&
        (!secondBest ||
          totalScore > secondBest.score ||
          (totalScore === secondBest.score && curMana > secondBest.spentMana))
      ) {
        secondBest = {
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
        curItemValue + scoreComboItem(it, scoreCtx)
      );
      chosen.pop();
    }
  }

  dfs(0, manaBudget, freeBoardSlots, 0, [], 0);
  return { ...best, secondBest };
}

function formatAltOption(
  label,
  chosen,
  { usedCoin = false, tempManaName = "幸运币", tradeSteps = [], locSteps = [] } = {}
) {
  const ordered = [...(chosen || [])].sort(
    (a, b) => Number(a.isHeroPower) - Number(b.isHeroPower) || a.cost - b.cost
  );
  const steps = [...locSteps, ...tradeSteps];
  if (usedCoin) steps.push(`打出 ${tempManaName} (+1费)`);
  for (const it of ordered) steps.push(formatPlayStep(it));
  let rawSummary;
  if (usedCoin && ordered.length > 0) {
    rawSummary =
      ordered.length >= 2
        ? `跳币：${ordered[0].shortName}+${ordered[1].shortName}`
        : `跳币：${ordered[0].shortName}`;
  } else {
    rawSummary = ordered.map((c) => c.shortName).join(" + ");
  }
  return {
    label,
    summary: trimSummary(rawSummary, 18),
    steps,
  };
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
  const survivingEnemyList = aliveEnemies.filter((om) => !killedEnemyIds.has(om.id));
  const oppHero = bs.opponentHero || {};
  const oppEffectiveHp = Math.max(
    0,
    (Number(oppHero.health) || 0) - (Number(oppHero.damage) || 0) + (Number(oppHero.armor) || 0)
  );

  let hasCoin = false;
  const tempManaNames = [];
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
      tempManaNames.push("幸运币");
      continue;
    }

    const meta = rawId && cardIdIndex && typeof cardIdIndex.get === "function" ? cardIdIndex.get(rawId) : null;
    const name = getCardMetaName(c, cardIdIndex) || rawId || "手牌";
    const cost = getCardCost(c, null, cardIdIndex);
    if (cost === null || !Number.isFinite(cost)) continue;

    // 激活这类 0 费跳费牌同样只当「费用来源」，不能当一张 0 费牌打出去占名额（D41）
    if (isTempManaCard(rawId, name)) {
      tempManaNames.push(name);
      continue;
    }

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

  // 手牌里任何一张 0 费跳费牌都等价于「本回合可多 1 费」，统一按费用来源处理
  const hasTempMana = hasCoin || tempManaNames.length > 0;
  const tempManaName = hasCoin ? "幸运币" : tempManaNames[0] || "幸运币";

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
      survivingEnemyList,
      oppEffectiveHp,
      usedCoin: false,
      baseMana: remMana,
      maxCount: 2,
    });
    const followWithCoin = hasTempMana
      ? searchBestCombo(followItems, remMana + 1, freeBoardSlots, {
          handCount: Math.max(0, handCount - 2),
          survivingEnemies,
          survivingEnemyList,
          oppEffectiveHp,
          usedCoin: true,
          baseMana: remMana,
          maxCount: 2,
        })
      : { score: -1, spentMana: 0, chosen: [] };

    // 硬规则（D41）：挂完任务后剩余费用够打这些牌，就不许白打跳费牌
    const useCoinAfterQuest =
      followWithCoin.score > followNoCoin.score &&
      followWithCoin.score > 0 &&
      followWithCoin.spentMana > remMana;
    const follow = useCoinAfterQuest ? followWithCoin : followNoCoin;

    const steps = [...locSteps, ...tradeSteps, `挂任务：${playableQuest.name} (${playableQuest.cost}费)`];
    if (useCoinAfterQuest) steps.push(`打出 ${tempManaName} (+1费)`);
    const orderedFollow = [...follow.chosen].sort(
      (a, b) => Number(a.isHeroPower) - Number(b.isHeroPower) || a.cost - b.cost
    );
    for (const f of orderedFollow) steps.push(formatPlayStep(f));

    const summary =
      orderedFollow.length > 0
        ? trimSummary(`挂任务：${playableQuest.name}+${orderedFollow[0].shortName}`, 18)
        : trimSummary(`挂任务：${playableQuest.name}`, 18);
    const alternatives = [{ label: "A", summary, steps }];
    const altFollow = useCoinAfterQuest
      ? followNoCoin.chosen && followNoCoin.chosen.length > 0
        ? { chosen: followNoCoin.chosen, coin: false }
        : followWithCoin.secondBest && followWithCoin.secondBest.chosen.length > 0
          ? { chosen: followWithCoin.secondBest.chosen, coin: true }
          : null
      : hasTempMana && followWithCoin.chosen && followWithCoin.chosen.length > 0
        ? { chosen: followWithCoin.chosen, coin: true }
        : followNoCoin.secondBest && followNoCoin.secondBest.chosen.length > 0
          ? { chosen: followNoCoin.secondBest.chosen, coin: false }
          : null;
    if (altFollow) {
      alternatives.push(
        formatAltOption("B", [playableQuest, ...altFollow.chosen], {
          usedCoin: altFollow.coin,
          tempManaName,
          tradeSteps,
          locSteps,
        })
      );
    }
    return {
      summary,
      steps,
      reason: "优先挂任务启动进度",
      plan: buildPlan([playableQuest, ...orderedFollow], useCoinAfterQuest, tradeSteps),
      alternatives,
    };
  }

  const planNoCoin = searchBestCombo(allItems, availableMana, freeBoardSlots, {
    handCount,
    survivingEnemies,
    survivingEnemyList,
    oppEffectiveHp,
    usedCoin: false,
    baseMana: availableMana,
    maxCount: 3,
  });
  const planWithCoin = hasTempMana
    ? searchBestCombo(allItems, availableMana + 1, freeBoardSlots, {
        handCount: Math.max(0, handCount - 1),
        survivingEnemies,
        survivingEnemyList,
        oppEffectiveHp,
        usedCoin: true,
        baseMana: availableMana,
        maxCount: 3,
      })
    : { score: -1, spentMana: 0, chosen: [] };

  // 硬规则（D41）：去掉这张跳费牌后，方案里其余牌的总费用没超过基础水晶 → 白打，不许入选
  const coinNeeded = planWithCoin.spentMana > availableMana;
  const usedCoin = planWithCoin.score > planNoCoin.score && planWithCoin.score > 0 && coinNeeded;
  const bestPlan = usedCoin ? planWithCoin : planNoCoin;
  const orderedChosen = [...bestPlan.chosen].sort(
    (a, b) => Number(a.isHeroPower) - Number(b.isHeroPower) || a.cost - b.cost
  );

  if (orderedChosen.length === 0) {
    if (tradeSteps.length > 0) {
      const summary = trimSummary(`换怪：${tradeSteps[0]}`, 18);
      const steps = [...locSteps, ...tradeSteps];
      return {
        summary,
        steps,
        reason: "场面优势交换 / 解掉威胁",
        plan: buildPlan([], false, tradeSteps),
        alternatives: [{ label: "A", summary, steps }],
      };
    }
    if (readyLocations.length > 0) {
      const summary = trimSummary(`点地标：${readyLocations[0]}`, 18);
      return {
        summary,
        steps: locSteps,
        reason: "场上地标冷却就绪可免费激活",
        plan: buildPlan([], false, []),
        alternatives: [{ label: "A", summary, steps: locSteps }],
      };
    }
    return {
      summary: "空过 / 结束回合",
      steps: ["当前费用无可打出的牌或技能，建议结束回合"],
      reason: "费用不足或暂无可打动作",
      plan: buildPlan([], false, []),
      alternatives: [],
    };
  }

  const steps = [...locSteps, ...tradeSteps];
  if (usedCoin) steps.push(`打出 ${tempManaName} (+1费)`);
  for (const it of orderedChosen) steps.push(formatPlayStep(it));

  let rawSummary;
  if (usedCoin) {
    rawSummary =
      orderedChosen.length >= 2
        ? `跳币：${orderedChosen[0].shortName}+${orderedChosen[1].shortName}`
        : `跳币：${orderedChosen[0].shortName}`;
  } else if (tradeSteps.length > 0 && orderedChosen.length === 1) {
    rawSummary = `换怪：${orderedChosen[0].shortName}`;
  } else {
    rawSummary = orderedChosen.map((c) => c.shortName).join(" + ");
  }

  const budget = usedCoin ? availableMana + 1 : availableMana;
  let reason = "当前最优费用与铺场节奏";
  if (handCount >= 9) {
    reason = "手牌偏满，优先泄牌防爆牌";
  } else if (usedCoin) {
    reason = tempManaName === "幸运币" ? "跳币抢占当前回合费用节奏" : "跳费提前打出关键牌";
  } else if (tradeSteps.length > 0) {
    reason = "优势交换并最大化本回合节奏";
  } else if (bestPlan.spentMana === budget && budget > 0) {
    reason = "打满当前费用最大化节奏";
  }

  const summary = trimSummary(rawSummary, 18);
  const alternatives = [{ label: "A", summary, steps }];
  let altBSource = null;
  if (usedCoin && planNoCoin.chosen && planNoCoin.chosen.length > 0) {
    altBSource = { chosen: planNoCoin.chosen, coin: false };
  } else if (!usedCoin && hasTempMana && planWithCoin.chosen && planWithCoin.chosen.length > 0) {
    altBSource = { chosen: planWithCoin.chosen, coin: true };
  } else if (bestPlan.secondBest && bestPlan.secondBest.chosen && bestPlan.secondBest.chosen.length > 0) {
    altBSource = { chosen: bestPlan.secondBest.chosen, coin: usedCoin };
  }
  if (altBSource) {
    alternatives.push(
      formatAltOption("B", altBSource.chosen, {
        usedCoin: altBSource.coin,
        tempManaName,
        tradeSteps,
        locSteps,
      })
    );
  }

  return {
    summary,
    steps,
    reason,
    plan: buildPlan(orderedChosen, usedCoin, tradeSteps),
    alternatives,
  };
}

module.exports = {
  suggestBoardTrades,
  planTurnPlay,
};
