"use strict";

const { CLASS_ENUM_TO_ZH } = require("./constants");
const { decodeDeckstring } = require("./deckDetector");
const { getSecretSpec, isSecretCardId, listSecretCandidates } = require("./secretSpec");

/**
 * 对手奥秘的整理逻辑（D17/D19/D20/D21）。放在独立模块里有两个原因：
 * 一是 `trackerEngine` 已经贴着 20KB 钩子上限，二是奥秘的几条规矩
 * （不猜身份、触发单独记、命中构筑才扣、候选集怎么排）只该有一处实现。
 *
 * 三种可见性（实测自本机 24 局 Power.log）：
 *   - 挂着：`cardId` 为空，只有 CLASS / COST / TAG_LAST_KNOWN_COST_IN_HAND
 *   - 触发：`SHOW_ENTITY` 吐出真名，随后离开 SECRET 区
 *   - 生成型：触发后拿到的 cardId 并不在对手构筑里
 */

/** 窄窗一行最多列几个候选名（D21）：再多就把 256px 撑换行。 */
const CANDIDATE_LIMIT = 3;

/** 职业中文名反查枚举：实体没带 CLASS 时用它补出兜底池的职业。 */
const ZH_TO_CLASS_ENUM = Object.create(null);
for (const [en, zh] of Object.entries(CLASS_ENUM_TO_ZH)) {
  ZH_TO_CLASS_ENUM[zh] = en;
}

/** 一个奥秘实体的费用：优先用日志给的原始手牌费用，减费不影响它。 */
function secretCostOf(e) {
  if (!e) return null;
  if (e.lastKnownCost != null) return e.lastKnownCost;
  if (e.cost != null) return e.cost;
  return null;
}

/**
 * 把实体列表整理成快照片段。
 *
 * @param {object} opts
 * @param {Array} opts.activeSecrets      还挂在 SECRET 区的实体
 * @param {Array} opts.triggeredSecrets   已触发（身份已知）的实体
 * @param {Function} opts.metaOf          (cardId) => { name, cost, numericCost }
 * @param {string} opts.fallbackClassZh   实体没有 CLASS 时的退路（对手主职业）
 */
function collectSecrets({
  activeSecrets = [],
  triggeredSecrets = [],
  metaOf = null,
  fallbackClassZh = "",
} = {}) {
  const fallbackEnum = ZH_TO_CLASS_ENUM[fallbackClassZh] || null;

  const active = activeSecrets.map((e) => ({
    entityId: e.id,
    // 双职业卡组里每个奥秘的职业可能不同（实测样本就是猎人 + 法师），
    // 所以优先用实体自己的 CLASS，取不到才退回对手职业。
    classEnum: e.classEnum || fallbackEnum,
    classZh: CLASS_ENUM_TO_ZH[e.classEnum] || fallbackClassZh || "",
    cost: secretCostOf(e),
    candidates: [],
    hiddenCount: 0,
    poolTotal: 0,
    source: "",
  }));

  // 只留最近一条：触发记录是「刚才那张是什么」，留多了就是噪音。
  const triggered = triggeredSecrets.slice(0, 1).map((e) => {
    const meta = metaOf && e.cardId ? metaOf(e.cardId) : null;
    return {
      cardId: e.cardId || "",
      name: (meta && meta.name) || e.cardId || "",
      cost: (meta && meta.cost) != null ? meta.cost : "-",
      classEnum: e.classEnum || fallbackEnum,
      classZh: CLASS_ENUM_TO_ZH[e.classEnum] || fallbackClassZh || "",
    };
  });

  // 按 cardId 汇总，交给预测器判断「是否命中构筑」（D19）。
  const counts = new Map();
  for (const e of triggeredSecrets) {
    if (!e.cardId) continue;
    counts.set(e.cardId, (counts.get(e.cardId) || 0) + 1);
  }

  return { active, triggered, triggeredCount: triggeredSecrets.length, counts };
}

/** 这套构筑里到底带了哪些奥秘（dbfId -> cardId 需要索引，和预测器同一份数据）。 */
function collectDeckSecretIds(deckCode, dbfIdIndex) {
  const out = new Set();
  if (!deckCode || !dbfIdIndex || typeof dbfIdIndex.get !== "function") return out;
  const decoded = decodeDeckstring(deckCode);
  if (!decoded || !decoded.cards) return out;
  for (const dbfId of decoded.cards.keys()) {
    const meta = dbfIdIndex.get(dbfId);
    if (meta && meta.cardId && isSecretCardId(meta.cardId)) out.add(meta.cardId);
  }
  return out;
}

function byCostThenName(a, b) {
  if (a.cost !== b.cost) return a.cost - b.cost;
  return a.name.localeCompare(b.name, "zh-Hans-CN");
}

/** 兜底池：按职业 + 费用筛，标准模式之外的不列（D18，狂野几十张会把窗撑爆）。 */
function fallbackPool(classEnum, { cost, triggeredIds, standardOnly }) {
  const entries = listSecretCandidates(classEnum);
  const pick = (matchCost) => {
    const out = [];
    for (const [name, c, std, cardId] of entries) {
      if (standardOnly && std !== 1) continue;
      if (triggeredIds.has(cardId)) continue;
      if (matchCost && cost != null && c !== cost) continue;
      out.push({ name, cost: c, cardId, inDeck: false });
    }
    return out;
  };
  // 同职业的奥秘费用几乎一样，费用筛通常是个空操作；但减费/生成牌会把费用弄歪，
  // 这时宁可放宽费用也不要空着——空着等于告诉玩家「不可能」，那是假信息。
  return pick(true).length > 0 ? pick(true) : pick(false);
}

/**
 * 给每个还挂着的奥秘填上候选集（D18/D21）。
 *
 * 优先用「原型构筑里真实存在的奥秘」——命中原型时那几张才是真正的可能性；
 * 没命中原型（或那套构筑压根不带奥秘）才退回标准池。触发过的从候选里剔除（D19），
 * 它们已经在「已触发：XXX」那一行单独显示了。
 *
 * 必须放在 `predictOpponent` 之后调用：不先定原型就不知道该收窄到哪套构筑。
 */
function applySecretCandidates(
  secrets,
  { deckCode = "", dbfIdIndex = null, standardOnly = true } = {}
) {
  if (!secrets || !Array.isArray(secrets.active) || secrets.active.length === 0) return secrets;

  const triggered = Array.isArray(secrets.triggered) ? secrets.triggered : [];
  const triggeredIds = new Set(triggered.map((t) => t.cardId).filter(Boolean));
  const deckIds = collectDeckSecretIds(deckCode, dbfIdIndex);

  for (const s of secrets.active) {
    let pool = [];
    let source = "deck";
    if (deckIds.size > 0) {
      for (const cardId of deckIds) {
        if (triggeredIds.has(cardId)) continue;
        const spec = getSecretSpec(cardId);
        if (!spec) continue;
        if (s.classEnum && spec[2] !== s.classEnum) continue;
        pool.push({ name: spec[0], cost: spec[1], cardId, inDeck: true });
      }
    }
    if (pool.length === 0) {
      source = "pool";
      pool = fallbackPool(s.classEnum, { cost: s.cost, triggeredIds, standardOnly });
    }
    pool.sort(byCostThenName);
    s.candidates = pool.slice(0, CANDIDATE_LIMIT);
    s.hiddenCount = Math.max(0, pool.length - CANDIDATE_LIMIT);
    s.poolTotal = pool.length;
    s.source = pool.length > 0 ? source : "";
  }

  return secrets;
}

module.exports = {
  collectSecrets,
  applySecretCandidates,
  secretCostOf,
  CANDIDATE_LIMIT,
};
