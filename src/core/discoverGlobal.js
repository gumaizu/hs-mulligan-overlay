"use strict";

/**
 * 全局发现兜底表（D28 第四轮）：`/output/discover_global.js` 的解析与索引。
 *
 * 站点侧（2026-12-10）新增的这份表按 `卡牌ID` 跨全部卡组汇总，只留 `发现次数 ≥ 100`，
 * 字段 5 个：`卡牌ID` / `卡牌名称` / `费用` / `发现次数` / `发现胜率(%)`，
 * **没有 `胜率增益(%)`**——所以全局兜底永远不出增益。
 *
 * 放在这里而不是塞进 `dataClient.js`：那个文件已经贴着 20KB 上限，
 * 解析和归一化规则自成一块，单独成文件也方便测试直接引。
 */

const { normalizeCardId } = require("./constants");

/**
 * 从 `window.DISCOVER_GLOBAL = [...];` 里安全取数组（不用 eval / new Function）。
 */
function parseDiscoverGlobalJs(jsText) {
  const text = String(jsText || "");
  const eqIdx = text.indexOf("=");
  if (eqIdx === -1) {
    throw new Error("Invalid discover_global.js: missing DISCOVER_GLOBAL assignment");
  }
  const startBracket = text.indexOf("[", eqIdx);
  if (startBracket === -1) {
    throw new Error("Invalid discover_global.js: missing opening bracket");
  }
  const endBracket = text.lastIndexOf("]");
  if (endBracket <= startBracket) {
    throw new Error("Invalid discover_global.js: missing closing bracket");
  }
  return JSON.parse(text.slice(startBracket, endBracket + 1));
}

/**
 * `DISCOVER_GLOBAL` 行 → `Map<normalizedCardId, { games, winrate }>`。
 *
 * 和 `slotAdvisor.buildDiscoverStatsIndex` 同一套规则：过 `normalizeCardId` 剥 `CORE_`，
 * 同牌双形态取样本大的那条。全局表本身已按 cardId 去重，这里再兜一次是因为
 * 站点可能同时吐 `CORE_CS2_029` 和 `CS2_029` 两行。
 */
function buildDiscoverGlobalIndex(rows) {
  const byId = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = normalizeCardId(row && row["卡牌ID"]);
    if (!key) continue;
    const games = Number((row && row["发现次数"]) || 0);
    if (!Number.isFinite(games) || games <= 0) continue;
    const raw = row["发现胜率(%)"];
    const winrate = raw == null || raw === "" || raw === "-" ? null : Number(raw);
    const next = {
      games,
      winrate: Number.isFinite(winrate) ? winrate : null,
    };
    const prev = byId.get(key);
    if (prev && prev.games >= next.games) continue;
    byId.set(key, next);
  }
  return byId;
}

module.exports = {
  parseDiscoverGlobalJs,
  buildDiscoverGlobalIndex,
};
