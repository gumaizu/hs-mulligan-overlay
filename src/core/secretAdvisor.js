"use strict";

const { CLASS_ENUM_TO_ZH } = require("./constants");

/**
 * 对手奥秘的整理逻辑（D17/D19/D20）。放在独立模块里有两个原因：
 * 一是 `trackerEngine` 已经贴着 20KB 钩子上限，二是奥秘的三条规矩
 * （不猜身份、触发单独记、命中构筑才扣）只该有一处实现。
 *
 * 三种可见性（实测自本机 24 局 Power.log）：
 *   - 挂着：`cardId` 为空，只有 CLASS / COST / TAG_LAST_KNOWN_COST_IN_HAND
 *   - 触发：`SHOW_ENTITY` 吐出真名，随后离开 SECRET 区
 *   - 生成型：触发后拿到的 cardId 并不在对手构筑里
 */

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
  const active = activeSecrets.map((e) => ({
    entityId: e.id,
    classEnum: e.classEnum || null,
    // 双职业卡组里每个奥秘的职业可能不同（实测样本就是猎人 + 法师），
    // 所以优先用实体自己的 CLASS，取不到才退回对手职业。
    classZh: CLASS_ENUM_TO_ZH[e.classEnum] || fallbackClassZh || "",
    cost: secretCostOf(e),
    candidates: [],
    hiddenCount: 0,
  }));

  // 只留最近一条：触发记录是「刚才那张是什么」，留多了就是噪音。
  const triggered = triggeredSecrets.slice(0, 1).map((e) => {
    const meta = metaOf && e.cardId ? metaOf(e.cardId) : null;
    return {
      cardId: e.cardId || "",
      name: (meta && meta.name) || e.cardId || "",
      cost: (meta && meta.cost) != null ? meta.cost : "-",
      classEnum: e.classEnum || null,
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

module.exports = {
  collectSecrets,
  secretCostOf,
};
