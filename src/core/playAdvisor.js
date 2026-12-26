"use strict";

// 手牌分类 / 技能候选 / 地标与换怪都搬到了 `./planInputs`（D52），这里只留打分与选优要用的。
const { suggestBoardTrades } = require("./boardTrades");
const { buildPlanInputs } = require("./planInputs");
const { formatDrawnImpactTag } = require("./slotAdvisor");
const {
  HERO_POWER_BASE_SCORE,
  isFrontLoadedHeroPower,
  getCardStat,
  sortPlayActions,
  searchBestCombo,
} = require("./playAdvisorScoring");

function trimSummary(text, maxLen = 18) {
  const s = String(text || "").trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

function formatAltOption(
  label,
  chosen,
  {
    usedCoin = false,
    tempManaName = "幸运币",
    tradeSteps = [],
    locSteps = [],
    cardStats = null,
    handCount = 0,
  } = {}
) {
  const ordered = sortPlayActions(chosen, handCount);
  const steps = [...locSteps, ...tradeSteps];
  if (usedCoin) steps.push(`打出 ${tempManaName} (+1费)`);
  for (const it of ordered) steps.push(formatPlayStep(it, cardStats));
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

function formatPlayStep(it, cardStats = null) {
  const tag = formatDrawnImpactTag(getCardStat(cardStats, it));
  if (it.isHeroPower) return `使用英雄技能：${it.name} (${it.cost}费)`;
  if (it.type === "M" || it.type === "L") return `打出 ${it.name} (${it.cost}费站场)${tag ? ` ${tag}` : ""}`;
  return `打出 ${it.name} (${it.cost}费)${tag ? ` ${tag}` : ""}`;
}

function toPlanItem(it, cardStats = null) {
  const item = it || {};
  const cost = Number(item.cost);
  return {
    cardId: String(item.cardId || "").trim(),
    name: String(item.name || item.shortName || "").trim(),
    cost: Number.isFinite(cost) ? cost : null,
    type: String(item.type || ""),
    isHeroPower: Boolean(item.isHeroPower),
    statNote: formatDrawnImpactTag(getCardStat(cardStats, item)),
  };
}

function buildPlan(plays, useCoin, tradeSteps, cardStats = null, tempManaName = "幸运币") {
  const items = (plays || []).map((it) => toPlanItem(it, cardStats));
  // D82：跳费牌必须作为**显式一步**进 plays，否则推演与兜底步骤会把它吞掉。
  if (useCoin) {
    items.unshift({
      cardId: "",
      name: String(tempManaName || "幸运币"),
      cost: 0,
      isHeroPower: false,
      isTempMana: true,
      statNote: "",
    });
  }
  return {
    plays: items,
    useCoin: Boolean(useCoin),
    tradeSteps: (tradeSteps || []).map((s) => String(s)),
  };
}

function planTurnPlay(
  boardState,
  { cardIdIndex = null, attackers = [], opponentMinions = [], cardStats = null } = {}
) {
  // 输入构造在 `./planInputs`（D52）：手牌分类 / 技能候选 / 存活敌人 / 地标与换怪步骤。
  const {
    availableMana,
    handCount,
    freeBoardSlots,
    readyLocations,
    locSteps,
    tradeSteps,
    allItems,
    hasTempMana,
    tempManaName,
    survivingEnemies,
    survivingEnemyList,
    oppEffectiveHp,
    playableQuest,
  } = buildPlanInputs(boardState, { cardIdIndex, attackers, opponentMinions });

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
      cardStats,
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
          cardStats,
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
    const orderedFollow = sortPlayActions(follow.chosen, Math.max(0, handCount - 1));
    for (const f of orderedFollow) steps.push(formatPlayStep(f, cardStats));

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
          cardStats,
          handCount: Math.max(0, handCount - 1),
        })
      );
    }
    return {
      summary,
      steps,
      reason: "优先挂任务启动进度",
      plan: buildPlan([playableQuest, ...orderedFollow], useCoinAfterQuest, tradeSteps, cardStats, tempManaName),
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
    cardStats,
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
        cardStats,
      })
    : { score: -1, spentMana: 0, chosen: [] };

  // 硬规则（D41）：去掉这张跳费牌后，方案里其余牌的总费用没超过基础水晶 → 白打，不许入选
  const coinNeeded = planWithCoin.spentMana > availableMana;
  // D91+：默认优先留币。前期(1~3费)跳币跨水晶拍牌必须下回合有牌接曲线，否则仅斩杀/解场救命/防爆牌才交币。
  const coinCards = planWithCoin.chosen.filter((x) => !x.isHeroPower);
  const jumpsCurve = coinCards.some((x) => Number(x.cost) > availableMana);
  const chosenKeys = new Set(coinCards.map((x) => (x.id != null ? x.id : x.cardId || x.name)));
  const nextMana = Math.min(10, availableMana + 1);
  const hasNextTurnFollowup = allItems.some(
    (x) =>
      !x.isHeroPower &&
      !chosenKeys.has(x.id != null ? x.id : x.cardId || x.name) &&
      Number(x.cost) >= Math.max(1, nextMana - 1) &&
      Number(x.cost) <= nextMana
  );
  const lethalPush = oppEffectiveHp > 0 && oppEffectiveHp <= coinCards.reduce((s, x) => s + (x.isDamage ? Number(x.cost) || 1 : 0), 0);
  const rescueClear = survivingEnemies >= 2 && coinCards.some((x) => x.isDamage);
  const canPlayWithoutCoin = planNoCoin.chosen.length > 0;
  const coinWorth =
    (jumpsCurve && (hasNextTurnFollowup || !canPlayWithoutCoin || availableMana >= 4)) ||
    lethalPush ||
    rescueClear ||
    handCount >= 9;
  const usedCoin = planWithCoin.score > planNoCoin.score && planWithCoin.score > 0 && coinNeeded && coinWorth;
  const bestPlan = usedCoin ? planWithCoin : planNoCoin;
  const orderedChosen = sortPlayActions(bestPlan.chosen, handCount);

  if (orderedChosen.length === 0) {
    if (tradeSteps.length > 0) {
      const summary = trimSummary(`换怪：${tradeSteps[0]}`, 18);
      const steps = [...locSteps, ...tradeSteps];
      return {
        summary,
        steps,
        reason: "场面优势交换 / 解掉威胁",
        plan: buildPlan([], false, tradeSteps, cardStats),
        alternatives: [{ label: "A", summary, steps }],
      };
    }
    if (readyLocations.length > 0) {
      const summary = trimSummary(`点地标：${readyLocations[0]}`, 18);
      return {
        summary,
        steps: locSteps,
        reason: "场上地标冷却就绪可免费激活",
        plan: buildPlan([], false, [], cardStats),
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
  for (const it of orderedChosen) steps.push(formatPlayStep(it, cardStats));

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
        cardStats,
        handCount,
      })
    );
  }

  return {
    summary,
    steps,
    reason,
    plan: buildPlan(orderedChosen, usedCoin, tradeSteps, cardStats, tempManaName),
    alternatives,
  };
}

module.exports = {
  suggestBoardTrades,
  planTurnPlay,
  sortPlayActions,
  isFrontLoadedHeroPower,
  HERO_POWER_BASE_SCORE,
};
