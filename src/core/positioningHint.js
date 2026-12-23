"use strict";

/**
 * 轻量站位提示（纯 core，无 Electron 依赖）。
 * 仅在手牌/场面涉及站位敏感条件时输出 1 句极简提示；无敏感条件返回 ""，零字数浪费。
 */

const { getCardEffectText } = require("./cardTextIndex");

const ADJ_TEXT_RE = /相邻|两侧|紧邻|兆示/;
const ADJ_NAME_RE = /恐狼|阿古斯|火舌|兆示/;
const HERALD_RE = /兆示/;
const AURA_RE = /光环/;
const CORE_AURA_RE = /光环|法术伤害|相邻/;

function getCardText(card, cardTextIndex) {
  if (!card) return "";
  if (card.text) return String(card.text);
  if (card.effect) return String(card.effect);
  if (card.cardId && cardTextIndex) {
    return String(getCardEffectText(card.cardId, cardTextIndex) || "");
  }
  return "";
}

function isMinionCard(card) {
  const t = String((card && card.type) || "").toUpperCase();
  return !t || t === "M" || t === "MINION";
}

function isAdjacentSensitive(card, cardTextIndex) {
  if (!card) return false;
  const name = String(card.name || "");
  const text = getCardText(card, cardTextIndex);
  // 只扫随从牌与光环：法术/武器等非随从牌提到「相邻」不算站位提示。
  if (!isMinionCard(card) && !AURA_RE.test(text)) return false;
  return ADJ_NAME_RE.test(name) || ADJ_TEXT_RE.test(text);
}

function isHeraldCard(card, cardTextIndex) {
  if (!card) return false;
  return HERALD_RE.test(String(card.name || "")) || HERALD_RE.test(getCardText(card, cardTextIndex));
}

function minionHp(m) {
  if (!m) return 0;
  if (m.hp != null) return Number(m.hp) || 0;
  if (m.health != null) return Math.max(0, (Number(m.health) || 0) - (Number(m.damage) || 0));
  return 0;
}

function isCoreMinion(m, cardTextIndex) {
  if (!m) return false;
  if (Number(m.atk) >= 5) return true;
  if (Number(m.spellPower) > 0) return true;
  const text = getCardText(m, cardTextIndex);
  return CORE_AURA_RE.test(text);
}

/**
 * 返回 1 句极简站位提示；无敏感条件时返回空串 ""。
 * @param {object} boardSnapshot
 * @param {Map|object|null} cardTextIndex
 * @returns {string}
 */
function buildPositioningHint(boardSnapshot, cardTextIndex = null) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const minions = Array.isArray(me.minions) ? me.minions : [];

  const tips = [];

  const adjCard =
    hand.find((c) => isAdjacentSensitive(c, cardTextIndex)) ||
    minions.find((m) => isAdjacentSensitive(m, cardTextIndex));
  if (adjCard) {
    const label = adjCard.name ? String(adjCard.name).slice(0, 8) : "相邻牌";
    if (isHeraldCard(adjCard, cardTextIndex)) {
      tips.push(`${label}放左侧/相邻吃满加攻`);
    } else {
      tips.push(`${label}注意放相邻`);
    }
  }

  if (minions.length >= 3) {
    const hasCore = minions.some((m) => isCoreMinion(m, cardTextIndex));
    const hasBuffer = minions.some((m) => Boolean(m && (m.taunt || minionHp(m) <= 2)));
    if (hasCore && (hasBuffer || minions.length >= 3)) {
      tips.push("核心怪与低血/嘲讽隔开防相邻伤害");
    }
  }

  if (!tips.length) return "";
  return `【站位】${tips.join("；")}。`;
}

module.exports = {
  buildPositioningHint,
};
