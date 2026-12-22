"use strict";

/**
 * D80：裁判模式（Judge-Model）+ 简单回合短路。
 *
 * 复杂回合不再让 7B 重写步骤——它只回答「A 还是 B，为什么」，steps 100% 复用 JS 引擎
 * 选定路线的精确牌名与交换目标，从根上消掉算错费、漏同名牌、抽象空话。
 *
 * 短路三态（命中任一即 0 模型调用，直接走 `fallbackSteps` 的硬算具体线）：
 *   ① 必杀回合（`tactical.hasLethal`）；
 *   ② 无实质分歧（`lineComparator.alternative === null`）；
 *   ③ 当前手牌无牌可出。
 *
 * 纯 Node，零 Electron。
 */

const { normalizeTradeoff } = require("./tradeoffLine");
const { isCoinCard } = require("./constants");
const { getCardEffectText } = require("./cardTextIndex");
const { isAlive, hasShield, isActiveTaunt, canUnitAttackNow } = require("./unitState");

const MAX_JUDGE_REASON = 25;
const MAX_JUDGE_WATCH_OUT = 28;
const MAX_JUDGE_PROMPT = 780;
const STRATEGIC_EFFECT_RE =
  /(?:法力水晶|跳费|法力值上限|抽[^。；]{0,6}张牌|抽牌|发现|任务|地标|免疫|奥秘|下回合|本局对战|法力值消耗减少|费用减少|额外回合|休眠)/;
const STRATEGIC_NAME_RE = /(?:野性成长|滋养|攀上新高|跳费)/;

const JUDGE_JSON_SCHEMA = {
  type: "object",
  properties: {
    pick: { type: "string", enum: ["A", "B"] },
    reason: { type: "string" },
    tradeoff: { type: "string" },
    watch_out: { type: "string" },
  },
  required: ["pick", "reason"],
};

function clip(text, max) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;
}

/** 当前法力打得起的手牌列表（0 费也算；不含英雄技能与随从攻击）。 */
function playableHandCards(boardSnapshot) {
  const snap = boardSnapshot || {};
  if (!snap.active || !snap.isMyTurn) return [];
  const mana = Number(snap.mana && snap.mana.avail) || 0;
  return ((snap.me && snap.me.hand) || []).filter((c) => {
    if (!c) return false;
    const cost = Number(c.cost);
    return Number.isFinite(cost) && cost >= 0 && cost <= mana;
  });
}

/** 手牌里有没有「现在打得起」的牌（0 费也算；不含英雄技能与随从攻击）。 */
function hasPlayableHandCard(boardSnapshot) {
  return playableHandCards(boardSnapshot).length > 0;
}

/** 是否属于「跨回合战略效应」牌（跳费 / 抽牌 / 发现 / 任务 / 地标 / 免疫 / 奥秘等）。 */
function isStrategicCard(card, cardTextIndex = null) {
  if (!card || isCoinCard(card)) return false;
  const type = String(card.type || "").toUpperCase();
  if (card.quest || card.isQuest || card.isSideQuest || card.isSecret || type === "L" || type === "H") {
    return true;
  }
  const text = getCardEffectText(String(card.cardId || ""), cardTextIndex) || String(card.text || "");
  return STRATEGIC_EFFECT_RE.test(text) || STRATEGIC_NAME_RE.test(String(card.name || ""));
}

/**
 * 战略牌防短路守卫：
 * 当可打手牌里有跨回合战略牌，且本回合存在 >= 2 个不同出牌选项时，禁止 0.0s 本地短路，
 * 交由云端模型权衡长期价值与当回合身材。
 */
function shouldGuardStrategicBypass({ boardSnapshot = null, turnSim = null, cardTextIndex = null } = {}) {
  const playable = playableHandCards(boardSnapshot).filter((c) => !isCoinCard(c));
  if (!playable.some((c) => isStrategicCard(c, cardTextIndex))) return false;
  const distinctCards = new Set(playable.map((c) => String(c.cardId || c.name || c.id))).size;
  const simLines = turnSim && Array.isArray(turnSim.lines) ? turnSim.lines : [];
  const distinctSimLines = new Set(
    simLines
      .map((l) =>
        Array.isArray(l && l.plays)
          ? l.plays.map((p) => String((p && p.name) || "")).sort().join(",")
          : ""
      )
      .filter(Boolean)
  ).size;
  return distinctCards >= 2 || distinctSimLines >= 2;
}

const isPoisonous = (m) => Boolean(m && (m.poisonous || m.venomous));

/** 剧毒/节奏盘面防短路守卫：双方有随从交战且含剧毒，或双边多单位（>=2 vs >=2 且可攻击）带嘲讽/圣盾或总人数 >=5 时禁止短路。 */
function shouldGuardContestedBoard({ boardSnapshot = null } = {}) {
  const snap = boardSnapshot || {};
  if (!snap.active || !snap.isMyTurn) return false;
  const myAlive = ((snap.me && snap.me.minions) || []).filter(isAlive);
  const oppAlive = ((snap.opp && snap.opp.minions) || []).filter(isAlive);
  if (!myAlive.length || !oppAlive.length) return false;
  if (myAlive.some(isPoisonous) || oppAlive.some(isPoisonous)) return true;
  if (myAlive.length >= 2 && oppAlive.length >= 2 && myAlive.some(canUnitAttackNow)) {
    if (oppAlive.some((m) => isActiveTaunt(m) || hasShield(m))) return true;
    if (myAlive.length + oppAlive.length >= 5) return true;
  }
  return false;
}

/** 短路判定：返回 "" 表示需要模型；否则返回原因码。 */
function shortCircuitReason({
  tactical = null,
  lineCompare = null,
  boardSnapshot = null,
  turnSim = null,
  cardTextIndex = null,
} = {}) {
  if (tactical && tactical.hasLethal) return "lethal";
  if (!lineCompare || !lineCompare.alternative) {
    if (shouldGuardStrategicBypass({ boardSnapshot, turnSim, cardTextIndex })) return "";
    if (shouldGuardContestedBoard({ boardSnapshot })) return "";
    return "no_divergence";
  }
  if (!hasPlayableHandCard(boardSnapshot)) return "no_playable";
  return "";
}

/**
 * 精简裁判 Prompt：只留【定位】【读牌】+ A/B 牌序与量化差值 + 局面一行。
 * 本回合打不起的高费牌效果文本、负向禁令清单一律不带。
 */
function buildJudgePrompt({
  boardSnapshot = null,
  beatdownLine = "",
  handReadLine = "",
  intelSnippet = "",
  lineCompare = null,
  maxChars = MAX_JUDGE_PROMPT,
  lessonLine = "",
} = {}) {
  const snap = boardSnapshot || {};
  const intel = String(intelSnippet || "").replace(/\s+/g, " ").trim();
  const lesson = clip(lessonLine, 64);
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const hp = Math.max(0, (Number(me.hp) || 0) - (Number(me.damage) || 0)) + (Number(me.armor) || 0);
  const oppHp =
    Math.max(0, (Number(opp.hp) || 0) - (Number(opp.damage) || 0)) + (Number(opp.armor) || 0);
  const block = String((lineCompare && lineCompare.promptBlock) || "").trim();
  const posLine = `【局面】法力 ${Number(mana.avail) || 0}/${Number(mana.max) || 0} | 血甲 ${hp} vs ${oppHp}`;
  // 超预算时按优先级装配：保尾 JSON 指令 + 对比块 + 【局面】+ intel 核心，
  // 再装定位/读牌/教训；低优背景先裁，情报核心不再被它们挤掉。
  const tail =
    '只选一条线，steps本地给别改。核查跨回合关键点(二段斩杀/保底、嘲讽单解、下回合抽牌/费用)，【组合技】【防爆牌】按多回合防，防破坏缺核心切Plan B；换位对手视角，选让对手最难受、最怕被反制/推断斩杀的线。【防斩杀】=明面，【敌…】=推断上限勿当确定。watch_out写具体牌名，无威胁留空。仅输出JSON：{"pick":"A"|"B","reason":"≤25字","tradeoff":"不选[对方做法]+原因(≤35字,禁写A/B)","watch_out":"防什么(≤28字)"}';
  let room = maxChars - tail.length - 1;
  if (room <= 1) return clip(tail, maxChars);
  let blockPart = block;
  if (blockPart.length + posLine.length + 1 > room) {
    blockPart = clip(blockPart, Math.max(0, room - posLine.length - 1));
  }
  let left = room - (blockPart ? blockPart.length + 1 : 0) - posLine.length;
  const bd = String(beatdownLine || "").trim();
  const hr = String(handReadLine || "").trim();
  const keep = { bd: "", hr: "", ls: "" };
  // intel 核心优先于定位/读牌/教训，保证 780 预算下完整保留。
  let intelPart = "";
  if (intel) {
    if (intel.length + 1 <= left) {
      intelPart = intel;
      left -= intel.length + 1;
    } else if (left > 16) {
      intelPart = clip(intel, left - 1);
      left = 0;
    }
  }
  for (const [k, t] of [["bd", bd], ["hr", hr], ["ls", lesson]]) {
    if (!t) continue;
    if (t.length + 1 <= left) {
      keep[k] = t;
      left -= t.length + 1;
    }
  }
  const ctxLines = [keep.bd, keep.hr, intelPart, keep.ls, blockPart, posLine].filter(Boolean);
  return `${ctxLines.join("\n")}\n${tail}`;
}

/** 裁判响应解析：只认 A/B + 一句理由 + 一句取舍；格式不对返回 null。 */
function parseJudgeResponse(rawInput) {
  if (rawInput == null) return null;
  let obj = rawInput;
  if (typeof rawInput === "string") {
    let text = rawInput.trim();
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
  const pick = String(obj.pick || "").trim().toUpperCase();
  if (pick !== "A" && pick !== "B") return null;
  const reason = clip(obj.reason, MAX_JUDGE_REASON);
  if (!reason) return null;
  return {
    pick,
    reason,
    tradeoff: normalizeTradeoff(obj.tradeoff),
    watchOut: clip(obj.watch_out || obj.watchOut, MAX_JUDGE_WATCH_OUT),
  };
}

module.exports = {
  MAX_JUDGE_PROMPT,
  JUDGE_JSON_SCHEMA,
  shouldGuardContestedBoard,
  shortCircuitReason,
  buildJudgePrompt,
  parseJudgeResponse,
};
