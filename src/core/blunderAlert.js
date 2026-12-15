"use strict";

/**
 * 同对局定点回流提醒（纯 Node，零 Electron）：
 *   - 仅当一期对手雷达处于 likely 或 locked（拿到 oppSlug）且当前回合命中 [turn-1, turn] 时点亮 1 条；
 *   - 优先展示严重度（severity）最高的坑位，其余回合彻底隐藏以防噪音。
 */

function selectBlunderReminder({
  blunders = [],
  currentTurn = 0,
  mySlug = "",
  oppSlug = "",
  radarState = "unknown",
} = {}) {
  const activeRadar = radarState === "likely" || radarState === "locked";
  const turn = Math.max(0, Number(currentTurn) || 0);
  if (!activeRadar || !oppSlug || oppSlug === "unknown" || turn <= 0) {
    return null;
  }

  const hits = [];
  for (const b of Array.isArray(blunders) ? blunders : []) {
    if (!b || !b.tip || b.oppSlug !== oppSlug) continue;
    if (
      mySlug &&
      mySlug !== "unknown" &&
      b.mySlug &&
      b.mySlug !== "unknown" &&
      b.mySlug !== mySlug
    ) {
      continue;
    }
    const bTurn = Number(b.turn) || 0;
    if (bTurn <= 0 || turn < bTurn - 1 || turn > bTurn) continue;
    hits.push(b);
  }
  if (!hits.length) return null;

  hits.sort(
    (a, b) =>
      (Number(b.severity) || 0) - (Number(a.severity) || 0) ||
      ((Number(b.turn) === turn ? 1 : 0) - (Number(a.turn) === turn ? 1 : 0)) ||
      String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
  );

  const top = hits[0];
  return {
    dedupeKey: top.dedupeKey || "",
    turn: Number(top.turn),
    kind: top.kind || "",
    severity: Number(top.severity) || 1,
    tip: top.tip,
    text: `往期踩坑(第${top.turn}回合)：${top.tip}`,
  };
}

module.exports = { selectBlunderReminder };
