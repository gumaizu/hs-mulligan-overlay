"use strict";

/**
 * 贴牌条每个槽位显示什么（D24/D25）。
 *
 * 几何在 `choiceSlots.js`，这里只负责「从现有数据里挑出能本地判定的那几项」：
 * - 起手：留/换徽章 + 起手胜率增益 + 一行对位参考（延续 D1 的信息克制，最多两行）
 * - 发现：费用 + AOE/解牌标签 + 关键牌星标，**不给推荐结论**（D25）
 *
 * 不做任何推测：查不到就留空，界面自然变矮，而不是拿牌名硬凑一个结论。
 */

const { getAoeSpec, describeAoe } = require("./aoeSpec");
const { isKeyThreatCard } = require("./opponentPredictor");
const { normalizeCardId } = require("./constants");
const { getCardEffectText } = require("./cardTextIndex");
const { resolveDiscoverCandidateEnhancements } = require("./cardDynamicState");
// D75：发现三选一的情境打分（跨职业牌也能算），与静态胜率互补。
const { scoreDiscoverOptions } = require("./discoverScorer");
const { deriveBeatdown } = require("./tacticalPosture");
const { speedFromText } = require("./deckProfile");
// D76：读牌结果决定「空场纯解」要不要扣分（对面捏着返场牌时不扣）。
const { buildHandRead } = require("./handReadAdvisor");
const { evaluateArenaMulliganCard } = require("./arenaTierDb");

const {
  DISCOVER_COUNT,
  DISCOVER_WINRATE_MIN_N,
  DISCOVER_LOW_SAMPLE_MIN_N,
  DISCOVER_IMPACT_MIN_N,
  DRAW_STATS_MIN_N,
  DRAW_TIEBREAK_MIN,
  DRAW_TIEBREAK_MAX,
  TYPE_TAG,
  toNum,
  isNum,
  formatImpact,
  impactTone,
  buildDiscoverStatsIndex,
  cardStatsTieBreak,
  formatDrawnImpactTag,
  formatMulliganRef,
  formatDiscoverStatFields,
  formatRecommendReason,
  buildScorerCandidates,
} = require("./slotAdvisorHelpers");

/**
 * D62：从当前卡组的 `先后手留牌` 归一化单卡抽到统计。
 *
 * 先/后手按 `抽到次数` 加权合并；只有一方时直接用那一方。合并后仍 < 30 次
 * 视为无统计。落盘键是中文字段，`mulliganImpact` / `drawnImpact` 只是 worker
 * 内部变量名，这里只读 `抽到胜率(%)` / `抽到胜率增益(%)`。
 */
function buildDeckCardStatsIndex(deck) {
  const sides = (deck && deck["先后手留牌"]) || {};
  const acc = new Map();
  for (const sideName of ["先手", "后手"]) {
    const side = sides[sideName] || {};
    const rows = Array.isArray(side["卡牌列表"]) ? side["卡牌列表"] : [];
    for (const row of rows) {
      const key = normalizeCardId(row && row["卡牌ID"]);
      if (!key) continue;
      const games = Number(row["抽到次数"] || 0);
      if (!Number.isFinite(games) || games <= 0) continue;
      const drawnWr = toNum(row["抽到胜率(%)"]);
      const drawnImpact = toNum(row["抽到胜率增益(%)"]);
      const mulliganWr = toNum(row["起手胜率(%)"]);
      const mulliganImpact = toNum(row["起手胜率增益(%)"]);
      const prev = acc.get(key) || {
        drawnGames: 0,
        wrSum: 0,
        impactSum: 0,
        wrWeight: 0,
        impactWeight: 0,
        mulliganWr: null,
        mulliganImpact: null,
        mullWeight: 0,
      };
      prev.drawnGames += games;
      if (drawnWr !== null) {
        prev.wrSum += drawnWr * games;
        prev.wrWeight += games;
      }
      if (drawnImpact !== null) {
        prev.impactSum += drawnImpact * games;
        prev.impactWeight += games;
      }
      const mullN = Number(row["起手出现次数"] || 0);
      if (mullN > prev.mullWeight && (mulliganWr !== null || mulliganImpact !== null)) {
        prev.mullWeight = mullN;
        prev.mulliganWr = mulliganWr;
        prev.mulliganImpact = mulliganImpact;
      }
      acc.set(key, prev);
    }
  }
  const out = new Map();
  for (const [key, v] of acc) {
    if (v.drawnGames < DRAW_STATS_MIN_N) continue;
    out.set(key, {
      drawnGames: v.drawnGames,
      drawnWr: v.wrWeight > 0 ? v.wrSum / v.wrWeight : null,
      drawnImpact: v.impactWeight > 0 ? v.impactSum / v.impactWeight : null,
      mulliganWr: v.mulliganWr,
      mulliganImpact: v.mulliganImpact,
    });
  }
  return out;
}

/**
 * 起手槽位：一行徽章 + 一行参考。
 *
 * `ref` 只给一条，优先级＝对位参考 > 留牌率 > 胜率。三条一起塞会撑到三行，
 * 贴牌条就要顶到「起始手牌」横幅了。
 */
function buildMulliganSlots(cards = [], { isArena = false } = {}) {
  return (Array.isArray(cards) ? cards : []).map((card, index) => {
    // 竞技场缺评级时保持「无数据」，不能回落到同名构筑牌的结论或增益。
    const arenaFb = isArena ? evaluateArenaMulliganCard(card) : null;
    const verdict = isArena ? {} : card.verdict || {};
    const impact = isArena ? null : card.baseImpact;
    const ref = isArena ? arenaFb?.ref || "" : formatMulliganRef(card);

    // D86：AI 结论只覆盖「徽章 + 第二行」，本地增益仍留在 delta 上——
    // 两者口径不同（AI 看这局的曲线与对手形态，delta 看全服样本），不许互相顶掉。
    const ai = Boolean(card.ai?.isArena) === isArena ? card.ai : null;
    const badge = ai
      ? ai.keep
        ? "AI留"
        : "AI换"
      : arenaFb
        ? arenaFb.badge
        : verdict.label || "无数据";
    const tone = ai
      ? ai.keep
        ? "keep"
        : "drop"
      : arenaFb
        ? arenaFb.tone
        : verdict.tone || "unknown";
    const delta = arenaFb ? arenaFb.delta : formatImpact(impact);
    const deltaTone = arenaFb ? arenaFb.deltaTone : impactTone(impact);

    return {
      slot: Number(card.slot) || index + 1,
      kind: "mulligan",
      name: card.name || card.cardId || "",
      badge,
      tone,
      delta,
      deltaTone,
      ref: ai && ai.reason ? ai.reason : ref,
    };
  });
}

/**
 * 发现槽位：费用 + 标签 + 关键牌星标 + 发现胜率。
 *
 * 标签只取「本地能判定」的两种：AOE 规格表里有它 → 群体解牌描述；
 * 否则退回卡牌类型（法术/随从/武器…）。都不命中就留空。
 *
 * 发现胜率只查当前卡组的 `发现牌胜率`（D28 第六轮）：
 * ① 本套查到且样本 `≥100` → `发现 56%`，`≥300` 附增益；
 * ② 本套查到且样本 `30~99` → 小样本档 `发现 52%·38`，不出增益；
 * ③ 本套查不到或样本 `<30` → 留空，渲染层显示 `无统计`。
 *
 * D75：再叠一层「情境效用」（`discoverScorer`），把当前局势最该拿的那张标出来，
 * 给一句中文理由；静态胜率仍是同一行的参考，两者不互相覆盖。
 */
function buildDiscoverSlots(
  cards = [],
  {
    isArena = false,
    cardIdIndex = null,
    focusCards = [],
    deck = null,
    cardTextIndex = null,
    boardSnapshot = null,
    deckProfile = null,
    oppArchetype = "",
    entities = null,
    trackerSnapshot = null,
  } = {}
) {
  const focus = new Set((Array.isArray(focusCards) ? focusCards : []).map(String));
  const statsById = isArena ? new Map() : buildDiscoverStatsIndex(deck);
  if (isArena) {
    deckProfile = null;
    oppArchetype = "";
  }
  const list = (Array.isArray(cards) ? cards : []).slice(0, DISCOVER_COUNT);

  // 先把「打分要用的原料」收齐（牌名/费用/类型/效果/词条），再交给 discoverScorer。
  const infos = list.map((card) => {
    const cardId = String((card && card.cardId) || "");
    const meta = (cardIdIndex && cardIdIndex.get(cardId)) || null;
    const entity =
      entities && card && card.entityId != null && typeof entities.get === "function"
        ? entities.get(card.entityId) || null
        : null;
    // P2：费用优先读实体实时 cost（含 0 费减费牌，用 `!= null` 判定，避免 0 被当缺失），
    // 缺失才回退卡表静态原费；`baseCostNum` 保留原费供「0费(原1费)」标注。
    const liveCost =
      entity && entity.cost != null && isNum(entity.cost) ? Number(entity.cost) : null;
    const baseCostNum = meta && isNum(meta.cost) ? Number(meta.cost) : null;
    const enh = resolveDiscoverCandidateEnhancements(entity, {
      meta,
      entities,
      cardIdIndex,
      effectOf: (id) => getCardEffectText(id, cardTextIndex),
    });
    return {
      card,
      cardId,
      meta,
      entity,
      enh,
      name: (meta && meta.name) || (card && card.entityName) || cardId,
      costNum: liveCost != null ? liveCost : baseCostNum,
      baseCostNum,
      type: (meta && meta.type) || "",
      text: getCardEffectText(cardId, cardTextIndex) || String((card && card.text) || ""),
    };
  });

  // 局面未知（非对局中）不硬推荐：没有血线/场面/法力，情境权重全是猜的。
  let scoring = null;
  if (boardSnapshot && boardSnapshot.active) {
    try {
      const beatdown = deriveBeatdown({
        boardSnapshot,
        mySpeed: deckProfile && deckProfile.speed,
        oppSpeed: speedFromText(oppArchetype),
      });
      // D76：对手捏着返场牌时，「对面空场」不再等于「解牌没用」。
      const handRead = buildHandRead({
        trackerSnapshot,
        boardSnapshot,
        oppArchetype,
        cardTextIndex,
      });
      scoring = scoreDiscoverOptions({
        candidates: buildScorerCandidates(infos),
        boardSnapshot,
        cardTextIndex,
        beatdown,
        expectBoardThreat: handRead.expectBoardThreat,
        // D80：发现权重按卡组原型分桶（画像缺失时落 default）。
        speed: (deckProfile && deckProfile.speed) || "",
      });
    } catch {
      scoring = null;
    }
  }

  return infos.map((info, index) => {
    const { cardId, meta } = info;
    const spec = getAoeSpec(cardId);
    const name = info.name;
    const cost = info.costNum === null ? "-" : String(info.costNum);
    const label = spec
      ? describeAoe(spec)
      : TYPE_TAG[(meta && meta.type) || ""] || "";
    const key =
      focus.has(name) ||
      isKeyThreatCard({ cardId, name, cost: info.costNum === null ? "-" : info.costNum });

    const stat = statsById.get(normalizeCardId(cardId)) || null;
    const statFields = formatDiscoverStatFields(stat);
    const rec = scoring && scoring.bestIndex === index + 1 ? scoring.best : null;

    return {
      slot: index + 1,
      kind: "discover",
      cardId,
      name,
      cost,
      label,
      aoe: Boolean(spec),
      key,
      ...statFields,
      recommend: Boolean(rec),
      recommendReason: formatRecommendReason(rec),
      recommendScore: rec ? rec.score : 0,
      recommendTags: rec ? rec.tags : [],
      darkGiftTag: info.enh ? info.enh.shortBonusTag : "",
      situation: scoring ? scoring.situation : "",
    };
  });
}

/**
 * 统一入口：给渲染层一份「可以贴」的数据，或者 null（不贴）。
 *
 * 张数对不上布局就返回 null——贴牌条的槽位是量出来的固定坐标，
 * 张数不匹配时贴上去只会误导点击。
 */
function buildStripData({
  kind,
  mulliganAdvice = null,
  discoverCards = [],
  cardIdIndex = null,
  focusCards = [],
  deck = null,
  cardTextIndex = null,
  boardSnapshot = null,
  deckProfile = null,
  oppArchetype = "",
  entities = null,
  trackerSnapshot = null,
  isArena = false,
} = {}) {
  if (kind === "discover") {
    const slots = buildDiscoverSlots(discoverCards, {
      isArena,
      cardIdIndex,
      focusCards,
      deck,
      cardTextIndex,
      boardSnapshot,
      deckProfile,
      oppArchetype,
      entities,
      trackerSnapshot,
    });
    return slots.length === DISCOVER_COUNT ? { kind: "discover", slots } : null;
  }

  const cards = (mulliganAdvice && mulliganAdvice.cards) || [];
  const slots = buildMulliganSlots(cards, { isArena });
  if (slots.length < 3) return null;
  return { kind: "mulligan", slots };
}

module.exports = {
  buildMulliganSlots,
  buildDiscoverSlots,
  buildStripData,
  buildDeckCardStatsIndex,
  cardStatsTieBreak,
  formatDrawnImpactTag,
  formatImpact,
  impactTone,
  DISCOVER_COUNT,
  DISCOVER_WINRATE_MIN_N,
  DISCOVER_LOW_SAMPLE_MIN_N,
  DISCOVER_IMPACT_MIN_N,
  DRAW_STATS_MIN_N,
  DRAW_TIEBREAK_MIN,
  DRAW_TIEBREAK_MAX,
};
