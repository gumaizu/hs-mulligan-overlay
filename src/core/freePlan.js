"use strict";

/**
 * D87：自由规划的 Prompt 与 JSON 解析（纯 core，无网络、无状态）。
 *
 * 和 D80 裁判最大的不同：这里不让模型从本地 A/B 里挑，而是让它直接写完整
 * 步骤；所以 Prompt 必须把实体 id、嘲讽 / 潜行、可攻击次数这些「校验要用
 * 的事实」原样喂出去，否则本地 PlanValidator 没法学。
 */

const { COACH_PERSONA, trimEllipsis } = require("./coachContext");
const { getCardEffectText } = require("./cardTextIndex");
const { extractJson } = require("./planCoach");
const { MAX_TRIGGER_CHARS } = require("./gamePlan");
const { MAX_ACTIONS } = require("./planValidator");
const {
  buildActiveQuestLine,
  buildQuestRuleLine,
  buildHandOverflowWarning,
  buildDiscountHint,
  GROUNDING_RULE,
  COIN_DISCIPLINE_RULE,
} = require("./questContext");
const {
  formatCardFullEffect,
  formatWeaponBrief,
  formatLocationsBrief,
} = require("./cardLineFormat");

const FREE_PLAN_TIMEOUT_MS = 10000;
const FREE_PLAN_TOTAL_BUDGET_MS = 18000;
const FREE_PLAN_MIN_RETRY_MS = 1800;
const FREE_PLAN_REASONING_EFFORT = "low";
const MAX_FREE_PROMPT_CHARS = 2800;
const MAX_FREE_REASON_CHARS = 40;
const MAX_EFFECT_CHARS = 100;

const FREE_PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["play", "attack", "hero_power", "location", "forge", "trade"] },
          name: { type: "string" },
          entityId: { type: "string" },
          cardId: { type: "string" },
          target: { type: "string" },
          targetId: { type: "string" },
          useCoin: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["kind", "name"],
      },
    },
    reason: { type: "string" },
  },
  required: ["steps", "reason"],
};

function clip(text, maxChars) {
  const s = String(text == null ? "" : text).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length <= maxChars ? s : `${s.slice(0, Math.max(1, maxChars - 1))}…`;
}

function cardEffect(card, cardTextIndex) {
  return formatCardFullEffect(String((card && card.cardId) || ""), cardTextIndex, "", MAX_EFFECT_CHARS);
}

function handText(snap, cardTextIndex) {
  const hand = (snap.me && snap.me.hand) || [];
  return (
    hand
      .slice(0, 10)
      .map((c) => {
        const cost = c && c.cost != null ? c.cost : "?";
        const baseCost = c && c.base && c.base.cost != null ? Number(c.base.cost) : NaN;
        const costTxt =
          Number.isFinite(baseCost) && cost !== "?" && Number(cost) !== baseCost
            ? `${cost}费(原${baseCost}费)`
            : `${cost}费`;
        const type = String((c && c.type) || "S").toUpperCase();
        const effect = cardEffect(c, cardTextIndex);
        const flags = [c && c.charge ? "冲锋" : "", c && c.rush ? "突袭" : "", c && c.isCoin ? "硬币" : ""]
          .filter(Boolean)
          .join("/");
        return `${c && c.name ? c.name : "手牌"}(id=${c && c.id},${costTxt},${type}${flags ? `,${flags}` : ""}${effect ? `,${effect}` : ""})`;
      })
      .join("; ") || "空"
  );
}

function minionText(list, includeRem, cardTextIndex = null) {
  if (!Array.isArray(list) || !list.length) return "空(无随从)";
  return list
    .slice(0, 7)
    .map((m) => {
      const tags = [
        m && m.taunt ? "嘲讽" : "",
        m && m.stealth ? "潜行" : "",
        m && m.charge ? "冲锋" : "",
        m && m.rush ? "突袭" : "",
        m && m.frozen ? "冻结" : "",
        m && m.dormant ? "休眠" : "",
        m && m.elusive ? "魔免" : "",
        m && m.cantAttack ? "不可攻击" : "",
        m && m.immune ? "免疫" : "",
      ]
        .filter(Boolean)
        .join("/");
      const rem = includeRem && m && m.rem != null ? `,可攻${m.rem}` : "";
      const eff = formatCardFullEffect(m && m.cardId, cardTextIndex, "", MAX_EFFECT_CHARS);
      return `${m && m.name ? m.name : "随从"}(id=${m && m.id},${m && m.atk || 0}/${m && m.hp || 0}${rem}${tags ? `,${tags}` : ""}${eff ? `,${eff}` : ""})`;
    })
    .join("; ");
}

/**
 * 自由规划 Prompt。纠错重试时把校验器的中文原因塞进【上次错误】，
 * 并明确要求「整份重出」，避免模型只补一句解释。
 */
function buildFreePlanPrompt({
  boardSnapshot = null,
  ledgerLines = "",
  anchorLines = "",
  plan = null,
  deckName = "",
  oppArchetype = "",
  cardTextIndex = null,
  correction = "",
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const climb = anchorLines || (plan && typeof plan.promptText === "function" ? plan.promptText() : "");
  const ledger = String(ledgerLines || "").trim();
  const triggers = plan && Array.isArray(plan.triggers) ? plan.triggers.slice(0, 4) : [];
  const oppDesc = [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");
  const hpPart = (u) => `${u && u.hp != null ? u.hp : 30}+${(u && u.armor) || 0}`;
  const oppNextMana = Math.min(10, Number(mana.oppMax || (opp && opp.max) || 0) + 1);
  const heroPower = me.heroPower || {};
  const myLocStr = formatLocationsBrief(me.locations, cardTextIndex, {
    includeIds: true,
    includeCooldown: true,
  });
  const locText = myLocStr ? ` | 地标 ${myLocStr}` : "";
  const myWpnText = me.weapon ? ` | 武器 ${formatWeaponBrief(me.weapon, cardTextIndex)}` : "";
  // 英雄攻击状态必须与 planValidator 同口径：校验器按 me.rem 判「重复攻击」，
  // 早先把这项漏在 Prompt 外，模型只能凭空猜，两次都规划了非法英雄攻击。
  const heroAtk = Number(me.atk);
  const heroRem = Number(me.rem);
  const heroBlocked = Boolean(
    me.cantAttack || me.exhausted || me.frozen || me.dormant || me.ready === false
  );
  const heroCanAttack =
    !heroBlocked && Number.isFinite(heroAtk) && heroAtk > 0 && Number.isFinite(heroRem) && heroRem > 0;
  const myHeroText = ` | 我方英雄 攻${heroAtk > 0 ? heroAtk : 0}${heroCanAttack ? `，可攻${heroRem}` : "，不可攻"}`;
  const oppLocStr = formatLocationsBrief(opp.locations, cardTextIndex, { includeCooldown: true });
  const oppLocText = oppLocStr ? ` | 地标 ${oppLocStr}` : "";
  const oppWpnText = opp.weapon ? ` | 武器 ${formatWeaponBrief(opp.weapon, cardTextIndex)}` : "";
  const handCount = Number(
    me.handCount != null ? me.handCount : Array.isArray(me.hand) ? me.hand.length : 0
  ) || 0;
  const questLine = buildActiveQuestLine(snap, cardTextIndex);
  const questRule = buildQuestRuleLine(snap);
  const millWarning = buildHandOverflowWarning(snap, { mode: "play" });
  const discountHint = buildDiscountHint(snap, cardTextIndex);
  const lines = [
    `你是${COACH_PERSONA}。这是关键回合：本地候选已不够用，请直接规划本回合完整出牌序列。`,
    GROUNDING_RULE,
    COIN_DISCIPLINE_RULE,
    `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(deckName || "我方", 12)} vs ${trimEllipsis(oppDesc, 14)} | 法力 ${mana.avail != null ? mana.avail : 0}/${mana.max || 0} | 血甲 ${hpPart(me)} vs ${hpPart(opp)} | 手牌 ${handCount}/10 | 对手下回合约${oppNextMana}费`,
    ...(questLine ? [questLine] : []),
    ...(questRule ? [questRule] : []),
    ...(millWarning ? [millWarning] : []),
    ...(discountHint ? [discountHint] : []),
    ...(String(climb || "").trim() ? [String(climb).trim()] : []),
    ...(triggers.length ? [`【关键条件】${triggers.map((t) => clip(t, MAX_TRIGGER_CHARS)).join(" / ")}`] : []),
    ...(ledger ? [ledger] : []),
    `【手牌】${handText(snap, cardTextIndex)}`,
    `【我方场】${minionText(me.minions, true, cardTextIndex)}${locText}${myWpnText}${myHeroText} | 英雄技能${heroPower.cost != null ? heroPower.cost : 2}费${heroPower.ready === false ? "(已用)" : "(可用)"}`,
    `【敌方场】${minionText(opp.minions, false, cardTextIndex)}${oppLocText}${oppWpnText}`,
    `【协议】steps 最多${MAX_ACTIONS}步；play 填手牌 id/name（使用硬币加 useCoin:true）；attack 填我方随从 id/name + target（对方随从 id/name 或 "face"）；hero_power 只填 name:"英雄技能"。【我方场】的英雄标注不可攻时禁止安排英雄攻击，只有标注可攻且 attack 目标合法才可安排。对方有嘲讽时不能打脸或打非嘲讽；潜行不能被指向；刚下场无冲锋/突袭的随从不能攻击。每步写 12 字内 reason。`,
    ...(String(correction || "").trim()
      ? [`【上次错误】${clip(correction, 60)}。请整份重出， corrected steps 必须避开这条错误。`]
      : []),
    '仅输出JSON：{"steps":[{"kind":"play","name":"牌名","entityId":"手牌id","target":"","reason":"为什么"}],"reason":"25字内总理由"}',
    "",
  ].join("\n");

  return lines.length <= MAX_FREE_PROMPT_CHARS
    ? lines
    : `${lines.slice(0, MAX_FREE_PROMPT_CHARS - 1)}…`;
}

/** 解析自由规划 JSON：步骤数上限与校验器同源，空 / 废 JSON 一律返回 null。 */
function parseFreePlanResponse(rawInput) {
  const obj = extractJson(rawInput);
  if (!obj) return null;
  const raw = Array.isArray(obj.steps) ? obj.steps : Array.isArray(obj.actions) ? obj.actions : [];
  const steps = raw
    .filter((item) => item && (typeof item === "string" || typeof item === "object"))
    .slice(0, MAX_ACTIONS);
  if (!steps.length) return null;
  return { steps, reason: clip(obj.reason || obj.summary, MAX_FREE_REASON_CHARS) };
}

module.exports = {
  FREE_PLAN_TIMEOUT_MS,
  FREE_PLAN_TOTAL_BUDGET_MS,
  FREE_PLAN_MIN_RETRY_MS,
  FREE_PLAN_REASONING_EFFORT,
  MAX_FREE_PROMPT_CHARS,
  MAX_FREE_REASON_CHARS,
  FREE_PLAN_JSON_SCHEMA,
  buildFreePlanPrompt,
  parseFreePlanResponse,
};
