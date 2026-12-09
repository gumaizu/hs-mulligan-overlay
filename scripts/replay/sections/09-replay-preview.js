"use strict";

const H = require("../helpers");

module.exports = async function (ctx) {
  const { liveEval } = ctx;
  console.log("\n=== 9. 回放匹配结果预览 (先手 vs 萨满祭司) ===");
  for (const c of liveEval.cards) {
    const imp = c.baseImpact != null ? `${c.baseImpact > 0 ? "+" : ""}${c.baseImpact.toFixed(1)}pp` : "—";
    const opp = c.oppOverride ? ` | ${c.oppOverride.label} (${c.oppOverride.impact > 0 ? "+" : ""}${c.oppOverride.impact.toFixed(1)}pp)` : "";
    console.log(`  #${c.slot} [${c.cost}费] ${c.name} (${c.cardId}) => 【${c.verdict.label}】 基准=${imp}${opp}`);
  }

};
