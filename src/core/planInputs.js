"use strict";

/**
 * 出牌候选池构造（D52）。
 *
 * 把「盘面 + 手牌」压成搜索要的输入：可用法力、空位、敌方存活名单、手牌候选动作池、
 * 英雄技能候选、可挂的任务，以及地标/换怪的前置步骤。
 *
 * 抽出来的理由：`planTurnPlay` 原本 325 行里前 125 行全是「准备输入」，真正的搜索与
 * 选优只有后半段。这两件事的**变更频率完全不同**——加一张牌要改候选池，改口径才动搜索。
 *
 * 纯 Node/JS：不 require electron，可单独喂盘面测（本文件的入参就是 boardSnapshot 形态）。
 */

const { isCoinCardId, classifyQuestCard } = require("./constants");
const { stripCorePrefix, getCardMetaName, getCardCost, calcDurability } = require("./boardSnapshot");
const { suggestBoardTrades } = require("./boardTrades");
const { HERO_POWER_EFFECTS, HERO_POWER_BY_ID, DIRECT_DAMAGE_BY_NAME } = require("./lethalSolver");

// 0 费临时加费牌（D41）：幸运币 / 激活。它们本身不产出场面，
// 只有「差这 1 费才能打出关键牌」时才有价值，水晶够用时打出去纯属浪费手牌。
const TEMP_MANA_NAMES = new Set(["激活"]);

function isTempManaCard(cardId, name) {
  const baseId = stripCorePrefix(String(cardId || "").trim());
  if (baseId === "EX1_169") return true; // 激活（经典 / 核心 / 怀旧版同一个 baseId）
  return TEMP_MANA_NAMES.has(String(name || "").trim());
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

/**
 * @param {object} boardState 盘面快照
 * @param {object} opts
 * @param {Map|null} opts.cardIdIndex 卡牌索引
 * @param {Array} opts.attackers 可攻击随从
 * @param {Array} opts.opponentMinions 敌方随从
 * @returns {object} 搜索与选优需要的全部输入
 */
function buildPlanInputs(boardState, { cardIdIndex = null, attackers = [], opponentMinions = [] } = {}) {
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

    const meta =
      rawId && cardIdIndex && typeof cardIdIndex.get === "function" ? cardIdIndex.get(rawId) : null;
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

  return {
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
  };
}

module.exports = { buildPlanInputs, getReadyLocationNames, isTempManaCard, TEMP_MANA_NAMES };
