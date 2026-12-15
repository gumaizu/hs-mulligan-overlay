"use strict";

/**
 * D78：跨回合规划（B）——核心组件保留权重 + 出牌顺序（0 费跳费前置 / 信息牌前置）。
 *
 * 本模块只给 `turnSimulator` 提供两条纯规则，自己不算分、不结算场面：
 *   `buildOrderContext(boardSnapshot, opts)` 一次算好「手牌数 / 是否危急 / 保留规则」；
 *   `orderPlays(plays, ctx)`                 出牌前排序：0 费跳费 → 信息牌（手牌 <9）→ 其余；
 *   `retentionPenalty(plays, ctx, info)`     非必杀、非危急防守时，核心组件裸拍 / 拆配合扣分。
 *
 * 复用优先（不新建第二套判定）：
 *   - 标签：`cardRoleTagger.tagCard` 的七标签，信息牌只认 `VALUE_CHAIN`；
 *   - 核心牌：D75 `deckProfile.topCards`（已含 `playbook.coreCards` 人工覆盖层）；
 *   - 配合锁：`playbooks.json` 的 `comboLocks`（由 `deckProfile` 原样带出）。
 *
 * 零 Electron、零网络、纯函数；任何入参缺失都降级成「不排序、不扣分」，
 * 保证老单测与 `replayAuditor` 完全不受影响。
 */
const { normalizeCardId, CRITICAL_HP } = require("./constants");
const {
  tagCard,
  TAG_VALUE_CHAIN,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_FACE_DMG,
} = require("./cardRoleTagger");
const { sortPlayActions } = require("./playAdvisor");
const { getCardEffectText } = require("./cardTextIndex");
const { ZEE_READY_PROGRESS } = require("./heroPowerBrief");
const { getAoeSpec } = require("./aoeSpec");

/** 0 费「先打再付」的牌：硬币 / 激活 / 伺机待发（名字兜底，文本是主判据）。 */
const RAMP_NAMES = new Set(["幸运币", "硬币", "thecoin", "激活", "伺机待发", "伪造的硬币"]);
const RAMP_TEXT_RE = /法力水晶|法力值消耗减少|消耗减少|费用减少/;
/** 手牌到这个数就别再往前塞信息牌了——再抽要爆牌。 */
const HAND_ROOM = 9;
const PENALTY_CORE = 18;
const PENALTY_COMBO = 12;
const MAX_PENALTY = 24;
const HERO_ONLY_PENALTY = 12;
const DANGER_HP = CRITICAL_HP;
const CORE_MIN_COST = 6;
/** D95：兹伊 5/5 时用低费随从吃掉双倍战吼，等于白送一次资源。 */
const ZEE_WASTE_PENALTY = 24;
const ZEE_OPP_DRAW_PENALTY = 32;
const ZEE_CHEAP_COST = 2;
const OPP_DRAW_MILL_HAND = 8;
/** D96：低费兆示核心怪——双倍战吼正是它要的收益，不能当杂毛罚。 */
const ZEE_OMEN_CORE_IDS = new Set(["CATA_565"]);
const OPP_DRAW_BATTLECRY_IDS = new Set(["DMF_067"]);
const OPP_DRAW_BATTLECRY_NAMES = new Set(["奖品商贩"]);
const OPP_DRAW_TEXT_RE = /每个玩家抽|双方[^。；]{0,6}抽|对手抽/;
const PURE_SELF_BATTLECRY_IDS = new Set(["DINO_411", "CATA_565", "CATA_497"]);
const PURE_SELF_BATTLECRY_NAMES = new Set(["神圣布蛋者", "天空之墙哨兵", "奥卓克希昂"]);

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function normName(v) {
  return String(v || "").replace(/\s+/g, "").trim().toLowerCase();
}

function normId(v) {
  return normalizeCardId(v).toUpperCase();
}

/** 牌面文本：`cardTextIndex` 的值可能是字符串，也可能是 `{ text }`（三源词库两种都给过）。 */
function textOf(play, index) {
  if (!index || typeof index.get !== "function" || !play) return "";
  const base = normalizeCardId(play.cardId);
  if (!base) return "";
  let raw = index.get(base);
  if (raw == null) raw = index.get(base.toUpperCase());
  if (typeof raw === "string") return raw;
  return raw && raw.text ? String(raw.text) : "";
}

function tagsOf(play, ctx) {
  if (!play) return [];
  const idxText = textOf(play, ctx && ctx.cardTextIndex);
  return tagCard({
    cardId: play.cardId || "",
    cost: play.cost,
    type: play.type || "",
    text: String(play.text || "") || idxText,
  }).tags;
}

function playText(play, cardTextIndex) {
  if (!play) return "";
  return String(play.text || "") || getCardEffectText(play.cardId || "", cardTextIndex) || textOf(play, cardTextIndex);
}

function isMinionPlay(play) {
  return /^(M|MINION)$/i.test(String((play && play.type) || ""));
}

/** 识别让对手抽牌的战吼随从（如奖品商贩 CORE_DMF_067）。 */
function isOppDrawBattlecry(play, cardTextIndex = null) {
  if (!play) return false;
  const id = play.cardId ? normId(play.cardId) : "";
  if (id && OPP_DRAW_BATTLECRY_IDS.has(id)) return true;
  if (OPP_DRAW_BATTLECRY_NAMES.has(normName(play.name))) return true;
  if (!isMinionPlay(play)) return false;
  const txt = playText(play, cardTextIndex);
  return /战吼/.test(txt) && OPP_DRAW_TEXT_RE.test(txt);
}

/** 识别纯己方高价值战吼随从（如神圣布蛋者 DINO_411、兆示随从）。 */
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
  if (!play || isMinionPlay(play)) return false;
  const spec = play.cardId ? getAoeSpec(play.cardId) : null;
  if (spec && (spec.kind === "damage" || spec.kind === "destroy")) {
    return (
      spec.scope === "all_minions" ||
      spec.scope === "all_characters" ||
      spec.scope === "all_other_minions"
    );
  }
  const txt = playText(play, cardTextIndex);
  return /(?:对所有随从|所有角色|消灭所有随从)/.test(txt) && !/敌方随从/.test(txt);
}

function providesSpellPower(play, cardTextIndex = null) {
  if (!play) return false;
  if (num(play.spellPower) > 0) return true;
  return /法术伤害\+\d+/.test(playText(play, cardTextIndex));
}

/** 0 费跳费 / 减费：必须真的是 0 费，否则野性成长这类正常跳费会被误提前。 */
function isZeroCostEnabler(play, ctx) {
  if (!play || num(play.cost, -1) !== 0) return false;
  if (RAMP_NAMES.has(normName(play.name))) return true;
  return RAMP_TEXT_RE.test(textOf(play, ctx && ctx.cardTextIndex));
}

/** 信息牌：发现 / 抽牌 / 随机衍生（VALUE_CHAIN）。先看再决定怎么交资源。 */
function isInfoPlay(play, ctx) {
  return tagsOf(play, ctx).includes(TAG_VALUE_CHAIN);
}

/** 解场牌：核心组件被用来解场属于「刚需」，不按裸拍扣分。 */
function isAnswerPlay(play, ctx) {
  const tags = tagsOf(play, ctx);
  return tags.includes(TAG_REMOVAL) || tags.includes(TAG_AOE);
}

/** 把 `deckProfile` 收成两张表：核心牌 key 集合 + 配合锁列表。缺省返回空表。 */
function buildRetentionRules(deckProfile) {
  const core = new Set();
  const profile = deckProfile && typeof deckProfile === "object" ? deckProfile : null;
  const cores = profile
    ? Array.isArray(profile.topCards)
      ? profile.topCards
      : Array.isArray(profile.coreCards)
        ? profile.coreCards
        : []
    : [];
  for (const card of cores) {
    if (!card) continue;
    // D79：保留惩罚只留给真·高费终结/引擎（≥6 费）。1–5 费过渡怪一律不扣，
    // 否则「打牌被扣到低于纯点技能」会把中低费体系（克苏恩德之类）推回空过。
    // 低费核心若真该留，走 playbooks 的 `comboLocks`（下面的拆配合路径），不在这里。
    const cost = Number(card.cost);
    if (!Number.isFinite(cost) || cost < CORE_MIN_COST) continue;
    if (card.cardId) core.add(normId(card.cardId));
    if (card.name) core.add(normName(card.name));
  }
  const locks = [];
  for (const lock of profile && Array.isArray(profile.comboLocks) ? profile.comboLocks : []) {
    if (!lock || !Array.isArray(lock.cards)) continue;
    const keys = lock.cards
      .map((c) => String(c || "").trim())
      .filter(Boolean)
      .map((c) => (/^[A-Za-z0-9_]+$/.test(c) ? normId(c) : normName(c)));
    if (keys.length >= 2) locks.push({ keys: new Set(keys), tip: String(lock.tip || "") });
  }
  return { core, locks };
}

/**
 * 一次算好整条回合都要用的上下文（每条路线共享，不重复算）。
 * `urgent`：血线告急或被对方场攻直接压死 → 本回合只谈保命，不谈留牌。
 */
function buildOrderContext(boardSnapshot, opts = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const myHp = Math.max(0, num(me.hp, 30) - num(me.damage)) + Math.max(0, num(me.armor));
  const oppAtk = (Array.isArray(opp.minions) ? opp.minions : []).reduce(
    (sum, m) => sum + (m && num(m.hp, 1) > 0 ? num(m.atk) : 0),
    0
  );
  const hp = me.heroPower || {};
  const oppHandCount =
    opp.handCount != null && Number.isFinite(Number(opp.handCount)) ? Number(opp.handCount) : null;
  return {
    handSize: hand.length,
    oppHandCount,
    zeeReady: hp.cardId === "JAIL_800hp2" && num(hp.scriptDataNum1) === ZEE_READY_PROGRESS,
    cardTextIndex: opts.cardTextIndex || null,
    rules: buildRetentionRules(opts.deckProfile || null),
    urgent: myHp <= DANGER_HP || (oppAtk > 0 && oppAtk >= myHp),
  };
}

/**
 * 出牌前排序：**委托 D60/D64 的单点排序** `playAdvisor.sortPlayActions`（过牌/发现前置、
 * 法强减费源在伤害法术之前、同档费用升序），本模块只补两件它没有的事：
 *   ① 0 费跳费 / 减费（硬币 / 激活 / 伺机待发）强制拉到最前——修 D68 复盘扫出的跳费倒序；
 *   ② 爆牌闸收紧到 `HAND_ROOM`（9）：手牌 ≥9 一律不前置信息牌（D64 原来是 10）。
 * 手牌数未知时不声明 `isDrawOrDiscover`（排序器把 0 当「未满」照样前置），宁可不排也不猜。
 */
function orderPlays(plays, ctx = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (list.length < 2) return list;
  const handSize = num(ctx.handSize, 0);
  const knownHand = ctx.handSize != null && Number.isFinite(Number(ctx.handSize));
  const burnCount = handSize >= HAND_ROOM ? 10 : handSize;
  const canMillOpp = ctx.oppHandCount != null && Number(ctx.oppHandCount) >= OPP_DRAW_MILL_HAND;
  // 把七标签翻成排序器认识的 D60/D64 标记，只做映射，不改判据。
  // 手牌数未知时**不声明** isDrawOrDiscover —— 否则排序器把「未知」当「未满」照样前置。
  // 让对手抽牌的战吼在对手手牌<8时不按信息牌强制前置，避免白送双倍战吼。
  const flagged = list.map((p, i) => {
    const tags = tagsOf(p, ctx);
    const rawCost = Number(p && p.cost);
    const oppDraw = isOppDrawBattlecry(p, ctx.cardTextIndex);
    return {
      ...p,
      _i: i,
      // 费用未知的牌给一个大数：只影响「同档费用升序」这一层，避免把无费用的随从顶到最前。
      cost: Number.isFinite(rawCost) ? rawCost : 99,
      isDrawOrDiscover: knownHand && tags.includes(TAG_VALUE_CHAIN) && !(oppDraw && !canMillOpp),
      isSpellPowerOrDiscount: isZeroCostEnabler(p, ctx),
      isDamage: tags.includes(TAG_FACE_DMG),
      isHeroPower: String(p && p.type).toUpperCase() === "HP",
    };
  });
  const sorted = sortPlayActions(flagged, burnCount);
  // ① 追加最前档：0 费跳费先打才有费（稳定，保留原相对顺序）。
  const front = [];
  const rest = [];
  for (const p of sorted) (isZeroCostEnabler(p, ctx) ? front : rest).push(p);
  const ordered = front.concat(rest).map((p) => list[p._i]);
  if (ctx.zeeReady) {
    const firstMinionIdx = ordered.findIndex((p) => isMinionPlay(p));
    if (firstMinionIdx >= 0) {
      if (!canMillOpp && isOppDrawBattlecry(ordered[firstMinionIdx], ctx.cardTextIndex)) {
        const betterIdx = ordered.findIndex(
          (p, idx) => idx > firstMinionIdx && isPureSelfBattlecry(p, ctx.cardTextIndex)
        );
        if (betterIdx >= 0) {
          const [picked] = ordered.splice(betterIdx, 1);
          ordered.splice(firstMinionIdx, 0, picked);
        }
      } else if (canMillOpp && !isOppDrawBattlecry(ordered[firstMinionIdx], ctx.cardTextIndex)) {
        const millIdx = ordered.findIndex(
          (p, idx) => idx > firstMinionIdx && isOppDrawBattlecry(p, ctx.cardTextIndex)
        );
        if (millIdx >= 0) {
          const [picked] = ordered.splice(millIdx, 1);
          ordered.splice(firstMinionIdx, 0, picked);
        }
      } else if (
        num(ordered[firstMinionIdx].cost, 99) <= ZEE_CHEAP_COST &&
        !ZEE_OMEN_CORE_IDS.has(normId(ordered[firstMinionIdx].cardId || "")) &&
        !isPureSelfBattlecry(ordered[firstMinionIdx], ctx.cardTextIndex) &&
        !/兆示/.test(playText(ordered[firstMinionIdx], ctx.cardTextIndex))
      ) {
        const bigBcIdx = ordered.findIndex(
          (p, idx) =>
            idx > firstMinionIdx &&
            isMinionPlay(p) &&
            !isOppDrawBattlecry(p, ctx.cardTextIndex) &&
            (isPureSelfBattlecry(p, ctx.cardTextIndex) ||
              (num(p.cost) >= 4 && /战吼/.test(playText(p, ctx.cardTextIndex))))
        );
        if (bigBcIdx >= 0) {
          const [picked] = ordered.splice(bigBcIdx, 1);
          ordered.splice(firstMinionIdx, 0, picked);
        }
      }
    }
  }
  // 对称 AOE 先清后下：法强随从可先下增伤，其余新随从排在对称 AOE 之后避免自伤友军。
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
  return ordered;
}

/**
 * 保留惩罚：把核心组件当普通白板 / 凑费牌裸拍，或拆掉配合锁只交一半 → 适度扣分。
 *
 * 自动豁免（三种，任一命中即 0 分）：
 *   ① `lethal`：这条线打死对手，终结牌当然该交；
 *   ② `ctx.urgent`：血线告急 / 被场攻压死，先活下来再谈留牌；
 *   ③ 该牌是解场牌且本回合确实解掉了随从（`info.boardKill > 0`）——解场刚需。
 *
 * 配合锁只要「这条线把所有组件都交了」就算配合到位，不扣分；只交一半才扣。
 * 多张命中取最大值（不叠乘），上限 `MAX_PENALTY`，避免把一条好线压死。
 */
function retentionPenalty(plays, ctx = {}, info = {}) {
  const rules = ctx && ctx.rules;
  const list = Array.isArray(plays) ? plays : [];
  if (!rules || (!rules.core.size && !rules.locks.length)) return 0;
  if (!list.length || info.lethal || ctx.urgent) return 0;

  const played = new Set();
  for (const p of list) {
    if (!p) continue;
    if (p.name) played.add(normName(p.name));
    if (p.cardId) played.add(normId(p.cardId));
  }
  const boardKill = num(info.boardKill);

  // D80：保留系数可学习（按原型分桶），缺省回退 D78 常数。
  const w = ctx.weights || {};
  const prefHold = num(w.prefHold, 1);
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
      // 锁里每张都交了 → 配合到位；只交一半 → 拆配合
      const done = [...lock.keys].every((k) => played.has(k));
      if (!done) penalty = Math.max(penalty, pCombo);
      continue;
    }
    if (!keys.some((k) => rules.core.has(k))) continue;
    if (boardKill > 0 && isAnswerPlay(p, ctx)) continue;
    penalty = Math.max(penalty, pCore);
  }
  return Math.min(cap, penalty);
}

/**
 * D79：有适费手牌却只点英雄技能 = 「复杂场面退回空过」，单独扣分。
 * 只认真正可打的非技能手牌（0<费用<=剩余法力）；没牌可出时不罚，避免误伤被迫空过。
 */
function heroOnlyPenalty(plays, boardSnapshot) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.length || !list.every((p) => String(p && p.type).toUpperCase() === "HP")) return 0;
  const me = (boardSnapshot && boardSnapshot.me) || {};
  const mana = (boardSnapshot && boardSnapshot.mana) || {};
  const avail = num(mana.avail);
  const hasCard = (Array.isArray(me.hand) ? me.hand : []).some(
    (c) => c && !c.isHeroPower && num(c.cost, -1) > 0 && num(c.cost) <= avail
  );
  return hasCard ? HERO_ONLY_PENALTY : 0;
}

/**
 * D95：兹伊的力量 5/5 时，用低费杂毛或送对手抽牌的战吼吃掉「下张随从双倍战吼」要重罚。
 *
 * D96 豁免低费兆示核心怪与纯己方收益战吼（神圣布蛋者等）；对手手牌≥8可爆牌时豁免奖品商贩。
 * 濒死时不罚——活下来比留双倍战吼重要。
 */
function zeeDoubleBattlecryPenalty(plays, boardSnapshot, opts = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.length) return 0;
  const me = (boardSnapshot && boardSnapshot.me) || {};
  const opp = (boardSnapshot && boardSnapshot.opp) || {};
  const hp = me.heroPower || {};
  if (hp.cardId !== "JAIL_800hp2" || num(hp.scriptDataNum1) !== ZEE_READY_PROGRESS) return 0;
  if (num(me.hp) + num(me.armor) <= DANGER_HP) return 0;
  const cardTextIndex = opts && opts.cardTextIndex;
  const firstMinion = list.find((p) => p && isMinionPlay(p));
  if (!firstMinion) return 0;

  const oppHandCount =
    opp.handCount != null && Number.isFinite(Number(opp.handCount)) ? Number(opp.handCount) : null;
  const canMillOpp = oppHandCount != null && oppHandCount >= OPP_DRAW_MILL_HAND;
  if (isOppDrawBattlecry(firstMinion, cardTextIndex)) {
    return canMillOpp ? 0 : ZEE_OPP_DRAW_PENALTY;
  }

  if (num(firstMinion.cost, 99) > ZEE_CHEAP_COST) return 0;
  const cardId = normalizeCardId(String(firstMinion.cardId || ""));
  if (ZEE_OMEN_CORE_IDS.has(cardId)) return 0;
  if (/兆示/.test(playText(firstMinion, cardTextIndex))) return 0;
  if (isPureSelfBattlecry(firstMinion, cardTextIndex)) return 0;
  return ZEE_WASTE_PENALTY;
}

module.exports = {
  HAND_ROOM,
  DANGER_HP,
  CORE_MIN_COST,
  PENALTY_CORE,
  PENALTY_COMBO,
  MAX_PENALTY,
  HERO_ONLY_PENALTY,
  ZEE_WASTE_PENALTY,
  ZEE_OPP_DRAW_PENALTY,
  ZEE_CHEAP_COST,
  OPP_DRAW_MILL_HAND,
  zeeDoubleBattlecryPenalty,
  heroOnlyPenalty,
  buildRetentionRules,
  buildOrderContext,
  orderPlays,
  retentionPenalty,
  isZeroCostEnabler,
  isInfoPlay,
  isOppDrawBattlecry,
  isPureSelfBattlecry,
  isSymmetricAoePlay,
};
