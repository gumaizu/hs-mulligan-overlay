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
  OPP_MINION_TALK_RE,
} = require("./coachContext");
const { derivePosture, buildPostureLine } = require("./tacticalPosture");
const { buildOppEffectLine } = require("./oppEffect");
const { getCardEffectText } = require("./cardTextIndex");
const { formatImpact, DISCOVER_IMPACT_MIN_N } = require("./slotAdvisor");
const { resolveDiscoverCandidateEnhancements, formatHandCardBrief } = require("./cardDynamicState");
const { buildActiveQuestLine, buildQuestRuleLine, buildHandOverflowWarning } = require("./questContext");

// 兼容黑暗之赐、当前任务与手牌强化标注后的发现 Prompt 上限（num_ctx 2048 仍有充足余量）
const MAX_DISCOVER_PROMPT_CHARS = 1300;
// D57：30 → 60。实测三选一 Prompt 只有 436/1000 字，预算根本不是瓶颈；
// 30 字会把「战吼：获得一个临时的法力水晶。如果你在本牌在你手中时消耗过4点法力值…」
// 砍成「…消耗过…」，模型只能把后半句编出来。
const MAX_EFFECT_CHARS = 60;
const MAX_DISCOVER_REASON_CHARS = 34;
/** D57：索引里查不到、但按类型必然有效果的牌，显式标注，别让模型自由发挥。 */
const UNKNOWN_EFFECT_LABEL = "[效果未知]";
/** D59：发现侧只吃一句核心赢法，≤35 字，绝不引入配合锁/对阵预警。 */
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
        // D62：增益沿用 slotAdvisor 的 300 次门槛，低样本只出胜率不出增益。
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
  if (stats) {
    parts.push(formatDiscoverRate(stats));
  }
  return trimEllipsis(parts.join(" · ") || "通用牌", MAX_EFFECT_CHARS);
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

    // 本地文本索引优先（已剥标签、已按 60 字截断）；再退回实体/元数据里的原文
    const indexed = getCardEffectText(cardId, cardTextIndex);
    const rawText = indexed || (c && c.text) || (meta && meta.text) || "";
    let effect = rawText ? stripCardText(rawText, MAX_EFFECT_CHARS) : "";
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
      effect,
    };
  });
}

function formatBriefBoard(minions) {
  const list = Array.isArray(minions) ? minions : [];
  // 空场必须显式写「空(无随从)」：只写「空」时 7B 仍会脑补对面有怪，
  // 三选一就会给出「2费解场防跳费」这种对空场说的胡话（与出牌 Prompt 口径一致）。
  if (!list.length) return "空(无随从)";
  return (
    list
      .slice(0, 5)
      .map((m) => `${m.atk}/${m.hp}${m.taunt ? "盾" : ""}`)
      .join(",") + (list.length > 5 ? `+${list.length - 5}` : "")
  );
}

/**
 * P2：当前手牌清单（牌名 + 实时费用）。
 *
 * 费用用 `cost != null` 判定，0 费减费牌显示「(0费)」而不是被当成缺失丢掉。
 * 最多列 8 张，超出补「+N」，避免把 1000 字预算挤爆。
 */
function formatHandList(hand, limit = 8, cardTextIndex = null) {
  const list = Array.isArray(hand) ? hand : [];
  if (!list.length) return "无";
  const effectOf = cardTextIndex ? (id) => stripCardText(getCardEffectText(id, cardTextIndex), 16) : null;
  const shown = list.slice(0, limit).map((c) => formatHandCardBrief(c, effectOf));
  return shown.join("、") + (list.length > limit ? ` 等${list.length}张` : "");
}

/**
 * P2：发现来源牌一行（中文名 + 效果文本），触发牌本身的效果决定候选该怎么选
 * （如「线圈携载机」自带发现减费），不写进去 AI 就会把它当成普通发现忽略掉。
 */
function buildSourceLine(source, cardTextIndex) {
  if (!source) return "";
  const cardId = String(source.sourceCardId || "").trim();
  const name = String(source.sourceEntityName || "").trim() || cardId;
  if (!name) return "";
  const effect = cardId ? stripCardText(getCardEffectText(cardId, cardTextIndex), MAX_EFFECT_CHARS) : "";
  return effect ? `【发现来源】${name}：${effect}` : `【发现来源】${name}`;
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

  // P2：候选费用优先用实时 `costLabel`（含 `0费(原1费)` 标注），叠加实时身材与黑暗之赐/附魔。
  const candLines = candidates
    .slice(0, 4)
    .map((c, idx) => {
      const typePart = c.statsLabel ? `${c.typeLabel} ${c.statsLabel}` : c.typeLabel;
      const bonusPart = c.bonusLabel ? ` ${c.bonusLabel}` : "";
      return `${idx + 1}. [${c.costLabel || `${c.cost}费`}] ${c.name}(${typePart})${bonusPart}：${c.effect}`;
    })
    .join("\n");
  // P2：来源牌一行（触发本次发现的牌），放在候选之前，让模型先懂这张牌为什么给这些选项。
  const sourceLine = buildSourceLine(source, cardTextIndex);
  // P2：本回合剩余可用法力 = 总法力 - 已用（已扣除刚打出的发现牌费用），明确标注 X/Y。
  const manaMax = Number(mana.max) || 0;
  const manaUsed = Number(mana.used) || 0;
  const manaAvail = Math.max(0, manaMax - manaUsed);
  const manaLine = `【本回合剩余可用法力 ${manaAvail}/${manaMax}】`;
  // P2：当前手牌清单（含实时费用与黑暗之赐/强化），发现时据此判断拿到的牌能不能当回合打出/后续配合。
  const handLine = `【当前手牌】${formatHandList(me.hand, 8, cardTextIndex)}`;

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
  const oppEffectLine = buildOppEffectLine({ boardSnapshot: snap, cardTextIndex });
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
    "效果以候选里写的为准；标了[效果未知]或没写效果的牌，只谈费用、身材和类型，严禁自己编效果。",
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
    // D85 对局台账：剩余牌库 + 双方已交牌，三选一同样要知道「还有没有解」。
    // 空串时一个字都不加，无数据不占这 1000 字预算。
    ...(String(ledgerLines || "").trim() ? [String(ledgerLines).trim()] : []),
    ...(killBlock ? [killBlock] : []),
    `【候选】\n${candLines}`,
  ].join("\n");

  return clipText(header + body, MAX_DISCOVER_PROMPT_CHARS);
}

/**
 * Validate pick in 1..candidateCount and cap reason <= 34 chars.
 *
 * `boardSnapshot` 只用于一道兜底：敌方空场时把「解场/解怪/清场/冻怪」这类
 * 针对敌方随从的理由整句清空（与出牌侧同一份 `OPP_MINION_TALK_RE`）。
 * 不传快照就不拦——旧调用方（测试 / 兼容路径）行为不变。
 */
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
  // 模板占位说明被当理由返回时不展示，避免"30字内一句大白话"上卡
  if (isPlaceholderReason(reason)) reason = "";

  // 空场反幻觉：敌方没有任何随从时，「解场/解怪/冻怪」一定是脑补的，
  // 整句清空比留着误导强——宁可卡片只显示推荐，也不给一条对不上的理由。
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
  MAX_DISCOVER_PROMPT_CHARS,
  MAX_EFFECT_CHARS,
  MAX_DISCOVER_REASON_CHARS,
  MAX_PLAYBOOK_CHARS,
  stripCardText,
  buildDiscoverSchema,
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
  parseDiscoverResponse,
};
