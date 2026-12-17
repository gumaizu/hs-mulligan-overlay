"use strict";

const { formatCardFullEffect } = require("./cardLineFormat");
const { getCardEffectText } = require("./cardTextIndex");
const { lethalSearchContext } = require("./coachContext");
const { suggestBoardTrades } = require("./boardTrades");
const { oppIncomingThreat } = require("./oppCounterSim");
const {
  HERALD_SOLDIER_ID,
  HERALD_SOLDIER_NAME,
  formatOmenBrief,
  computeBestHeraldFaceGain,
} = require("./heraldCombat");
const { normalizeCardId, isCoinCardId } = require("./constants");

const MAX_EFFECT_CHARS = 100;
const MAX_ARITH_CHARS = 120;

// 路线B：兆示说明全局只出一次（顶部一行），不再给每张带兆示的牌重复拼接。
function isOmenEffect(effect) {
  return Boolean(effect && effect.includes("兆示") && !effect.includes("奥拉基尔的士兵"));
}

function omenLine(snap, cardTextIndex, heraldBonus) {
  const me = (snap && snap.me) || {};
  const list = [...(Array.isArray(me.hand) ? me.hand : []), ...(Array.isArray(me.minions) ? me.minions : [])];
  const hit = list.some(
    (c) =>
      c &&
      normalizeCardId(c.cardId).toUpperCase() !== HERALD_SOLDIER_ID &&
      isOmenEffect(formatCardFullEffect(String(c.cardId || ""), cardTextIndex, "", MAX_EFFECT_CHARS))
  );
  return hit ? formatOmenBrief(heraldBonus) : "";
}

// 不可打的高费牌只给名+费；但带减费/触发词的仍注全文（它们会改变本回合算费）。
const KEEP_TEXT_RE = /减少|变为|消耗为|费用|法力值消耗/;

function needsFullText(c, avail, cardTextIndex) {
  const cost = Number(c && c.cost);
  if (!c || c.isCoin || !Number.isFinite(cost) || cost <= avail) return true;
  const baseCost = c.base && c.base.cost != null ? Number(c.base.cost) : NaN;
  if (Number.isFinite(baseCost) && cost < baseCost) return true;
  return KEEP_TEXT_RE.test(String(getCardEffectText(String(c.cardId || ""), cardTextIndex) || ""));
}

// 场上随从的战吼已结算，且已进 tags 的关键词不必在效果正文复读。
function stripMinionRedundant(effect, m) {
  let out = String(effect || "").replace(/战吼：[^。]*。?/g, "");
  if (m && m.taunt) out = out.replace(/嘲讽[，、。]?\s*/g, "");
  if (m && m.stealth) out = out.replace(/潜行[，、。]?\s*/g, "");
  if (m && m.charge) out = out.replace(/冲锋[，、。]?\s*/g, "");
  if (m && m.rush) out = out.replace(/突袭[，、。]?\s*/g, "");
  return out.replace(/^[，、。\s]+/, "").trim();
}

function hasCoinInHand(snap) {
  const hand = (snap && snap.me && snap.me.hand) || [];
  return hand.some((c) => {
    if (!c) return false;
    const id = String(c.cardId || "");
    return Boolean(c.isCoin || c.isCoinCard || isCoinCardId(id) || c.name === "激活" || id === "EX1_169");
  });
}

function clip(text, maxChars) {
  const s = String(text == null ? "" : text).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length <= maxChars ? s : `${s.slice(0, Math.max(1, maxChars - 1))}…`;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 本地算术喂饭：复用 lethalSearchContext 的现成口径，缺 tactical 就整行不出现。 */
function arithmeticLine(boardSnapshot, tactical, cardTextIndex = null) {
  if (!tactical || typeof tactical !== "object") return "";
  const ctx = lethalSearchContext(boardSnapshot, tactical);
  const hp = Math.max(0, num(ctx.oppHp));
  if (!hp) return "";
  const face = Math.max(0, num(tactical.boardFaceDamage));
  const hand = Math.max(0, num(tactical.handAndPowerDamage));
  const heraldGain = computeBestHeraldFaceGain(boardSnapshot, cardTextIndex);
  const extraHerald = Math.max(0, heraldGain - Math.max(0, num(tactical.heraldFaceGain)));
  const total = Math.max(num(tactical.maxTotalDamage), face + hand) + extraHerald;
  const gap = Math.max(0, hp - total);
  // D93 双向算术：上面是我方斩杀，这里补敌方下回合反打。
  // 致死判定用「明面」boardAtk（incoming 含手牌爆发缓冲，不能当明面用）。
  const me = (boardSnapshot && boardSnapshot.me) || {};
  const opp = (boardSnapshot && boardSnapshot.opp) || {};
  const myHp = Math.max(0, num(me.hp) + num(me.armor));
  const threat = oppIncomingThreat({
    myMinions: me.minions,
    oppMinions: opp.minions,
    myHp,
    oppWeaponAtk: opp.weapon && opp.weapon.atk,
    oppHandCount: opp.handCount,
    oppSpeed: "",
  });
  const def = threat.lethal
    ? ` · 敌方明面${threat.boardAtk}≥我血甲${myHp}${threat.wallHolds ? "" : "，墙挡不住多频率"}`
    : ` · 敌方明面${threat.boardAtk}伤(潜在${threat.incoming})/我血甲${myHp}`;
  const heraldTag = heraldGain > 0 ? `(含兆示+${heraldGain}攻)` : "";
  const text =
    `我方场攻${Math.max(0, num(ctx.boardAtk))}(可打脸${face})` +
    ` · 明面总伤${total}${heraldTag}/敌${hp}血${gap > 0 ? `，差${gap}` : "，已够看能否过墙"}` +
    ` · 嘲讽${Math.max(0, num(ctx.taunts))}${def}`;
  return clip(text, MAX_ARITH_CHARS);
}

/** 本地白吃参考：复用 boardTrades 现成结论，最多 2 条，无解则整行不出现。 */
function tradeHintLine(boardSnapshot) {
  const me = (boardSnapshot && boardSnapshot.me) || {};
  const opp = (boardSnapshot && boardSnapshot.opp) || {};
  const attackers = (Array.isArray(me.minions) ? me.minions : [])
    .filter((m) => m && num(m.rem) > 0 && num(m.atk) > 0)
    .map((m) => ({
      ...m,
      shield: Boolean(m.divineShield || m.shield),
      canHitFace: m.canHitFace !== false,
    }));
  const { tradeSteps } = suggestBoardTrades(attackers, opp.minions, null);
  if (!Array.isArray(tradeSteps) || !tradeSteps.length) return "";
  return clip(`本地白吃参考：${tradeSteps.slice(0, 2).join("；")}`, MAX_ARITH_CHARS);
}

function cardEffect(card, cardTextIndex) {
  return formatCardFullEffect(String((card && card.cardId) || ""), cardTextIndex, "", MAX_EFFECT_CHARS);
}

function handText(snap, cardTextIndex) {
  const hand = (snap.me && snap.me.hand) || [];
  const coins = hand.filter((c) => c && c.isCoin).length;
  const avail = num(snap.mana && snap.mana.avail) + coins;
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
        const name = c && c.name ? c.name : "手牌";
        if (!needsFullText(c, avail, cardTextIndex)) return `${name}(id=${c && c.id},${costTxt},${type})`;
        const effect = cardEffect(c, cardTextIndex);
        const flags = [c && c.charge ? "冲锋" : "", c && c.rush ? "突袭" : "", c && c.isCoin ? "硬币" : ""]
          .filter(Boolean)
          .join("/");
        return `${name}(id=${c && c.id},${costTxt},${type}${flags ? `,${flags}` : ""}${effect ? `,${effect}` : ""})`;
      })
      .join("; ") || "空"
  );
}

function minionText(list, includeRem, cardTextIndex = null, heraldBonus = 1) {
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
      const isSoldier =
        (m && normalizeCardId(m.cardId).toUpperCase() === HERALD_SOLDIER_ID) ||
        (m && m.name === HERALD_SOLDIER_NAME);
      const liveBonus = Math.max(1, num(m && m.scriptDataNum1) || heraldBonus || 1);
      const rawEff = stripMinionRedundant(
        formatCardFullEffect(m && m.cardId, cardTextIndex, "", MAX_EFFECT_CHARS),
        m
      );
      const eff = isSoldier
        ? `相邻随从+${liveBonus}攻`
        : rawEff;
      return `${m && m.name ? m.name : "随从"}(id=${m && m.id},${m && m.atk || 0}/${m && m.hp || 0}${rem}${tags ? `,${tags}` : ""}${eff ? `,${eff}` : ""})`;
    })
    .join("; ");
}

module.exports = {
  clip,
  omenLine,
  hasCoinInHand,
  arithmeticLine,
  tradeHintLine,
  handText,
  minionText,
};
