"use strict";

/**
 * D80：裁判模式（Judge-Model）+ 简单回合短路。
 *
 * 复杂回合不再让 7B 重写步骤——它只回答「A 还是 B，为什么」，steps 100% 复用 JS 引擎
 * 选定路线的精确牌名与交换目标，从根上消掉算错费、漏同名牌、抽象空话。
 *
 * 短路三态（命中任一即 0 模型调用，直接走 `fallbackSteps` 的硬算具体线）：
 *   ① 必杀回合（`tactical.hasLethal`）；
 *   ② 无实质分歧（`lineComparator.alternative === null`）；
 *   ③ 当前手牌无牌可出。
 *
 * 纯 Node，零 Electron。
 */

const { normalizeTradeoff } = require("./tradeoffLine");

const MAX_JUDGE_REASON = 25;
const MAX_JUDGE_PROMPT = 520;

const JUDGE_JSON_SCHEMA = {
  type: "object",
  properties: {
    pick: { type: "string", enum: ["A", "B"] },
    reason: { type: "string" },
    tradeoff: { type: "string" },
  },
  required: ["pick", "reason"],
};

function clip(text, max) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;
}

/** 手牌里有没有「现在打得起」的牌（0 费也算；不含英雄技能与随从攻击）。 */
function hasPlayableHandCard(boardSnapshot) {
  const snap = boardSnapshot || {};
  if (!snap.active || !snap.isMyTurn) return false;
  const mana = Number(snap.mana && snap.mana.avail) || 0;
  return ((snap.me && snap.me.hand) || []).some((c) => {
    if (!c) return false;
    const cost = Number(c.cost);
    return Number.isFinite(cost) && cost >= 0 && cost <= mana;
  });
}

/** 短路判定：返回 "" 表示需要模型；否则返回原因码。 */
function shortCircuitReason({ tactical = null, lineCompare = null, boardSnapshot = null } = {}) {
  if (tactical && tactical.hasLethal) return "lethal";
  if (!lineCompare || !lineCompare.alternative) return "no_divergence";
  if (!hasPlayableHandCard(boardSnapshot)) return "no_playable";
  return "";
}

/**
 * 精简裁判 Prompt：只留【定位】【读牌】+ A/B 牌序与量化差值 + 局面一行。
 * 本回合打不起的高费牌效果文本、负向禁令清单一律不带。
 */
function buildJudgePrompt({
  boardSnapshot = null,
  beatdownLine = "",
  handReadLine = "",
  lineCompare = null,
  maxChars = MAX_JUDGE_PROMPT,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const hp = Math.max(0, (Number(me.hp) || 0) - (Number(me.damage) || 0)) + (Number(me.armor) || 0);
  const oppHp =
    Math.max(0, (Number(opp.hp) || 0) - (Number(opp.damage) || 0)) + (Number(opp.armor) || 0);
  const lines = [
    ...(beatdownLine ? [beatdownLine] : []),
    ...(handReadLine ? [handReadLine] : []),
    String((lineCompare && lineCompare.promptBlock) || "").trim(),
    `【局面】法力 ${Number(mana.avail) || 0}/${Number(mana.max) || 0} | 血甲 ${hp} vs ${oppHp}`,
    '只选一条线，steps 由本地引擎给，你别改。仅输出JSON：{"pick":"A"|"B","reason":"25字内","tradeoff":"取舍：不选…，因为…（35字内）"}',
  ].filter(Boolean);
  return clip(lines.join("\n"), maxChars);
}

/** 裁判响应解析：只认 A/B + 一句理由 + 一句取舍；格式不对返回 null。 */
function parseJudgeResponse(rawInput) {
  if (rawInput == null) return null;
  let obj = rawInput;
  if (typeof rawInput === "string") {
    let text = rawInput.trim();
    if (!text) return null;
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) text = text.slice(start, end + 1);
    try {
      obj = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const pick = String(obj.pick || "").trim().toUpperCase();
  if (pick !== "A" && pick !== "B") return null;
  const reason = clip(obj.reason, MAX_JUDGE_REASON);
  if (!reason) return null;
  return { pick, reason, tradeoff: normalizeTradeoff(obj.tradeoff) };
}

module.exports = {
  MAX_JUDGE_REASON,
  MAX_JUDGE_PROMPT,
  JUDGE_JSON_SCHEMA,
  hasPlayableHandCard,
  shortCircuitReason,
  buildJudgePrompt,
  parseJudgeResponse,
};
