"use strict";

const { isCoinCardId, classifyQuestCard } = require("./constants");

const MAX_TAUNT_NODES = 4000;

const HERO_POWER_EFFECTS = {
  稳固射击: { kind: "spell_hp", damage: 2, defaultCost: 2, label: "稳固射击" },
  弩炮射击: { kind: "spell_hp", damage: 3, defaultCost: 2, label: "弩炮射击" },
  火焰冲击: { kind: "spell_hp", damage: 1, defaultCost: 2, label: "火焰冲击" },
  二级火焰冲击: { kind: "spell_hp", damage: 2, defaultCost: 2, label: "二级火焰冲击" },
  心灵尖刺: { kind: "spell_hp", damage: 2, defaultCost: 2, label: "心灵尖刺" },
  心灵碎裂: { kind: "spell_hp", damage: 3, defaultCost: 2, label: "心灵碎裂" },
  恶魔之爪: { kind: "hero_buff", damage: 1, defaultCost: 1, label: "恶魔之爪" },
  恶魔之咬: { kind: "hero_buff", damage: 2, defaultCost: 1, label: "恶魔之咬" },
  变形: { kind: "hero_buff", damage: 1, defaultCost: 2, label: "变形" },
  恐熊变形: { kind: "hero_buff", damage: 2, defaultCost: 2, label: "恐熊变形" },
  匕首精通: { kind: "dagger_mastery", damage: 1, defaultCost: 2, label: "匕首精通" },
};

const HERO_POWER_BY_ID = {
  HERO_05bp: "稳固射击",
  DS1h_292: "稳固射击",
  HERO_05bp2: "弩炮射击",
  AT_132_HUNTER: "弩炮射击",
  HERO_08bp: "火焰冲击",
  HERO_08fbp: "火焰冲击",
  CS2_034: "火焰冲击",
  HERO_08bp2: "二级火焰冲击",
  AT_132_MAGE: "二级火焰冲击",
  EX1_625t: "心灵尖刺",
  HERO_09bp: "心灵尖刺",
  EX1_625t2: "心灵碎裂",
  HERO_10bp: "恶魔之爪",
  HERO_10bp2: "恶魔之咬",
  HERO_06bp: "变形",
  CS2_017: "变形",
  HERO_06bp2: "恐熊变形",
  HERO_03bp: "匕首精通",
  CS2_083b: "匕首精通",
};

const DIRECT_DAMAGE_BY_NAME = {
  // Unconditional direct-damage spells (scale with spellPower, bypass taunt)
  火球术: { type: "spell", damage: 6, bypassTaunt: true, defaultCost: 4 },
  炎爆术: { type: "spell", damage: 10, bypassTaunt: true, defaultCost: 10 },
  寒冰箭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  奥术箭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  杀戮命令: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 3 },
  快速射击: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  奥术射击: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 1 },
  心灵震爆: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 2 },
  灵魂之火: { type: "spell", damage: 4, bypassTaunt: true, defaultCost: 1 },
  暗色炸弹: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  熔岩爆裂: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 3 },
  闪电箭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 1 },
  影袭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 1 },
  刺骨: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 2 },
  致死打击: { type: "spell", damage: 4, bypassTaunt: true, defaultCost: 4 },
  月火术: { type: "spell", damage: 1, bypassTaunt: true, defaultCost: 0 },
  活体根须: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 1 },
  星火术: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 6 },
  横扫: { type: "spell", damage: 4, bypassTaunt: true, defaultCost: 3 },
  地狱烈焰: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 4 },
  烈焰喷涌: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 1 },
  神圣之火: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 6 },

  // Hero attack buff spells (bypassTaunt=false, no spellPower scaling)
  英勇打击: { type: "hero_buff", damage: 4, bypassTaunt: false, defaultCost: 2 },
  爪击: { type: "hero_buff", damage: 2, bypassTaunt: false, defaultCost: 1 },
  撕咬: { type: "hero_buff", damage: 4, bypassTaunt: false, defaultCost: 4 },
  双刃斩击: { type: "hero_buff", damage: 2, bypassTaunt: false, defaultCost: 1 },

  // Charge minions (bypassTaunt=false, need free board slot, no spellPower scaling)
  火车王里诺艾: { type: "charge", damage: 6, bypassTaunt: false, defaultCost: 5 },
  狼骑兵: { type: "charge", damage: 3, bypassTaunt: false, defaultCost: 3 },
  银色骑手: { type: "charge", damage: 2, bypassTaunt: false, defaultCost: 3 },
  鲁莽火箭兵: { type: "charge", damage: 5, bypassTaunt: false, defaultCost: 6 },
  奥术傀儡: { type: "charge", damage: 4, bypassTaunt: false, defaultCost: 3 },
  蓝鳃战士: { type: "charge", damage: 2, bypassTaunt: false, defaultCost: 2 },
  石牙野猪: { type: "charge", damage: 1, bypassTaunt: false, defaultCost: 1 },
  库卡隆精英卫士: { type: "charge", damage: 4, bypassTaunt: false, defaultCost: 4 },
  毁灭守卫: { type: "charge", damage: 5, bypassTaunt: false, defaultCost: 5 },
  暴风城骑士: { type: "charge", damage: 2, bypassTaunt: false, defaultCost: 4 },
};

const DIRECT_DAMAGE_BY_CARDID = {
  CS2_029: "火球术",
  CS2_062: "地狱烈焰",
  CS2_024: "寒冰箭",
  CS2_012: "横扫",
  EX1_241: "熔岩爆裂",
  EX1_238: "闪电箭",
  EX1_308: "灵魂之火",
  DS1_184: "奥术射击",
  EX1_539: "杀戮命令",
  CS2_075: "影袭",
  EX1_124: "刺骨",
  DS1_233: "心灵震爆",
  CS2_008: "月火术",
  EX1_116: "火车王里诺艾",
  CS2_124: "狼骑兵",
  CS2_173: "蓝鳃战士",
  CS2_171: "石牙野猪",
  CS2_213: "鲁莽火箭兵",
  NEW1_011: "库卡隆精英卫士",
  EX1_310: "毁灭守卫",
  EX1_137: "暴风城骑士",
};

function stripCorePrefix(cardId) {
  return String(cardId || "")
    .replace(/^CORE_/, "")
    .replace(/_202\d$/, "");
}

function getCardMetaName(card, cardIdIndex) {
  if (card.entityName) return String(card.entityName).trim();
  const rawId = String(card.cardId || "").trim();
  if (rawId && cardIdIndex && typeof cardIdIndex.get === "function") {
    const meta = cardIdIndex.get(rawId);
    if (meta && meta.name) return String(meta.name).trim();
  }
  return "";
}

function getCardCost(card, defaultCost, cardIdIndex) {
  if (card && card.cost != null && Number.isFinite(Number(card.cost)) && Number(card.cost) >= 0) {
    return Number(card.cost);
  }
  const rawId = String((card && card.cardId) || "").trim();
  if (rawId && cardIdIndex && typeof cardIdIndex.get === "function") {
    const meta = cardIdIndex.get(rawId);
    if (meta && meta.cost != null && Number.isFinite(Number(meta.cost)) && Number(meta.cost) >= 0) {
      return Number(meta.cost);
    }
  }
  return defaultCost;
}

function trimSummary(text, maxLen = 18) {
  const s = String(text || "").trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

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
      spellPower: Number(om.spellPower) || 0,
      killed: false,
    });
  }
  if (!enemies.length || !(attackers || []).length) {
    return { tradeSteps: [], killedEnemyIds: new Set() };
  }

  // Prioritize high-threat targets (high atk / spellPower / taunt)
  enemies.sort(
    (a, b) =>
      b.atk + (b.taunt ? 2 : 0) + b.spellPower * 2 -
      (a.atk + (a.taunt ? 2 : 0) + a.spellPower * 2)
  );

  const unitLeft = (attackers || []).map((a) => ({ ...a }));
  const tradeSteps = [];
  const killedEnemyIds = new Set();

  for (const enemy of enemies) {
    if (tradeSteps.length >= 2 || enemy.killed || enemy.shield) continue;

    // 1. Prefer value trade ("白吃"): kills enemy and attacker survives
    let bestValueIdx = -1;
    let bestValueScore = -1;
    // 2. Otherwise threat kill ("解威胁") by rush or lower-stat attacker
    let bestThreatIdx = -1;
    let bestThreatScore = -1;

    const isThreat = enemy.atk >= 4 || enemy.spellPower > 0 || enemy.taunt;
    const isMeaningful = enemy.atk >= 2 || enemy.hp >= 3 || enemy.taunt || enemy.spellPower > 0;

    for (let i = 0; i < unitLeft.length; i++) {
      const a = unitLeft[i];
      if (a.rem <= 0 || a.atk < enemy.hp) continue;
      if (a.isHero && enemy.atk > 2) continue;

      const survives = a.shield || enemy.atk < a.hp;
      if (survives && isMeaningful) {
        const s = (a.canHitFace ? 0 : 50) + (100 - a.atk) + enemy.atk * 2;
        if (s > bestValueScore) {
          bestValueScore = s;
          bestValueIdx = i;
        }
      } else if (!a.isHero && isThreat && (!a.canHitFace || a.atk + a.hp <= enemy.atk + enemy.hp + 1)) {
        const s = (a.canHitFace ? 0 : 60) + (40 - a.atk) + enemy.atk * 2;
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
        if (att.hp <= 0) att.rem = 0;
      }
    }
    enemy.killed = true;
    killedEnemyIds.add(enemy.id);
    tradeSteps.push(
      `${unitDisplayName(att)} ${isValue ? "白吃" : "解"} ${enemy.name}`
    );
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

// Structured projection of a suggested play, used by the deviation tracker for
// turn-by-turn alignment. Kept additive so existing string-based callers are unaffected.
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

function planTurnPlay(boardState, { cardIdIndex = null, attackers = [], opponentMinions = [] } = {}) {
  const bs = boardState || {};
  const availableMana = Math.max(0, Number(bs.availableMana || 0));
  const handCount = Number(bs.handCount != null ? bs.handCount : (bs.friendlyHand || []).length) || 0;
  const freeBoardSlots = Math.max(0, 7 - (bs.friendlyMinions || []).length);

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

    // Cannot play a quest/sidequest whose cardId is already active in SECRET zone,
    // nor a second main quest while a main quest is already active.
    if (isQuestLike && rawId && activeQuestIds.has(rawId)) {
      continue;
    }
    if (isMainQuest && !isSideQuest && bs.hasActiveQuest) {
      continue;
    }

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

  // 1. Quest-first priority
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

    const steps = [...tradeSteps, `挂任务：${playableQuest.name} (${playableQuest.cost}费)`];
    if (useCoinAfterQuest) steps.push("打出幸运币 (+1费)");
    const orderedFollow = [...follow.chosen].sort(
      (a, b) => Number(a.isHeroPower) - Number(b.isHeroPower) || a.cost - b.cost
    );
    for (const f of orderedFollow) {
      steps.push(formatPlayStep(f));
    }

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

  // 2. Mana tempo combo search (without Coin vs with Coin)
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

  // 3. Fallback when no playable cards/hero power
  if (orderedChosen.length === 0) {
    if (tradeSteps.length > 0) {
      return {
        summary: trimSummary(`换怪：${tradeSteps[0]}`, 18),
        steps: tradeSteps,
        reason: "场面优势交换 / 解掉威胁",
        plan: buildPlan([], false, tradeSteps),
      };
    }
    return {
      summary: "空过 / 结束回合",
      steps: ["当前费用无可打出的牌或技能，建议结束回合"],
      reason: "费用不足或暂无可打动作",
      plan: buildPlan([], false, []),
    };
  }

  const steps = [...tradeSteps];
  if (usedCoin) {
    steps.push("打出幸运币 (+1费)");
  }
  for (const it of orderedChosen) {
    steps.push(formatPlayStep(it));
  }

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

function getRemainingAttacks(unit, { isHero = false } = {}) {
  if (!unit || !(unit.atk > 0) || unit.dormant || unit.frozen || unit.cantAttack) {
    return { attacks: 0, canHitFace: false, canHitMinion: false };
  }
  const maxAttacks =
    unit.megaWindfury || unit.windfury >= 3 ? 4 : unit.windfury >= 1 ? 2 : 1;
  const rem = Math.max(0, maxAttacks - (Number(unit.numAttacksThisTurn) || 0));
  if (rem <= 0) {
    return { attacks: 0, canHitFace: false, canHitMinion: false };
  }

  if (isHero) {
    if (unit.exhausted && !(unit.numAttacksThisTurn > 0)) {
      return { attacks: 0, canHitFace: false, canHitMinion: false };
    }
    return { attacks: rem, canHitFace: !unit.cantAttackHeroes, canHitMinion: true };
  }

  const sick = Boolean(
    unit.justPlayed || (unit.exhausted && !(unit.numAttacksThisTurn > 0))
  );
  if (sick) {
    if (unit.charge) {
      return { attacks: rem, canHitFace: !unit.cantAttackHeroes, canHitMinion: true };
    }
    if (unit.rush) {
      return { attacks: rem, canHitFace: false, canHitMinion: true };
    }
    return { attacks: 0, canHitFace: false, canHitMinion: false };
  }

  if (unit.exhausted) {
    return { attacks: 0, canHitFace: false, canHitMinion: false };
  }
  return { attacks: rem, canHitFace: !unit.cantAttackHeroes, canHitMinion: true };
}

function canHeroGainAttackAndHitFace(hero) {
  if (!hero || hero.dormant || hero.frozen || hero.cantAttack || hero.cantAttackHeroes) {
    return 0;
  }
  if (hero.exhausted && !(hero.numAttacksThisTurn > 0)) return 0;
  const maxAttacks =
    hero.megaWindfury || hero.windfury >= 3 ? 4 : hero.windfury >= 1 ? 2 : 1;
  return Math.max(0, maxAttacks - (Number(hero.numAttacksThisTurn) || 0));
}

function unitDisplayName(u, fallback = "随从") {
  return (u && u.name) || fallback;
}

function solveTauntClear(attackers, taunts) {
  const faceUpperAll = (list) => {
    let total = 0;
    for (const a of list) {
      if (a.canHitFace && a.rem > 0) total += a.atk * a.rem;
    }
    return total;
  };

  if (taunts.length === 0) {
    return {
      cleared: true,
      faceDamage: faceUpperAll(attackers),
      tradeSteps: [],
      remainingAttackers: attackers.map((a) => ({ ...a })),
    };
  }

  let bestFace = -1;
  let bestSteps = [];
  let bestRemaining = null;
  let nodes = 0;

  const initA = attackers.map((a) => ({ ...a }));
  const initT = taunts.map((t) => ({ ...t }));

  function dfs(aState, tState, steps) {
    if (++nodes > MAX_TAUNT_NODES) return;

    const targetIdx = tState.findIndex((t) => t.hp > 0);
    if (targetIdx === -1) {
      const faceDmg = faceUpperAll(aState);
      if (
        faceDmg > bestFace ||
        (faceDmg === bestFace && steps.length < bestSteps.length)
      ) {
        bestFace = faceDmg;
        bestSteps = [...steps];
        bestRemaining = aState.map((a) => ({ ...a }));
      }
      return;
    }

    const upper = faceUpperAll(aState);
    if (upper <= bestFace) return;

    const target = tState[targetIdx];
    const seen = new Set();
    const candidates = [];

    for (let i = 0; i < aState.length; i++) {
      const a = aState[i];
      if (a.rem <= 0 || a.atk <= 0) continue;
      const sig = `${a.isHero ? 1 : 0}:${a.atk}:${a.hp}:${a.shield ? 1 : 0}:${a.rem}:${a.canHitFace ? 1 : 0}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      candidates.push(i);
    }

    candidates.sort((ia, ib) => {
      const a = aState[ia];
      const b = aState[ib];
      if (a.canHitFace !== b.canHitFace) return a.canHitFace ? 1 : -1;
      if (target.shield) return a.atk - b.atk;
      const aKills = a.atk >= target.hp;
      const bKills = b.atk >= target.hp;
      if (aKills !== bKills) return aKills ? -1 : 1;
      if (aKills) return a.atk - b.atk;
      return b.atk - a.atk;
    });

    for (const idx of candidates) {
      const a = aState[idx];
      const nextA = aState.map((x) => ({ ...x }));
      const nextT = tState.map((x) => ({ ...x }));
      const na = nextA[idx];
      const nt = nextT[targetIdx];

      let actionDesc;
      if (nt.shield) {
        nt.shield = false;
        actionDesc = `${unitDisplayName(na)} 破 ${unitDisplayName(nt, "嘲讽")}(圣盾)`;
      } else {
        nt.hp -= na.atk;
        actionDesc = `${unitDisplayName(na)} 撞 ${unitDisplayName(nt, "嘲讽")}${nt.hp <= 0 ? "(击杀)" : ""}`;
      }

      na.rem -= 1;
      if (!na.isHero && nt.atk > 0) {
        if (na.shield) {
          na.shield = false;
        } else {
          na.hp -= nt.atk;
          if (na.hp <= 0) {
            na.rem = 0;
          }
        }
      }

      steps.push(actionDesc);
      dfs(nextA, nextT, steps);
      steps.pop();
    }
  }

  dfs(initA, initT, []);

  if (bestFace < 0) {
    return {
      cleared: false,
      faceDamage: 0,
      tradeSteps: [],
      remainingAttackers: [],
    };
  }

  return {
    cleared: true,
    faceDamage: bestFace,
    tradeSteps: bestSteps,
    remainingAttackers: bestRemaining || [],
  };
}

function resolveHeroPowerAction(hp, friendlyHero, cardIdIndex) {
  if (!hp || hp.exhausted) return null;
  const rawId = String(hp.cardId || "").trim();
  const baseId = stripCorePrefix(rawId);
  const nameFromMap =
    HERO_POWER_BY_ID[rawId] ||
    HERO_POWER_BY_ID[baseId] ||
    getCardMetaName(hp, cardIdIndex);
  const effect = HERO_POWER_EFFECTS[nameFromMap];
  if (!effect) return null;

  const cost = getCardCost(hp, effect.defaultCost, cardIdIndex);
  if (effect.kind === "dagger_mastery") {
    if (friendlyHero && friendlyHero.atk > 0) return null;
    return {
      kind: "hero_buff",
      name: `技能·${effect.label}`,
      cost,
      damage: effect.damage,
      bypassTaunt: false,
      needsBoardSlot: false,
      spellScaling: false,
    };
  }
  return {
    kind: effect.kind,
    name: `技能·${effect.label}`,
    cost,
    damage: effect.damage,
    bypassTaunt: effect.kind === "spell_hp",
    needsBoardSlot: false,
    spellScaling: false,
  };
}

function collectHandActions(friendlyHand, cardIdIndex, spellPower) {
  const actions = [];
  for (const card of friendlyHand || []) {
    const rawId = String(card.cardId || "").trim();
    const baseId = stripCorePrefix(rawId);
    const metaName = getCardMetaName(card, cardIdIndex);
    const keyName =
      DIRECT_DAMAGE_BY_CARDID[rawId] ||
      DIRECT_DAMAGE_BY_CARDID[baseId] ||
      (DIRECT_DAMAGE_BY_NAME[metaName] ? metaName : null);
    if (!keyName) continue;

    const spec = DIRECT_DAMAGE_BY_NAME[keyName];
    if (!spec) continue;
    const cost = getCardCost(card, spec.defaultCost, cardIdIndex);
    const dmg =
      spec.type === "spell" ? spec.damage + Math.max(0, spellPower || 0) : spec.damage;

    actions.push({
      kind: spec.type,
      name: metaName || keyName,
      cost,
      damage: dmg,
      bypassTaunt: spec.bypassTaunt,
      needsBoardSlot: spec.type === "charge",
    });
  }
  return actions;
}

function optimizeSpendableDamage(actions, { manaBudget, freeBoardSlots, heroFaceSwings }) {
  const usable = actions.filter((a) => {
    if (a.cost > manaBudget) return false;
    if (a.kind === "hero_buff" && heroFaceSwings <= 0) return false;
    if (a.needsBoardSlot && freeBoardSlots <= 0) return false;
    return true;
  });

  // Cap search size defensively (a Hearthstone hand holds at most 10 cards + 1 hero power)
  const items = usable.slice(0, 12);
  let bestDmg = 0;
  let bestSpent = 0;
  let bestChosen = [];

  function dfs(idx, remMana, remSlots, curDmg, curSpent, chosen) {
    if (
      curDmg > bestDmg ||
      (curDmg === bestDmg && (chosen.length < bestChosen.length || (chosen.length === bestChosen.length && curSpent < bestSpent)))
    ) {
      bestDmg = curDmg;
      bestSpent = curSpent;
      bestChosen = [...chosen];
    }
    if (idx >= items.length) return;

    // Upper bound prune
    let remMax = curDmg;
    for (let j = idx; j < items.length; j++) {
      remMax +=
        items[j].kind === "hero_buff"
          ? items[j].damage * Math.max(1, heroFaceSwings)
          : items[j].damage;
    }
    if (remMax < bestDmg) return;

    const item = items[idx];
    const slotCost = item.needsBoardSlot ? 1 : 0;
    if (item.cost <= remMana && slotCost <= remSlots) {
      const gain =
        item.kind === "hero_buff"
          ? item.damage * Math.max(1, heroFaceSwings)
          : item.damage;
      chosen.push({ ...item, effectiveDamage: gain });
      dfs(idx + 1, remMana - item.cost, remSlots - slotCost, curDmg + gain, curSpent + item.cost, chosen);
      chosen.pop();
    }
    dfs(idx + 1, remMana, remSlots, curDmg, curSpent, chosen);
  }

  dfs(0, manaBudget, freeBoardSlots, 0, 0, []);
  return { damage: bestDmg, spentMana: bestSpent, chosen: bestChosen };
}

function evaluateBoard(boardState, { cardIdIndex = null } = {}) {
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
      warnings: [],
    };
  }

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
        ? planTurnPlay(bs, { cardIdIndex, attackers: [], opponentMinions: bs.opponentMinions })
        : null,
      warnings,
    };
  }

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
      rem: atkCap.attacks,
      canHitFace: atkCap.canHitFace,
    });
  }

  const friendlyHero = bs.friendlyHero || null;
  if (friendlyHero) {
    const heroCap = getRemainingAttacks(friendlyHero, { isHero: true });
    if (heroCap.attacks > 0) {
      attackers.push({
        id: friendlyHero.id,
        isHero: true,
        name: "我方英雄",
        atk: friendlyHero.atk,
        hp: Math.max(1, (Number(friendlyHero.health) || 30) - (Number(friendlyHero.damage) || 0)),
        shield: Boolean(friendlyHero.immune),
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
    });
  }

  const clearRes = solveTauntClear(attackers, taunts);
  const availableMana = Math.max(0, Number(bs.availableMana || 0));
  const spellPower = Math.max(0, Number(bs.spellPower || 0));
  const freeBoardSlots = Math.max(0, 7 - (bs.friendlyMinions || []).length);

  const spendable = [];
  const hpAction = resolveHeroPowerAction(bs.friendlyHeroPower, friendlyHero, cardIdIndex);
  if (hpAction) spendable.push(hpAction);
  spendable.push(...collectHandActions(bs.friendlyHand, cardIdIndex, spellPower));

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

  // Also check pure bypass-taunt direct damage path in case taunts blocked board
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

  const maxTotalDamage = boardFaceDamage + chosenPlan.damage;
  const hasLethal = oppEffectiveHp > 0 && maxTotalDamage >= oppEffectiveHp;

  const lethalSteps = [];
  if (useBoard) {
    for (const ts of clearRes.tradeSteps) {
      lethalSteps.push(ts);
    }
    if (boardFaceDamage > 0) {
      const remFaceUnits = clearRes.remainingAttackers.filter((a) => a.canHitFace && a.rem > 0);
      if (remFaceUnits.length === 1 && remFaceUnits[0].rem === 1) {
        lethalSteps.push(`${remFaceUnits[0].name} 打脸 (${boardFaceDamage}伤)`);
      } else {
        lethalSteps.push(
          `${clearRes.tradeSteps.length ? "其余单位" : "场上全员"}打脸 (${boardFaceDamage}伤)`
        );
      }
    }
  }
  for (const act of chosenPlan.chosen) {
    if (act.kind === "hero_buff") {
      lethalSteps.push(`${act.name} + 英雄打脸 (+${act.effectiveDamage}伤)`);
    } else if (act.kind === "charge") {
      lethalSteps.push(`拍下冲锋 ${act.name} 打脸 (${act.effectiveDamage}伤)`);
    } else {
      lethalSteps.push(`${act.name} 打脸 (${act.effectiveDamage}伤)`);
    }
  }

  const playSuggestion =
    bs.isMyTurn && !hasLethal
      ? planTurnPlay(bs, {
          cardIdIndex,
          attackers,
          opponentMinions: bs.opponentMinions,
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
    maxTotalDamage,
    hasLethal,
    tauntsCleared: useBoard,
    lethalSteps,
    playSuggestion,
    warnings,
  };
}

module.exports = {
  evaluateBoard,
  planTurnPlay,
  getRemainingAttacks,
};
