"use strict";

const {
  TAG_FACE_DMG,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_SURVIVE,
  TAG_TAUNT,
  TAG_VALUE_CHAIN,
  TAG_CHEAP_SPELL,
  isTrueSave,
  isFullFreeze,
  parseSurviveAmount,
} = require("./cardRoleTagger");
const { DEFAULT_BUCKET } = require("./weightStore");

const SITUATION_DEFEND = "defend";
const SITUATION_LETHAL = "lethal";
const SITUATION_CONTROL = "control";
const SITUATION_EVEN = "even";

const SITUATION_LABEL = {
  [SITUATION_DEFEND]: "危急防守",
  [SITUATION_LETHAL]: "叫杀抢血",
  [SITUATION_CONTROL]: "控场资源",
  [SITUATION_EVEN]: "均势过渡",
};

/** 四档局势 -> 标签权重键（学习器只改值，不改结构）。 */
const DISC_KEYS = {
  [SITUATION_DEFEND]: {
    [TAG_AOE]: "discDefendAoe",
    [TAG_SURVIVE]: "discDefendSurvive",
    [TAG_TAUNT]: "discDefendTaunt",
    [TAG_REMOVAL]: "discDefendRemoval",
  },
  [SITUATION_LETHAL]: {
    [TAG_FACE_DMG]: "discLethalFaceDmg",
    [TAG_CHEAP_SPELL]: "discLethalCheapSpell",
    [TAG_TAUNT]: "discLethalTaunt",
    [TAG_VALUE_CHAIN]: "discLethalValueChain",
  },
  [SITUATION_CONTROL]: {
    [TAG_VALUE_CHAIN]: "discControlValueChain",
    [TAG_AOE]: "discControlAoe",
    [TAG_REMOVAL]: "discControlRemoval",
    [TAG_SURVIVE]: "discControlSurvive",
  },
  [SITUATION_EVEN]: {
    [TAG_CHEAP_SPELL]: "discEvenCheapSpell",
    [TAG_VALUE_CHAIN]: "discEvenValueChain",
    [TAG_TAUNT]: "discEvenTaunt",
  },
};

/** 扁平权重 -> 四档标签权重表。 */
function buildTagWeights(flat) {
  const src = flat || DEFAULT_BUCKET;
  const out = {};
  for (const code of Object.keys(DISC_KEYS)) {
    out[code] = {};
    for (const [tag, key] of Object.entries(DISC_KEYS[code])) {
      out[code][tag] = Number(src[key] ?? DEFAULT_BUCKET[key]) || 0;
    }
  }
  return out;
}

const WEIGHTS = buildTagWeights(DEFAULT_BUCKET);

const DEFEND_HP = 12;
const DEFEND_OPP_MINIONS = 3;
const LETHAL_OPP_HP = 15;
const SECOND_TAG_RATIO = 0.35;
const REST_TAG_CAP = 5;
const QUEST_BONUS = 20;
const TIMING_CURVE_BONUS = 20;
const TIMING_NEXT_BONUS = 15;
const TIMING_EXCEPTION_BONUS = 35;
const CLOG_PENALTY = -20;
const HAND_FULL_PENALTY = -30;
const EMPTY_BOARD_PENALTY = -15;
const LETHAL_SCORE = 999;
const RECOMMEND_MIN_SCORE = 10;

const EXCEPTION_TAGS = new Set([TAG_AOE, TAG_SURVIVE, TAG_TAUNT, TAG_FACE_DMG]);
const DRAW_DERIVE_RE =
  /抽[^。；，]{0,6}张牌|抽牌|发现|复制|召唤|置入[^。；，]{0,6}手牌|洗入/;

const REASON_TEXT = {
  [TAG_FACE_DMG]: "直伤抢血",
  [TAG_AOE]: "清场保血",
  [TAG_REMOVAL]: "单解关键怪",
  [TAG_SURVIVE]: "回血续命",
  [TAG_TAUNT]: "立墙挡刀",
  [TAG_VALUE_CHAIN]: "补资源",
  [TAG_CHEAP_SPELL]: "低费补节奏",
};

function toCost(value) {
  if (value == null || value === "" || value === "-" || value === "?") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 手牌里有没有「适费牌」：费用落在 [剩余-1, 剩余] 区间。 */
function hasOnCurveCard(hand, avail) {
  const low = Math.max(0, avail - 1);
  return (Array.isArray(hand) ? hand : []).some((c) => {
    const cost = toCost(c && c.cost);
    return cost !== null && cost >= low && cost <= avail;
  });
}

/** 真救命：免疫/全冻，或回血叠甲量 >= 距斩杀线的缺口。 */
function isTrueSaveFor(text, deficit) {
  if (!isTrueSave(text)) return false;
  if (/免疫/.test(String(text || "")) || isFullFreeze(text)) return true;
  return parseSurviveAmount(text) >= Math.max(1, deficit);
}

function buildReason(result, cost, situation) {
  if (result.lethal) return "直伤斩杀";
  let base = REASON_TEXT[result.bestTag] || "";
  if (result.bestTag === TAG_SURVIVE && situation === SITUATION_DEFEND) base = "回血脱斩杀";
  if (!base) return "";
  return cost === null ? base : `${cost}费${base}`;
}

module.exports = {
  SITUATION_DEFEND,
  SITUATION_LETHAL,
  SITUATION_CONTROL,
  SITUATION_EVEN,
  SITUATION_LABEL,
  DISC_KEYS,
  buildTagWeights,
  WEIGHTS,
  DEFEND_HP,
  DEFEND_OPP_MINIONS,
  LETHAL_OPP_HP,
  SECOND_TAG_RATIO,
  REST_TAG_CAP,
  QUEST_BONUS,
  TIMING_CURVE_BONUS,
  TIMING_NEXT_BONUS,
  TIMING_EXCEPTION_BONUS,
  CLOG_PENALTY,
  HAND_FULL_PENALTY,
  EMPTY_BOARD_PENALTY,
  LETHAL_SCORE,
  RECOMMEND_MIN_SCORE,
  EXCEPTION_TAGS,
  DRAW_DERIVE_RE,
  REASON_TEXT,
  toCost,
  hasOnCurveCard,
  isTrueSaveFor,
  buildReason,
};
