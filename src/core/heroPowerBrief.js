"use strict";

/**
 * D95：英雄技能的极短说明，供 `freePlan` 与 `lookahead` 两条 Prompt 共用。
 *
 * 卡表里英雄技能没有 `text` 字段，模型只能凭空猜；这里只收常见技能的一句话效果，
 * 未收录的标「效果未知」而不是瞎编。兹伊的力量额外带实时进度（`scriptDataNum1`），
 * 4/5 时给出「留双倍战吼」的明确授权。
 *
 * 从 `freePlan.js` 抽出：`freePlan` 依赖 `planCoach`（借 `extractJson`），
 * `planCoach` 反向 require 会成环，所以两边共用一个独立模块。
 */

const { normalizeCardId } = require("./constants");

const ZEE_READY_PROGRESS = 5;
const PASSIVE_HERO_POWER_IDS = new Set(["JAIL_800HP2"]);
const ACTIVE_HP_ID_RE = /^(?:HERO_\d{2}[a-z]*bp|CS2_|AT_132|DS1h_|EX1_625)/i;

const HERO_POWER_BRIEF = {
  图腾召唤: "召唤图腾",
  生命分流: "抽1张损2血",
  稳固射击: "打脸2伤",
  火焰冲击: "打1伤",
  变形: "变1/1",
  匕首精通: "装备1/2刀",
  兹伊的力量: "被动：第5张随从双倍战吼，注意留给强战吼怪",
};

const ZEE_READY_TIP =
  "进度5/5，下张随从双倍战吼；无强战吼且不危及生存时，允许空费留给下回合，勿用杂毛或让对手抽牌的战吼浪费(除非敌手牌≥8爆牌)";

function isZeeReady(heroPower) {
  if (!heroPower || typeof heroPower !== "object") return false;
  const id = normalizeCardId(heroPower.cardId).toUpperCase();
  const name = String(heroPower.name || heroPower.entityName || "").trim();
  if (id !== "JAIL_800HP2" && name !== "兹伊的力量") return false;
  return Number(heroPower.scriptDataNum1) === ZEE_READY_PROGRESS;
}

function isPassiveHeroPower(heroPower, { hpName = "", cardText = "", cost = null } = {}) {
  if (!heroPower || typeof heroPower !== "object") return false;
  if (
    heroPower.cantPlay ||
    heroPower.CANT_PLAY ||
    heroPower.heroPowerDisabled ||
    heroPower.passive ||
    heroPower.isPassive ||
    heroPower.PASSIVE ||
    heroPower.clickable === false ||
    heroPower.playable === false
  ) {
    return true;
  }
  const rawId = String(heroPower.cardId || "").trim();
  const id = normalizeCardId(rawId).toUpperCase();
  if (id && PASSIVE_HERO_POWER_IDS.has(id)) return true;

  const name = String(hpName || heroPower.name || heroPower.entityName || "").trim();
  const brief = HERO_POWER_BRIEF[name] || "";
  if (brief.startsWith("被动")) return true;

  const txt = String(cardText || heroPower.text || "");
  if (/^(?:被动|被动英雄技能)[：:\s]|被动英雄技能/.test(txt)) return true;

  const rawCost = cost != null ? cost : heroPower.cost;
  if (rawCost != null && rawCost !== "" && Number(rawCost) === 0) {
    const isKnownActive = (brief && !brief.startsWith("被动")) || ACTIVE_HP_ID_RE.test(rawId);
    if (!isKnownActive) return true;
  }
  return false;
}

function heroPowerBrief(heroPower) {
  const name = String((heroPower && heroPower.name) || "英雄技能");
  const brief = HERO_POWER_BRIEF[name] || "效果未知";
  if (name !== "兹伊的力量") return brief;
  const progress = Number(heroPower && heroPower.scriptDataNum1);
  if (!Number.isFinite(progress) || progress <= 0) return brief;
  if (progress === ZEE_READY_PROGRESS) return `${brief}；${ZEE_READY_TIP}`;
  return `${brief}；进度${Math.min(progress, ZEE_READY_PROGRESS)}/5`;
}

module.exports = {
  HERO_POWER_BRIEF,
  ZEE_READY_PROGRESS,
  ZEE_READY_TIP,
  ZEE_T4_TIP: ZEE_READY_TIP,
  PASSIVE_HERO_POWER_IDS,
  isZeeReady,
  isPassiveHeroPower,
  heroPowerBrief,
};
