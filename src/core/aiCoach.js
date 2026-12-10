"use strict";

const {
  buildMacroContextLine,
  sanitizeCoachOrder,
  trimNatural,
  MAX_ORDER_CHARS,
  COACH_PERSONA,
  buildCoachToneLines,
  clipText,
  fitOrderText,
  isPlaceholderReason,
} = require("./coachContext");

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const DEFAULT_OLLAMA_MODEL = "qwen2.5:7b";
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_PROMPT_CHARS = 1200;
const MAX_REASON_CHARS = 22;
const MAX_TOTAL_DISPLAY_CHARS = 60;

const COACH_JSON_SCHEMA = {
  type: "object",
  properties: {
    pick: { type: "string", enum: ["A", "B", "custom"] },
    order: { type: "string" },
    reason: { type: "string" },
  },
  required: ["pick", "order", "reason"],
};

function trimEllipsis(str, maxLen) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  if (maxLen <= 1) return s.slice(0, maxLen);
  return `${s.slice(0, maxLen - 1)}…`;
}

/**
 * Compute a stable board signature so unchanged board states do not re-trigger Ollama.
 */
function buildBoardSignature(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  if (!snap.active) return "inactive";
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const handKey = (me.hand || [])
    .map((c) => `${c.cardId || c.name}:${c.cost == null ? "?" : c.cost}`)
    .join(",");
  const myMinions = (me.minions || [])
    .map((m) => `${m.id}:${m.atk}/${m.hp}:${m.rem || 0}`)
    .join(",");
  const oppMinions = (opp.minions || [])
    .map((m) => `${m.id}:${m.atk}/${m.hp}:${m.taunt ? "T" : ""}${m.shield ? "S" : ""}`)
    .join(",");
  const locs = (me.locations || []).map((l) => `${l.id}:${l.ready ? 1 : 0}`).join(",");
  const wpn = me.weapon ? `${me.weapon.atk}/${me.weapon.durability}` : "-";
  const hpReady = me.heroPower && me.heroPower.ready ? 1 : 0;
  const lethal = tactical && tactical.hasLethal ? 1 : 0;

  return [
    `T${snap.turn || 0}`,
    snap.isMyTurn ? 1 : 0,
    `M${mana.avail || 0}`,
    `HP${hpReady}`,
    `W${wpn}`,
    `L[${locs}]`,
    `H[${handKey}]`,
    `FM[${myMinions}]`,
    `OM[${oppMinions}]`,
    `K${lethal}`,
  ].join("|");
}

/**
 * Diff two hand snapshots (`boardSnapshot.me.hand`) and return the cards that newly
 * became known in hand:
 *   - a brand-new entityId (draw / discover pick / generated card entering hand)
 *   - an existing entity that was unknown (no cardId) and is now revealed
 * Playing a card only removes entries, so it never produces a hit.
 */
function detectNewHandCards(prevHand, nextHand) {
  const prev = new Map();
  for (const c of prevHand || []) {
    if (!c || c.id == null) continue;
    prev.set(String(c.id), String(c.cardId || ""));
  }
  const fresh = [];
  for (const c of nextHand || []) {
    if (!c || c.id == null) continue;
    const cardId = String(c.cardId || "");
    const before = prev.get(String(c.id));
    const isNewEntity = before === undefined;
    const becameKnown = before === "" && cardId !== "";
    if (!isNewEntity && !becameKnown) continue;
    fresh.push({
      id: c.id,
      cardId,
      name: String(c.name || ""),
      cost: Number.isFinite(Number(c.cost)) ? Number(c.cost) : null,
    });
  }
  return fresh;
}

function hasNewKnownHandCard(prevHand, nextHand) {
  return detectNewHandCards(prevHand, nextHand).length > 0;
}

/**
 * Local lethal ALWAYS takes precedence over LLM advice to prevent missed lethal.
 */
function shouldSkipAiCoach(boardSnapshot, tactical) {
  if (!boardSnapshot || !boardSnapshot.active) {
    return { skip: true, reason: "inactive" };
  }
  if (!boardSnapshot.isMyTurn) {
    return { skip: true, reason: "not_my_turn" };
  }
  if (tactical && tactical.hasLethal === true) {
    return { skip: true, reason: "lethal_local" };
  }
  return { skip: false, reason: null };
}

function formatMinionTags(m, includeRem) {
  const tags = [];
  if (m.taunt) tags.push("嘲讽");
  if (m.shield) tags.push("圣盾");
  if (m.poisonous) tags.push("剧毒");
  if (m.lifesteal) tags.push("吸血");
  if (m.reborn) tags.push("复生");
  if (m.stealth) tags.push("潜行");
  if (m.dormant) tags.push("休眠");
  if (m.sp) tags.push(`法强+${m.sp}`);
  if (includeRem && m.rem > 0) tags.push(m.canHitFace ? "可打脸" : "仅解场");
  const tagTxt = tags.length ? `(${tags.slice(0, 3).join(",")})` : "";
  return `${m.atk}/${m.hp} ${trimEllipsis(m.name || "随从", 8)}${tagTxt}`;
}

function formatOptionsBlock(tactical) {
  const sug = tactical && tactical.playSuggestion;
  const alts = sug && Array.isArray(sug.alternatives) ? sug.alternatives : [];
  if (alts.length > 0) {
    return alts
      .slice(0, 2)
      .map((opt, idx) => {
        const lbl = opt.label || (idx === 0 ? "A" : "B");
        const tag = idx === 0 ? "(本地推荐)" : "(备选)";
        const route = (opt.steps && opt.steps.length ? opt.steps.slice(0, 4).join(" → ") : opt.summary) || "空过";
        return `${lbl}${tag}: ${trimEllipsis(route, 72)}`;
      })
      .join("\n");
  }
  if (sug) {
    const route = (sug.steps && sug.steps.length ? sug.steps.slice(0, 4).join(" → ") : sug.summary) || "空过";
    return `A(本地推荐): ${trimEllipsis(route, 72)}`;
  }
  return "A(本地推荐): 空过 / 结束回合";
}

/**
 * Build a compact multiple-choice prompt from boardSnapshot + playAdvisor options.
 */
function buildCoachPrompt({
  boardSnapshot,
  tactical,
  deckName = "",
  oppArchetype = "",
  oppKeyCards = [],
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};

  const myClass = deckName || "我方";
  const oppDesc = [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");
  const myHp = `${me.hp ?? 30}+${me.armor || 0}`;
  const oppHp = `${opp.hp ?? 30}+${opp.armor || 0}`;
  const wpnTxt = me.weapon ? `${me.weapon.atk}/${me.weapon.durability}` : "无";
  const readyLocs = (me.locations || []).filter((l) => l.ready).map((l) => trimEllipsis(l.name, 8));
  const locTxt = readyLocs.length ? readyLocs.join(",") : "无";

  const myBoard = (me.minions || []).slice(0, 7).map((m) => formatMinionTags(m, true)).join("; ") || "空场";
  const oppBoard = (opp.minions || []).slice(0, 7).map((m) => formatMinionTags(m, false)).join("; ") || "空场";
  const handTxt =
    (me.hand || [])
      .slice(0, 10)
      .map((c) => `${c.cost == null ? "?" : c.cost}费${trimEllipsis(c.name || c.cardId, 9)}${c.quest ? "[任务]" : ""}`)
      .join(", ") || "空手牌";
  const optionsTxt = formatOptionsBlock(tactical);
  const macroLine = buildMacroContextLine({ boardSnapshot: snap, deckName, oppArchetype, oppKeyCards });

  const header = [
    `你是${COACH_PERSONA}。本地已排除斩杀，从备选里挑一个或微调顺序。`,
    "order必须写具体中文牌名并用→连接，严禁输出1-2-3这种纯数字序号；优先打高效手牌，非补刀或空过不要硬点英雄技能；手牌只有1张的牌不许重复列，不许编不存在的牌。",
    ...buildCoachToneLines("先把嘲讽过掉再铺，下回合防对面扫场 / 别解了直接抢脸，对面没奶"),
    '仅输出JSON：{"pick":"A"|"B"|"custom","order":"34字内中文牌名顺序","reason":"22字内一句大白话"}',
    "",
  ].join("\n");

  const bodyLines = [
    `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(myClass, 12)} vs ${trimEllipsis(oppDesc, 14)} | 法力 ${mana.avail || 0}/${mana.max || 0} | 血甲 ${myHp} vs ${oppHp} | 刀 ${wpnTxt} | 地标 ${locTxt}`,
    macroLine,
    `【我方场】${myBoard}`,
    `【敌方场】${oppBoard}`,
    `【手牌】${handTxt}`,
    `【备选】\n${optionsTxt}`,
  ];

  let prompt = header + bodyLines.join("\n");
  if (prompt.length > MAX_PROMPT_CHARS) {
    const shrunkBody = [
      bodyLines[0],
      trimEllipsis(macroLine, 100),
      `【我方场】${trimEllipsis(myBoard, 140)}`,
      `【敌方场】${trimEllipsis(oppBoard, 140)}`,
      `【手牌】${trimEllipsis(handTxt, 200)}`,
      bodyLines[5],
    ].join("\n");
    prompt = clipText(header + shrunkBody, MAX_PROMPT_CHARS);
  }
  return prompt;
}

/**
 * Tolerant parser for Ollama JSON / fenced JSON response, capped to <= 60 display chars.
 */
function parseCoachResponse(
  rawInput,
  { maxTotalChars = MAX_TOTAL_DISPLAY_CHARS, boardSnapshot = null, alternatives = null } = {}
) {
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
    if (start !== -1 && end > start) {
      text = text.slice(start, end + 1);
    }
    try {
      obj = JSON.parse(text);
    } catch {
      return null;
    }
  }

  if (!obj || typeof obj !== "object") return null;
  const rawPick = String(obj.pick || "").trim();
  const pick = rawPick === "A" || rawPick === "B" || rawPick === "custom" ? rawPick : "custom";

  let order = String(obj.order || "").replace(/\s+/g, " ").trim();
  let reason = String(obj.reason || "").replace(/\s+/g, " ").trim();
  if (!order) return null;
  // 模型把模板占位说明当理由返回时，宁可不显示理由，也不展示"22字内一句大白话"
  if (isPlaceholderReason(reason)) reason = "";

  order = sanitizeCoachOrder(order, { boardSnapshot, alternatives, pick });
  if (!order) return null;

  // 超长先压缩（剥「打出」/身材/费用、英雄技能归一），再按 → 边界收，避免半截「…」
  order = fitOrderText(order, MAX_ORDER_CHARS);
  const remainBudget = Math.max(8, maxTotalChars - order.length);
  reason = trimNatural(reason, Math.min(MAX_REASON_CHARS, remainBudget));

  return { pick, order, reason };
}

module.exports = {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS,
  MAX_PROMPT_CHARS,
  MAX_TOTAL_DISPLAY_CHARS,
  MAX_ORDER_CHARS,
  COACH_JSON_SCHEMA,
  buildBoardSignature,
  detectNewHandCards,
  hasNewKnownHandCard,
  shouldSkipAiCoach,
  buildCoachPrompt,
  parseCoachResponse,
  buildMacroContextLine,
  sanitizeCoachOrder,
  trimNatural,
};
