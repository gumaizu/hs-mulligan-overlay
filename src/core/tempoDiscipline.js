"use strict";

/**
 * D82：跳费机会成本 + 逐步行费校验 + 光环/Buff 窗口期纪律（纯 Node）。
 *
 * 三件事，全部给 `turnSimulator` 用，自己不改盘面：
 *   ① `validateManaSequence`：从当前法力起算逐步验算，加费牌先加费、普通牌扣费；
 *      任何一步超费、或费用未知 → 整条线判非法（绝不把未知当 0 费）。
 *   ② `coinOpportunityPenalty`：只为刷满法力利用率就交幸运币要扣分；
 *      换来站场 / 解场 / 斩杀才豁免。
 *   ③ `auraWindowPenalty`：Buff 空场裸开、光环开完接不上牌（窗口期断档）重罚。
 */

const { isCoinCardId } = require("./constants");

/** 0 费临时加费牌（硬币 / 激活 / 伺机待发一类）。 */
const TEMP_MANA_NAMES = new Set(["幸运币", "硬币", "thecoin", "激活", "伺机待发", "伪造的硬币"]);
const TEMP_MANA_TEXT_RE = /法力水晶|法力值消耗减少|消耗减少|费用减少/;
const COIN_SYNERGY_RE = /连击|法术迸发|施放[^。；]{0,6}法术|每施放|本回合已施法|压轴|流放/;
/** 交币机会成本：不是斩杀、也没换来站场/解场时扣。 */
const COIN_OPPORTUNITY_PENALTY = 11;
/** 铁律：交币只换来英雄技能 / 纯空打加费牌 —— 保留跳费牌空过必须绝对碾压。 */
const COIN_WASTE_PENALTY = 35;
/** Buff 空场裸开（依赖随从的牌，打出去没人可加）。 */
const BUFF_NO_TARGET_PENALTY = 25;
/** 光环窗口期断档：开完光环手牌最低费都接不上。 */
const AURA_GAP_PENALTY = 22;
/** 光环窗口期判定余量：`minOtherCost > 当前法力 + 2` 才算接不上。 */
const AURA_GAP_SLACK = 2;
const AURA_RE = /光环/;
/** 依赖我方随从的 Buff：给随从加攻/加血/贴buff，不含跳费 / 抽牌 / 召唤。 */
const BUFF_RE =
  /使一个(友方)?随从获得|使所有(友方)?随从获得|使一个(友方)?随从的|使所有(友方)?随从的|获得\+?\d+\/\+?\d+|获得\s*\d+\s*点攻击力|获得\s*\d+\s*点生命值/;
const NON_BUFF_RE = /法力水晶|抽[^。；]{0,4}张牌|抽牌|发现|召唤/;

function num(v, d = 0) {
  if (v == null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function textOf(play, cardTextIndex) {
  if (!cardTextIndex || typeof cardTextIndex.get !== "function" || !play) return "";
  const base = String(play.cardId || "").trim();
  if (!base) return "";
  const raw = cardTextIndex.get(base) ?? cardTextIndex.get(base.toUpperCase());
  if (typeof raw === "string") return raw;
  return raw && raw.text ? String(raw.text) : "";
}

function isCoinPlay(play) {
  if (!play) return false;
  if (play.isCoin || play.isCoinCard || (play.cardId && isCoinCardId(play.cardId))) return true;
  const name = String(play.name || "").replace(/\s+/g, "").toLowerCase();
  return /^(?:幸运币|硬币|thecoin|伪造的硬币)$/.test(name);
}

function hasCoinSynergy(plays, { cardTextIndex = null, boardSnapshot = null } = {}) {
  const list = Array.isArray(plays) ? plays : [];
  for (const p of list) {
    if (!p || isCoinPlay(p)) continue;
    const t = textOf(p, cardTextIndex);
    if (t && COIN_SYNERGY_RE.test(t)) return true;
  }
  const boardMinions = (boardSnapshot && boardSnapshot.me && boardSnapshot.me.minions) || [];
  for (const m of boardMinions) {
    const t = textOf(m, cardTextIndex);
    if (t && COIN_SYNERGY_RE.test(t)) return true;
  }
  const handCount = Number(boardSnapshot && boardSnapshot.me && boardSnapshot.me.handCount) || 0;
  if (handCount >= 10) {
    for (const p of list) {
      if (!p || isCoinPlay(p)) continue;
      if (/发现|抽/.test(textOf(p, cardTextIndex))) return true;
    }
  }
  return false;
}

/**
 * 判定一条出牌序列是否属于「无意义交幸运币」：
 * 线里打了幸运币，但其余所有出牌的实时总费用 <= 本回合可用法力，且无连击/法术迸发/刷法术需求。
 */
function isPointlessCoinLine(plays, startMana, { cardTextIndex = null, boardSnapshot = null } = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.some(isCoinPlay)) return false;
  let nonCoinCost = 0;
  for (const p of list) {
    if (!p || isCoinPlay(p) || isTempManaPlay(p, cardTextIndex)) continue;
    if (p.cost == null || p.cost === "") return false;
    const c = Number(p.cost);
    if (!Number.isFinite(c)) return false;
    nonCoinCost += Math.max(0, c);
  }
  if (nonCoinCost > num(startMana, 0)) return false;
  return !hasCoinSynergy(list, { cardTextIndex, boardSnapshot });
}

function isTempManaPlay(play, cardTextIndex) {
  if (!play) return false;
  if (play.isTempMana || play.isCoinCard) return true;
  const name = String(play.name || "").replace(/\s+/g, "").toLowerCase();
  if (TEMP_MANA_NAMES.has(name)) return true;
  return TEMP_MANA_TEXT_RE.test(textOf(play, cardTextIndex));
}

/**
 * 逐步行费校验。返回 `{ok, reason, manaLeft}`。
 * 未知费用一律判非法——「不默认当 0 费」是硬规矩。
 */
function validateManaSequence(plays, startMana, cardTextIndex = null) {
  const list = Array.isArray(plays) ? plays : [];
  let mana = Math.max(0, num(startMana));
  for (const play of list) {
    if (!play) continue;
    if (isTempManaPlay(play, cardTextIndex)) {
      mana += 1;
      continue;
    }
    const raw = play.cost;
    const cost = raw == null || raw === "" ? null : Number(raw);
    if (cost === null || !Number.isFinite(cost)) {
      return { ok: false, reason: "unknown_cost", manaLeft: mana };
    }
    if (cost > mana) return { ok: false, reason: "over_budget", manaLeft: mana };
    mana -= cost;
  }
  return { ok: true, reason: "", manaLeft: mana };
}

/** 这条线是否真换来「实质节奏」：站场随从（≥2 攻）或解场牌。 */
function hasRealPayoff(plays, cardTextIndex) {
  for (const play of Array.isArray(plays) ? plays : []) {
    if (!play || isTempManaPlay(play, cardTextIndex)) continue;
    const type = String(play.type || "").toUpperCase();
    if (type === "M" || type === "MINION" || type === "L") return true;
    if (/解|清场|消灭|对所有(敌方)?随从/.test(textOf(play, cardTextIndex))) return true;
  }
  return false;
}

/**
 * 交币机会成本（必杀豁免）：
 *   ① 除了加费牌与英雄技能之外没打出任何实质牌 → 铁律重罚 `COIN_WASTE_PENALTY`；
 *   ② 换来站场 / 解场 → 免；
 *   ③ 其余（例如交币只多打一张小法术）→ 基础机会成本。
 */
function coinOpportunityPenalty(plays, { lethal = false, cardTextIndex = null } = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (lethal) return 0;
  if (!list.some((p) => isTempManaPlay(p, cardTextIndex))) return 0;
  const substance = list.filter(
    (p) =>
      p &&
      !isTempManaPlay(p, cardTextIndex) &&
      String(p.type || "").toUpperCase() !== "HP"
  );
  if (!substance.length) return COIN_WASTE_PENALTY;
  return hasRealPayoff(list, cardTextIndex) ? 0 : COIN_OPPORTUNITY_PENALTY;
}

/**
 * 光环 / Buff 窗口期。
 * `ctx`: `{ myMinions, handAfter, manaLeft, playedMinion }`
 *   - `handAfter` 是我方**打完之后**剩余手牌（不含本回合已打出的牌）。
 */
function auraWindowPenalty(plays, ctx = {}, cardTextIndex = null) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.length) return 0;
  const myMinions = Array.isArray(ctx.myMinions) ? ctx.myMinions.filter((m) => m && num(m.hp, 1) > 0) : [];
  const playedMinion = Boolean(ctx.playedMinion);
  const manaLeft = num(ctx.manaLeft);
  const handAfter = Array.isArray(ctx.handAfter) ? ctx.handAfter : [];

  let penalty = 0;
  for (const play of list) {
    if (!play || isTempManaPlay(play, cardTextIndex)) continue;
    const text = textOf(play, cardTextIndex);
    const name = String(play.name || "");
    const isAura = AURA_RE.test(name) || AURA_RE.test(text);
    if (isAura) {
      // 光环：空场且手牌最低费接不上 → 窗口期白开
      if (myMinions.length || playedMinion) continue;
      const others = handAfter
        .filter((c) => c && String(c.name || "") !== name)
        .map((c) => Number(c.cost))
        .filter((c) => Number.isFinite(c));
      const minOtherCost = others.length ? Math.min(...others) : Infinity;
      if (minOtherCost > manaLeft + AURA_GAP_SLACK) penalty = Math.max(penalty, AURA_GAP_PENALTY);
      continue;
    }
    if (!BUFF_RE.test(text) || NON_BUFF_RE.test(text)) continue;
    // 依赖随从的 Buff：空场且本回合不下怪 → 无人可加
    if (!myMinions.length && !playedMinion) penalty = Math.max(penalty, BUFF_NO_TARGET_PENALTY);
  }
  return penalty;
}

module.exports = {
  TEMP_MANA_NAMES,
  COIN_SYNERGY_RE,
  COIN_OPPORTUNITY_PENALTY,
  COIN_WASTE_PENALTY,
  BUFF_NO_TARGET_PENALTY,
  AURA_GAP_PENALTY,
  AURA_GAP_SLACK,
  isCoinPlay,
  hasCoinSynergy,
  isPointlessCoinLine,
  isTempManaPlay,
  validateManaSequence,
  hasRealPayoff,
  coinOpportunityPenalty,
  auraWindowPenalty,
};
