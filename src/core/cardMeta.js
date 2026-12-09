"use strict";

// 卡牌元信息查询与排序：`trackerEngine` 与 `cardRowBuilder` 共用，规矩只写这一处。
//
// 从 `trackerEngine.js` 拆出（2026-12-10 纯结构重构，行为零变化）。

/** 概率取整成整数百分比；不足 1% 时给「<1」，0 则完全不显示。 */
function formatProbPct(prob) {
  const v = Number(prob) || 0;
  if (v <= 0) return "";
  if (v < 1) return "<1";
  return String(Math.round(v));
}

function lookupCardMeta(cardId, cardIdIndex, fallbackName = "") {
  const id = String(cardId || "");
  const meta =
    id && cardIdIndex && typeof cardIdIndex.get === "function"
      ? cardIdIndex.get(id) || null
      : null;

  const rawCost = meta && meta.cost != null ? meta.cost : "-";
  const numericCost = rawCost === "-" ? 999 : Number(rawCost);

  return {
    cardId: id,
    name: (meta && meta.name) || fallbackName || id || "未知卡牌",
    cost: rawCost,
    numericCost: Number.isFinite(numericCost) ? numericCost : 999,
  };
}

function compareCardsByCost(a, b) {
  if (a.numericCost !== b.numericCost) return a.numericCost - b.numericCost;
  if (Boolean(a.isCreated) !== Boolean(b.isCreated)) return a.isCreated ? 1 : -1;
  return String(a.name || "").localeCompare(String(b.name || ""), "zh-Hans-CN");
}

module.exports = {
  formatProbPct,
  lookupCardMeta,
  compareCardsByCost,
};
