"use strict";

// 发现教练纯格式化与响应解析辅助（零 Electron 依赖）。

const { normalizeCardId } = require("./constants");
const { describeAoe } = require("./aoeSpec");
const { isPlaceholderReason, trimEllipsis, stripCardText, OPP_MINION_TALK_RE } = require("./coachContext");
const { getCardEffectText } = require("./cardTextIndex");
const { formatImpact, DISCOVER_IMPACT_MIN_N } = require("./slotAdvisor");
const { formatHandCardBrief } = require("./cardDynamicState");
const { formatCardFullEffect } = require("./cardLineFormat");

const MAX_EFFECT_CHARS = 100;
const MAX_DISCOVER_REASON_CHARS = 34;

function lookupDeckDiscoverRate(cardId, deck) {
  if (!cardId || !deck || !Array.isArray(deck["发现牌胜率"])) return null;
  const target = normalizeCardId(cardId);
  let best = null;
  for (const row of deck["发现牌胜率"]) {
    if (!row || normalizeCardId(row["卡牌ID"]) !== target) continue;
    const n = Number(row["发现次数"]) || 0;
    if (n >= 30 && (!best || n > best.games)) {
      const wr = Number(row["发现胜率(%)"]);
      if (Number.isFinite(wr)) {
        const rawImpact = Number(row["胜率增益(%)"]);
        best = {
          games: n,
          winrate: Math.round(wr),
          impact: n >= DISCOVER_IMPACT_MIN_N && Number.isFinite(rawImpact) ? rawImpact : null,
        };
      }
    }
  }
  return best;
}

function formatDiscoverRate(stats) {
  if (!stats) return "";
  const base = `发现${stats.winrate}%`;
  const impact = Number.isFinite(stats.impact) ? formatImpact(stats.impact) : "";
  return impact ? `${base} ${impact}` : base;
}

function buildSynthesizedEffect({ entity, meta, aoeSpec, stats }) {
  const parts = [];
  if (aoeSpec) parts.push(describeAoe(aoeSpec));
  if (meta && meta.isDamage && !aoeSpec) parts.push("直伤");
  if (entity && Number(entity.atk) > 0 && Number(entity.health) > 0) {
    parts.push(`${entity.atk}/${entity.health}`);
  }
  if (entity) {
    if (entity.taunt) parts.push("嘲讽");
    if (entity.divineShield) parts.push("圣盾");
    if (entity.rush) parts.push("突袭");
    if (entity.lifesteal) parts.push("吸血");
    if (entity.poisonous) parts.push("剧毒");
    if (entity.spellPower > 0) parts.push(`法强+${entity.spellPower}`);
  }
  if (stats) parts.push(formatDiscoverRate(stats));
  return trimEllipsis(parts.join(" · ") || "通用牌", MAX_EFFECT_CHARS);
}

function formatBriefBoard(minions) {
  const list = Array.isArray(minions) ? minions : [];
  if (!list.length) return "空(无随从)";
  return (
    list
      .slice(0, 5)
      .map((m) => `${m.atk}/${m.hp}${m.taunt ? "盾" : ""}`)
      .join(",") + (list.length > 5 ? `+${list.length - 5}` : "")
  );
}

function formatHandList(hand, limit = 8, cardTextIndex = null) {
  const list = Array.isArray(hand) ? hand : [];
  if (!list.length) return "无";
  const effectOf = cardTextIndex ? (id) => stripCardText(getCardEffectText(id, cardTextIndex), 16) : null;
  const shown = list.slice(0, limit).map((c) => formatHandCardBrief(c, effectOf));
  return shown.join("、") + (list.length > limit ? ` 等${list.length}张` : "");
}

function buildSourceLine(source, cardTextIndex) {
  if (!source) return "";
  const cardId = String(source.sourceCardId || "").trim();
  const name = String(source.sourceEntityName || "").trim() || cardId;
  if (!name) return "";
  const effect = formatCardFullEffect(cardId, cardTextIndex, "", MAX_EFFECT_CHARS);
  return effect ? `【发现来源】${name}：${effect}` : `【发现来源】${name}`;
}

function parseDiscoverResponse(rawInput, { candidateCount = 3, candidates = [], boardSnapshot = null } = {}) {
  if (rawInput == null) return null;
  let obj = null;

  if (typeof rawInput === "object") {
    obj = rawInput;
  } else {
    let text = String(rawInput).trim();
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
  const pick = Number(obj.pick);
  if (!Number.isInteger(pick) || pick < 1 || pick > candidateCount) return null;

  let reason = trimEllipsis(obj.reason, MAX_DISCOVER_REASON_CHARS);
  if (isPlaceholderReason(reason)) reason = "";

  const oppCount = boardSnapshot
    ? ((boardSnapshot.opp && boardSnapshot.opp.minions) || []).length
    : -1;
  if (oppCount === 0 && OPP_MINION_TALK_RE.test(reason)) reason = "";

  const picked = candidates[pick - 1];
  return {
    pick,
    cardName: picked && picked.name ? String(picked.name) : `第${pick}张`,
    reason,
  };
}

module.exports = {
  MAX_EFFECT_CHARS,
  MAX_DISCOVER_REASON_CHARS,
  lookupDeckDiscoverRate,
  formatDiscoverRate,
  buildSynthesizedEffect,
  formatBriefBoard,
  formatHandList,
  buildSourceLine,
  parseDiscoverResponse,
};
