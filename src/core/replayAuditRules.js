"use strict";

/**
 * D66/D68 纯数据：错题门槛、问题类型、逆序规则说明模板与报告文案。
 * 只存静态数据，审计主流程仍在 replayAuditor.js。
 */
const MAX_ISSUES = 20;
const ISSUE_TYPES = ["missed_lethal", "order_issue", "line_divergence"];
/** 分差低于此值视为微弱静态分差，不报路线分歧。 */
const LINE_DIVERGENCE_MIN_DELTA = 22;
/** 推荐路线里非币牌费用 <= 此值视为杂毛，提前交币不算硬失误。 */
const CHEAP_FILLER_MAX_COST = 2;

const ISSUE_LABELS = {
  missed_lethal: "漏斩杀",
  order_issue: "顺序",
  line_divergence: "分歧",
};

/** 确定性逆序规则：只报同一核心牌组合因先后颠倒导致的多吃自伤 / 漏触发法强。 */
const ORDER_RULES = {
  spellBeforePower: (dmg, sp) => `先打伤害法术（${dmg}）再拍法强（${sp}），伤害少算了`,
  aoeBeforeMinion: (minion, aoe) =>
    `先拍随从（${minion}）再放全场AOE（${aoe}），自己的随从多吃伤害；应先AOE再上随从`,
  aoeLabel: "全场AOE",
};

const REPORT_TEXT = {
  empty: "没有可分析的回合（日志为空或格式无法识别）。",
  clean: "未发现高价值复盘点，本批回合打得干净。",
  top: "Top 错题：",
  head: (games, turns) => `复盘：${games} 局 / ${turns} 个我方回合`,
  counts: (miss, order, diff) => `漏斩杀 ${miss} · 顺序可优化 ${order} · 路线分歧 ${diff}`,
  item: (i, turn, label, detail) => `  ${i + 1}. [T${turn}·${label}] ${detail}`,
};

const LINE_DETAIL_TEMPLATE = (recommended, actual, delta, summary) =>
  `引擎推荐先打「${recommended}」，玩家实际先打「${actual}」；分差 ${delta} 分；引擎理由：${summary}`;
const LETHAL_DETAIL_TEMPLATE = (summary, hp) =>
  `本回合可斩（${summary}），但回合末对手仍有 ${hp} 血`;

module.exports = {
  MAX_ISSUES, ISSUE_TYPES, ISSUE_LABELS, LINE_DIVERGENCE_MIN_DELTA,
  CHEAP_FILLER_MAX_COST, ORDER_RULES, REPORT_TEXT,
  LINE_DETAIL_TEMPLATE, LETHAL_DETAIL_TEMPLATE,
};
