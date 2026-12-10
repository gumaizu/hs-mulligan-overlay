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
  trimEllipsis,
  fallbackOrderFromAlternatives,
  formatCardDynamicState,
} = require("./coachContext");
const { getCardEffectText } = require("./cardTextIndex");

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const DEFAULT_OLLAMA_MODEL = "qwen2.5:7b";
// 冷加载实测 9.3s（num_ctx 2048），10s 只剩 0.7s 余量，开炉石必然误杀 → 12s
const DEFAULT_TIMEOUT_MS = 12000;
// 手牌带上完整效果文本后 Prompt 明显变长（D38 效果上限 22 → 58 字）：
// 超过 1600 就开始按「先砍高费不可打牌的效果」逐级压缩，压缩到底再硬顶 1800。
const MAX_PROMPT_CHARS = 1600;
const MAX_PROMPT_CHARS_EXTREME = 1800;
const MAX_REASON_CHARS = 22;
const MAX_TOTAL_DISPLAY_CHARS = 60;
const COACH_PICKS = ["A", "B", "C"];

const COACH_JSON_SCHEMA = {
  type: "object",
  properties: {
    pick: { type: "string", enum: COACH_PICKS },
    order: { type: "string" },
    reason: { type: "string" },
  },
  required: ["pick", "order", "reason"],
};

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

/**
 * 可支配法力：剩余水晶 + 手牌里有一张幸运币就 +1（币本身 0 费，产出 1 费）。
 * 预算同时用于「哪些手牌补效果文本」和「方案 C 是否超费」，规则只在这里写一次。
 */
function handManaBudget(mana, hand) {
  const avail = Number(mana && mana.avail) || 0;
  const hasCoin = (Array.isArray(hand) ? hand : []).some((c) => c && c.isCoin);
  return { avail, budget: avail + (hasCoin ? 1 : 0), hasCoin };
}

/**
 * 单张手牌一行：`2费寒冰箭：对一个角色造成3点伤害，并使其冻结。[减费 1费(原2费)]`。
 *
 * D38：效果文本改为**给所有已知手牌都补**。原因：打不起的牌不等于没用 ——
 * 「这回合先花 4 费把它减到 1 费」这类配合，只有模型知道它有什么效果才想得出来。
 * `effectMode` 只在 Prompt 超长时降级用：
 *   all      → 全部补（默认）
 *   playable → 只补当前法力打得出的（先砍高费不可打牌的）
 *   none     → 全部不补（兜底）
 */
function formatHandCard(c, cardTextIndex, { effectMode = "all", budget = -1 } = {}) {
  const costNum = Number(c.cost);
  const cost = c.cost == null || !Number.isFinite(costNum) ? "?" : costNum;
  const name = trimEllipsis(c.name || c.cardId, 9);
  const tail = c.quest ? "[任务]" : "";
  const playable = Number.isFinite(costNum) && costNum <= budget;
  const wantEffect = effectMode === "all" || (effectMode === "playable" && playable);
  const effect = wantEffect ? getCardEffectText(c.cardId, cardTextIndex) : "";
  const dyn = formatCardDynamicState(c, c.base, (id) => getCardEffectText(id, cardTextIndex));
  return `${cost}费${name}${tail}${dyn ? ` ${dyn}` : ""}${effect ? `：${effect}` : ""}`;
}

/** 整排手牌一行；`effectMode` 见 formatHandCard。 */
function buildHandText(handList, cardTextIndex, budget, effectMode) {
  if (!handList.length) return "空手牌";
  return handList.map((c) => formatHandCard(c, cardTextIndex, { effectMode, budget })).join(", ");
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
  cardTextIndex = null,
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

  const handList = (me.hand || []).slice(0, 10);
  const { budget } = handManaBudget(mana, me.hand);
  // 常规路径：所有已知手牌都补效果；超长时才逐级降级（见下方压缩阶梯）
  const handTxt = buildHandText(handList, cardTextIndex, budget, "all");

  const optionsTxt = formatOptionsBlock(tactical);
  const macroLine = buildMacroContextLine({ boardSnapshot: snap, deckName, oppArchetype, oppKeyCards });

  const header = [
    `你是${COACH_PERSONA}。本地已排除斩杀；备选只是按数值算的参考，你可以挑一个、微调顺序，或者给出更好的自主方案C。`,
    "order必须写具体中文牌名并用→连接，严禁输出1-2-3这种纯数字序号；手牌只有1张的牌不许重复列，不许编不存在的牌。",
    "按牌面效果配合：先过牌/发现再花剩余法力、冻结高攻怪保命、战吼与法术联动，别只看身材拍怪；非补刀或空过不要硬点英雄技能；自主方案C必须当前法力打得起。",
    "效果里写了触发条件就照做：战吼、连击、法力渴求、消耗过法力值、本回合已施法、手牌里有龙等，条件满足再打，别白瞎触发；括号里的「原N费」「原A/B」是印刷值，说明这牌被减费/加过身材。",
    ...buildCoachToneLines("先把嘲讽过掉再铺，下回合防对面扫场 / 别解了直接抢脸，对面没奶"),
    '仅输出JSON：{"pick":"A"|"B"|"C","order":"34字内中文牌名顺序","reason":"22字内一句大白话"}',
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
    // 阶梯 1：只砍「当前法力打不起」那几张的效果，场面/备选原样保留
    const playableOnly = [
      ...bodyLines.slice(0, 4),
      `【手牌】${buildHandText(handList, cardTextIndex, budget, "playable")}`,
      bodyLines[5],
    ].join("\n");
    prompt = header + playableOnly;
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    // 阶梯 2：效果全砍，同时压场面与大局观，只保结构与备选
    const shrunkBody = [
      bodyLines[0],
      trimEllipsis(macroLine, 100),
      `【我方场】${trimEllipsis(myBoard, 140)}`,
      `【敌方场】${trimEllipsis(oppBoard, 140)}`,
      `【手牌】${trimEllipsis(buildHandText(handList, null, budget, "none"), 240)}`,
      bodyLines[5],
    ].join("\n");
    prompt = header + shrunkBody;
  }
  return clipText(prompt, MAX_PROMPT_CHARS_EXTREME);
}

/**
 * 方案 C 的费用闸。
 *
 * order 里点名的手牌按「同名的第 N 张」计费（编重复牌不重复计），英雄技能就绪也算它自己的费用；
 * 总花费超过「剩余水晶 + 幸运币 1 费」即判超费。
 * 只校验「明确出现的手牌」，不猜隐含动作 —— 宁可放过，也不误杀模型的好方案。
 */
function planCostWithinBudget(order, { boardSnapshot = null } = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const { budget } = handManaBudget(snap.mana, me.hand);

  const pool = new Map();
  for (const c of me.hand || []) {
    const name = String((c && c.name) || "").trim();
    if (!name) continue;
    const cost = Number(c.cost);
    if (!pool.has(name)) pool.set(name, { costs: [], used: 0 });
    pool.get(name).costs.push(Number.isFinite(cost) ? cost : 0);
  }
  const names = [...pool.keys()].sort((a, b) => b.length - a.length);

  const steps = String(order || "")
    .split(/\s*(?:→|->)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  let spent = 0;
  let heroPowerCounted = false;
  for (const step of steps) {
    if (!heroPowerCounted && /英雄技能/.test(step)) {
      heroPowerCounted = true;
      spent += Number(me.heroPower && me.heroPower.cost) || 0;
      continue;
    }
    const name = names.find((n) => step.includes(n));
    if (!name) continue;
    const slot = pool.get(name);
    if (slot.used >= slot.costs.length) continue;
    spent += slot.costs[slot.used];
    slot.used += 1;
  }

  return { ok: spent <= budget, spent, budget };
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
  const pick = COACH_PICKS.includes(rawPick) ? rawPick : "custom";

  let order = String(obj.order || "").replace(/\s+/g, " ").trim();
  let reason = String(obj.reason || "").replace(/\s+/g, " ").trim();
  if (!order) return null;
  // 模型把模板占位说明当理由返回时，宁可不显示理由，也不展示"22字内一句大白话"
  if (isPlaceholderReason(reason)) reason = "";

  order = sanitizeCoachOrder(order, { boardSnapshot, alternatives, pick });
  if (!order) return null;

  // 超长先压缩（剥「打出」/身材/费用、英雄技能归一），再按 → 边界收，避免半截「…」
  order = fitOrderText(order, MAX_ORDER_CHARS);

  // 自主方案 C 超费就静默降级回本地方案 A：理由一并清空，
  // 否则会出现「A 的步骤配 C 的说法」，比不给理由更误导。
  if (pick === "C") {
    const cost = planCostWithinBudget(order, { boardSnapshot });
    if (!cost.ok) {
      const fallback = fallbackOrderFromAlternatives(alternatives, "A");
      if (!fallback) return null;
      return { pick: "A", order: fitOrderText(fallback, MAX_ORDER_CHARS), reason: "" };
    }
  }

  const remainBudget = Math.max(8, maxTotalChars - order.length);
  reason = trimNatural(reason, Math.min(MAX_REASON_CHARS, remainBudget));

  return { pick, order, reason };
}

module.exports = {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS,
  MAX_PROMPT_CHARS,
  MAX_PROMPT_CHARS_EXTREME,
  MAX_TOTAL_DISPLAY_CHARS,
  MAX_ORDER_CHARS,
  COACH_JSON_SCHEMA,
  COACH_PICKS,
  buildBoardSignature,
  detectNewHandCards,
  hasNewKnownHandCard,
  shouldSkipAiCoach,
  buildCoachPrompt,
  buildHandText,
  formatHandCard,
  parseCoachResponse,
  planCostWithinBudget,
  handManaBudget,
  buildMacroContextLine,
  sanitizeCoachOrder,
  trimNatural,
};
