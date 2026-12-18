"use strict";

// 洁净室奥秘触发规则（CardID 均取自本地 data/cards-open.json 可收集 SECRET 牌）。
// 语义：observed 事件满足 events 且 requires 严格成立而未触发 => 该候选可排除。
const { listOpenCards } = require("./openCardDb");

const EV = {
  MINION: "PLAY_MINION",
  SPELL: "PLAY_SPELL",
  HERO_MINION: "ATTACK_HERO_BY_MINION",
  HERO_HERO: "ATTACK_HERO_BY_HERO",
  ATK_MINION: "ATTACK_MINION",
  DIED: "OPP_MINION_DIED",
  HP: "HERO_POWER",
  END: "TURN_END",
  OPP_START: "OPP_TURN_START",
};
const R = (events, requires) => (requires ? { events, requires } : { events });
const { MINION, SPELL, HERO_MINION, HERO_HERO, ATK_MINION, DIED, HP, END, OPP_START } = EV;

const SECRET_TRIGGER_RULES = {
  // 法师
  EX1_287: R([SPELL]), CORE_EX1_287: R([SPELL]), VAN_EX1_287: R([SPELL]),
  EX1_289: R([HERO_MINION, HERO_HERO]), CORE_EX1_289: R([HERO_MINION, HERO_HERO]), VAN_EX1_289: R([HERO_MINION, HERO_HERO]),
  EX1_294: R([MINION], { oppBoardNotFull: true }), CORE_EX1_294: R([MINION], { oppBoardNotFull: true }), VAN_EX1_294: R([MINION], { oppBoardNotFull: true }),
  EX1_594: R([HERO_MINION]), VAN_EX1_594: R([HERO_MINION]),
  ICC_082: R([MINION], { oppBoardNotFull: true }), CORE_ICC_082: R([MINION], { oppBoardNotFull: true }),
  LOOT_101: R([MINION]), CORE_LOOT_101: R([MINION]),
  MAW_006: R([MINION]), CORE_MAW_006: R([MINION]),
  ULD_239: R([HERO_MINION]),
  UNG_024: R([SPELL]),
  BAR_812: R([ATK_MINION], { oppBoardNotFull: true }), CORE_BAR_812: R([ATK_MINION], { oppBoardNotFull: true }),
  BT_003: R([SPELL]),
  CFM_620: R([MINION]),
  FP1_018: R([DIED], { oppHandNotFull: true }),
  tt_010: R([SPELL]), VAN_tt_010: R([SPELL]),
  REV_516: R([HERO_MINION]), CORE_REV_516: R([HERO_MINION]),
  // 猎人
  EX1_610: R([HERO_MINION]), CORE_EX1_610: R([HERO_MINION]), VAN_EX1_610: R([HERO_MINION]),
  EX1_611: R([HERO_MINION, ATK_MINION], { oppHandNotFull: true }), CORE_EX1_611: R([HERO_MINION, ATK_MINION], { oppHandNotFull: true }), VAN_EX1_611: R([HERO_MINION, ATK_MINION], { oppHandNotFull: true }),
  EX1_533: R([HERO_MINION], { otherOppMinionAlive: true }), VAN_EX1_533: R([HERO_MINION], { otherOppMinionAlive: true }),
  EX1_609: R([MINION]), VAN_EX1_609: R([MINION]), WON_018: R([MINION]),
  EX1_554: R([ATK_MINION]), CORE_EX1_554: R([ATK_MINION]), VAN_EX1_554: R([ATK_MINION]),
  ICC_200: R([ATK_MINION]), CORE_ICC_200: R([ATK_MINION]),
  KAR_004: R([SPELL]), CORE_KAR_004: R([SPELL]),
  LOOT_079: R([HERO_MINION]), CORE_LOOT_079: R([HERO_MINION]),
  ULD_152: R([SPELL]), CORE_ULD_152: R([SPELL]),
  LOE_021: R([HP]),
  // 圣骑士
  EX1_130: R([HERO_MINION, HERO_HERO, ATK_MINION], { oppBoardNotFull: true }), CORE_EX1_130: R([HERO_MINION, HERO_HERO, ATK_MINION], { oppBoardNotFull: true }), VAN_EX1_130: R([HERO_MINION, HERO_HERO, ATK_MINION], { oppBoardNotFull: true }),
  EX1_136: R([DIED], { oppBoardNotFull: true }), VAN_EX1_136: R([DIED], { oppBoardNotFull: true }),
  FP1_020: R([DIED], { otherOppMinionAlive: true }), CORE_FP1_020: R([DIED], { otherOppMinionAlive: true }),
  EX1_379: R([MINION]), VAN_EX1_379: R([MINION]),
  DMF_236: R([SPELL]),
  AT_073: R([OPP_START], { otherOppMinionAlive: true }),
  // 潜行者
  BT_707: R([MINION]), CORE_BT_707: R([MINION]),
  REV_828: R([MINION]), CORE_REV_828: R([MINION]),
  REV_827: R([SPELL]), CORE_REV_827: R([SPELL]),
  LOOT_210: R([HERO_MINION]),
  SCH_706: R([END], { oppHandNotFull: true }),
};

function normClass(cardClass) {
  return String(cardClass || "").trim().toUpperCase();
}

function getSecretRule(cardId) {
  const id = cardId == null ? "" : String(cardId);
  return id && Object.prototype.hasOwnProperty.call(SECRET_TRIGGER_RULES, id)
    ? SECRET_TRIGGER_RULES[id]
    : null;
}

function isCollectibleSecret(card) {
  return Boolean(
    card &&
      card.collectible === true &&
      Array.isArray(card.mechanics) &&
      card.mechanics.includes("SECRET")
  );
}

function cardsFromDb(db) {
  const src = db && db.cards && typeof db.cards === "object" && !Array.isArray(db.cards) ? db.cards : db;
  if (!src || typeof src !== "object") return [];
  return Array.isArray(src) ? src : Object.values(src);
}

/** 按职业筛可收集奥秘；默认走 openCardDb 只读索引，可注入 db / sets。 */
function listSecretsByClass(cardClass, opts = {}) {
  const cls = normClass(cardClass);
  const options = opts && typeof opts === "object" ? opts : {};
  const sets = options.sets ? new Set(Array.from(options.sets).map(String)) : null;
  const pool = options.db
    ? cardsFromDb(options.db)
    : listOpenCards((c) => isCollectibleSecret(c) && (!cls || normClass(c.cardClass) === cls));
  return pool.filter(
    (c) =>
      isCollectibleSecret(c) &&
      (!cls || normClass(c.cardClass) === cls) &&
      (!sets || sets.has(String(c.set)))
  );
}

/** 1费圣骑、3费法师；2费优先对手猎/贼职业，否则猎兜底。 */
function inferSecretClassByCost(cost, oppClass) {
  const c = Number(cost);
  const opp = normClass(oppClass);
  if (c === 1) return "PALADIN";
  if (c === 3) return "MAGE";
  if (c === 2) return opp === "ROGUE" ? "ROGUE" : "HUNTER";
  return null;
}

module.exports = {
  SECRET_TRIGGER_RULES,
  SECRET_EVENTS: EV,
  getSecretRule,
  listSecretsByClass,
  inferSecretClassByCost,
};
