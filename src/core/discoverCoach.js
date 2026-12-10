"use strict";

const { normalizeCardId } = require("./constants");
const { getAoeSpec, describeAoe } = require("./aoeSpec");
const { getCardMetaName, getCardCost } = require("./boardSnapshot");
const {
  buildMacroContextLine,
  COACH_PERSONA,
  buildCoachToneLines,
  clipText,
  isPlaceholderReason,
  trimEllipsis,
  stripCardText,
  lethalSearchContext,
} = require("./coachContext");
const { derivePosture, buildPostureLine } = require("./tacticalPosture");

// D42：斩杀找牌要额外塞费用硬约束，900 → 1000（num_ctx 2048 仍有余量）
const MAX_DISCOVER_PROMPT_CHARS = 1000;
const MAX_EFFECT_CHARS = 30;
const MAX_DISCOVER_REASON_CHARS = 34;

const TYPE_LABEL_MAP = {
  S: "法术",
  M: "随从",
  W: "武器",
  H: "英雄",
  L: "地标",
  SPELL: "法术",
  MINION: "随从",
  WEAPON: "武器",
  HERO: "英雄",
  LOCATION: "地标",
};

function buildDiscoverSchema(count = 3) {
  const n = Math.max(2, Math.min(4, Number(count) || 3));
  const picks = Array.from({ length: n }, (_, i) => i + 1);
  return {
    type: "object",
    properties: {
      pick: { type: "integer", enum: picks },
      reason: { type: "string" },
    },
    required: ["pick", "reason"],
  };
}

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
        best = { games: n, winrate: Math.round(wr) };
      }
    }
  }
  return best;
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
  if (stats) {
    parts.push(`发现${stats.winrate}%`);
  }
  return trimEllipsis(parts.join(" · ") || "通用牌", MAX_EFFECT_CHARS);
}

/**
 * Enrich 2~4 discover/choose-one candidates with name, cost, type, and stripped effect.
 */
function enrichDiscoverCandidates(rawCards, { cardIdIndex = null, entities = null, deck = null } = {}) {
  const list = Array.isArray(rawCards) ? rawCards.slice(0, 4) : [];
  return list.map((c, idx) => {
    const cardId = String((c && c.cardId) || "").trim();
    const entity =
      entities && c && c.entityId != null && typeof entities.get === "function"
        ? entities.get(c.entityId) || null
        : null;
    const meta =
      cardId && cardIdIndex && typeof cardIdIndex.get === "function"
        ? cardIdIndex.get(cardId) || null
        : null;

    const name =
      (meta && meta.name) ||
      getCardMetaName(c, cardIdIndex) ||
      (entity && entity.entityName) ||
      cardId ||
      `选项${idx + 1}`;
    const rawCost = getCardCost(
      entity ? { cost: entity.cost, lastKnownCost: entity.lastKnownCost, cardId } : { cardId },
      meta && Number.isFinite(Number(meta.cost)) ? Number(meta.cost) : "?",
      cardIdIndex
    );
    const cost = rawCost === "-" || rawCost == null ? "?" : rawCost;
    const rawType = (meta && meta.type) || (entity && entity.cardType) || "";
    const typeLabel = TYPE_LABEL_MAP[rawType] || "卡牌";
    const aoeSpec = getAoeSpec(cardId);
    const stats = lookupDeckDiscoverRate(cardId, deck);

    const rawText = (c && c.text) || (meta && meta.text) || "";
    let effect = rawText ? stripCardText(rawText, MAX_EFFECT_CHARS) : "";
    if (!effect) {
      effect = buildSynthesizedEffect({ entity, meta, aoeSpec, stats });
    } else if (stats) {
      effect = trimEllipsis(`${effect}(发现${stats.winrate}%)`, MAX_EFFECT_CHARS);
    }

    return {
      index: idx + 1,
      cardId,
      name: trimEllipsis(name, 14),
      cost,
      typeLabel,
      effect,
    };
  });
}

function formatBriefBoard(minions) {
  const list = Array.isArray(minions) ? minions : [];
  if (!list.length) return "空";
  return (
    list
      .slice(0, 5)
      .map((m) => `${m.atk}/${m.hp}${m.taunt ? "盾" : ""}`)
      .join(",") + (list.length > 5 ? `+${list.length - 5}` : "")
  );
}

/**
 * Build compact discover/choose-one prompt capped strictly at <= 900 chars.
 */
function buildDiscoverPrompt({
  boardSnapshot = null,
  candidates = [],
  deckName = "",
  oppArchetype = "",
  oppKeyCards = [],
  tactical = null,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const count = Math.max(2, candidates.length || 3);

  const macroLine = buildMacroContextLine({ boardSnapshot: snap, deckName, oppArchetype, oppKeyCards });
  const myHp = `${me.hp ?? 30}+${me.armor || 0}`;
  const oppHp = `${opp.hp ?? 30}+${opp.armor || 0}`;
  const oppDesc = [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");

  const candLines = candidates
    .slice(0, 4)
    .map((c, idx) => `${idx + 1}. [${c.cost}费] ${c.name}(${c.typeLabel})：${c.effect}`)
    .join("\n");

  // D42 斩杀找牌：三选一时如果已经在斩杀射程内，选牌标准要从「质量」切成「当回合破局」。
  // 费用是硬闸（含手牌跳费），超费的一律不许推荐——7B 最容易在这里编「本回合斩杀」。
  const killCtx = lethalSearchContext(snap, tactical);
  const budget = killCtx.mana + killCtx.tempMana;
  const killBlock = killCtx.near
    ? [
        `【斩杀找牌 · 剩 ${killCtx.mana} 费${killCtx.tempMana > 0 ? ` +${killCtx.tempMana}跳费` : ""}】敌 ${killCtx.oppHp} 血${killCtx.taunts > 0 ? ` · ${killCtx.taunts} 个嘲讽` : ""}，能本回合破局就选：`,
        `① 费用必须 ≤ ${budget} 费，超费的一律不选；${killCtx.taunts > 0 ? "被墙挡优先找过墙（沉默/变形/消灭/回手/破盾补刀）；" : ""}差伤优先找当回合补伤（直伤/冲锋/武器/加攻/风怒/法强）。`,
        "② 三张都当回合打不出，就选低费下回合补伤或护脸，别选超费慢速大哥；严禁推荐打不出的牌还谎称本回合斩杀；三张都跟斩杀无关就照常按质量选。",
      ].join("\n")
    : "";

  // D45 战术定调：三选一也要按姿态选 —— 保命优先选解场/护脸，抢血优先选补伤。
  // 只出「标签 + 动作」一句，不重复职业预警（发现 Prompt 只有 1000 字预算）。
  const posture = derivePosture({ boardSnapshot: snap, tactical, deckName, oppArchetype });
  const postureLine = posture ? buildPostureLine(posture) : "";

  const header = [
    `你是${COACH_PERSONA}。结合局势和候选，选最该拿的1张。`,
    ...(postureLine ? [postureLine] : []),
    ...buildCoachToneLines("拿火球留着偷鸡，7费太卡手 / 拿寒冰箭保命，下回合就能解"),
    `仅输出JSON：{"pick":1到${count}整数,"reason":"30字内一句大白话"}`,
    "",
  ].join("\n");

  const body = [
    `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(deckName || "我方", 10)} vs ${trimEllipsis(oppDesc, 12)} | 剩法力 ${mana.avail || 0}/${mana.max || 0} | 血甲 ${myHp} vs ${oppHp} | 手牌 ${me.handCount ?? 0}张`,
    macroLine,
    `【场面】我方: ${formatBriefBoard(me.minions)} | 敌方: ${formatBriefBoard(opp.minions)}`,
    ...(killBlock ? [killBlock] : []),
    `【候选】\n${candLines}`,
  ].join("\n");

  return clipText(header + body, MAX_DISCOVER_PROMPT_CHARS);
}

/**
 * Validate pick in 1..candidateCount and cap reason <= 34 chars.
 */
function parseDiscoverResponse(rawInput, { candidateCount = 3, candidates = [] } = {}) {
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
  // 模板占位说明被当理由返回时不展示，避免"30字内一句大白话"上卡
  if (isPlaceholderReason(reason)) reason = "";

  const picked = candidates[pick - 1];
  return {
    pick,
    cardName: picked && picked.name ? String(picked.name) : `第${pick}张`,
    reason,
  };
}

module.exports = {
  MAX_DISCOVER_PROMPT_CHARS,
  MAX_EFFECT_CHARS,
  MAX_DISCOVER_REASON_CHARS,
  stripCardText,
  buildDiscoverSchema,
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
  parseDiscoverResponse,
};
