"use strict";

// playAdvisor 的英雄技能评分 / 出牌排序 / 组合搜索纯逻辑（从 `playAdvisor` 拆出，零 Electron 依赖）。
const { HERO_POWER_EFFECTS } = require("./lethalSolver");
const { normalizeCardId } = require("./constants");
const { cardStatsTieBreak } = require("./slotAdvisor");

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

module.exports = {
  HERO_POWER_BASE_SCORE,
  isFrontLoadedHeroPower,
  getCardStat,
  sortPlayActions,
  searchBestCombo,
};
