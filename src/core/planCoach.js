"use strict";

/**
 * D86：宏观规划的两条 Prompt —— 起手留牌（Mulligan）与简单回合的后台前瞻。
 *
 * 两条都只做「拼 Prompt + 解析 JSON + 归一字段」，不发请求、不碰状态：
 *   · 留牌：逐张留/换 + 一句理由 + 本局锚点 + 关键回合触发器；
 *   · 前瞻：推演对手下回合 + 我方下回合节奏，必要时改写锚点 / 触发器。
 *
 * 归一规矩全部收在这里，云端与将来可能的本地通道共用同一份：
 *   槽位越界丢弃、理由 ≤14 字、锚点 ≤60 字、触发器 ≤4 条且单条 ≤24 字。
 */

const { COACH_PERSONA, trimEllipsis, stripCardText } = require("./coachContext");
const { lookupCardMeta } = require("./cardMeta");
const { getCardEffectText } = require("./cardTextIndex");
const { oppIncomingThreat } = require("./oppCounterSim");
const { oppSecretBrief } = require("./oppEffect");
const { heroPowerBrief } = require("./heroPowerBrief");
const { formatMetaPromptLine } = require("./metaFeedClient");
const { buildOppLethalWatchLine } = require("./reviewDigest");
const { formatArenaHint } = require("./arenaTierDb");
const {
  MAX_ANCHOR_CHARS,
  MAX_PLAN_CHARS,
  MAX_WATCH_OUT_CHARS,
  clipPlanText,
  normalizeTriggers,
} = require("./gamePlan");

/** 留牌 Prompt 硬预算：换牌阶段要快，字数越多云端越慢。 */
const MAX_MULLIGAN_PROMPT_CHARS = 1600;
const MAX_MULLIGAN_REASON_CHARS = 14;
const MAX_HAND_EFFECT_CHARS = 100;
/** 前瞻 Prompt 预算：只喂结论，不喂整份手牌效果。 */
const MAX_LOOKAHEAD_PROMPT_CHARS = 820;

const MULLIGAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        properties: {
          slot: { type: "integer" },
          keep: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["slot", "keep", "reason"],
      },
    },
    game_plan_anchor: { type: "string" },
    critical_triggers: { type: "array", items: { type: "string" } },
  },
  required: ["cards", "game_plan_anchor", "critical_triggers"],
};

const LOOKAHEAD_JSON_SCHEMA = {
  type: "object",
  properties: {
    game_plan_anchor: { type: "string" },
    critical_triggers: { type: "array", items: { type: "string" } },
    next_turn_plan: { type: "string" },
    watch_out: { type: "string" },
  },
  required: ["next_turn_plan"],
};

/** 从模型输出里抠 JSON：允许 ```json 围栏与前后废话。 */
function extractJson(raw) {
  if (raw == null) return null;
  if (typeof raw === "object") return raw;
  let text = String(raw).trim();
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(text.slice(start, end + 1));
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

/** keep 字段三种写法都收：布尔 / "keep" / "留"。 */
function toKeep(value) {
  if (value === true || value === 1) return true;
  const s = String(value == null ? "" : value).trim().toLowerCase();
  return s === "keep" || s === "true" || s === "留" || s === "保留";
}

function sideLabel(isCoin) {
  return isCoin ? "后手（有硬币）" : "先手（无硬币）";
}

function formatHandLine(card, index, { cardIdIndex, cardTextIndex, statMap, isArena = false }) {
  const cardId = String((card && card.cardId) || "");
  const meta = lookupCardMeta(cardId, cardIdIndex, (card && card.entityName) || "");
  const cost = meta.numericCost < 999 ? meta.numericCost : "?";
  const text = stripCardText(getCardEffectText(cardId, cardTextIndex), MAX_HAND_EFFECT_CHARS);
  const stat = statMap.get(cardId);
  let ref = "";
  if (stat) {
    const bits = [];
    if (stat.keepRate != null && Number.isFinite(Number(stat.keepRate))) {
      bits.push(`留率${Math.round(Number(stat.keepRate))}%`);
    }
    if (stat.impact != null && Number.isFinite(Number(stat.impact))) {
      const v = Number(stat.impact);
      bits.push(`增益${v > 0 ? "+" : ""}${v}`);
    }
    if (bits.length) ref = `（本地：${bits.join(" ")}）`;
  }
  const arenaHint = isArena ? formatArenaHint(cardId, { includeCurve: true, includePick: false }) : "";
  if (arenaHint) ref += `（${arenaHint}）`;
  const head = `${index + 1}. [${cost}费] ${trimEllipsis(meta.name, 12)}`;
  const body = text ? `：${text}` : "";
  return `${head}${body}${ref}`;
}

/**
 * 起手留牌 Prompt。
 *
 * `stats` 传 `evaluateMulligan` 的结果（可空）：只当参考喂给模型，不预设结论。
 */
function buildMulliganPrompt({
  cards = [],
  deckName = "",
  deckClass = "",
  isCoin = false,
  opponentClassZh = "",
  oppArchetype = "",
  cardIdIndex = null,
  cardTextIndex = null,
  stats = null,
  metaMatch = null,
  lessonLine = "",
  oppLethalLine = "",
  isArena = false,
} = {}) {
  const list = Array.isArray(cards) ? cards.slice(0, 5) : [];
  const statMap = new Map();
  for (const item of (!isArena && Array.isArray(stats?.cards) ? stats.cards : [])) {
    const id = String((item && item.cardId) || "");
    if (!id) continue;
    statMap.set(id, { keepRate: item.keepRate, impact: item.baseImpact });
  }

  const myDesc = [deckName || (isArena ? "地下竞技场" : "我方"), deckClass].filter(Boolean).join("·");
  const oppDesc = isArena ? opponentClassZh : [opponentClassZh || "对手", oppArchetype].filter(Boolean).join("-");
  const handLines = list
    .map((card, idx) => formatHandLine(card, idx, { cardIdIndex, cardTextIndex, statMap, isArena }))
    .join("\n");

  const metaLine = isArena ? "" : formatMetaPromptLine(metaMatch, opponentClassZh);
  const lesson = String(lessonLine || "").replace(/\s+/g, " ").trim();
  const oppLethal = String(oppLethalLine || "").replace(/\s+/g, " ").trim();
  const arenaRule = isArena ? "地下竞技场重曲线与单卡质量，标注准时拍大幅增幅的低费节奏牌优先留。" : "";
  const ruleLine = `留牌规矩：1~2 费能站住或能解的优先留；高费且前三回合打不出的换掉；同名牌只留用得上的张数；对快攻多留低费解，对控制留资源与关键组件。${arenaRule}${
    oppLethal ? "结合对手职业常见赢法权衡留稳/留反制；若有【防意外斩杀】留意防对应回合爆发。" : ""
  }`;

  const header = [
    `你是${COACH_PERSONA}。现在是${isArena ? "地下竞技场" : ""}起手换牌，逐张告诉我留还是换。`,
    `【开局】${sideLabel(isCoin)} | 我方 ${trimEllipsis(myDesc, 16)} | 对手 ${trimEllipsis(oppDesc, 16)}`,
    ...(metaLine ? [metaLine] : []),
    ...(lesson ? [lesson] : []),
    ...(oppLethal ? [oppLethal] : []),
    "【手牌】",
    handLines || "（无手牌数据）",
    ruleLine,
    `再给这局定个调：game_plan_anchor 一句话写清「靠什么赢、重点防什么」（${MAX_ANCHOR_CHARS} 字内）；critical_triggers 给 2~4 条关键回合条件（每条 24 字内，如「对手到5费」「我方≤15血」「凑齐斩杀组件」）。`,
    '仅输出JSON：{"cards":[{"slot":1,"keep":true,"reason":"14字内"}],"game_plan_anchor":"本局赢法","critical_triggers":["条件1","条件2"]}',
    "",
  ].join("\n");

  const text = header;
  return text.length <= MAX_MULLIGAN_PROMPT_CHARS
    ? text
    : `${text.slice(0, MAX_MULLIGAN_PROMPT_CHARS - 1)}…`;
}

/**
 * 解析留牌结果。
 *
 * 整份不可用才返回 null：只要卡片结论或锚点有一项成立就收——
 * 云端偶尔只回锚点，为了一条缺字段的 cards 丢掉整份判断不划算。
 */
function parseMulliganResponse(rawInput, { cardCount = 0 } = {}) {
  const obj = extractJson(rawInput);
  if (!obj) return null;

  const cards = [];
  const seen = new Set();
  for (const item of Array.isArray(obj.cards) ? obj.cards : []) {
    const slot = Number(item && item.slot);
    if (!Number.isInteger(slot) || slot < 1 || slot > cardCount || seen.has(slot)) continue;
    seen.add(slot);
    cards.push({
      slot,
      keep: toKeep(item.keep),
      reason: clipPlanText(item.reason, MAX_MULLIGAN_REASON_CHARS),
    });
  }
  cards.sort((a, b) => a.slot - b.slot);

  const anchor = clipPlanText(obj.game_plan_anchor || obj.anchor, MAX_ANCHOR_CHARS);
  const triggers = normalizeTriggers(obj.critical_triggers || obj.triggers);
  if (!cards.length && !anchor) return null;
  return { cards, anchor, triggers };
}

/** 把 AI 结论挂到本地留牌建议上（只加 `ai` 字段，统计结论一字不动）。 */
function mergeAiMulligan(advice, ai) {
  if (!advice || !Array.isArray(advice.cards) || !advice.cards.length) return advice;
  if (!ai || !Array.isArray(ai.cards) || !ai.cards.length) return advice;
  const bySlot = new Map(ai.cards.map((item) => [Number(item.slot), item]));
  return {
    ...advice,
    cards: advice.cards.map((card) => {
      const hit = bySlot.get(Number(card.slot));
      if (!hit || hit.entityId !== card.entityId || hit.cardId !== card.cardId) return card;
      return { ...card, ai: hit };
    }),
  };
}

function boardBrief(boardSnapshot) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const myHp = `${me.hp ?? 30}+${me.armor || 0}`;
  const oppHp = `${opp.hp ?? 30}+${opp.armor || 0}`;
  const myMinions = (me.minions || []).length;
  const oppMinions = (opp.minions || []).length;
  // D95：兹伊 5/5 是跨回合资源，前瞻必须看见进度，否则会安排「下回合随便拍个怪」。
  const hp = me.heroPower || null;
  const hpText = hp
    ? `技能「${hp.name || "英雄技能"}」${hp.cost != null ? hp.cost : 2}费(${
        hp.ready === false ? "已用" : "可用"
      })：${heroPowerBrief(hp)}`
    : "";
  return [
    `T${snap.displayTurn || snap.turn || 1}`,
    `法力 ${mana.avail || 0}/${mana.max || 0}`,
    `血甲 ${myHp} vs ${oppHp}`,
    `手牌 ${me.handCount ?? (me.hand || []).length}`,
    `场面 我${myMinions}随从 / 敌${oppMinions}随从${oppSecretBrief(opp)}`,
    ...(hpText ? [hpText] : []),
  ].join(" | ");
}

/**
 * 简单回合的后台前瞻 Prompt。
 *
 * 只喂结论级信息（血线 / 场面数量 / 台账两行 / 当前锚点），不喂整份手牌效果——
 * 这条请求的价值在「想下一步」，不在「重新算一遍这回合」。
 */
function buildLookaheadPrompt({
  boardSnapshot = null,
  ledgerLines = "",
  plan = null,
  deckName = "",
  oppArchetype = "",
  metaMatch = null,
  reviewEntries = null,
} = {}) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  const oppDesc = [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");
  const anchor = clipPlanText(plan && plan.anchor, MAX_ANCHOR_CHARS);
  const triggers = normalizeTriggers(plan && plan.triggers);
  const ledger = String(ledgerLines || "").trim();
  // D93：前瞻也要看见「对面下回合能打多少」，否则只推演我方节奏、拍墙时不数频率。
  const me = snap.me || {};
  const myHpNum = Math.max(0, Number(me.hp) || 0) + Math.max(0, Number(me.armor) || 0);
  const threat = oppIncomingThreat({
    myMinions: me.minions,
    oppMinions: opp.minions,
    myHp: myHpNum,
    oppWeaponAtk: opp.weapon && opp.weapon.atk,
    oppHandCount: opp.handCount,
    oppSpeed: "",
  });
  const threatLine =
    threat.boardAtk > 0
      ? `【敌方威胁】下回合明面约${threat.boardAtk}伤(潜在${threat.incoming}) vs 我血甲${myHpNum}；墙${threat.tauntCount}面/敌攻频${threat.attackFreq}次${
          threat.lethal && !threat.wallHolds ? "，挡不住多频率，优先解场或回血，勿盲目拍小墙" : ""
        }`
      : "";

  const metaLine = formatMetaPromptLine(metaMatch, opp.classZh, {
    maxKeep: 2,
    includeGain: false,
  });
  // 赛后复盘回流：同对手历史上被意外斩杀（超出明面场攻）→ 优先写进 watch_out。
  const reviewLine = buildOppLethalWatchLine(reviewEntries, {
    oppArchetype: oppArchetype || opp.archetype || "",
    oppClassZh: opp.classZh || "",
    myDeckName: deckName,
  });

  const introLine = `你是${COACH_PERSONA}。这回合本地已经直接给出最优线，你只做两件事：① 推演对手下回合最可能的动作；② 给我方下回合的节奏安排。`;
  const posLine = `【局面】${boardBrief(snap)} | ${trimEllipsis(deckName || "我方", 10)} vs ${trimEllipsis(oppDesc, 14)}`;
  const anchorLine = anchor ? `【当前锚点】${anchor}` : "";
  const triggerLine = triggers.length ? `【当前触发器】${triggers.join(" / ")}` : "";
  const blocks = [
    { k: "intro", t: introLine },
    { k: "pos", t: posLine },
    ...(metaLine ? [{ k: "meta", t: metaLine }] : []),
    ...(threatLine ? [{ k: "threat", t: threatLine }] : []),
    ...(reviewLine ? [{ k: "review", t: reviewLine }] : []),
    ...(ledger ? [{ k: "ledger", t: ledger }] : []),
    ...(anchorLine ? [{ k: "anchor", t: anchorLine }] : []),
    ...(triggerLine ? [{ k: "trigger", t: triggerLine }] : []),
  ];
  const tail = `只输出JSON：{"game_plan_anchor":"${MAX_ANCHOR_CHARS}字内，不变原样返回","critical_triggers":["条件"],"next_turn_plan":"${MAX_PLAN_CHARS}字内","watch_out":"下回合防什么(${MAX_WATCH_OUT_CHARS}字内，没把握留空)"}。别写解释，别改出牌。有【防意外斩杀】优先写进 watch_out。`;
  const full = `${blocks.map((b) => b.t).join("\n")}\n${tail}\n`;
  if (full.length <= MAX_LOOKAHEAD_PROMPT_CHARS) return full;
  // 超预算：先保尾 JSON + 【防意外斩杀】 + 锚点/触发器，再补局面/威胁/背景，低优台账最后才裁。
  const tailPart = `${tail}\n`;
  let left = MAX_LOOKAHEAD_PROMPT_CHARS - tailPart.length;
  if (left <= 1) return `${tailPart.slice(0, MAX_LOOKAHEAD_PROMPT_CHARS - 1)}…`;
  const order = ["review", "anchor", "trigger", "pos", "threat", "meta", "intro", "ledger"];
  const byKey = new Map(blocks.map((b) => [b.k, b.t]));
  const kept = new Map();
  for (const k of order) {
    const t = byKey.get(k);
    if (!t) continue;
    const need = t.length + 1;
    if (need <= left) {
      kept.set(k, t);
      left -= need;
    }
  }
  if (left > 24) {
    for (const k of order) {
      if (kept.has(k) || !byKey.get(k)) continue;
      kept.set(k, `${byKey.get(k).slice(0, left - 2)}…`);
      break;
    }
  }
  const out = blocks.filter((b) => kept.has(b.k)).map((b) => kept.get(b.k));
  if (!out.length) return `${tailPart.slice(0, MAX_LOOKAHEAD_PROMPT_CHARS - 1)}…`;
  return `${out.join("\n")}\n${tail}\n`;
}

/** 解析前瞻结果：四样都空就返回 null（等价于「没想法」，不写状态）。 */
function parseLookaheadResponse(rawInput) {
  const obj = extractJson(rawInput);
  if (!obj) return null;
  const anchor = clipPlanText(obj.game_plan_anchor || obj.anchor, MAX_ANCHOR_CHARS);
  const triggers = normalizeTriggers(obj.critical_triggers || obj.triggers);
  const nextTurnPlan = clipPlanText(
    obj.next_turn_plan || obj.nextTurnPlan || obj.plan,
    MAX_PLAN_CHARS
  );
  const watchOut = clipPlanText(obj.watch_out || obj.watchOut, MAX_WATCH_OUT_CHARS);
  if (!anchor && !triggers.length && !nextTurnPlan && !watchOut) return null;
  return { anchor, triggers, nextTurnPlan, watchOut };
}

module.exports = {
  MAX_MULLIGAN_PROMPT_CHARS,
  MAX_LOOKAHEAD_PROMPT_CHARS,
  MULLIGAN_JSON_SCHEMA,
  LOOKAHEAD_JSON_SCHEMA,
  extractJson,
  buildMulliganPrompt,
  parseMulliganResponse,
  mergeAiMulligan,
  buildLookaheadPrompt,
  parseLookaheadResponse,
};
