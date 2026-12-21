"use strict";

const { getAoeSpec } = require("./aoeSpec");
const { getCardMetaName, getCardCost } = require("./boardSnapshot");
const {
  buildMacroContextLine,
  COACH_PERSONA,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  stripCardText,
  lethalSearchContext,
} = require("./coachContext");
const { derivePosture, buildPostureLine } = require("./tacticalPosture");
const { buildOppEffectLine } = require("./oppEffect");
const { getCardEffectText } = require("./cardTextIndex");
const { resolveDiscoverCandidateEnhancements } = require("./cardDynamicState");
const { buildActiveQuestLine, buildQuestRuleLine, buildHandOverflowWarning, GROUNDING_RULE } = require("./questContext");
const { formatCardFullEffect } = require("./cardLineFormat");
const {
  MAX_EFFECT_CHARS,
  lookupDeckDiscoverRate,
  formatDiscoverRate,
  buildSynthesizedEffect,
  formatBriefBoard,
  formatHandList,
  buildSourceLine,
  parseDiscoverResponse,
} = require("./discoverCoachFormat");
const di = require("./discoverIntel");

const MAX_DISCOVER_PROMPT_CHARS = 2600;
const UNKNOWN_EFFECT_LABEL = "[效果未知]";
const MAX_PLAYBOOK_CHARS = 35;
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

/**
 * Enrich 2~4 discover/choose-one candidates with name, cost, type, and stripped effect.
 *
 * D57：`cardTextIndex` 是**效果文本的唯一可靠来源**。此前的取法是
 * `c.text || meta.text`，而 `c` 来自 `choice:start`（payload 只有 entityId/cardId/名字）、
 * `meta` 来自线上 dbf-map（只有 name/cost/type）—— 两者都没有 `text`，
 * 于是每个候选都退化成「通用牌」，7B 只能自己编效果。
 */
function enrichDiscoverCandidates(rawCards, { cardIdIndex = null, entities = null, deck = null, cardTextIndex = null } = {}) {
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
    // P2：候选优先用实体实时 cost（含 0 费，`getCardCost` 用 `!= null` 判定不会把 0 当缺失）；
    // 实时价与卡表原费不同时显式标注 `0费(原1费)`，避免 AI 把减费牌按原费算。
    const staticCost =
      meta && meta.cost != null && Number.isFinite(Number(meta.cost)) ? Number(meta.cost) : null;
    let costLabel = cost === "?" ? "?" : `${cost}费`;
    if (staticCost != null && cost !== "?" && Number(cost) !== staticCost) {
      costLabel = `${cost}费(原${staticCost}费)`;
    }
    const rawType = (meta && meta.type) || (entity && entity.cardType) || "";
    const typeLabel = TYPE_LABEL_MAP[rawType] || "卡牌";
    const aoeSpec = getAoeSpec(cardId);
    const stats = lookupDeckDiscoverRate(cardId, deck);

    let effect = formatCardFullEffect(cardId, cardTextIndex, (c && c.text) || (meta && meta.text) || "", MAX_EFFECT_CHARS);
    if (!effect) {
      effect = buildSynthesizedEffect({ entity, meta, aoeSpec, stats });
      // 随从可能是白板（淡水鳄之类），无法区分「白板」与「新卡缺数据」；
      // 法术/武器/地标/英雄则必然有效果 —— 这类缺失一律显式标注，别让模型自由发挥。
      if (rawType && !/^(M|MINION)$/.test(rawType)) {
        effect = `${UNKNOWN_EFFECT_LABEL}${effect && effect !== "通用牌" ? `（${effect}）` : ""}`;
      }
    } else if (stats) {
      effect = trimEllipsis(`${effect}(${formatDiscoverRate(stats)})`, MAX_EFFECT_CHARS);
    }

    const { statsLabel, bonusLabel, bonuses } = resolveDiscoverCandidateEnhancements(entity, {
      meta,
      entities,
      cardIdIndex,
      effectOf: (id) => stripCardText(getCardEffectText(id, cardTextIndex), 36),
    });

    const atk =
      entity && Number.isFinite(Number(entity.atk))
        ? Number(entity.atk)
        : meta && meta.atk != null && Number.isFinite(Number(meta.atk))
          ? Number(meta.atk)
          : null;
    const flags = entity
      ? {
          taunt: Boolean(entity.taunt),
          rush: Boolean(entity.rush),
          charge: Boolean(entity.charge),
          lifesteal: Boolean(entity.lifesteal),
        }
      : null;

    return {
      index: idx + 1,
      cardId,
      name: trimEllipsis(name, 14),
      cost,
      costLabel,
      staticCost,
      typeLabel,
      statsLabel,
      bonusLabel,
      bonuses,
      atk,
      flags,
      effect,
    };
  });
}

/**
 * Build compact discover/choose-one prompt capped strictly at <= 900 chars.
 */
function buildDiscoverPrompt({
  boardSnapshot = null,
  candidates = [],
  source = null,
  deckName = "",
  oppArchetype = "",
  oppKeyCards = [],
  tactical = null,
  cardTextIndex = null,
  playbookHint = "",
  ledgerLines = "",
  anchorLines = "",
  oppInference = null,
  oppPlayed = null,
  db = null,
  oppLine = "",
  ruleLine = "",
  oppWarnLine = "",
  candTags = null,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const count = Math.max(2, candidates.length || 3);
  // -1 = 快照缺失，场面未知：此时既不说「敌方空场」也不说「对面有怪」，避免另一种脑补。
  const oppMinionCount = snap.active ? (opp.minions || []).length : -1;

  // D57：发现侧不再带职业预警。三选一的 Prompt 里复读「留意横扫」，
  // 会让 7B 不管拿到什么牌都往「保命防横扫」上套；预警留在出牌侧（那边还有具体场面）。
  const macroLine = buildMacroContextLine({
    boardSnapshot: snap,
    deckName,
    oppArchetype,
    oppKeyCards,
    includeWarning: false,
  });
  const myHp = `${me.hp ?? 30}+${me.armor || 0}`;
  const oppHp = `${opp.hp ?? 30}+${opp.armor || 0}`;
  const oppDesc = [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");

  const tags = candTags || di.annotateCandidates(candidates, snap, { oppInference, cardTextIndex });
  const tagAt = (i) => (Array.isArray(tags) ? tags[i] : (tags && tags[i + 1]) || "") || "";
  const candLines = candidates
    .slice(0, 4)
    .map((c, idx) => {
      const typePart = c.statsLabel ? `${c.typeLabel} ${c.statsLabel}` : c.typeLabel;
      const bonusPart = c.bonusLabel ? ` ${c.bonusLabel}` : "";
      const tag = tagAt(idx);
      return `${idx + 1}. [${c.costLabel || `${c.cost}费`}] ${c.name}(${typePart})${bonusPart}：${c.effect}${tag ? ` ${tag}` : ""}`;
    })
    .join("\n");
  const sourceLine = buildSourceLine(source, cardTextIndex);
  const manaMax = Number(mana.max) || 0;
  const manaUsed = Number(mana.used) || 0;
  const manaAvail = Math.max(0, manaMax - manaUsed);
  const manaLine = `【本回合剩余可用法力 ${manaAvail}/${manaMax}】`;
  const handLine = `【当前手牌】${formatHandList(me.hand, 8, cardTextIndex)}`;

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
  const oppEffectLine = buildOppEffectLine({ boardSnapshot: snap, cardTextIndex });
  const ex = di.buildDiscoverExtras(snap, { source, oppInference, oppPlayed, cardTextIndex, db, oppLine, oppWarnLine, ruleLine });
  const oppLineText = ex.opp, oppWarn = ex.warn, ruleText = ex.rule;
  // D59：只有命中攻略卡且有 winCondition 时才有这一行；core 已保证 ≤35 字，这里再挡一道。
  const playbookLine = String(playbookHint || "").trim()
    ? `【卡组思路】${trimEllipsis(String(playbookHint).trim(), MAX_PLAYBOOK_CHARS)}`
    : "";
  const questLine = buildActiveQuestLine(snap, cardTextIndex);
  const questRule = buildQuestRuleLine(snap);
  const millWarning = buildHandOverflowWarning(snap, { mode: "discover" });

  const header = [
    `你是${COACH_PERSONA}。结合局势和候选，选最该拿的1张。`,
    ...(postureLine ? [postureLine] : []),
    ...(playbookLine ? [playbookLine] : []),
    ...(questRule ? [questRule] : []),
    ...(oppMinionCount === 0
      ? ["敌方场上没有任何随从：只按质量、费用、后续配合选，严禁说「解场/解怪/清场/冻怪」这类针对敌方随从的话。"]
      : []),
    // D57：示例改成中性。原来预置的「拿寒冰箭保命」会被小模型当结论抄，
    // 于是不管拿到什么牌，理由里都出现「保命」。
    ...buildCoachToneLines("这张能补伤害 / 这张太卡手"),
    GROUNDING_RULE,
    `仅输出JSON：{"pick":1到${count}整数,"reason":"30字内一句大白话"}`,
    "",
  ].join("\n");

  const body = [
    `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(deckName || "我方", 10)} vs ${trimEllipsis(oppDesc, 12)} | 血甲 ${myHp} vs ${oppHp} | 手牌 ${me.handCount ?? 0}张`,
    // P2：剩余可用法力（X/Y，已扣除刚打出的发现牌费用）与当前手牌清单，必须进 Prompt。
    manaLine,
    handLine,
    ...(questLine ? [questLine] : []),
    ...(millWarning ? [millWarning] : []),
    // P2：来源牌（触发本次发现的牌）效果，决定候选该怎么选（如自带减费/补牌）。
    ...(sourceLine ? [sourceLine] : []),
    macroLine,
    // D86 本局锚点 / 下回合前瞻：三选一也得按这局的赢法选，不能只看单卡质量。
    ...(String(anchorLines || "").trim() ? [String(anchorLines).trim()] : []),
    // D46 敌方持续效果：三选一时对面挂着的奥秘同样影响「该拿什么」
    `【场面】我方: ${formatBriefBoard(me.minions)} | 敌方: ${formatBriefBoard(opp.minions)}${oppEffectLine ? `\n${oppEffectLine}` : ""}`,
    ...(oppLineText ? [oppLineText] : []),
    ...(oppWarn ? [oppWarn] : []),
    // D85 对局台账：剩余牌库 + 双方已交牌（空串即省略）
    ...(String(ledgerLines || "").trim() ? [String(ledgerLines).trim()] : []),
    ...(killBlock ? [killBlock] : []),
    ...(ruleText ? [ruleText] : []),
  ].join("\n");

  // 【候选】放最后但必须保完整：超预算先压前面的上下文，绝不截候选行。
  const candBlock = `【候选】\n${candLines}`;
  const head = header + body;
  const full = `${head}\n${candBlock}`;
  if (full.length <= MAX_DISCOVER_PROMPT_CHARS) return full;
  const room = MAX_DISCOVER_PROMPT_CHARS - candBlock.length - 1;
  return room > 1 ? `${clipText(head, room)}\n${candBlock}` : clipText(candBlock, MAX_DISCOVER_PROMPT_CHARS);
}

module.exports = {
  MAX_DISCOVER_PROMPT_CHARS,
  MAX_EFFECT_CHARS,
  stripCardText,
  buildDiscoverSchema,
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
  parseDiscoverResponse,
};
