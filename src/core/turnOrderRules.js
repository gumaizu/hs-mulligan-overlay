"use strict";

// D78：跨回合出牌顺序 + 核心组件保留惩罚（纯规则，零 Electron/网络）。
const { normalizeCardId } = require("./constants");
const {
  tagCard, TAG_VALUE_CHAIN, TAG_AOE, TAG_REMOVAL, TAG_FACE_DMG,
} = require("./cardRoleTagger");
const { sortPlayActions } = require("./playAdvisor");
const { getCardEffectText } = require("./cardTextIndex");
const { ZEE_READY_PROGRESS } = require("./heroPowerBrief");
const { getAoeSpec } = require("./aoeSpec");
const { extractDirectSpellDamage } = require("./cardNormalize");
const {
  RAMP_NAMES, RAMP_TEXT_RE, HAND_ROOM, PENALTY_CORE, PENALTY_COMBO, MAX_PENALTY,
  HERO_ONLY_PENALTY, DANGER_HP, CORE_MIN_COST, ZEE_ID, ZEE_WASTE_PENALTY,
  ZEE_OPP_DRAW_PENALTY, ZEE_CHEAP_COST, OPP_DRAW_MILL_HAND, ZEE_OMEN_CORE_IDS,
  OPP_DRAW_BATTLECRY_IDS, OPP_DRAW_BATTLECRY_NAMES, OPP_DRAW_TEXT_RE,
  PURE_SELF_BATTLECRY_IDS, PURE_SELF_BATTLECRY_NAMES,
} = require("./turnOrderRuleData");

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const normName = (v) => String(v || "").replace(/\s+/g, "").trim().toLowerCase();
const normId = (v) => normalizeCardId(v).toUpperCase();

function textOf(play, index) {
  if (!index || typeof index.get !== "function" || !play) return "";
  const base = normalizeCardId(play.cardId);
  if (!base) return "";
  let raw = index.get(base);
  if (raw == null) raw = index.get(base.toUpperCase());
  return typeof raw === "string" ? raw : (raw && raw.text ? String(raw.text) : "");
}

function tagsOf(play, ctx) {
  if (!play) return [];
  return tagCard({
    cardId: play.cardId || "", cost: play.cost, type: play.type || "",
    text: String(play.text || "") || textOf(play, ctx && ctx.cardTextIndex),
  }).tags;
}

function playText(play, index) {
  if (!play) return "";
  return String(play.text || "") || getCardEffectText(play.cardId || "", index) || textOf(play, index);
}

const isMinionPlay = (play) => /^(M|MINION)$/i.test(String((play && play.type) || ""));

/** 让对手抽牌的战吼随从（如奖品商贩 CORE_DMF_067）。 */
function isOppDrawBattlecry(play, cardTextIndex = null) {
  if (!play) return false;
  const id = play.cardId ? normId(play.cardId) : "";
  if (id && OPP_DRAW_BATTLECRY_IDS.has(id)) return true;
  if (OPP_DRAW_BATTLECRY_NAMES.has(normName(play.name))) return true;
  if (!isMinionPlay(play)) return false;
  const txt = playText(play, cardTextIndex);
  return /战吼/.test(txt) && OPP_DRAW_TEXT_RE.test(txt);
}

/** 纯己方高价值战吼随从（神圣布蛋者 / 兆示随从等）。 */
function isPureSelfBattlecry(play, cardTextIndex = null) {
  if (!play || !isMinionPlay(play) || isOppDrawBattlecry(play, cardTextIndex)) return false;
  const id = play.cardId ? normId(play.cardId) : "";
  if (PURE_SELF_BATTLECRY_IDS.has(id) || ZEE_OMEN_CORE_IDS.has(id)) return true;
  if (PURE_SELF_BATTLECRY_NAMES.has(normName(play.name))) return true;
  const txt = playText(play, cardTextIndex);
  if (!/战吼/.test(txt)) return false;
  if (/兆示/.test(txt)) return true;
  return tagCard({ cardId: play.cardId || "", cost: play.cost, type: play.type || "", text: txt }).tags.includes(TAG_VALUE_CHAIN);
}

function isSymmetricAoePlay(play, cardTextIndex = null) {
  if (!play) return false;
  const spec = play.cardId ? getAoeSpec(play.cardId) : null;
  if (spec && (spec.kind === "damage" || spec.kind === "destroy")) {
    if (isMinionPlay(play) && spec.trigger !== "battlecry") return false;
    return spec.scope === "all_minions" || spec.scope === "all_characters" || spec.scope === "all_other_minions";
  }
  const txt = playText(play, cardTextIndex);
  if (isMinionPlay(play) && !/战吼/.test(txt)) return false;
  return /(?:对所有随从|所有角色|消灭所有随从)/.test(txt) && !/敌方随从/.test(txt);
}

function providesSpellPower(play, cardTextIndex = null) {
  if (!play) return false;
  return num(play.spellPower) > 0 || /法术伤害\+\d+/.test(playText(play, cardTextIndex));
}

function isZeroCostEnabler(play, ctx) {
  if (!play || num(play.cost, -1) !== 0) return false;
  if (RAMP_NAMES.has(normName(play.name))) return true;
  const txt = textOf(play, ctx && ctx.cardTextIndex);
  if (/本牌.*(?:消耗减少|费用减少)/.test(txt)) return false;
  return RAMP_TEXT_RE.test(txt);
}

const isInfoPlay = (play, ctx) => tagsOf(play, ctx).includes(TAG_VALUE_CHAIN);

function isAnswerPlay(play, ctx) {
  const tags = tagsOf(play, ctx);
  return tags.includes(TAG_REMOVAL) || tags.includes(TAG_AOE);
}

/** deckProfile → 核心牌 key 集合 + 配合锁列表；缺省空表。 */
function buildRetentionRules(deckProfile) {
  const core = new Set();
  const profile = deckProfile && typeof deckProfile === "object" ? deckProfile : null;
  const cores = profile ? (Array.isArray(profile.topCards) ? profile.topCards : Array.isArray(profile.coreCards) ? profile.coreCards : []) : [];
  for (const card of cores) {
    if (!card) continue;
    // 只罚真·高费终结/引擎（>=6 费）；低费留牌走 comboLocks。
    const cost = Number(card.cost);
    if (!Number.isFinite(cost) || cost < CORE_MIN_COST) continue;
    if (card.cardId) core.add(normId(card.cardId));
    if (card.name) core.add(normName(card.name));
  }
  const locks = [];
  for (const lock of profile && Array.isArray(profile.comboLocks) ? profile.comboLocks : []) {
    if (!lock || !Array.isArray(lock.cards)) continue;
    const keys = lock.cards.map((c) => String(c || "").trim()).filter(Boolean)
      .map((c) => (/^[A-Za-z0-9_]+$/.test(c) ? normId(c) : normName(c)));
    if (keys.length >= 2) locks.push({ keys: new Set(keys), tip: String(lock.tip || "") });
  }
  return { core, locks };
}

/** 每条路线共享的回合上下文；urgent = 血线告急或被场攻压死。 */
function buildOrderContext(boardSnapshot, opts = {}) {
  const snap = boardSnapshot || {}, me = snap.me || {}, opp = snap.opp || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const myHp = Math.max(0, num(me.hp, 30) - num(me.damage)) + Math.max(0, num(me.armor));
  const oppAtk = (Array.isArray(opp.minions) ? opp.minions : []).reduce(
    (sum, m) => sum + (m && num(m.hp, 1) > 0 ? num(m.atk) : 0), 0
  );
  const hp = me.heroPower || {};
  const oppHandCount = opp.handCount != null && Number.isFinite(Number(opp.handCount)) ? Number(opp.handCount) : null;
  return {
    handSize: hand.length, oppHandCount,
    zeeReady: hp.cardId === ZEE_ID && num(hp.scriptDataNum1) === ZEE_READY_PROGRESS,
    cardTextIndex: opts.cardTextIndex || null,
    rules: buildRetentionRules(opts.deckProfile || null),
    urgent: myHp <= DANGER_HP || (oppAtk > 0 && oppAtk >= myHp),
    snap: boardSnapshot || null,
  };
}

/**
 * 出牌排序：委托 sortPlayActions，另补 0 费跳费最前 + 手牌>=9 不前置信息牌。
 */
function orderPlays(plays, ctx = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (list.length < 2) {
    if (list.length === 1) Object.defineProperty(list, "_orderCtx", { value: ctx, configurable: true });
    return list;
  }
  const handSize = num(ctx.handSize, 0);
  const knownHand = ctx.handSize != null && Number.isFinite(Number(ctx.handSize));
  const burnCount = handSize >= HAND_ROOM ? 10 : handSize;
  const canMillOpp = ctx.oppHandCount != null && Number(ctx.oppHandCount) >= OPP_DRAW_MILL_HAND;
  const flagged = list.map((p, i) => {
    const tags = tagsOf(p, ctx);
    const rawCost = Number(p && p.cost);
    const oppDraw = isOppDrawBattlecry(p, ctx.cardTextIndex);
    return {
      ...p, _i: i,
      cost: Number.isFinite(rawCost) ? rawCost : 99,
      isDrawOrDiscover: knownHand && tags.includes(TAG_VALUE_CHAIN) && !(oppDraw && !canMillOpp),
      isSpellPowerOrDiscount: isZeroCostEnabler(p, ctx) || (isMinionPlay(p) && providesSpellPower(p, ctx.cardTextIndex)),
      isDamage: tags.includes(TAG_FACE_DMG),
      isHeroPower: String(p && p.type).toUpperCase() === "HP",
    };
  });
  const front = [], rest = [];
  for (const p of sortPlayActions(flagged, burnCount)) (isZeroCostEnabler(p, ctx) ? front : rest).push(p);
  let ordered = front.concat(rest).map((p) => list[p._i]);

  if (ctx.zeeReady) {
    const firstIdx = ordered.findIndex((p) => isMinionPlay(p));
    if (firstIdx >= 0) {
      const first = ordered[firstIdx];
      if (!canMillOpp && isOppDrawBattlecry(first, ctx.cardTextIndex)) {
        const idx = ordered.findIndex((p, i) => i > firstIdx && isPureSelfBattlecry(p, ctx.cardTextIndex));
        if (idx >= 0) { const [p] = ordered.splice(idx, 1); ordered.splice(firstIdx, 0, p); }
      } else if (canMillOpp && !isOppDrawBattlecry(first, ctx.cardTextIndex)) {
        const idx = ordered.findIndex((p, i) => i > firstIdx && isOppDrawBattlecry(p, ctx.cardTextIndex));
        if (idx >= 0) { const [p] = ordered.splice(idx, 1); ordered.splice(firstIdx, 0, p); }
      } else if (
        num(first.cost, 99) <= ZEE_CHEAP_COST &&
        !ZEE_OMEN_CORE_IDS.has(normId(first.cardId || "")) &&
        !isPureSelfBattlecry(first, ctx.cardTextIndex) &&
        !/兆示/.test(playText(first, ctx.cardTextIndex))
      ) {
        const idx = ordered.findIndex((p, i) => i > firstIdx && isMinionPlay(p) &&
          !isOppDrawBattlecry(p, ctx.cardTextIndex) &&
          (isPureSelfBattlecry(p, ctx.cardTextIndex) || (num(p.cost) >= 4 && /战吼/.test(playText(p, ctx.cardTextIndex)))));
        if (idx >= 0) { const [p] = ordered.splice(idx, 1); ordered.splice(firstIdx, 0, p); }
      }
    }
  }

  // 对称 AOE 先清后下：法强随从可先下增伤，其余新随从排在 AOE 之后避免自伤。
  const seenAoe = new Set();
  for (let i = 0; i < ordered.length; i++) {
    const cur = ordered[i];
    if (seenAoe.has(cur) || !isSymmetricAoePlay(cur, ctx.cardTextIndex)) continue;
    seenAoe.add(cur);
    let aoeIdx = i;
    const firstNonSpMinion = ordered.findIndex(
      (m, idx) => idx < aoeIdx && isMinionPlay(m) && !providesSpellPower(m, ctx.cardTextIndex)
    );
    if (firstNonSpMinion >= 0) {
      const [aoeCard] = ordered.splice(aoeIdx, 1);
      ordered.splice(firstNonSpMinion, 0, aoeCard);
      aoeIdx = firstNonSpMinion;
    }
    for (let j = aoeIdx + 1; j < ordered.length; j++) {
      const m = ordered[j];
      if (!isMinionPlay(m) || !providesSpellPower(m, ctx.cardTextIndex)) continue;
      const [spCard] = ordered.splice(j, 1);
      ordered.splice(aoeIdx, 0, spCard);
      aoeIdx += 1;
    }
    i = aoeIdx;
  }

  // 法强随从先于所有伤害法术；AOE 先于随机分配。
  const idx = ctx.cardTextIndex || null;
  const ddOf = (p) => (isMinionPlay(p) ? null : extractDirectSpellDamage(p, idx));
  const firstDmg = ordered.findIndex((p) => { const d = ddOf(p); return d && (d.damage > 0 || d.isAoeDamage || d.isRandomSplitDamage); });
  if (firstDmg >= 0) {
    const laterSp = ordered.filter((p, k) => k > firstDmg && isMinionPlay(p) && providesSpellPower(p, idx));
    if (laterSp.length) {
      ordered = ordered.filter((p, k) => !(k > firstDmg && isMinionPlay(p) && providesSpellPower(p, idx)));
      ordered.splice(firstDmg, 0, ...laterSp);
    }
  }
  const firstRand = ordered.findIndex((p) => { const d = ddOf(p); return d && d.isRandomSplitDamage; });
  if (firstRand >= 0) {
    const isAoe = (p) => { const d = ddOf(p); return d && d.isAoeDamage; };
    const laterAoe = ordered.filter((p, k) => k > firstRand && isAoe(p));
    if (laterAoe.length) {
      ordered = ordered.filter((p, k) => !(k > firstRand && isAoe(p)));
      ordered.splice(firstRand, 0, ...laterAoe);
    }
  }
  Object.defineProperty(ordered, "_orderCtx", { value: ctx, configurable: true });
  return ordered;
}

/**
 * 核心组件裸拍 / 拆配合锁扣分。lethal、urgent 豁免；上限 MAX_PENALTY。
 */
function retentionPenalty(plays, ctx = {}, info = {}) {
  const rules = ctx && ctx.rules, list = Array.isArray(plays) ? plays : [];
  if (!rules || (!rules.core.size && !rules.locks.length)) return 0;
  if (!list.length || info.lethal || ctx.urgent) return 0;
  const played = new Set();
  for (const p of list) {
    if (!p) continue;
    if (p.name) played.add(normName(p.name));
    if (p.cardId) played.add(normId(p.cardId));
  }
  const boardKill = num(info.boardKill);
  const w = ctx.weights || {}, prefHold = num(w.prefHold, 1);
  const pCore = num(w.retainCorePenalty, PENALTY_CORE) * prefHold;
  const pCombo = num(w.retainComboPenalty, PENALTY_COMBO) * prefHold;
  const cap = num(w.retainMaxPenalty, MAX_PENALTY);
  let penalty = 0;
  for (const p of list) {
    if (!p) continue;
    const keys = [p.cardId ? normId(p.cardId) : "", p.name ? normName(p.name) : ""].filter(Boolean);
    if (!keys.length) continue;
    const lock = rules.locks.find((l) => keys.some((k) => l.keys.has(k)));
    if (lock) {
      if (![...lock.keys].every((k) => played.has(k))) penalty = Math.max(penalty, pCombo);
      continue;
    }
    if (!keys.some((k) => rules.core.has(k))) continue;
    if (boardKill > 0 && isAnswerPlay(p, ctx)) continue;
    penalty = Math.max(penalty, pCore);
  }
  return Math.min(cap, penalty);
}

/** 有适费手牌却只点英雄技能 = 退回空过，单独扣分。 */
function heroOnlyPenalty(plays, boardSnapshot) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.length || !list.every((p) => String(p && p.type).toUpperCase() === "HP")) return 0;
  const me = (boardSnapshot && boardSnapshot.me) || {}, mana = (boardSnapshot && boardSnapshot.mana) || {};
  const avail = num(mana.avail);
  const hasCard = (Array.isArray(me.hand) ? me.hand : []).some(
    (c) => c && !c.isHeroPower && num(c.cost, -1) > 0 && num(c.cost) <= avail
  );
  return hasCard ? HERO_ONLY_PENALTY : 0;
}

/** 兹伊 5/5：低费杂毛 / 送对手抽牌的战吼吃掉双倍战吼要重罚；濒死不罚。 */
function zeeDoubleBattlecryPenalty(plays, boardSnapshot, opts = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.length) return 0;
  const me = (boardSnapshot && boardSnapshot.me) || {}, opp = (boardSnapshot && boardSnapshot.opp) || {};
  const hp = me.heroPower || {};
  if (hp.cardId !== ZEE_ID || num(hp.scriptDataNum1) !== ZEE_READY_PROGRESS) return 0;
  if (buildOrderContext(boardSnapshot, opts).urgent) return 0;
  const cardTextIndex = opts && opts.cardTextIndex;
  const firstMinion = list.find((p) => p && isMinionPlay(p));
  if (!firstMinion) return 0;
  const oppHandCount = opp.handCount != null && Number.isFinite(Number(opp.handCount)) ? Number(opp.handCount) : null;
  const canMillOpp = oppHandCount != null && oppHandCount >= OPP_DRAW_MILL_HAND;
  if (isOppDrawBattlecry(firstMinion, cardTextIndex)) return canMillOpp ? 0 : ZEE_OPP_DRAW_PENALTY;
  if (num(firstMinion.cost, 99) > ZEE_CHEAP_COST) return 0;
  const cardId = normalizeCardId(String(firstMinion.cardId || ""));
  if (ZEE_OMEN_CORE_IDS.has(cardId)) return 0;
  if (/兆示/.test(playText(firstMinion, cardTextIndex))) return 0;
  if (isPureSelfBattlecry(firstMinion, cardTextIndex)) return 0;
  return ZEE_WASTE_PENALTY;
}

module.exports = {
  HAND_ROOM, DANGER_HP, CORE_MIN_COST, PENALTY_CORE, PENALTY_COMBO, MAX_PENALTY,
  HERO_ONLY_PENALTY, ZEE_WASTE_PENALTY, ZEE_OPP_DRAW_PENALTY, ZEE_CHEAP_COST,
  OPP_DRAW_MILL_HAND, zeeDoubleBattlecryPenalty, heroOnlyPenalty, buildRetentionRules,
  buildOrderContext, orderPlays, retentionPenalty, isZeroCostEnabler, isInfoPlay,
  isOppDrawBattlecry, isPureSelfBattlecry, isSymmetricAoePlay,
};
