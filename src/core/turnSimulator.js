"use strict";

/**
 * D65：纯本地单回合局部推演（零 Electron、零网络）。
 *
 * 作用：在内存副本里把 3~5 条候选「出牌 + 攻击/交换」路线各跑一遍单回合结算，
 * 按回合末最终场面打分，挑出最优终局路线，给 3B/7B 一句可直接采纳的结论。
 *
 * 复用优先：
 *   - 直伤表 / 默认费用 / 法强加成口径来自 lethalSolver.DIRECT_DAMAGE_BY_NAME；
 *   - AOE 规格来自 aoeSpec.getAoeSpec；
 *   - 斩杀压倒一切由内存结算后敌方血甲<=0 自然触发 LETHAL_SCORE（不自建第二套斩杀表）；
 *     aiCoach 注入时若已有 D63【必杀线】，本行让位不重复。
 * 本模块只做「轻量顺序结算 + 打分」，不做全新搜路，避免与 D63 战斗行 / D64 排序打架。
 */
const { applyPlay, applyAttack, handAssetValue } = require("./turnSettle");
const { buildOrderContext, orderPlays, retentionPenalty, heroOnlyPenalty, zeeDoubleBattlecryPenalty } = require("./turnOrderRules");
const { LETHAL_SCORE, heroEffectiveHp, lineMetrics, scoreEndOfTurn, buildGbdtContext, recordGbdtRoute } = require("./turnScoring");
const { getWeights } = require("./weightStore");
// D81：1 层 Top-K 之上再算一层对手反手（反杀 / 白吃 / 群解）。
const { simulateOppCounter } = require("./oppCounterSim");
const { scoreLocationWeaponDelta } = require("./decisionIntelBridge");
// D82：跳费机会成本 / 逐步行费 / 光环窗口期。
const {
  validateManaSequence,
  coinOpportunityPenalty,
  auraWindowPenalty,
  isCoinPlay,
  isPointlessCoinLine,
} = require("./tempoDiscipline");
const COUNTER_TOP_K = 8;
const { resolveHeraldState } = require("./heraldCombat");
const { ZEE_READY_PROGRESS } = require("./heroPowerBrief");
const {
  enrichPlayFromHand,
  isHighPressureNoHold,
  buildExtraSimCandidates,
  extraPlayValueBonus,
  orderRaceSynergyPlays,
} = require("./turnSimCandidates");

const MAX_SUMMARY_CHARS = 55;
const MAX_LINES = 8;
// D90：复杂场面（手牌多 + 双方随从多）时同步推演的硬预算，超时截断返回当前最优，
// 防止主线程被一次性算满几十条路线卡死（表现为「发现/复杂场面拖牌粘手」）。
const SIM_TIME_BUDGET_MS = 35;
const { createDeadline } = require("./throttle");

function num(v, d = 0) {
  if (v == null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function clip(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function effHp(u) {
  if (!u) return 0;
  if (u.hp != null) return Math.max(0, num(u.hp));
  return Math.max(0, num(u.health) - num(u.damage));
}

/** 快照单位 -> 内存副本单位（只保留本回合结算要用的字段）。 */
function simUnit(u, mine) {
  if (!u) return null;
  return {
    id: u.id,
    pos: num(u.pos || u.zonePos),
    cardId: String(u.cardId || ""),
    name: u.name || u.entityName || "随从",
    atk: num(u.atk),
    hp: effHp(u),
    taunt: Boolean(u.taunt),
    shield: Boolean(u.shield || u.divineShield),
    poisonous: Boolean(u.poisonous),
    charge: Boolean(u.charge),
    windfury: Boolean(u.windfury),
    megaWindfury: Boolean(u.megaWindfury),
    frozen: Boolean(u.frozen),
    dormant: Boolean(u.dormant),
    spellPower: u.sp != null ? num(u.sp) : num(u.spellPower),
    scriptDataNum1: num(u.scriptDataNum1),
    rem: mine ? Math.max(0, num(u.rem, num(u.atk) > 0 ? 1 : 0)) : 0,
    canHitFace: mine ? u.canHitFace !== false : false,
    race: u.race || (Array.isArray(u.races) ? u.races[0] : "") || u.cardRace || "",
    text: u.text || "",
  };
}

/** boardSnapshot -> 可结算的内存副本（深拷贝，绝不改调用方的快照）。 */
function cloneState(snap, opts = {}) {
  const s = snap || {};
  const me = s.me || {};
  const opp = s.opp || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const locs = Array.isArray(me.locations) ? me.locations : [];
  const mineUnits = (Array.isArray(me.minions) ? me.minions : []).map((m) => simUnit(m, true));
  // 真实快照 me.spellPower 已含场上随从法强；与场内合计取较大值，避免重复累加。
  const fieldSpellPower = mineUnits.reduce((sum, u) => sum + (u && u.hp > 0 ? num(u.spellPower) : 0), 0);
  const handCopy = hand.map((c) => ({
    // D79：实体 ID 是逐张扣牌的唯一锚点；同名牌靠它区分，绝不按牌名合并。
    entityId: String(c.id || c.entityId || ""),
    name: c.name || c.entityName || "",
    cardId: c.cardId || "",
    cost: c.cost != null ? num(c.cost, null) : null,
    type: c.type || (c.cardType === "MINION" ? "M" : c.cardType === "SPELL" ? "S" : ""),
    damage: c.damage != null ? num(c.damage) : null,
    aoe: Boolean(c.aoe),
    spellPower: num(c.spellPower),
    text: c.text || "",
    race: c.race || (Array.isArray(c.races) ? c.races[0] : "") || c.cardRace || "",
  }));
  return {
    mana: Math.max(0, num(s.mana && s.mana.avail)),
    turn: Math.max(1, num(s.displayTurn || s.turn, 1)),
    spellPower: Math.max(num(me.spellPower), fieldSpellPower),
    locationsCount: locs.length,
    rightmostLocationPos: locs.reduce((mx, l) => Math.max(mx, num(l && (l.pos || l.zonePos))), 0),
    herald: resolveHeraldState(s),
    _cardTextIndex: (opts && opts.cardTextIndex) || null,
    me: {
      hp: Math.max(0, num(me.hp, 30) - num(me.damage)),
      armor: num(me.armor),
      minions: mineUnits,
    },
    opp: {
      hp: Math.max(0, num(opp.hp, 30) - num(opp.damage)),
      armor: num(opp.armor),
      minions: (Array.isArray(opp.minions) ? opp.minions : []).map((m) => simUnit(m, false)),
    },
    hand: handCopy,
    _initialHand: handCopy.map((c) => ({ ...c })),
  };
}

function lineFromCandidate(c, idx) {
  const candidate = c || {};
  const plays = Array.isArray(candidate.plays)
    ? candidate.plays.map((p) => ({ ...p }))
    : candidate.name
      ? [{ name: candidate.name, cardId: candidate.cardId, entityId: candidate.entityId, cost: candidate.cost, type: candidate.type, damage: candidate.damage, aoe: candidate.aoe }]
      : [];
  return {
    id: candidate.id != null ? candidate.id : `L${idx + 1}`,
    label: candidate.label || candidate.summary || candidate.name || `路线${idx + 1}`,
    plays,
    // D82：`hold` 是「保留手牌空过」基线，不产出任何出牌步骤。
    hold: Boolean(candidate.hold),
    attack: candidate.attack || "trade",
  };
}

function buildSummary(line, state, score) {
  const acts = [];
  for (const p of line._applied || []) if (p.text) acts.push(p.text);
  for (const n of line._attacks || []) acts.push(n);
  const oppHp = heroEffectiveHp(state.opp);
  const tail = oppHp <= 0 ? "回合末斩杀" : `回合末敌${oppHp}血/我方${state.me.minions.filter((m) => m && m.hp > 0).length}随从`;
  const body = acts.length ? acts.slice(0, 3).join("→") : "空过";
  return clip(`${body}；${tail}（评分${score}）`, MAX_SUMMARY_CHARS);
}

/**
 * 主入口：在内存里推演 3~5 条候选，选出得分最高的终局路线。
 * 返回 null 表示无有效路线（空候选 / 异常），调用方必须容忍。
 *
 * @param {object} boardSnapshot boardSnapshot 形态
 * @param {Array} candidates 候选路线（结构化 {plays,attack} 或简化 {name,cost,...}）
 * @param {object} opts { cardIdIndex, tactical, strategies, deckProfile, cardTextIndex }
 */
function simulateTurnLines(boardSnapshot, candidates, opts = {}) {
  if (!boardSnapshot || !Array.isArray(candidates) || candidates.length === 0) return null;
  // 斩杀判定只用于结果标注：是否注入 Prompt 由 aiCoach 依据 D63【必杀线】决定。
  // 这里不提前 return，因为测试要看「斩杀路线得分压倒非斩杀路线」——那是打出来的，不是判出来的。
  const lines = candidates.slice(0, MAX_LINES).map(lineFromCandidate).filter((l) => l.plays.length > 0 || l.hold);
  if (!lines.length) return null;

  const strategies = Array.isArray(opts.strategies) && opts.strategies.length
    ? opts.strategies
    : ["trade", "face"];
  // D78：排序上下文（手牌数 / 危急判定 / 核心牌与配合锁）整回合只算一次，
  // 每条路线共享；`deckProfile` 缺省时规则表为空 → 不排序、不扣分。
  const orderCtx = buildOrderContext(boardSnapshot, opts);
  // D80：可学习权重按卡组原型分桶；缺省落 default，与旧版常数逐项相同。
  const simWeights = opts.weights || getWeights((opts.deckProfile && opts.deckProfile.speed) || "");
  orderCtx.weights = simWeights;
  const scoredList = [];
  // GBDT：回合初一次性算 holdWinRate 与 W0，并重置本回合统计（分支不变性）。
  let gbdtCtx = null;
  try {
    gbdtCtx = buildGbdtContext(cloneState(boardSnapshot, opts), boardSnapshot.mana && boardSnapshot.mana.max);
  } catch {
    gbdtCtx = null;
  }
  // D90：时间预算上限。opts.timeBudgetMs 可注入（测试用 0 强制截断）；nowImpl 可注入时钟。
  const budgetMs = Number.isFinite(opts.timeBudgetMs) ? opts.timeBudgetMs : SIM_TIME_BUDGET_MS;
  const deadline = createDeadline(budgetMs, opts.nowImpl);
  let truncated = false;
  try {
    const manaStart = num(boardSnapshot.mana && boardSnapshot.mana.avail);
    simLoop: for (const line of lines) {
      // 每条路线开始前先看预算：超时立刻停，用已算出的候选返回（不浪费主线程）。
      if (deadline.expired()) {
        truncated = true;
        break simLoop;
      }
      // 出牌顺序在结算前统一整理（0 费跳费 / 信息牌前置），后续 summary 与输出都用这份。
      line.plays = orderRaceSynergyPlays(orderPlays(line.plays, orderCtx), opts.cardTextIndex || null);
      // D82：逐步行费硬校验——超费或费用未知的线直接判非法，不靠 applyPlay 静默跳过。
      const check = validateManaSequence(line.plays, manaStart, opts.cardTextIndex || null);
      if (!check.ok) continue;
      // 架构级硬拦截：无意义交幸运币（其余出牌总费用 <= 当前可用法力且无配合需求）直接剪枝。
      if (
        isPointlessCoinLine(line.plays, manaStart, {
          cardTextIndex: opts.cardTextIndex || null,
          boardSnapshot,
        })
      ) {
        continue;
      }
      for (const strategy of strategies) {
        if (deadline.expired()) {
          truncated = true;
          break simLoop;
        }
        const state = cloneState(boardSnapshot, opts);
        state._manaStart = state.mana;
        state._gbdtCtx = gbdtCtx;
        const oppMinionsBefore = state.opp.minions.filter((m) => m && m.hp > 0).length;
        const applied = [];
        for (const play of line.plays) {
          const r = applyPlay(state, play);
          if (r) applied.push(r);
          // 法力不够的动作直接跳过，不把整条路线判废（保留其余已生效动作）
        }
        const attacks = applyAttack(state, strategy);
        const lethal = heroEffectiveHp(state.opp) <= 0;
        const boardKill = Math.max(
          0,
          oppMinionsBefore - state.opp.minions.filter((m) => m && m.hp > 0).length
        );
        const penalty = retentionPenalty(line.plays, orderCtx, { lethal, boardKill });
        const heroPenalty = heroOnlyPenalty(line.plays, boardSnapshot);
        // D95：兹伊 4/5 时用低费随从吃掉双倍战吼，重罚到「宁可空过」。
        const zeeCost = zeeDoubleBattlecryPenalty(line.plays, boardSnapshot, opts);
        // D82：交币机会成本（必杀豁免）+ 光环/Buff 窗口期断档。
        const coinCost = coinOpportunityPenalty(line.plays, {
          lethal,
          cardTextIndex: opts.cardTextIndex || null,
        });
        const auraCost = auraWindowPenalty(
          line.plays,
          {
            myMinions: state.me.minions,
            handAfter: state.hand,
            manaLeft: state.mana,
            playedMinion: line.plays.some((p) => /^(M|MINION|L)$/i.test(String(p.type || ""))),
          },
          opts.cardTextIndex || null
        );
        const extraVal = extraPlayValueBonus(line.plays, boardSnapshot, opts);
        const handAsset = handAssetValue(state, simWeights);
        let guardDelta = 0;
        for (const p of line.plays) guardDelta += scoreLocationWeaponDelta(p, boardSnapshot, opts).delta;
        const score =
          scoreEndOfTurn(state, simWeights) +
          extraVal +
          handAsset +
          guardDelta -
          penalty -
          heroPenalty -
          coinCost -
          auraCost -
          zeeCost;
        scoredList.push({ line, strategy, score, baseScore: score, state, applied, attacks });
      }
    }
  } catch {
    return null;
  }
  if (!scoredList.length) return null;
  // 稳定排序：同分保留「先被枚举到的」那条，与旧版「严格大于才替换」的结果一致。
  scoredList.sort((a, b) => b.score - a.score);
  // D81：只对 Top-K 做 2 层反推（省算力），扣完重排；没有对手上下文时全部 0 惩罚。
  const oppContext = opts.oppContext || null;
  if (oppContext) {
    const aliveOf = (list) =>
      (Array.isArray(list) ? list : [])
        .filter((m) => m && m.hp > 0)
        .map((m) => ({ atk: m.atk, hp: m.hp, taunt: m.taunt }));
    for (const item of scoredList.slice(0, COUNTER_TOP_K)) {
      // D90：反推同样受预算约束——超时就停，剩余候选保留 baseScore（0 惩罚）。
      if (deadline.expired()) {
        truncated = true;
        break;
      }
      const post = {
        ...lineMetrics(item.state),
        myMinions: aliveOf(item.state.me.minions),
        oppMinions: aliveOf(item.state.opp.minions),
      };
      item.counter = simulateOppCounter(post, oppContext, simWeights);
      item.score = item.baseScore - item.counter.counterPenalty;
    }
    scoredList.sort((a, b) => b.score - a.score);
  }
  const hasNonHold = scoredList.some((item) => !item.line.hold);
  const blockHold = isHighPressureNoHold(boardSnapshot, hasNonHold);
  const best = blockHold
    ? scoredList.find((item) => !item.line.hold) || scoredList[0]
    : scoredList[0];

  if (gbdtCtx && Number.isFinite(best.state._gbdtWin)) recordGbdtRoute({ best: best.state._gbdtWin });
  const outLine = { ...best.line, attack: best.strategy };
  outLine._applied = best.applied;
  outLine._attacks = best.attacks;
  return {
    bestLine: {
      id: outLine.id,
      label: outLine.label,
      plays: outLine.plays,
      attack: best.strategy,
    },
    score: best.score,
    summary: buildSummary(outLine, best.state, best.score),
    // D90：是否因时间预算截断（诊断用；正常场面恒为 false，不影响既有字段）。
    _timeBudgetTruncated: truncated,
    oppEffectiveHp: heroEffectiveHp(best.state.opp),
    // D77：全部已结算路线（按分数降序），双路线对比器只读这里，不重复推演。
    lines: scoredList.filter((item) => !item.line.hold).map((item, idx) => ({
      id: item.line.id || `L${idx + 1}`,
      label: item.line.label,
      attack: item.strategy,
      score: item.score,
      baseScore: item.baseScore,
      counterPenalty: item.counter ? item.counter.counterPenalty : 0,
      counterRiskTag: item.counter ? item.counter.counterRiskTag : "",
      lethalRisk: item.counter ? item.counter.lethalRisk : 0,
      aoeLoss: item.counter ? item.counter.aoeLoss : 0,
      tradeLoss: item.counter ? item.counter.tradeLoss : 0,
      plays: item.line.plays.map((p) => ({
        name: p.name || "",
        cardId: p.cardId || "",
        cost: num(p.cost),
      })),
      metrics: lineMetrics(item.state),
    })),
  };
}

/**
 * 便捷入口：从 tactical.playSuggestion（A/B/C）构造候选并推演。
 * aiCoach 只调这一句，不在 Prompt 拼装里堆推演细节。
 * @param {object} snap boardSnapshot
 * @param {object} tactical tacticalEngine 结果
 * @param {object} opts { cardIdIndex, strategies, deckProfile, cardTextIndex }
 */
function simulateFromTactical(snap, tactical, opts = {}) {
  const tac = tactical || (snap && snap.tactical) || null;
  const sug = tac && tac.playSuggestion;
  if (!sug) return null;
  const base = sug.plan && Array.isArray(sug.plan.plays) ? sug.plan.plays : [];
  if (!base.length) return null;

  const handList = (snap && snap.me && snap.me.hand) || [];
  const plays = base.map((p) =>
    enrichPlayFromHand(
      {
        name: p.name || p.shortName || "",
        cardId: p.cardId || "",
        entityId: p.id || p.entityId || "",
        isTempMana: Boolean(p.isTempMana),
        cost: p.cost,
        type: p.type || (p.isHeroPower ? "HP" : ""),
        damage: p.damage != null ? p.damage : null,
        aoe: Boolean(p.aoe),
        atk: p.atk,
        hp: p.hp,
        spellPower: p.spellPower,
        taunt: p.taunt,
        charge: p.charge,
      },
      handList,
      opts.cardTextIndex || null
    )
  );
  const candidates = [];
  const availMana = num(snap && snap.mana && snap.mana.avail);
  const pushWithCoinFree = (labelPrefix, srcPlays, attack) => {
    candidates.push({ id: `${labelPrefix}-${attack}`, label: trimLabel(sug.summary, labelPrefix), plays: srcPlays, attack });
    if (isPointlessCoinLine(srcPlays, availMana, { cardTextIndex: opts.cardTextIndex || null, boardSnapshot: snap })) {
      const stripped = srcPlays.filter((p) => !isCoinPlay(p));
      if (stripped.length) {
        candidates.push({ id: `${labelPrefix}-nocoin-${attack}`, label: "不交币稳健线", plays: stripped, attack });
      }
    }
  };
  pushWithCoinFree("trade", plays, "trade");
  pushWithCoinFree("face", plays, "face");
  for (const ex of buildExtraSimCandidates(snap, plays, opts)) {
    candidates.push(ex);
  }
  const hpNow = (snap && snap.me && snap.me.heroPower) || {};
  const zeeWaste =
    hpNow.cardId === "JAIL_800hp2" &&
    num(hpNow.scriptDataNum1) === ZEE_READY_PROGRESS &&
    plays.some((p) => /^(M|MINION|L)$/i.test(String(p.type || "")) && num(p.cost, 99) <= 2);
  if ((plays.some((p) => p.isTempMana) || zeeWaste) && !isHighPressureNoHold(snap, plays.length > 0)) {
    candidates.push({ id: "hold", label: "保留手牌", hold: true, plays: [], attack: "trade" });
  }
  const alts = Array.isArray(sug.alternatives) ? sug.alternatives : [];
  for (const alt of alts.slice(0, 3)) {
    const altPlays = (alt.plan && Array.isArray(alt.plan.plays) ? alt.plan.plays : []).map((p) => ({
      name: p.name || p.shortName || "",
      cardId: p.cardId || "",
      entityId: p.id || p.entityId || "",
      isTempMana: Boolean(p.isTempMana),
      cost: p.cost,
      type: p.type || "",
      damage: p.damage,
      aoe: Boolean(p.aoe),
      atk: p.atk,
      hp: p.hp,
    }));
    if (altPlays.length) {
      candidates.push({ id: alt.label || "alt", label: trimLabel(alt.summary, "备选"), plays: altPlays, attack: "trade" });
    }
  }
  return simulateTurnLines(snap, candidates, opts);
}

function trimLabel(text, fallback) {
  const s = String(text || "").trim();
  return s ? clip(s, 20) : fallback;
}

module.exports = {
  simulateTurnLines,
  simulateFromTactical,
  scoreEndOfTurn,
  cloneState,
  lineMetrics,
  MAX_SUMMARY_CHARS,
  LETHAL_SCORE,
  SIM_TIME_BUDGET_MS,
};
