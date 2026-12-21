"use strict";

/**
 * D86：单局宏观计划——对局锚点（`game_plan_anchor`）+ 关键回合触发器 + 下回合前瞻笔记。
 *
 * 三样东西都是「AI 给的、跨回合活着」的状态，和盘面快照不同：
 *   · 锚点：这局到底靠什么赢（≤60 字），换牌时定一次，局势变了由后台前瞻改写；
 *   · 触发器：AI 自己定的关键回合条件（如「对手到 5 费」「我方 ≤15 血」），D87 用它切决胜档；
 *   · 前瞻：下回合的节奏安排（≤40 字），只在简单回合的后台请求里刷新。
 *
 * 两条清空规矩：新开一局清空；回溯（回合数倒退）也清空——重放会把同一段历史再走一遍，
 * 留着旧锚点会让后面每一帧都在讲一个已经不存在的前提。
 */

const MAX_ANCHOR_CHARS = 60;
const MAX_PLAN_CHARS = 40;
const MAX_WATCH_OUT_CHARS = 32;
const MAX_TRIGGERS = 4;
const MAX_TRIGGER_CHARS = 24;

/** 单行压平 + 截断：AI 偶尔会换行，锚点里带换行会把 Prompt 结构撑乱。 */
function clipPlanText(text, maxChars) {
  const s = String(text == null ? "" : text)
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  if (s.length <= maxChars) return s;
  return maxChars <= 1 ? s.slice(0, maxChars) : `${s.slice(0, maxChars - 1)}…`;
}

/**
 * 触发器归一：字符串或 `{when, action}` 都收，去空去重、单条 ≤24 字、最多 4 条。
 * 少于 2 条照收——为了一条触发器丢掉整份锚点不值。
 */
function normalizeTriggers(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const raw =
      item && typeof item === "object"
        ? item.when || item.condition || item.text || ""
        : item;
    const s = clipPlanText(raw, MAX_TRIGGER_CHARS);
    if (!s || out.includes(s)) continue;
    out.push(s);
    if (out.length >= MAX_TRIGGERS) break;
  }
  return out;
}

function createGamePlan() {
  return {
    _anchor: "",
    _triggers: [],
    _nextTurnPlan: "",
    _watchOut: "",
    _updatedTurn: 0,
    _lastTurn: 0,
    _source: "",

    reset() {
      this._anchor = "";
      this._triggers = [];
      this._nextTurnPlan = "";
      this._watchOut = "";
      this._updatedTurn = 0;
      this._lastTurn = 0;
      this._source = "";
      return this.snapshot();
    },

    /** 回溯检测：回合数倒退就清空。返回 true 表示刚清过。 */
    observeTurn(turn) {
      const t = Number(turn) || 0;
      if (t > 0 && this._lastTurn > 0 && t < this._lastTurn) {
        this.reset();
      }
      if (t > 0) this._lastTurn = t;
      return t > 0 && this._anchor === "" && this._triggers.length === 0;
    },

    /** 换牌阶段的锚点：整份覆盖（这是本局第一次定调）。 */
    applyMulligan({ anchor = "", triggers = [], turn = 0 } = {}) {
      this._anchor = clipPlanText(anchor, MAX_ANCHOR_CHARS);
      this._triggers = normalizeTriggers(triggers);
      this._updatedTurn = Number(turn) || 0;
      this._source = "mulligan";
      return this.snapshot();
    },

    /**
     * 后台前瞻的结果：空字段不覆盖旧值（模型有时只回前瞻、不回锚点）。
     * 返回是否真的写进了东西。
     */
    applyLookahead({ anchor = "", triggers = [], nextTurnPlan = "", watchOut = "" } = {}, { turn = 0 } = {}) {
      const nextAnchor = clipPlanText(anchor, MAX_ANCHOR_CHARS);
      const nextTriggers = normalizeTriggers(triggers);
      const nextPlan = clipPlanText(nextTurnPlan, MAX_PLAN_CHARS);
      const nextWatch = clipPlanText(watchOut, MAX_WATCH_OUT_CHARS);
      let changed = false;
      if (nextAnchor) {
        this._anchor = nextAnchor;
        changed = true;
      }
      if (nextTriggers.length) {
        this._triggers = nextTriggers;
        changed = true;
      }
      if (nextPlan) {
        this._nextTurnPlan = nextPlan;
        changed = true;
      }
      if (nextWatch) {
        this._watchOut = nextWatch;
        changed = true;
      }
      if (changed) {
        this._updatedTurn = Number(turn) || this._updatedTurn;
        this._source = "lookahead";
      }
      return changed;
    },

    /** 注入 Prompt 的两行；空数据整行省略（与 D85 台账同一套规矩）。 */
    promptText() {
      const lines = [];
      if (this._anchor) lines.push(`【锚点】${this._anchor}`);
      if (this._nextTurnPlan) lines.push(`【前瞻】${this._nextTurnPlan}`);
      if (this._watchOut) lines.push(`【防什么】${this._watchOut}`);
      return lines.join("\n");
    },

    snapshot() {
      return {
        anchor: this._anchor,
        triggers: [...this._triggers],
        nextTurnPlan: this._nextTurnPlan,
        watchOut: this._watchOut,
        updatedTurn: this._updatedTurn,
        source: this._source,
      };
    },
  };
}

module.exports = {
  MAX_ANCHOR_CHARS,
  MAX_PLAN_CHARS,
  MAX_WATCH_OUT_CHARS,
  MAX_TRIGGERS,
  MAX_TRIGGER_CHARS,
  clipPlanText,
  normalizeTriggers,
  createGamePlan,
};
