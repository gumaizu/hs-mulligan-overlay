"use strict";

// 局内实时保命防线：把赛后漏防检测前移到当前回合的明牌叫杀评估。
const { solveTauntClear } = require("./lethalSolver");
const openCardDb = require("./openCardDb");
const { hpOf, isAlive, hasShield, isActiveTaunt, attackCount, canUnitAttackNow } = require("./unitState");

const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const clean = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s+/g, " ").trim();
const plainText = (v) =>
  clean(String(v == null ? "" : v).replace(/<[^>]*>/g, "").replace(/\$/g, "").replace(/[\r\n]+/g, " "));
const DEF_RE = /嘲讽|恢复|护甲|吸血|冻结|消灭|对所有|所有敌方|所有随从|随机分配|横扫|清场|AOE/i;

const defaultResult = () => ({
  isThreatened: false,
  incomingDamage: 0,
  myEhp: 0,
  tauntAbsorb: 0,
  defenseHints: [],
  summary: "",
});

function unitAtk(m) {
  return Math.max(0, num(m && (m.atk != null ? m.atk : m.attack)));
}

// 对手下回合会刷新攻击次数。英雄面板可能已含武器攻击，取较大值。
function visibleDamage(me, opp, weaponFallback = 0) {
  const attackers = [];
  for (const m of arr(opp.minions)) {
    if (!isAlive(m) || !canUnitAttackNow({ ...m, exhausted: false, canAttack: true })) continue;
    attackers.push({ ...m, hp: hpOf(m), atk: unitAtk(m), rem: attackCount(m),
      canHitFace: !m.cantAttackHeroes, shield: hasShield(m) });
  }
  const w = opp.weapon;
  const weapon = w ? (w.durability == null || num(w.durability) > 0 ? unitAtk(w) : 0) : num(weaponFallback);
  const atk = Math.max(unitAtk(opp), weapon);
  if (atk && !opp.frozen && !opp.cantAttack) {
    attackers.push({ isHero: true, hp: hpOf(opp, 30) + num(opp.armor), atk, rem: 1,
      canHitFace: !opp.cantAttackHeroes, shield: Boolean(opp.immune) });
  }
  const incomingDamage = attackers.reduce((s, a) => s + (a.canHitFace ? a.atk * a.rem : 0), 0);
  const minHit = attackers.length ? Math.min(...attackers.map((a) => a.atk)) : 0;
  const walls = arr(me.minions).filter((m) => isAlive(m) && isActiveTaunt(m) && !m.immune)
    .map((m) => ({ ...m, hp: hpOf(m), shield: hasShield(m) }));
  // 保留原来的墙血量指标，实际能否打脸按整次攻击、盾和复生结算。
  const tauntAbsorb = walls.reduce((s, m) => s + m.hp + (m.shield ? minHit : 0) + (m.reborn ? 1 : 0), 0);
  const faceDamage = me.immune ? 0 : walls.length ? solveTauntClear(attackers, walls).faceDamage : incomingDamage;
  return { incomingDamage, tauntAbsorb, faceDamage };
}

function collectDefenseHints(me, snap, db) {
  const mana = me.mana && typeof me.mana === "object" ? me.mana : snap.mana && typeof snap.mana === "object" ? snap.mana : {};
  const avail = Math.max(0, num(mana.avail != null ? mana.avail : mana.available));
  const src = db && typeof db.getCardMeta === "function" ? db : openCardDb;
  const hints = [];
  for (const card of arr(me.hand)) {
    if (!card || card.cantPlay || typeof card !== "object") continue;
    const cid = clean(card.cardId != null ? card.cardId : card.id);
    let meta = null;
    try {
      meta = cid ? src.getCardMeta(cid) : null;
    } catch (_) {
      meta = null;
    }
    const name = clean((meta && meta.name) || card.name || cid);
    if (!name || hints.includes(name)) continue;
    const rawCost = card.cost != null ? card.cost : meta && meta.cost;
    const cost = Number(rawCost);
    if (rawCost == null || !Number.isFinite(cost) || cost < 0 || cost > avail) continue;
    const text = plainText(card.text || (meta && meta.text));
    if (/亡语|为敌方英雄恢复/.test(text) && !card.taunt && !/嘲讽|战吼/.test(text)) continue;
    const mech = meta && Array.isArray(meta.mechanics) ? meta.mechanics.join(" ") : "";
    const useful = Boolean(card.taunt) || DEF_RE.test(text) || /TAUNT|LIFESTEAL|FREEZE/.test(mech);
    if (!useful) continue;
    hints.push(name);
    if (hints.length >= 3) break;
  }
  return hints;
}

function assessSurvivalThreat(state, opts = {}) {
  try {
    const snap =
      state && typeof state === "object"
        ? state.boardSnapshot && typeof state.boardSnapshot === "object"
          ? state.boardSnapshot
          : state
        : null;
    if (!snap) return defaultResult();
    const me = snap.me && typeof snap.me === "object" ? snap.me : {};
    const myEhp = hpOf(me) + num(me.armor);
    if (myEhp <= 0) return Object.assign(defaultResult(), { myEhp: Math.max(0, myEhp) });

    const opp = snap.opp && typeof snap.opp === "object" ? snap.opp : {};
    const { incomingDamage, tauntAbsorb, faceDamage } = visibleDamage(me, opp);
    const o = opts && typeof opts === "object" ? opts : {};
    const defenseHints = collectDefenseHints(me, snap, o.db || null);
    const isThreatened = faceDamage >= myEhp;
    let summary = "";
    if (isThreatened) {
      const hint = defenseHints.length
        ? `可用保命牌：${defenseHints.join("/")}。`
        : "手牌无低费保命牌，务必优先解场/架墙。";
      summary =
        `【明牌叫杀警戒】敌方明牌场攻${incomingDamage} >= 我方${myEhp}血，下回合将被直接斩杀！` +
        `必须优先解场/架墙/回血/冻结，严禁贪节奏或纯走脸。${hint}`;
    }
    return { isThreatened, incomingDamage, myEhp, tauntAbsorb, defenseHints, summary };
  } catch (_) {
    return defaultResult();
  }
}

module.exports = { assessSurvivalThreat, visibleDamage };
