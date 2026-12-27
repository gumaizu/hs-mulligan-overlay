"use strict";

/**
 * D65 推演纯辅助函数（从 turnSimulator.js 无损拆出，零 Electron、零网络）：
 *   - 数值/文本裁剪、盘面快照深拷贝（simUnit / cloneState）
 *   - 候选路线归一化、终局摘要与路线输出格式化
 *   - tactical.playSuggestion 候选集构造（buildTacticalCandidates）
 */
const { heroEffectiveHp, lineMetrics } = require("./turnScoring");
const { isCoinPlay, isPointlessCoinLine } = require("./tempoDiscipline");
const { resolveHeraldState } = require("./heraldCombat");
const { ZEE_READY_PROGRESS } = require("./heroPowerBrief");
const {
  enrichPlayFromHand,
  isHighPressureNoHold,
  buildExtraSimCandidates,
} = require("./turnSimCandidates");

const { hpOf, attackCount } = require("./unitState");
const { getRemainingAttacks } = require("./boardSnapshot");
const MAX_SUMMARY_CHARS = 55;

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

function trimLabel(text, fallback) {
  const s = String(text || "").trim();
  return s ? clip(s, 20) : fallback;
}

const effHp = (u) => Math.max(0, hpOf(u));

/** 快照单位 -> 内存副本单位（只保留本回合结算要用的字段）。 */
function simUnit(u, mine) {
  if (!u || u.dead) return null;
  const ready = mine && !u.frozen && !u.dormant && !u.cantAttack && u.canAttack !== false;
  const fallback = ready ? getRemainingAttacks(u) : null;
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
    reborn: Boolean(u.reborn),
    windfury: attackCount(u) === 2,
    megaWindfury: attackCount(u) === 4,
    frozen: Boolean(u.frozen),
    dormant: Boolean(u.dormant),
    stealth: Boolean(u.stealth),
    immune: Boolean(u.immune),
    cantAttack: Boolean(u.cantAttack),
    cantAttackHeroes: Boolean(u.cantAttackHeroes),
    spellPower: u.sp != null ? num(u.sp) : num(u.spellPower),
    scriptDataNum1: num(u.scriptDataNum1),
    rem: ready ? Math.max(0, num(u.rem, fallback.attacks)) : 0,
    canHitFace: ready && !u.cantAttackHeroes && (u.canHitFace ?? (u.rem != null || fallback.canHitFace)),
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
  const mineUnits = (Array.isArray(me.minions) ? me.minions : []).map((m) => simUnit(m, true)).filter(Boolean);
  // 真实快照 me.spellPower 已含场上随从法强；与场内合计取较大值，避免重复累加。
  const fieldSpellPower = mineUnits.reduce((sum, u) => sum + (u && u.hp > 0 ? num(u.spellPower) : 0), 0);
  const handCopy = hand.filter(Boolean).map((c) => ({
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
      hp: Math.max(0, hpOf(me, 30)),
      immune: Boolean(me.immune),
      armor: num(me.armor),
      minions: mineUnits,
    },
    opp: {
      hp: Math.max(0, hpOf(opp, 30)),
      immune: Boolean(opp.immune),
      armor: num(opp.armor),
      atk: num(opp.atk),
      cantAttack: Boolean(opp.cantAttack),
      cantAttackHeroes: Boolean(opp.cantAttackHeroes),
      frozen: Boolean(opp.frozen),
      weapon: opp.weapon ? { ...opp.weapon } : null,
      minions: (Array.isArray(opp.minions) ? opp.minions : []).map((m) => simUnit(m, false)).filter(Boolean),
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
      ? [{ ...candidate }]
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
  const meHp = heroEffectiveHp(state.me);
  const tail =
    oppHp <= 0 && meHp > 0
      ? "回合末斩杀"
      : `回合末敌${oppHp}血/我方${state.me.minions.filter((m) => m && m.hp > 0).length}随从`;
  const body = acts.length ? acts.slice(0, 3).join("→") : "空过";
  return clip(`${body}；${tail}（评分${score}）`, MAX_SUMMARY_CHARS);
}

/** D77：全部已结算非 hold 路线格式化（按分数降序），供双路线对比器直接读取。 */
function formatScoredLines(scoredList) {
  return scoredList.filter((item) => !item.line.hold).map((item, idx) => ({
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
  }));
}

/** 从 tactical.playSuggestion（A/B/C）构造推演候选列表；无有效建议时返回 null。 */
function buildTacticalCandidates(snap, tactical, opts = {}) {
  const tac = tactical || (snap && snap.tactical) || null;
  const sug = tac && tac.playSuggestion;
  if (!sug) return null;
  const base = sug.plan && Array.isArray(sug.plan.plays) ? sug.plan.plays : [];
  if (!base.length) return null;

  const handList = (snap && snap.me && snap.me.hand) || [];
  const enrichPlanPlay = (p) =>
    enrichPlayFromHand(
      {
        ...p,
        name: p.name || p.shortName || "",
        cardId: p.cardId || "",
        entityId: p.id || p.entityId || "",
        isTempMana: Boolean(p.isTempMana),
        isHeroPower: Boolean(p.isHeroPower),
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
    );
  const plays = base.map(enrichPlanPlay);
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
    const altPlays = (alt.plan && Array.isArray(alt.plan.plays) ? alt.plan.plays : []).map(
      enrichPlanPlay
    );
    if (altPlays.length) {
      candidates.push({ id: alt.label || "alt", label: trimLabel(alt.summary, "备选"), plays: altPlays, attack: "trade" });
    }
  }
  return candidates;
}

module.exports = {
  MAX_SUMMARY_CHARS,
  num,
  clip,
  trimLabel,
  effHp,
  simUnit,
  cloneState,
  lineFromCandidate,
  buildSummary,
  formatScoredLines,
  buildTacticalCandidates,
};
