"use strict";

// 手牌分类 / 技能候选 / 地标与换怪都搬到了 `./planInputs`（D52），这里只留打分与选优要用的。
const { suggestBoardTrades } = require("./boardTrades");
const { buildPlanInputs } = require("./planInputs");
const { HERO_POWER_EFFECTS } = require("./lethalSolver");
const { normalizeCardId } = require("./constants");
const { cardStatsTieBreak, formatDrawnImpactTag } = require("./slotAdvisor");

function trimSummary(text, maxLen = 18) {
  const s = String(text || "").trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

// 英雄技能只在「能补刀 / 抢血斩杀边缘 / 填补剩余法力」时有价值（D60）。
// 基础分从 0.6 压到 0.35：普通技能是**末位填费兜底**，不是一费一费的等价手牌。
// 它仍要低于同费手牌（最低 1.5），避免为了点技能把手牌挤掉。
const HERO_POWER_BASE_SCORE = 0.35;
const HERO_POWER_FINISH_SCORE = 4.0;
const HERO_POWER_RACE_SCORE = 2.2;
const HERO_POWER_RACE_HP = 12;

// 抽牌 / 减费 / 特殊配合类技能要先点才能兑现后续手牌价值（术士「生命分流」最典型），
// 这类允许前置；其余普通技能（变形/稳固射击/匕首精通…）一律排在随从与关键法术之后。
const FRONT_LOADED_HP_RE = /生命分流|抽.*牌|过牌|法力|水晶|激活|充能/;

function heroPowerDamage(name) {
  const effect = HERO_POWER_EFFECTS[name];
  return effect && effect.kind === "spell_hp" ? Number(effect.damage) || 0 : 0;
}

function isFrontLoadedHeroPower(item) {
  if (!item || !item.isHeroPower) return false;
  return FRONT_LOADED_HP_RE.test(String(item.name || ""));
}

// D62：英雄技能永远不吃单卡统计；只给普通手牌查已归一化的抽到增益。
function getCardStat(cardStats, item) {
  if (!cardStats || !item || item.isHeroPower || typeof cardStats.get !== "function") return null;
  return cardStats.get(normalizeCardId(item.cardId)) || null;
}

/** D60：补刀/斩杀技能照旧高分；普通技能压到 BASE，仅无可出手牌时填费兜底（闸在 dfs）。 */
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

/**
 * 出牌排序（单点，D60+D64）：①抽牌技能前置 ②未满10张时过牌/发现前置
 * ③法强/减费先于伤害法术 ④普通技能末位 ⑤同档费用升序（isHeroPower 优先于 cost）。
 * @param {Array} chosen 候选动作
 * @param {number} handCount 出牌前手牌数，用于爆牌闸；缺省 0 视作未满
 */
function sortPlayActions(chosen, handCount = 0) {
  const wouldBurn = Number(handCount) >= 10;
  const tier = (x) => {
    if (!x) return 4;
    if (isFrontLoadedHeroPower(x)) return 0; // D60 抽牌技能最前
    if (!wouldBurn && x.isDrawOrDiscover && !x.isHeroPower) return 1; // D64 过牌/发现
    if (x.isSpellPowerOrDiscount && !x.isHeroPower) return 2; // D64 法强/减费
    if (x.isHeroPower) return 4; // D60 普通技能末位
    return 3; // 普通手牌
  };
  // 伤害法术相对同档牌后置一档半，但仍在普通技能之前；用 sub 键实现，不新增整档。
  const sub = (x) => (x && x.isDamage && !x.isHeroPower && !x.isDrawOrDiscover ? 1 : 0);
  return [...(chosen || [])].sort((a, b) => {
    const ta = tier(a);
    const tb = tier(b);
    if (ta !== tb) return ta - tb;
    const sa = sub(a);
    const sb = sub(b);
    if (sa !== sb) return sa - sb;
    return (Number(a && a.cost) || 0) - (Number(b && b.cost) || 0);
  });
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
    // D79：同样按实例记签名，别把「双愤怒」与「单愤怒」当成同一条组合。
    .map((x) => `${x.isHeroPower ? "HP" : x.id != null ? x.id : x.cardId || x.name}:${x.cost}`)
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
    cardStats = null,
  } = {}
) {
  // D62：统计只在 |分差| <= 0.5 的近分决策里说话；斩杀/解场分差远大于此，不会被翻盘。
  const TIE_EPS = 0.5;
  let best = { score: 0, spentMana: 0, chosen: [], statValue: 0 };
  let secondBest = null;
  const scoreCtx = { survivingEnemies, survivingEnemyList, oppEffectiveHp };

  function dfs(startIdx, remMana, remSlots, curMana, chosen, curItemValue, curStatValue) {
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
      const gap = totalScore - best.score;
      const nearTie = Math.abs(gap) <= TIE_EPS;
      const statGap = curStatValue - (best.statValue || 0);
      const winsByScore = gap > TIE_EPS;
      const winsByStat = nearTie && statGap > 1e-9;
      const winsByMana = nearTie && Math.abs(statGap) <= 1e-9 && curMana > best.spentMana;

      if (winsByScore || winsByStat || winsByMana) {
        if (best.chosen.length > 0 && sig !== bestSig) {
          secondBest = best;
        }
        best = {
          score: totalScore,
          spentMana: curMana,
          chosen: [...chosen],
          statValue: curStatValue,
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
      // D79：同名牌是两张独立实体（双愤怒 / 双横扫），按实例 ID 去重而不是按牌名。
      const sig = it.isHeroPower ? "HP" : `${it.id != null ? it.id : `i${i}`}:${it.cost}`;
      if (seenAtDepth.has(sig)) continue;
      if (it.cost > remMana) continue;
      const slotCost = it.needsBoardSlot ? 1 : 0;
      if (slotCost > remSlots) continue;
      // D60 末位兜底闸：普通技能（非补刀/斩杀、非抽牌配合）在「还有可出手牌且尚未选任何
      // 手牌」时不许占位——先把手牌组合摆出来，技能只填剩下的费。补刀/斩杀或抽牌类例外，
      // 对应 aiCoach 里的「除非抽牌或补刀解场」。
      if (it.isHeroPower) {
        const hpValue = scoreComboItem(it, scoreCtx);
        const isSpecial =
          hpValue > HERO_POWER_BASE_SCORE + 1e-9 || isFrontLoadedHeroPower(it);
        const hasPlayableHand = items.some((x) => !x.isHeroPower && x.cost <= remMana);
        const hasChosenCard = chosen.some((x) => !x.isHeroPower);
        if (!isSpecial && hasPlayableHand && !hasChosenCard) continue;
      }

      seenAtDepth.add(sig);
      chosen.push(it);
      dfs(
        i + 1,
        remMana - it.cost,
        remSlots - slotCost,
        curMana + it.cost,
        chosen,
        curItemValue + scoreComboItem(it, scoreCtx),
        curStatValue + cardStatsTieBreak(getCardStat(cardStats, it))
      );
      chosen.pop();
    }
  }

  dfs(0, manaBudget, freeBoardSlots, 0, [], 0, 0);
  return { ...best, secondBest };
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
  // D91：只为多拍低费白板交币不值。交币必须换来跨水晶上限的高费牌，或斩杀/解场救命。
  const coinCards = planWithCoin.chosen.filter((x) => !x.isHeroPower);
  const jumpsCurve = coinCards.some((x) => Number(x.cost) > availableMana);
  const lethalPush = oppEffectiveHp > 0 && oppEffectiveHp <= coinCards.reduce((s, x) => s + (x.isDamage ? Number(x.cost) || 1 : 0), 0);
  const rescueClear = survivingEnemies >= 2 && coinCards.some((x) => x.isDamage);
  const coinWorth = jumpsCurve || lethalPush || rescueClear;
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
