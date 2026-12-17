"use strict";

// 教练人设与禁用套话：两个 Prompt（出牌 / 发现）共用一处，改语气只改这里。
const COACH_PERSONA =
  "坐在旁边看牌的炉石老哥，说大白话，用炉石黑话（解怪、抢脸、防扫场、防AOE、卡手、过牌、站场、偷鸡、贪、卖血）";
const BANNED_TONE_PHRASES = ["有效解决", "减少敌方威胁", "同时留有后续", "合理利用", "提升胜率"];

// 敌方空场时不许出现的「针对敌方随从」话术（D41/D46 共用）。
const OPP_MINION_TALK_RE = /高攻怪|解场|解怪|解掉|白吃|清场|解嘲讽|冻怪|冻结.*怪/;

function buildCoachToneLines(exampleLine) {
  return [
    `严禁书面套话：${BANNED_TONE_PHRASES.join("、")}。`,
    `口吻示例（只学语气，内容按本局重写）：${exampleLine}`,
  ];
}

/** 截断但保留换行；Prompt 分段场景使用，避免 trimEllipsis 把 \\n 压成空格。 */
function clipText(text, maxChars) {
  const s = String(text || "");
  if (s.length <= maxChars) return s;
  if (maxChars <= 1) return s.slice(0, maxChars);
  return `${s.slice(0, maxChars - 1)}…`;
}

const PLACEHOLDER_REASON_RE = /字内|一句大白话|推荐理由|中文牌名顺序|JSON/i;
function isPlaceholderReason(text) {
  const s = String(text || "").trim();
  return s.length > 0 && s.length <= 24 && PLACEHOLDER_REASON_RE.test(s);
}

const ACTION_KEYWORD_RE =
  /(英雄技能|技能|打脸|解场|解|换怪|白吃|撞|挂任务|幸运币|跳币|地标|空过|结束回合|站场|打出|攻击|武器)/;
const DIGIT_CHAIN_RE =
  /(?:\d+\s*[-–—~]\s*\d+|\d+\s*[-–—~_/\\]\s*\d+\s*[-–—~_/\\]\s*\d+)/;

/** 单行截断（会把换行压成空格）。Prompt 分段场景请用 clipText。 */
function trimEllipsis(str, maxLen) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  if (maxLen <= 1) return s.slice(0, maxLen);
  return `${s.slice(0, maxLen - 1)}…`;
}

function trimNatural(str, maxLen) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  if (maxLen <= 1) return s.slice(0, maxLen);
  const head = s.slice(0, maxLen);
  const minCut = Math.max(4, Math.floor(maxLen * 0.45));
  let cutIdx = -1;
  for (let i = head.length - 1; i >= minCut; i--) {
    if ("。！？；，,.;!?".includes(head[i])) {
      cutIdx = i;
      break;
    }
  }
  if (cutIdx !== -1) {
    const ch = head[cutIdx];
    const clean = "。！？.!?".includes(ch) ? head.slice(0, cutIdx + 1) : head.slice(0, cutIdx);
    return clean.trim();
  }
  return `${s.slice(0, maxLen - 1)}…`;
}

function isSuspiciousOrder(rawOrder, cleaned, knownNames) {
  if (DIGIT_CHAIN_RE.test(String(rawOrder || ""))) return true;
  const zhChars = String(cleaned || "").match(/[\u4e00-\u9fff]/g) || [];
  if (zhChars.length < 2) return true;
  if (
    knownNames.length > 0 &&
    !knownNames.some((n) => cleaned.includes(n)) &&
    !ACTION_KEYWORD_RE.test(cleaned)
  ) {
    return true;
  }
  return false;
}

// 逗号占位保护（D38）：拆步前把命中已知牌名的逗号换为哨兵，拆完再还原。
const COMMA_SENTINEL_EN = "\u0001";
const COMMA_SENTINEL_ZH = "\u0002";
const COMMA_SENTINEL_RE = /[\u0001\u0002]/g;

function protectCommasInNames(text, names) {
  let out = String(text || "");
  const list = Array.isArray(names) ? names : [];
  for (const name of list) {
    if (!name || !/[,，]/.test(name) || !out.includes(name)) continue;
    const safe = name.split(",").join(COMMA_SENTINEL_EN).split("，").join(COMMA_SENTINEL_ZH);
    out = out.split(name).join(safe);
  }
  return out;
}

function restoreProtectedCommas(text) {
  return String(text || "").replace(COMMA_SENTINEL_RE, (ch) =>
    ch === COMMA_SENTINEL_EN ? "," : "，"
  );
}

module.exports = {
  COACH_PERSONA,
  BANNED_TONE_PHRASES,
  OPP_MINION_TALK_RE,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  trimNatural,
  DIGIT_CHAIN_RE,
  isSuspiciousOrder,
  isPlaceholderReason,
  protectCommasInNames,
  restoreProtectedCommas,
};
