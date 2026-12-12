"use strict";

/**
 * 高分段读牌（D76）：从「对手手牌留存」反推他手里捏着什么。
 *
 * 三条输入，全部本地已有：
 *   · 留存元数据 —— `trackerEngine` 快照里 `opponent.hand[*]` 的 `turnsInHand` /
 *     `fromMulligan` / `isCreated`（见 `handRetention.js`）；
 *   · 对手原型 —— `deckProfile.js` 的速度标签（快攻/节奏/组合技/控制）与 Top 核心牌；
 *   · 下一回合法力 —— `tacticalPosture.nextMana(snap, "opp")`。
 *
 * 两条触发（最多给 2 条，按分数取高的）：
 *   ① 长捏核心/返场牌：非衍生、`turnsInHand >= 4`，且是群解/资源引擎/高费终结牌
 *      （或命中对手画像的 Top 核心牌）。费用正好落在下回合法力或下回合法力-1 时加权——
 *      那才是「他下回合真能打出来」的信号。原型未识别时降级成一句保守预警。
 *   ② 多张死捏组合技：`>= 2` 张非衍生牌各捏 4 回合以上，且对手是组合技/控制。
 *
 * 输出结构化，供两处消费：
 *   · `aiCoach.buildCoachPrompt` 的 `【读牌】` 一行（无预警返回空串，不占 Prompt 字数）；
 *   · `discoverScorer` 的 `expectBoardThreat`（对面随时返场时，别因为空场就把
 *     纯解牌/群解扣 -15 —— 那张牌正是为下回合准备的）。
 *
 * 宁可漏报也不误报：没长捏牌就完全静默，不猜「他手里可能是…」。
 * 纯 Node，无 Electron 依赖（AGENTS.md §2）。
 */

const { tagCard, TAG_AOE, TAG_VALUE_CHAIN } = require("./cardRoleTagger");
const {
  SPEEDS,
  SPEED_COMBO,
  SPEED_CONTROL,
  speedFromText,
} = require("./deckProfile");
const { nextMana } = require("./tacticalPosture");
const { normalizeCardId } = require("./constants");
const { LONG_HELD_TURNS } = require("./handRetention");

/** 长捏阈值：与留存摘要共用同一个数（`handRetention.LONG_HELD_TURNS`）。 */
const MIN_HELD_TURNS = LONG_HELD_TURNS;
const MAX_ALERTS = 2;
/** 下回合法力容差：费用等于 oppNextMana 或 oppNextMana-1 都算「到费能打」。 */
const CURVE_WINDOW = 1;
/** 高费终结牌门槛：6 费起的长捏牌本身就算返场威胁。 */
const BIG_COST = 6;
/** 资源引擎要 4 费起才当返场看（1-3 费的过牌长期捏着很正常）。 */
const ENGINE_MIN_COST = 4;

const BASE_SCORE = 10;
const CORE_BONUS = 8;
const MULLIGAN_BONUS = 6;
const AOE_BONUS = 6;
const CURVE_BONUS = 8;
const HELD_BONUS_CAP = 4;
const COMBO_SCORE = 22;
const COMBO_MIN_HELD = 2;
const CONSERVATIVE_SCORE = 12;

const ALERT_AOE = "aoe";
const ALERT_BOARD = "board";
const ALERT_COMBO = "combo";
const ALERT_UNKNOWN = "unknown";

function effectOf(cardId, cardTextIndex) {
  if (!cardId || !cardTextIndex || typeof cardTextIndex.get !== "function") return "";
  const raw = cardTextIndex.get(normalizeCardId(cardId));
  if (typeof raw === "string") return raw;
  return raw && raw.text ? String(raw.text) : "";
}

function toCost(value) {
  if (value == null || value === "" || value === "-") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 对手速度：已算好的画像优先，其次原型名，最后退化到对手卡组载荷的原型名。 */
function readOppSpeed({ oppArchetype = "", oppDeckProfile = null, oppDeck = null } = {}) {
  const profileSpeed = String((oppDeckProfile && oppDeckProfile.speed) || "");
  if (SPEEDS.has(profileSpeed)) return profileSpeed;
  return speedFromText(oppArchetype) || speedFromText(oppDeck && oppDeck["卡组原型"]);
}

/** 对手画像的 Top 核心牌：牌名与归一化 cardId 两套键，任一对上就算核心。 */
function buildCoreIndex(oppDeckProfile) {
  const names = new Set();
  const ids = new Set();
  const list = (oppDeckProfile && oppDeckProfile.topCards) || [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item) continue;
    const name = String(item.name || "").trim();
    if (name) names.add(name);
    const id = normalizeCardId(item.cardId);
    if (id) ids.add(id);
  }
  return { names, ids };
}

function isTopCore(card, core) {
  if (!core) return false;
  const name = String((card && card.name) || "").trim();
  if (name && core.names.has(name)) return true;
  const id = normalizeCardId(card && card.cardId);
  return Boolean(id) && core.ids.has(id);
}

/** 长捏候选：非衍生、非幸运币、留存回合达标的牌，按留存从长到短。 */
function collectHeldCards(hand) {
  return (Array.isArray(hand) ? hand : [])
    .filter(
      (card) =>
        card &&
        !card.isCoin &&
        !card.isCreated &&
        Number(card.turnsInHand) >= MIN_HELD_TURNS
    )
    .sort((a, b) => Number(b.turnsInHand) - Number(a.turnsInHand));
}

/** 返场/核心牌判定：群解、资源引擎（4 费起）、6 费起高费终结牌、或画像 Top 核心牌。 */
function isSwingCard({ tags, cost, topCore }) {
  if (topCore) return true;
  if (tags.includes(TAG_AOE)) return true;
  if (cost !== null && cost >= BIG_COST) return true;
  return tags.includes(TAG_VALUE_CHAIN) && cost !== null && cost >= ENGINE_MIN_COST;
}

/** 「下回合到费」：费用正好落在 oppNextMana 或 oppNextMana-1。 */
function isOnNextCurve(cost, oppNextMana) {
  if (cost === null || oppNextMana <= 0) return false;
  return cost <= oppNextMana && cost >= oppNextMana - CURVE_WINDOW;
}

function heldText(card) {
  const name = String((card && card.name) || "").trim() || "未知牌";
  return `${name} 捏了 ${Number(card.turnsInHand) || MIN_HELD_TURNS} 回合`;
}

/** 单张长捏牌的预警文案与分数。 */
function scoreHeldCard({ card, cost, tags, oppNextMana, topCore }) {
  const onCurve = isOnNextCurve(cost, oppNextMana);
  let score = BASE_SCORE;
  if (topCore) score += CORE_BONUS;
  if (card.fromMulligan) score += MULLIGAN_BONUS;
  if (tags.includes(TAG_AOE)) score += AOE_BONUS;
  if (onCurve) score += CURVE_BONUS;
  score += Math.min(HELD_BONUS_CAP, (Number(card.turnsInHand) || MIN_HELD_TURNS) - MIN_HELD_TURNS);

  const base = heldText(card);
  const aoe = tags.includes(TAG_AOE);
  let text = "";
  if (aoe && onCurve) {
    text = `${base}，下回合就能清场，别把随从全铺上`;
  } else if (aoe) {
    text = `${base}，手里揣着群解，铺场留后手`;
  } else if (onCurve) {
    text = `${base}，下回合 ${oppNextMana} 费就能出，先留解`;
  } else {
    text = `${base}没打，可能在等配合`;
  }
  return {
    kind: aoe ? ALERT_AOE : ALERT_BOARD,
    score,
    text,
    boardThreat: true,
    aoeThreat: aoe,
  };
}

/** ② 多张死捏：组合技/控制对手各捏 4 回合以上，说明他在攒牌不是卡手。 */
function buildComboAlert({ held, speed }) {
  if (held.length < COMBO_MIN_HELD) return null;
  if (speed !== SPEED_COMBO && speed !== SPEED_CONTROL) return null;
  const shortest = held[held.length - 1];
  const turns = Number(shortest && shortest.turnsInHand) || MIN_HELD_TURNS;
  return {
    kind: ALERT_COMBO,
    score: COMBO_SCORE,
    text: `对面 ${held.length} 张牌各捏 ${turns} 回合以上，疑似攒组合技，留好解牌别 all in`,
    boardThreat: true,
    aoeThreat: speed === SPEED_CONTROL,
  };
}

/** 原型未识别时的保守预警：认不出牌组，就只说他捏了一把老牌。 */
function buildConservativeAlert(held) {
  return {
    kind: ALERT_UNKNOWN,
    score: CONSERVATIVE_SCORE,
    text: `对面 ${held.length} 张牌捏了 ${MIN_HELD_TURNS} 回合以上，原型未识别，按「随时返场」准备`,
    boardThreat: false,
    aoeThreat: false,
  };
}

/**
 * 生成读牌结果。
 *
 * @param {object}  opts
 * @param {object}  opts.trackerSnapshot 记牌器快照（读 `opponent.hand` / `boardSnapshot`）
 * @param {object}  [opts.opponent]      也可直接给 `trackerSnapshot.opponent`
 * @param {object}  [opts.boardSnapshot] 缺省取快照里的那份
 * @param {string}  [opts.oppArchetype]  对手原型名
 * @param {object}  [opts.oppDeckProfile] 对手卡组画像（速度 + Top 核心牌），可选
 * @param {object}  [opts.oppDeck]       对手卡组载荷（只在没有原型名时兜底读原型字段）
 * @param {Map}     [opts.cardTextIndex] 卡牌文本索引（判群解/资源）
 * @returns {{alerts: string[], expectBoardThreat: boolean, expectAoeThreat: boolean, summaryLine: string}}
 */
function buildHandRead({
  trackerSnapshot = null,
  opponent = null,
  boardSnapshot = null,
  oppArchetype = "",
  oppDeckProfile = null,
  oppDeck = null,
  cardTextIndex = null,
} = {}) {
  const opp = opponent || (trackerSnapshot && trackerSnapshot.opponent) || null;
  const snap = boardSnapshot || (trackerSnapshot && trackerSnapshot.boardSnapshot) || null;
  const held = collectHeldCards(opp && opp.hand);
  const empty = {
    alerts: [],
    expectBoardThreat: false,
    expectAoeThreat: false,
    summaryLine: "",
    speed: "",
    held: 0,
    oppNextMana: 0,
  };
  // 没长捏牌就彻底静默：不猜「他手里可能是什么」。
  if (!held.length) return empty;

  const speed = readOppSpeed({ oppArchetype, oppDeckProfile, oppDeck });
  const oppNextMana = snap ? nextMana(snap, "opp") : 0;
  const core = buildCoreIndex(oppDeckProfile);

  const candidates = [];
  if (!speed) {
    candidates.push(buildConservativeAlert(held));
  } else {
    for (const card of held) {
      const cost = toCost(card.cost);
      const text = effectOf(card.cardId, cardTextIndex);
      const tags = tagCard({ cardId: card.cardId, cost, type: "", text }).tags;
      const topCore = isTopCore(card, core);
      if (!isSwingCard({ tags, cost, topCore })) continue;
      candidates.push(
        scoreHeldCard({ card, cost, tags, oppNextMana, topCore })
      );
    }
    const combo = buildComboAlert({ held, speed });
    if (combo) candidates.push(combo);
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates.slice(0, MAX_ALERTS);
  return {
    alerts: top.map((item) => item.text),
    expectBoardThreat: top.some((item) => item.boardThreat),
    expectAoeThreat: top.some((item) => item.aoeThreat),
    summaryLine: top.map((item) => item.text).join("；"),
    speed,
    held: held.length,
    oppNextMana,
  };
}

/** 教练 Prompt 用的一行；无预警返回空串（不占字数）。 */
function buildHandReadLine(handRead) {
  const text = String((handRead && handRead.summaryLine) || "").trim();
  return text ? `【读牌】${text}` : "";
}

module.exports = {
  MIN_HELD_TURNS,
  MAX_ALERTS,
  CURVE_WINDOW,
  BIG_COST,
  ENGINE_MIN_COST,
  BASE_SCORE,
  CORE_BONUS,
  MULLIGAN_BONUS,
  AOE_BONUS,
  CURVE_BONUS,
  HELD_BONUS_CAP,
  COMBO_SCORE,
  COMBO_MIN_HELD,
  CONSERVATIVE_SCORE,
  ALERT_AOE,
  ALERT_BOARD,
  ALERT_COMBO,
  ALERT_UNKNOWN,
  readOppSpeed,
  buildCoreIndex,
  isTopCore,
  collectHeldCards,
  isSwingCard,
  isOnNextCurve,
  scoreHeldCard,
  buildComboAlert,
  buildConservativeAlert,
  buildHandRead,
  buildHandReadLine,
};
