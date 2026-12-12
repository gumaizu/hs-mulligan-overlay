"use strict";

/**
 * 取舍句协议（D77）。
 *
 * 双路线对比一旦成立，教练卡末尾必须有一行：
 *   `取舍：不选 [备选线简述]，因为 [具体理由]`
 *
 * 为什么单独一个模块：这句话有三个生产方与两个消费方，规矩必须只写一处——
 *   · 生产：模型自己写（`tradeoff` 字段或混在 steps / reason 里）、`lineComparator` 的纯规则兜底；
 *   · 消费：`coachResponseParser` 清洗、`trackerCoach` 渲染。
 *
 * 约束：平实人话、无术语（不许出现「评分」「权重」「路径」）、40 字内。
 * 纯 Node，无 Electron 依赖（AGENTS.md §2）。
 */

const TRADEOFF_PREFIX = "取舍：";
const MAX_TRADEOFF_CHARS = 40;
// 模型把模板说明当答案抄回来时的兜底（与 isPlaceholderReason 同源思路）
const PLACEHOLDER_RE = /^(?:不选\s*\[|\[?备选线|因为\s*\[|…|\.\.\.)/;
const JARGON_RE = /(评分|权重|路径|节点|分支|算法|模型|token)/i;

/** 去掉已有的「取舍：」前缀与结尾标点，得到裸正文。 */
function bareTradeoff(raw) {
  return String(raw == null ? "" : raw)
    .replace(/\s+/g, " ")
    .replace(/^[\s"'「『]*取舍\s*[:：]\s*/, "")
    .replace(/[\s"'」』]+$/g, "")
    .replace(/[。；;]+$/g, "")
    .trim();
}

/** 正文是否像一个真取舍句：要提到「不选」，且不是模板占位。 */
function isUsableTradeoff(text) {
  const s = String(text || "").trim();
  if (!s || s.length < 4) return false;
  if (PLACEHOLDER_RE.test(s)) return false;
  if (!/不选|不该选|放弃/.test(s)) return false;
  return true;
}

/** 正文 → 统一形态（带前缀、去术语、限长）。不可用时返回空串。 */
function normalizeTradeoff(raw) {
  const body = bareTradeoff(raw);
  if (!isUsableTradeoff(body)) return "";
  // 术语一律不展示：模型偶尔会写「因为 B 的评分更低」，那对玩家是噪音。
  if (JARGON_RE.test(body)) return "";
  const line = `${TRADEOFF_PREFIX}${body}`;
  return line.length <= MAX_TRADEOFF_CHARS
    ? line
    : `${line.slice(0, MAX_TRADEOFF_CHARS - 1)}…`;
}

/** 从一段文本里把「取舍：…」抠出来（可能出现在 steps 的某一条，或 reason 里）。 */
function takeTradeoffFromText(raw) {
  const text = String(raw == null ? "" : raw);
  const at = text.search(/取舍\s*[:：]/);
  if (at < 0) return { found: "", rest: text };
  const tail = text.slice(at);
  // 取舍句到句号 / 分号 / 结尾为止，后面的内容（若有）保留
  const stop = tail.slice(TRADEOFF_PREFIX.length).search(/[。；;]/);
  const end = stop < 0 ? tail.length : TRADEOFF_PREFIX.length + stop;
  return {
    found: tail.slice(0, end),
    rest: `${text.slice(0, at)}${tail.slice(end)}`.trim(),
  };
}

/**
 * 从解析结果里抽取舍句：字段优先，其次 steps 某一条，最后 reason 里的一句话。
 * 返回清洗后的 steps / reason 与最终 tradeoff（可能为空串）。
 */
function extractTradeoff({ tradeoff = "", steps = null, reason = "" } = {}) {
  let line = normalizeTradeoff(tradeoff);
  let nextReason = String(reason == null ? "" : reason);
  const list = Array.isArray(steps) ? steps.slice() : [];

  if (!line) {
    for (let i = 0; i < list.length; i++) {
      const hit = takeTradeoffFromText(list[i]);
      if (!hit.found) continue;
      line = normalizeTradeoff(hit.found);
      if (hit.rest) list[i] = hit.rest;
      else list.splice(i, 1);
      break;
    }
  }
  if (!line) {
    const hit = takeTradeoffFromText(nextReason);
    if (hit.found) {
      line = normalizeTradeoff(hit.found);
      nextReason = hit.rest;
    }
  }
  return { tradeoff: line, steps: list, reason: nextReason };
}

/** Prompt 里的强制格式约束；只有存在备选线时才注入（单路线不占字数）。 */
function buildTradeoffRule() {
  return (
    "本回合有两条可比的路线：steps 之后必须再给 tradeoff 字段，" +
    `写一句「取舍：不选[备选线]，因为[具体理由]」，${MAX_TRADEOFF_CHARS} 字内、平实人话，` +
    "理由要落到血线/场攻/手牌/对手可能返场，不许写评分、权重、路线名之外的术语。"
  );
}

module.exports = {
  TRADEOFF_PREFIX,
  MAX_TRADEOFF_CHARS,
  bareTradeoff,
  isUsableTradeoff,
  normalizeTradeoff,
  takeTradeoffFromText,
  extractTradeoff,
  buildTradeoffRule,
};
