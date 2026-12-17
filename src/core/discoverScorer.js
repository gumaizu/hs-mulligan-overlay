"use strict";

const {
  TAG_FACE_DMG,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_SURVIVE,
  TAG_TAUNT,
  TAG_VALUE_CHAIN,
  TAG_CHEAP_SPELL,
  tagCard,
  maxDamage,
} = require("./cardRoleTagger");
const { effectiveHp, boardAttack, nextMana } = require("./tacticalPosture");
const { normalizeCardId } = require("./constants");
// D80：四档标签权重与任务协同加分可学习（按原型分桶），默认值与旧版逐项相同。
const { getWeights } = require("./weightStore");
const { scoreDarkGiftBonus } = require("./darkGiftMeta");
const { checkDiscoverCardLethal } = require("./lethalFinder");
const {
  SITUATION_DEFEND,
  SITUATION_LETHAL,
  SITUATION_CONTROL,
  SITUATION_EVEN,
  SITUATION_LABEL,
  buildTagWeights,
  WEIGHTS,
  DEFEND_HP,
  DEFEND_OPP_MINIONS,
  LETHAL_OPP_HP,
  SECOND_TAG_RATIO,
  REST_TAG_CAP,
  QUEST_BONUS,
  TIMING_CURVE_BONUS,
  TIMING_NEXT_BONUS,
  TIMING_EXCEPTION_BONUS,
  CLOG_PENALTY,
  HAND_FULL_PENALTY,
  EMPTY_BOARD_PENALTY,
  LETHAL_SCORE,
  RECOMMEND_MIN_SCORE,
  EXCEPTION_TAGS,
  DRAW_DERIVE_RE,
  toCost,
  hasOnCurveCard,
  isTrueSaveFor,
  buildReason,
} = require("./discoverScorerRules");

/**
 * 跨职业发现情境打分（D75）。
 *
 * 发现三选一原来只看「本卡组发现牌胜率」，跨职业牌一律 `无统计`。
 * 这里改用**情境效用**：按当前局势给 7 个功能标签配权重，再叠加任务协同、
 * 费用时效与三条硬红线。纯规则、零网络，任何职业的牌都能算。
 *
 * 四档局势（先判危急防守，再判叫杀，最后才是控场/均势）：
 *   defend  危急防守：血 <=12 / 对面场攻 >= 半血 / 对面 3 随从 / 明面伤害够斩杀
 *   lethal  叫杀抢血：对面 <=15 血，或我方是进攻方
 *   control 控场资源：我方防守方且场面安全
 *   even    均势过渡：其余情况
 *
 * 多标签衰减：`W1 + 0.35*W2 + min(5, 其余标签权重和)`，防止万金油杂毛牌刷分。
 * 「抉择」牌拆分支后各算一次，只取最高分支，绝不叠加。
 */

function effectOf(cardId, cardTextIndex) {
  if (!cardId || !cardTextIndex || typeof cardTextIndex.get !== "function") return "";
  const raw = cardTextIndex.get(normalizeCardId(cardId));
  if (typeof raw === "string") return raw;
  return raw && raw.text ? String(raw.text) : "";
}

/** 对手英雄技能的明面伤害：优先读牌面文本，读不到就按 1 点保守估。 */
function heroPowerDamage(snapshot, cardTextIndex) {
  const hp = snapshot && snapshot.opp && snapshot.opp.heroPower;
  if (!hp || !hp.ready) return 0;
  const dmg = maxDamage(effectOf(hp.cardId, cardTextIndex));
  return dmg > 0 ? dmg : 1;
}

/** 死亡威胁：对面明面场攻 + 英雄技能 >= 我方血 + 甲。 */
function deathThreatOf(snapshot, cardTextIndex) {
  const snap = snapshot || {};
  const me = snap.me || {};
  const incoming = boardAttack(snap.opp) + heroPowerDamage(snap, cardTextIndex);
  const effHp = effectiveHp(me);
  return {
    deadly: effHp > 0 && incoming >= effHp,
    incoming,
    effHp,
    deficit: Math.max(0, incoming - effHp),
  };
}

/** 四档局势判定；返回 code + 一句中文依据。 */
function detectSituation({ boardSnapshot = null, role = "", cardTextIndex = null } = {}) {
  const snap = boardSnapshot || {};
  if (!snap.active) {
    return { code: SITUATION_EVEN, label: SITUATION_LABEL[SITUATION_EVEN], reason: "局面未知" };
  }
  const me = snap.me || {};
  const opp = snap.opp || {};
  const myHp = effectiveHp(me);
  const oppHp = effectiveHp(opp);
  const oppAtk = boardAttack(opp);
  const oppMinions = (opp.minions || []).length;
  const threat = deathThreatOf(snap, cardTextIndex);

  let code = SITUATION_EVEN;
  let reason = "均势过渡";
  if (myHp <= DEFEND_HP) {
    code = SITUATION_DEFEND;
    reason = `我方血线 ${myHp} 见底`;
  } else if (oppAtk >= Math.max(1, Math.ceil(myHp / 2))) {
    code = SITUATION_DEFEND;
    reason = `对面 ${oppAtk} 场攻过半血`;
  } else if (oppMinions >= DEFEND_OPP_MINIONS) {
    code = SITUATION_DEFEND;
    reason = `对面 ${oppMinions} 个随从压场`;
  } else if (threat.deadly) {
    code = SITUATION_DEFEND;
    reason = `对面明面 ${threat.incoming} 伤够斩杀`;
  } else if (oppHp <= LETHAL_OPP_HP) {
    code = SITUATION_LETHAL;
    reason = `对面只剩 ${oppHp} 血`;
  } else if (role === "aggressor") {
    code = SITUATION_LETHAL;
    reason = "我方进攻方";
  } else if (role === "defender") {
    code = SITUATION_CONTROL;
    reason = "我方防守方且场面安全";
  }
  return { code, label: SITUATION_LABEL[code], reason };
}

/**
 * 单分支打分。`ctx` 是整局口径（局势/法力/手牌/红线），`variant` 是这张牌
 * （抉择牌则是其中一条分支）的标签结果。
 */
function scoreVariant({ variant, text, cost, ctx }) {
  const tags = variant.tags || [];
  const weights = { ...ctx.weights };
  // 血量安全时保命不值钱；有死亡威胁时只有真救命牌保留保命权重。
  if (ctx.hpSafe) weights[TAG_SURVIVE] = 0;
  const falseSave =
    ctx.deathThreat && tags.includes(TAG_SURVIVE) && !isTrueSaveFor(text, ctx.deficit);
  if (ctx.deathThreat) {
    weights[TAG_SURVIVE] = falseSave ? 0 : ctx.weights[TAG_SURVIVE] || 0;
  }

  const sorted = tags
    .map((t) => ({ tag: t, weight: weights[t] || 0 }))
    .filter((x) => x.weight > 0)
    .sort((a, b) => b.weight - a.weight);

  let score = 0;
  let bestTag = "";
  if (sorted.length > 0) {
    bestTag = sorted[0].tag;
    score = sorted[0].weight;
    if (sorted.length > 1) score += SECOND_TAG_RATIO * sorted[1].weight;
    if (sorted.length > 2) {
      const rest = sorted.slice(2).reduce((s, x) => s + x.weight, 0);
      score += Math.min(REST_TAG_CAP, rest);
    }
  }

  // 任务协同：挂任务时资源/低费法术独立 +20，不参与多标签衰减。
  if (ctx.questActive && (tags.includes(TAG_VALUE_CHAIN) || tags.includes(TAG_CHEAP_SPELL))) {
    score += Number.isFinite(ctx.questBonus) ? ctx.questBonus : QUEST_BONUS;
  }

  // 费用时效：只在「手里没有适费牌」时给当回合/下回合加分。
  // 假保命牌连时效分也不给：拉不出斩杀线的小回血，当回合打出去也救不了命。
  if (cost !== null && !falseSave) {
    // 例外只给「这张牌在当前局势真有用」的牌：权重被死亡威胁归零的小回血
    // 不能靠 +35 的时效加分把自己救回来（否则假保命牌照样置顶）。
    const exception =
      sorted.length > 0 &&
      (ctx.situation === SITUATION_DEFEND || ctx.situation === SITUATION_LETHAL) &&
      cost <= ctx.avail &&
      tags.some((t) => EXCEPTION_TAGS.has(t));
    if (exception) {
      score += TIMING_EXCEPTION_BONUS;
    } else if (!ctx.onCurve) {
      if (cost <= ctx.avail) score += TIMING_CURVE_BONUS;
      else if (cost >= ctx.nextMax - 1 && cost <= ctx.nextMax) score += TIMING_NEXT_BONUS;
    }
    // 卡手惩罚：控场/资源战除外（那边本来就要留高费牌）。
    if (ctx.situation !== SITUATION_CONTROL && cost > ctx.nextMax + 2) score += CLOG_PENALTY;
  }

  // 红线 ②：手牌 9 张时，抽牌/多衍生会爆牌。
  if (ctx.handCount >= 9 && DRAW_DERIVE_RE.test(String(text || ""))) score += HAND_FULL_PENALTY;
  // 红线 ③：对面空场时，纯解牌没有目标。
  // D76 例外：读牌判定「对面随时返场」时，这张解牌正是为下回合准备的，不扣分。
  if (
    ctx.oppMinions === 0 &&
    !ctx.expectBoardThreat &&
    tags.length > 0 &&
    tags.every((t) => t === TAG_REMOVAL || t === TAG_AOE)
  ) {
    score += EMPTY_BOARD_PENALTY;
  }

  // 红线 ①：直伤 >= 对手有效血且当回合打得起 → 直接置顶。
  if (
    tags.includes(TAG_FACE_DMG) &&
    cost !== null &&
    cost <= ctx.avail &&
    variant.damage >= ctx.oppHp
  ) {
    return {
      score: LETHAL_SCORE,
      tags,
      reason: "直伤斩杀",
      bestTag: TAG_FACE_DMG,
      lethal: true,
    };
  }

  return {
    score: Math.round(score * 10) / 10,
    tags,
    reason: "",
    bestTag,
    lethal: false,
  };
}

/**
 * 给一组发现候选打分。
 *
 * `candidates`: `[{cardId, name, cost, type, text, flags}]`
 * `beatdown`: `{role}`（`aggressor` / `defender` / `even`），缺省按均势
 *
 * 返回 `{situation, situationLabel, options, bestIndex, best}`；
 * `best` 为 null 表示没有值得推荐的牌（全是白板）。
 */
function scoreDiscoverOptions({
  candidates = [],
  boardSnapshot = null,
  cardTextIndex = null,
  beatdown = null,
  questActive = null,
  expectBoardThreat = false,
  speed = "",
  weights = null,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const role = (beatdown && beatdown.role) || "";
  const situation = detectSituation({ boardSnapshot: snap, role, cardTextIndex });
  // D80：按卡组原型取权重桶；`weights` 显式传入时优先（学习器 / 测试用）。
  const flat = weights || getWeights(speed);
  const tagWeights = buildTagWeights(flat);
  const threat = deathThreatOf(snap, cardTextIndex);
  const avail = Math.max(0, Number(snap.mana && snap.mana.avail) || 0);
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const handCount = Number.isFinite(Number(me.handCount)) ? Number(me.handCount) : hand.length;
  const quests = Array.isArray(me.activeQuests) ? me.activeQuests : [];
  const ctx = {
    situation: situation.code,
    weights: tagWeights[situation.code] || tagWeights[SITUATION_EVEN],
    avail,
    nextMax: nextMana(snap, "me"),
    onCurve: hasOnCurveCard(hand, avail),
    handCount,
    oppMinions: (opp.minions || []).length,
    oppHp: effectiveHp(opp),
    questActive: questActive === null ? quests.length > 0 : Boolean(questActive),
    questBonus: Number(flat.discQuestBonus ?? QUEST_BONUS) || 0,
    deathThreat: threat.deadly,
    deficit: threat.deficit,
    hpSafe: situation.code !== SITUATION_DEFEND && !threat.deadly,
    // D76：对面手里捏着返场牌时，空场纯解不扣分（红线 ③ 的例外）。
    expectBoardThreat: Boolean(expectBoardThreat),
  };

  const options = (Array.isArray(candidates) ? candidates : []).map((candidate, index) => {
    const card = candidate || {};
    const cost = toCost(card.cost);
    const type = card.type || "";
    const text = String(card.text || "");
    const base = tagCard({ cardId: card.cardId, cost, type, text, flags: card.flags || null });

    // 抉择牌：每条分支单独打分，只取最高那条（绝不把两分支标签叠起来）。
    const variants =
      base.chooseOne && base.branches && base.branches.length
        ? base.branches.map((branch) => ({
            variant: tagCard({ cardId: card.cardId, cost, type, text: branch, flags: card.flags || null }),
            text: branch,
          }))
        : [{ variant: base, text }];

    let best = null;
    for (const item of variants) {
      const result = scoreVariant({ variant: item.variant, text: item.text, cost, ctx });
      if (!best || result.score > best.score) best = result;
    }
    const dg = scoreDarkGiftBonus({
      bonuses: card.bonuses,
      cardText: text,
      atk: card.atk,
      cost,
      situation: situation.code,
      handCount: ctx.handCount,
    });
    let finalScore = Math.round((best.score + dg.scoreDelta) * 10) / 10;
    let reason = buildReason(best, cost, situation.code);
    if (dg.scoreDelta >= 12 && dg.reasonHint) {
      reason = reason
        ? reason.includes(dg.reasonHint)
          ? reason
          : `${reason}·${dg.reasonHint}`
        : `${cost === null ? "" : `${cost}费`}${dg.reasonHint}`;
    }
    let lethal = best.lethal;
    let lethalTag = "";
    const kill = checkDiscoverCardLethal(snap, {
      cardId: card.cardId,
      name: card.name || card.cardId,
      cost,
      type,
      text,
      atk: card.atk,
    });
    if (kill && kill.lethal) {
      lethal = true;
      lethalTag = "[可斩杀]";
      finalScore = LETHAL_SCORE;
      if (!best.lethal) reason = `[可斩杀]${kill.totalDamage}伤`;
    }
    return {
      index: index + 1,
      cardId: String(card.cardId || ""),
      name: String(card.name || card.cardId || ""),
      cost,
      score: finalScore,
      tags: best.tags,
      bestTag: best.bestTag,
      reason,
      lethalTag,
      darkGiftTag: dg.shortTag,
      lethal,
      chooseOne: base.chooseOne,
    };
  });

  let bestIndex = 0;
  for (const opt of options) {
    if (opt.score < RECOMMEND_MIN_SCORE) continue;
    const cur = bestIndex ? options[bestIndex - 1] : null;
    if (
      !cur ||
      opt.score > cur.score ||
      (opt.score === cur.score && (opt.cost === null ? 99 : opt.cost) < (cur.cost === null ? 99 : cur.cost))
    ) {
      bestIndex = opt.index;
    }
  }

  return {
    situation: situation.code,
    situationLabel: situation.label,
    situationReason: situation.reason,
    weights: ctx.weights,
    expectBoardThreat: ctx.expectBoardThreat,
    options,
    bestIndex,
    best: bestIndex ? options[bestIndex - 1] : null,
  };
}

module.exports = {
  SITUATION_DEFEND,
  SITUATION_LETHAL,
  SITUATION_CONTROL,
  SITUATION_EVEN,
  WEIGHTS,
  LETHAL_SCORE,
  deathThreatOf,
  detectSituation,
  scoreVariant,
  scoreDiscoverOptions,
};
