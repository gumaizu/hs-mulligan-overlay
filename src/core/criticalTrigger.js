"use strict";

const { CRITICAL_HP } = require("./constants");
const { getCardEffectText } = require("./cardTextIndex");

/**
 * D87：决胜档入口判定。
 *
 * 只回答一个问题：这次出牌值不值得把 D83 的「本地候选 + 云端裁判」升级成
 * 「云端自由规划 + 本地校验」。必杀 / 简单回合永远不进决胜档——本地已经给
 * 出确定答案，再等云端 7 秒只会拖慢悬浮窗。
 *
 * 两类依据：
 *   ① D86 留下的 `critical_triggers`（如「对手到5费」「我方≤15血」）；
 *   ② 通用高危局面（残血、近似跨回合斩杀、大回合多牌分歧、防清场博弈）。
 */

const LOW_HP_TRIGGER = CRITICAL_HP;
const NEAR_LETHAL_RATIO = 0.6;
// D94：决胜档费用门槛 7→5；D95 一度降到 1；D96 实战 8 回合触发 6 次但全数
// stale/timeout（累计白等 40.9s），其中 T3(1费)/T4(4费) 两次纯属低价值等待。
// 回调到 5：过滤 1~4 费的无效请求，真正的闸仍是 `hasRealChoice`；
// 残血 / 跨回合斩杀 / 防清场 / mulligan 自定义触发器都不吃这个门槛。
const BIG_TURN_MANA = 5;
const BIG_TURN_PLAYABLE = 2;
const CROWD_BOARD_COUNT = 3;
const CROWD_AOE_MANA = 5;

function n(value, fallback = 0) {
  const v = Number(value);
  return Number.isFinite(v) ? v : fallback;
}

function hpOf(unit) {
  const h = unit || {};
  return Math.max(0, n(h.hp != null ? h.hp : h.health, 30) + n(h.armor, 0));
}

function nextOppMana(snap) {
  const mana = (snap && snap.mana) || {};
  const opp = (snap && snap.opp) || {};
  const cur = n(mana.oppMax != null ? mana.oppMax : opp.max, 0);
  return Math.min(10, cur + 1);
}

function playableCount(snap) {
  const me = (snap && snap.me) || {};
  const avail = n((snap && snap.mana && snap.mana.avail) || (me.mana && me.mana.avail), 0);
  return (Array.isArray(me.hand) ? me.hand : []).filter(
    (c) => c && n(c.cost, 99) <= avail
  ).length;
}

/**
 * D86 自然语言触发器的兜底匹配。看不懂的字符串不猜、不误触；只看三种
 * 能可靠映射成盘面事实的模式：对手到费、我方血量、斩杀 / 清场关键词。
 */
function matchCustomTrigger(trigger, facts) {
  const s = String(trigger == null ? "" : trigger).replace(/\s+/g, "");
  if (!s) return false;

  const mana =
    s.match(/(?:对手|敌方)[^0-9]{0,8}(\d+)(?:[-~～至到]\d+)?费/) ||
    s.match(/(\d+)(?:[-~～至到]\d+)?费[^，。；]{0,6}(?:对手|敌方)/);
  if (mana && facts.oppNextMana >= n(mana[1], 99)) return true;

  const hp =
    s.match(/(?:我方|我)[^0-9]{0,10}?(?:≤|<=|低于)?(\d+)(?:点)?(?:血|HP)/i) ||
    s.match(/血量[^0-9]{0,4}(?:≤|<=|低于)?(\d+)/i);
  if (hp && facts.myHp <= n(hp[1], -1)) return true;

  if (/斩杀|叫杀|组件|组合技|otk/i.test(s) && facts.nearLethal) return true;
  if (/清场|群解|aoe|防展开/i.test(s) && facts.aoeThreat) return true;
  return false;
}

/**
 * 返回命中原因数组；空数组 = 不进决胜档。测试直接读原因，生产只看 length。
 */
function hasColossalOrHeroPlayable(snap, avail, cardTextIndex = null) {
  const hand = (snap && snap.me && snap.me.hand) || [];
  return hand.some((c) => {
    if (!c || n(c.cost, 99) > avail) return false;
    const t = String(c.type || c.cardType || "").toUpperCase();
    if (t === "H" || t === "HERO") return true;
    const txt = String(c.text || "") || getCardEffectText(String(c.cardId || ""), cardTextIndex);
    return /巨型\+/.test(txt);
  });
}

function criticalReasons({
  boardSnapshot = null,
  gamePlan = null,
  tactical = null,
  handRead = null,
  lineCompare = null,
  cardTextIndex = null,
} = {}) {
  const snap = boardSnapshot;
  if (!snap || !snap.active || !snap.isMyTurn) return [];
  if (tactical && tactical.hasLethal === true) return [];
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const playable = playableCount(snap);
  if (playable <= 0) return [];

  const myHp = hpOf(me);
  const oppHp = hpOf(opp);
  const oppNextMana = nextOppMana(snap);
  const manaNow = n(mana.avail != null ? mana.avail : me.mana && me.mana.avail, 0);
  const myBoardCount = (Array.isArray(me.minions) ? me.minions : []).length;
  const maxDamage = n(tactical && tactical.maxTotalDamage, 0);
  const nearLethal = maxDamage > 0 && maxDamage >= oppHp * NEAR_LETHAL_RATIO;
  const aoeThreat = Boolean(
    (handRead && handRead.expectAoeThreat) ||
      (oppNextMana >= CROWD_AOE_MANA && myBoardCount >= CROWD_BOARD_COUNT)
  );
  const hasRealChoice = Boolean(
    (lineCompare && lineCompare.alternative) ||
      (manaNow >= 6 && (playable >= 4 || hasColossalOrHeroPlayable(snap, manaNow, cardTextIndex)))
  );
  const facts = { myHp, oppHp, oppNextMana, nearLethal, aoeThreat };

  const reasons = [];
  const triggers =
    (gamePlan && Array.isArray(gamePlan.triggers) ? gamePlan.triggers : []) ||
    (Array.isArray(gamePlan) ? gamePlan : []);
  for (const trigger of triggers) {
    if (matchCustomTrigger(trigger, facts)) {
      reasons.push(`触发器：${trigger}`);
      break;
    }
  }

  if (myHp <= LOW_HP_TRIGGER) reasons.push(`残血：我方有效血量${myHp}`);
  if (oppHp <= LOW_HP_TRIGGER && nearLethal) reasons.push(`跨回合斩杀：敌方${oppHp}血`);
  if (manaNow >= BIG_TURN_MANA && playable >= BIG_TURN_PLAYABLE && hasRealChoice) {
    reasons.push(`大回合分歧：${manaNow}费${playable}张可打`);
  }
  if (aoeThreat && myBoardCount >= CROWD_BOARD_COUNT && hasRealChoice) {
    reasons.push("防清场博弈");
  }
  return reasons;
}

function isCriticalTurn(args) {
  return criticalReasons(args).length > 0;
}

module.exports = {
  LOW_HP_TRIGGER,
  NEAR_LETHAL_RATIO,
  BIG_TURN_MANA,
  BIG_TURN_PLAYABLE,
  CROWD_BOARD_COUNT,
  CROWD_AOE_MANA,
  criticalReasons,
  isCriticalTurn,
};
