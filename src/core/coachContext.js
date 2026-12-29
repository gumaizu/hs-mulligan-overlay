"use strict";

/**
 * Pure Node macro game-sense (role + opponent AOE warning) and output anti-repetition guard.
 */

// 手牌动态状态差量（减费/身材/词条/拼装/附魔）已拆到独立零依赖模块，这里再导出保持旧引用可用。
const { MAX_DYNAMIC_STATE_CHARS, formatCardDynamicState } = require("./cardDynamicState");
const { isCoinCardId } = require("./constants");
// D75：速度词表只在 deckProfile 维护一处，这里不再内联第二份正则。
const { speedFromText } = require("./deckProfile");
const { MAX_HAND_EFFECT_CHARS, stripCardText } = require("./cardTextClean");
const {
  COACH_PERSONA,
  BANNED_TONE_PHRASES,
  OPP_MINION_TALK_RE,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  trimNatural,
  DIGIT_CHAIN_RE,
  isSuspiciousOrder,
  isPlaceholderReason,
  protectCommasInNames,
  restoreProtectedCommas,
} = require("./coachContextHelpers");

const CLASS_AOE_BREAKPOINTS = {
  法师: [
    [4, "呼啦/烈焰波及等4费解"],
    [5, "扫场/群解法术"],
    [7, "烈焰风暴(全场5伤)"],
  ],
  牧师: [
    [4, "暗言术/低费群解"],
    [5, "净场/群体沉默解"],
    [7, "灵魂之镜/全清解"],
  ],
  术士: [
    [3, "地狱烈焰/多米诺等3-4费扫场"],
    [4, "亵渎/邪火连清"],
    [8, "扭曲虚空"],
  ],
  萨满祭司: [
    [3, "闪电风暴(全场3伤)"],
    [5, "余震/解场链"],
    [7, "群体清场/返场"],
  ],
  圣骑士: [
    [4, "奉献/生平一套(4费)"],
    [6, "守日/高费返场"],
  ],
  死亡骑士: [
    [4, "邪爆/尸爆术(3-5费)"],
    [5, "血沸/群解"],
    [8, "解场返场大牌"],
  ],
  战士: [
    [3, "剑刃风暴/乱斗预警(3-5费)"],
    [5, "绝命乱斗(5费)"],
  ],
  德鲁伊: [
    [4, "横扫(4费)/跳费展开"],
    [6, "高费铺场返场"],
  ],
  恶魔猎手: [
    [3, "献祭光环/刃舞清场"],
    [6, "爆发/群体解"],
  ],
  潜行者: [
    [3, "刀扇/闷棍抢节奏"],
    [5, "刺杀/返场爆发"],
  ],
  猎人: [
    [4, "侧翼/爆炸陷阱解场"],
    [6, "直伤抢血/突袭解"],
  ],
};

function inferDeckStyle(name) {
  // D75：认不出就退 tempo（旧行为不变）；词表本体在 `deckProfile.speedFromText`。
  return speedFromText(name) || "tempo";
}

function inferTacticalRole(ctx = {}) {
  const snap = ctx.boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const myHp = (Number(me.hp) || 30) + (Number(me.armor) || 0);
  const oppHp = (Number(opp.hp) || 30) + (Number(opp.armor) || 0);
  const myAtk = (me.minions || []).reduce((s, m) => s + (Number(m.atk) || 0), 0);
  const oppAtk = (opp.minions || []).reduce((s, m) => s + (Number(m.atk) || 0), 0);
  const myStyle = ctx.isArena ? "" : inferDeckStyle(ctx.deckName);
  const oppStyle = ctx.isArena ? "" : inferDeckStyle(ctx.oppArchetype);

  if (myHp <= 14 || (oppAtk >= myAtk + 5 && myStyle !== "aggro")) {
    return "保血解场";
  }
  if (myStyle === "aggro" || (oppHp <= 15 && myAtk >= oppAtk) || oppStyle === "combo") {
    return "主动抢血";
  }
  if (myStyle === "combo" && (me.handCount || 0) <= 4 && oppAtk < 6) {
    return "过牌找组件";
  }
  if (oppStyle === "control") {
    return "防清场压节奏";
  }
  return ctx.isArena ? "竞技场打满曲线、有利交换争节奏" : "控场防返场";
}

function buildOppWarning({ boardSnapshot = null, oppKeyCards = [] } = {}) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const oppMax = Number(mana.oppMax) || 0;
  const myMax = Number(mana.max) || 1;
  const nextMana = Math.min(10, oppMax > 0 ? oppMax + 1 : Math.min(10, myMax + 1));

  const liveThreats = (oppKeyCards || [])
    .filter(
      (c) =>
        c &&
        c.state !== "played" &&
        Number.isFinite(Number(c.cost)) &&
        Number(c.cost) <= nextMana &&
        (c.aoeLabel || c.tag === "解牌")
    )
    .slice(0, 2)
    .map((c) => `${c.name}(${c.cost}费${c.aoeLabel ? `·${c.aoeLabel}` : ""})`);

  if (liveThreats.length > 0) {
    return `对手下回合${nextMana}费，防${liveThreats.join("/")}`;
  }

  const cls = opp.classZh || "";
  const table = CLASS_AOE_BREAKPOINTS[cls] || [];
  let matchedHint = "";
  for (let i = table.length - 1; i >= 0; i--) {
    if (nextMana >= table[i][0]) {
      matchedHint = table[i][1];
      break;
    }
  }
  if (matchedHint) {
    return `对手下回合${nextMana}费(${cls})，留意${matchedHint}，勿盲目铺空手牌`;
  }
  return `对手下回合${nextMana}费，留后手防解牌`;
}

/**
 * 【大局观】一行：定位 + 职业预警。
 *
 * D57：`includeWarning=false` 时只留定位。发现（三选一）侧用它 —— 三选一的 Prompt 里
 * 再复读一次「留意横扫」会让 7B 不管拿到什么牌都往「保命防横扫」上套；
 * 出牌侧若已经注入更具体的「防关键回合」，也要把这里的通用预警让位（同一回合最多一处）。
 */
function buildMacroContextLine(ctx = {}) {
  const { boardSnapshot, isArena = false, includeWarning = true } = ctx;
  const role = inferTacticalRole(ctx);
  if (!includeWarning) return `【大局观】定位: ${role}`;
  // 竞技场没有构筑核心牌，仍按对手职业和下回合费用预警。
  const warning = buildOppWarning({ boardSnapshot, oppKeyCards: isArena ? [] : ctx.oppKeyCards });
  return `【大局观】定位: ${role} | 预警: ${warning}`;
}

// 斩杀警戒阈值（D42）：本地没算出确定必斩，但已经「够得着」时提醒模型别漏
const NEAR_LETHAL_HP = 15;
const NEAR_LETHAL_GAP = 4;

function toNumOr(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 我方场面理论场攻（只算还能动的随从；风怒按剩余次数算）。 */
function boardAttackPotential(snapshot) {
  let total = 0;
  for (const m of (snapshot && snapshot.me && snapshot.me.minions) || []) {
    if (!m) continue;
    const rem = m.rem == null ? 1 : toNumOr(m.rem, 0);
    if (rem <= 0) continue;
    total += Math.max(0, toNumOr(m.atk)) * rem;
  }
  return total;
}

function countOppTaunts(snapshot) {
  return ((snapshot && snapshot.opp && snapshot.opp.minions) || []).filter((m) => m && m.taunt).length;
}

/** 手牌里 0 费跳费牌（幸运币 / 激活）的张数：发现找牌的费用上限要把它们算进去。 */
function countTempMana(snapshot) {
  let n = 0;
  for (const c of (snapshot && snapshot.me && snapshot.me.hand) || []) {
    if (!c) continue;
    const id = String(c.cardId || "");
    const name = String(c.name || "");
    // 币的识别只认 constants 那一处（D47 收拢）；「激活」不是币，单独判。
    if (c.isCoin || c.isCoinCard || isCoinCardId(id) || name === "激活" || id === "EX1_169") {
      n += 1;
    }
  }
  return n;
}

/**
 * 斩杀警戒（D42）。返回 true 表示「本地没算出必斩，但很接近，教练该多算一遍」。
 *
 * 三类触发（任一）：
 *   ① 敌方有效血量（血 + 甲）≤ 15；
 *   ② 明面总伤（场面 + 手牌直伤）≥ 敌方有效血量 - 4；
 *   ③ 场面理论场攻已经够斩杀，但被敌方嘲讽挡住。
 *
 * 注意 `tactical.hasLethal` 为 true 时不进这条线——那是红卡短路的活，不是「警戒」。
 */
function isNearLethal(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  const tac = tactical || {};
  if (!snap.active || !snap.isMyTurn) return false;
  if (tac.hasLethal) return false;

  const opp = snap.opp || {};
  const oppHp = Math.max(0, toNumOr(opp.hp)) + Math.max(0, toNumOr(opp.armor));
  if (oppHp <= 0) return false;
  if (oppHp <= NEAR_LETHAL_HP) return true;

  const total = Math.max(
    toNumOr(tac.maxTotalDamage),
    toNumOr(tac.boardFaceDamage) + toNumOr(tac.handAndPowerDamage)
  );
  if (total >= oppHp - NEAR_LETHAL_GAP) return true;

  return countOppTaunts(snap) > 0 && boardAttackPotential(snap) >= oppHp;
}

/** 【斩杀警戒】一行的正文（不含前缀），供出牌 Prompt 复用。 */
function buildLethalWatchLine(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  const oppHp = Math.max(0, toNumOr(opp.hp)) + Math.max(0, toNumOr(opp.armor));
  const taunts = countOppTaunts(snap);
  const total = Math.max(
    toNumOr(tactical && tactical.maxTotalDamage),
    toNumOr(tactical && tactical.boardFaceDamage) + toNumOr(tactical && tactical.handAndPowerDamage)
  );
  const gap = Math.max(0, oppHp - total);
  const parts = [`敌 ${oppHp} 血(含甲)`];
  if (taunts > 0) parts.push(`${taunts} 个嘲讽`);
  parts.push(gap > 0 ? `明面 ${total} 伤，差 ${gap}` : `明面 ${total} 伤已够，看能不能过墙`);
  return parts.join(" · ");
}

/**
 * 把「局面/场攻/剩余法力」压成一组数字，供发现找牌的费用闸使用。
 */
function lethalSearchContext(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  return {
    oppHp: Math.max(0, toNumOr(opp.hp)) + Math.max(0, toNumOr(opp.armor)),
    taunts: countOppTaunts(snap),
    boardAtk: boardAttackPotential(snap),
    mana: Math.max(0, toNumOr(snap.mana && snap.mana.avail)),
    tempMana: countTempMana(snap),
    near: isNearLethal(snap, tactical),
  };
}

const MAX_ORDER_CHARS = 36;

/**
 * 旧协议兼容（D41 起真正的实现在 `coachSteps.sanitizeCoachSteps`）。
 * 字符串进、`→` 字符串出，只有历史测试与旧渲染路径还在调；
 * 延迟 require 是为了打断 coachContext ↔ coachSteps 的循环依赖。
 */
function sanitizeCoachOrder(rawOrder, ctx) {
  const { sanitizeCoachOrder: impl } = require("./coachSteps");
  return impl(rawOrder, ctx);
}

module.exports = {
  MAX_ORDER_CHARS,
  MAX_HAND_EFFECT_CHARS,
  MAX_DYNAMIC_STATE_CHARS,
  COACH_PERSONA,
  BANNED_TONE_PHRASES,
  OPP_MINION_TALK_RE,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  stripCardText,
  formatCardDynamicState,
  protectCommasInNames,
  restoreProtectedCommas,
  DIGIT_CHAIN_RE,
  isSuspiciousOrder,
  isPlaceholderReason,
  inferTacticalRole,
  buildMacroContextLine,
  NEAR_LETHAL_HP,
  NEAR_LETHAL_GAP,
  boardAttackPotential,
  countOppTaunts,
  countTempMana,
  isNearLethal,
  buildLethalWatchLine,
  lethalSearchContext,
  sanitizeCoachOrder,
  trimNatural,
};
