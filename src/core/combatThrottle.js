"use strict";

/**
 * 回合内纯攻击动作节流判定（纯 Node，零 Electron）。
 * 当局面变化仅来自「我方攻击」（手牌、法力、新抽牌、敌嘲讽均未改变且未出现新斩杀）时，
 * 跳过重复的云端规划请求，只做本地步骤刷新。
 */

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function buildCombatStateDigest(boardSnapshot, tactical = null) {
  const snap = boardSnapshot || {};
  if (!snap.active || !snap.isMyTurn) return null;
  const me = snap.me || {};
  const opp = snap.opp || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const handKey = hand
    .map((c) => `${c.id != null ? c.id : ""}:${c.cardId || c.name || ""}:${c.cost != null ? c.cost : "?"}`)
    .sort()
    .join("|");
  const myMinions = Array.isArray(me.minions) ? me.minions : [];
  const oppMinions = Array.isArray(opp.minions) ? opp.minions : [];
  const oppMap = new Map();
  let oppHpSum = 0;
  for (const m of oppMinions) {
    if (!m) continue;
    const hp = m.hp != null ? num(m.hp) : Math.max(0, num(m.health) - num(m.damage));
    if (hp <= 0) continue;
    oppHpSum += hp;
    const key = m.id != null ? String(m.id) : `${m.cardId || m.name}:${oppMap.size}`;
    oppMap.set(key, { cardId: String(m.cardId || m.name || ""), taunt: Boolean(m.taunt), hp });
  }
  const myRemSum = myMinions.reduce((sum, m) => sum + Math.max(0, num(m && m.rem)), 0);
  const myHeroRem = Math.max(0, num(me.rem));
  return {
    turn: num(snap.turn),
    manaAvail: num(snap.mana && snap.mana.avail),
    handKey,
    hasLethal: Boolean(tactical && tactical.hasLethal),
    oppHeroHp: num(opp.hp) + num(opp.armor),
    oppHpSum,
    oppMinions: oppMap,
    myMinionsCount: myMinions.length,
    myRemSum,
    myHeroRem,
  };
}

function isPureAttackTransition(prev, next) {
  if (!prev || !next) return false;
  if (prev.turn !== next.turn) return false;
  if (prev.manaAvail !== next.manaAvail) return false;
  if (prev.handKey !== next.handKey) return false;
  if (next.hasLethal && !prev.hasLethal) return false;
  // 攻击不会凭空让我方增加新随从（亡语召出己方怪除外，此时应重算）
  if (next.myMinionsCount > prev.myMinionsCount) return false;
  // 敌方出现任何新随从 id（亡语/复生/召唤）或原有随从新获嘲讽 → 必须重算
  for (const [id, cur] of next.oppMinions.entries()) {
    const old = prev.oppMinions.get(id);
    if (!old) return false;
    if (cur.taunt && !old.taunt) return false;
  }
  const remDropped = next.myRemSum < prev.myRemSum || next.myHeroRem < prev.myHeroRem;
  const oppDamaged =
    next.oppHeroHp < prev.oppHeroHp ||
    next.oppHpSum < prev.oppHpSum ||
    next.oppMinions.size < prev.oppMinions.size;
  return remDropped || oppDamaged;
}

module.exports = {
  buildCombatStateDigest,
  isPureAttackTransition,
};
