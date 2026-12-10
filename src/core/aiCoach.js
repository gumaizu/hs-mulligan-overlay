"use strict";

const {
  buildMacroContextLine,
  trimNatural,
  MAX_ORDER_CHARS,
  COACH_PERSONA,
  buildCoachToneLines,
  clipText,
  isPlaceholderReason,
  trimEllipsis,
  formatCardDynamicState,
  isNearLethal,
  buildLethalWatchLine,
  OPP_MINION_TALK_RE,
} = require("./coachContext");
const {
  sanitizeCoachSteps,
  fitStepsText,
  fallbackStepsFromAlternatives,
} = require("./coachSteps");
const { getCardEffectText } = require("./cardTextIndex");
const { derivePosture, buildKeyTurnWarning, buildPostureLine } = require("./tacticalPosture");
const { buildOppEffectLine } = require("./oppEffect");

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
    // D41：`order` 单字符串 + `→` 拼接退役，改成一条命令一个元素的数组
    steps: { type: "array", items: { type: "string" } },
    reason: { type: "string" },
  },
  required: ["pick", "steps", "reason"],
};

// 敌方空场时不许出现的「针对敌方随从」话术（7B 特别爱套「冻结高攻怪保命」）。
// 规则本体在 `coachContext.OPP_MINION_TALK_RE`，发现侧共用同一份。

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
        const route = (opt.steps && opt.steps.length ? opt.steps.slice(0, 4).join("；") : opt.summary) || "空过";
        return `${lbl}${tag}: ${trimEllipsis(route, 72)}`;
      })
      .join("\n");
  }
  if (sug) {
    const route = (sug.steps && sug.steps.length ? sug.steps.slice(0, 4).join("；") : sug.summary) || "空过";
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
  // 空场必须显式写「空(无随从)」：只写「空场」时 7B 仍会脑补对面有怪
  const oppMinionCount = (opp.minions || []).length;
  const oppBoard = oppMinionCount
    ? (opp.minions || []).slice(0, 7).map((m) => formatMinionTags(m, false)).join("; ")
    : "空(无随从)";

  const handList = (me.hand || []).slice(0, 10);
  const { budget } = handManaBudget(mana, me.hand);
  // 常规路径：所有已知手牌都补效果；超长时才逐级降级（见下方压缩阶梯）
  const handTxt = buildHandText(handList, cardTextIndex, budget, "all");

  const optionsTxt = formatOptionsBlock(tactical);
  const macroLine = buildMacroContextLine({ boardSnapshot: snap, deckName, oppArchetype, oppKeyCards });

  // D42 斩杀警戒：本地没算出必斩但已经够得着时，逼模型把「过墙 / 补伤 / 先找牌」算一遍。
  // 手牌里有发现/过牌时，额外提醒先找牌——这是 7B 最容易漏的一步。
  const nearLethal = isNearLethal(snap, tactical);
  const canDig = handList.some((c) => /发现|抽/.test(getCardEffectText(c.cardId, cardTextIndex)));
  const watchLine = nearLethal
    ? `【斩杀警戒】${buildLethalWatchLine(snap, tactical)}。先把手牌效果、过墙手段、Buff/法强/跳费全算一遍，能本回合斩杀就别拖；${
        canDig
          ? "手牌有发现/过牌，先打它找过墙或补伤，别先把随从全撞在墙上。"
          : "别先把随从全撞在墙上，留够补伤。"
      }`
    : "";

  // D45 战术定调：本地四态（保命/叫杀/抢血/运营）决定这一回合的第一优先级，
  // 并附一条「对手下回合到费就要防的那一手」。7B 一次只记得住一句，所以放 header 最前。
  const posture = derivePosture({ boardSnapshot: snap, tactical, deckName, oppArchetype, cardTextIndex });
  const postureLine = buildPostureLine(posture, buildKeyTurnWarning({ boardSnapshot: snap, oppKeyCards }));

  // D46 敌方持续效果：对面头上的法强、挂着的奥秘、场上的光环随从。
  // 真机症状——对面挂了光环/奥秘，建议里只写「防下回合5费」，像是完全不知道。
  const oppEffectLine = buildOppEffectLine({ boardSnapshot: snap, cardTextIndex });

  const header = [
    `你是${COACH_PERSONA}。本地已排除斩杀；备选只是按数值算的参考，你可以挑一个、微调顺序，或者给出更好的自主方案C。`,
    ...(postureLine ? [postureLine] : []),
    "steps 每条一句直白操作命令：动词+牌名/目标（如「打出 滑行者巨怪」「点英雄技能」「寒冰箭 解 3/2 海盗」），一张牌一条。严禁用→把多步连成一条，严禁只写牌名不写动作，严禁输出1-2-3这种纯数字序号，不许编不存在的牌，手牌只有1张的牌不许重复列。",
    "按牌面效果配合：先过牌/发现再花剩余法力，战吼与法术联动，别只看身材拍怪；非补刀或空过不要硬点英雄技能；自主方案C必须当前法力打得起。",
    oppMinionCount === 0
      ? "敌方场上没有任何随从：只谈站场、抢脸、留解牌、过牌，严禁出现「高攻怪、解场、解怪、解掉、白吃、清场、解嘲讽、冻怪」这类针对敌方随从的话。"
      : "对面有随从时再谈解怪，解不掉就别硬撞。",
    "当前水晶够用时，不要空打激活或幸运币浪费手牌；只有确实差这1费才能打出关键牌时才跳。",
    "效果里写了触发条件就照做：战吼、连击、法力渴求、消耗过法力值、本回合已施法、手牌里有龙等，条件满足再打，别白瞎触发；括号里的「原N费」「原A/B」是印刷值，说明这牌被减费/加过身材。",
    ...buildCoachToneLines("能打满就打满，打不满留牌等下回合 / 血线压不住了先站场"),
    ...(watchLine ? [watchLine] : []),
    '仅输出JSON：{"pick":"A"|"B"|"C","steps":["打出 牌名","点英雄技能"],"reason":"22字内一句大白话"}',
    "",
  ].join("\n");

  const bodyLines = [
    `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(myClass, 12)} vs ${trimEllipsis(oppDesc, 14)} | 法力 ${mana.avail || 0}/${mana.max || 0} | 血甲 ${myHp} vs ${oppHp} | 刀 ${wpnTxt} | 地标 ${locTxt}`,
    macroLine,
    `【我方场】${myBoard}`,
    // D46 敌方持续效果（法强 / 奥秘候选 / 光环随从）并进同一元素而不是新增一行：
    // 下面压缩阶梯按索引取 bodyLines[0..3] 与 [5]，多插一行会让索引全错位。
    `【敌方场】${oppBoard}${oppEffectLine ? `\n${oppEffectLine}` : ""}`,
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
function planCostWithinBudget(steps, { boardSnapshot = null } = {}) {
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

  const list = Array.isArray(steps) ? steps : String(steps || "").split(/\s*(?:→|->)\s*/);
  const parsed = list.map((s) => String(s || "").trim()).filter(Boolean);

  let spent = 0;
  let heroPowerCounted = false;
  for (const step of parsed) {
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

  // 新协议读 steps 数组；模型偶发退回旧的 order 字符串也接住（D41 兼容）
  const rawSteps = Array.isArray(obj.steps)
    ? obj.steps
    : obj.order != null
      ? String(obj.order)
      : "";
  let reason = String(obj.reason || "").replace(/\s+/g, " ").trim();
  const hasRaw = Array.isArray(rawSteps) ? rawSteps.length > 0 : Boolean(rawSteps.trim());
  if (!hasRaw) return null;
  // 模型把模板占位说明当理由返回时，宁可不显示理由，也不展示"22字内一句大白话"
  if (isPlaceholderReason(reason)) reason = "";

  let steps = sanitizeCoachSteps(rawSteps, { boardSnapshot, alternatives, pick });
  if (!steps.length) return null;
  steps = fitStepsText(steps);
  if (!steps.length) return null;

  // 自主方案 C 超费就静默降级回本地方案 A：理由一并清空，
  // 否则会出现「A 的步骤配 C 的说法」，比不给理由更误导。
  if (pick === "C") {
    const cost = planCostWithinBudget(steps, { boardSnapshot });
    if (!cost.ok) {
      const fallback = fitStepsText(fallbackStepsFromAlternatives(alternatives, "A"));
      if (!fallback.length) return null;
      return { pick: "A", steps: fallback, reason: "" };
    }
  }

  // 空场反幻觉兜底：敌方没有随从时，「解怪/清场/冻怪」这类话一定是模型脑补的，
  // 整句清空比留着误导强（宁可少一行理由，也不给错理由）。
  const oppCount = boardSnapshot ? ((boardSnapshot.opp && boardSnapshot.opp.minions) || []).length : -1;
  if (oppCount === 0 && OPP_MINION_TALK_RE.test(reason)) reason = "";

  const usedChars = steps.join("").length;
  const remainBudget = Math.max(8, maxTotalChars - usedChars);
  reason = trimNatural(reason, Math.min(MAX_REASON_CHARS, remainBudget));

  return { pick, steps, reason };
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
  sanitizeCoachSteps,
  fitStepsText,
  trimNatural,
};
