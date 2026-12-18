"use strict";

// 局内实时保命防线：把赛后漏防检测前移到当前回合的明牌叫杀评估。
const openCardDb = require("./openCardDb");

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

function unitHp(m) {
  if (!m || typeof m !== "object") return 0;
  if (m.hp != null) return Math.max(0, num(m.hp));
  if (m.health != null) return Math.max(0, num(m.health) - num(m.damage));
  return 0;
}

function isDead(m) {
  if (!m || typeof m !== "object" || m.dead === true) return true;
  if (m.hp != null && num(m.hp) <= 0) return true;
  if (m.hp == null && m.health != null && unitHp(m) <= 0) return true;
  return false;
}

function attackerHit(m) {
  if (isDead(m) || m.frozen || m.dormant || m.cantAttack) return 0;
  const atk = unitAtk(m);
  if (atk <= 0) return 0;
  if (m.megaWindfury || num(m.windfury) >= 3) return atk * 4;
  if (m.windfury) return atk * 2;
  return atk;
}

function collectDefenseHints(me, snap, db) {
  const mana = me.mana && typeof me.mana === "object" ? me.mana : snap.mana && typeof snap.mana === "object" ? snap.mana : {};
  const avail = Math.max(0, num(mana.avail != null ? mana.avail : mana.available));
  const src = db && typeof db.getCardMeta === "function" ? db : openCardDb;
  const hints = [];
  for (const card of arr(me.hand)) {
    if (!card || typeof card !== "object") continue;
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
    if (!Number.isFinite(cost) || cost > avail) continue;
    const text = plainText(meta && meta.text);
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
    const hpRaw = me.hp != null ? me.hp : me.health;
    const myEhp = num(hpRaw) + num(me.armor);
    if (myEhp <= 0) return Object.assign(defaultResult(), { myEhp: Math.max(0, myEhp) });

    const opp = snap.opp && typeof snap.opp === "object" ? snap.opp : {};
    let incomingDamage = 0;
    let minHit = Infinity;
    for (const m of arr(opp.minions)) {
      const hit = attackerHit(m);
      if (!hit) continue;
      incomingDamage += hit;
      const base = unitAtk(m);
      if (base > 0 && base < minHit) minHit = base;
    }
    let heroHit = 0;
    if (!opp.frozen) {
      heroHit += Math.max(0, num(opp.atk != null ? opp.atk : opp.attack));
      const w = opp.weapon && typeof opp.weapon === "object" ? opp.weapon : null;
      if (w) {
        const dur = w.durability != null ? num(w.durability) : 1;
        if (dur > 0) heroHit += Math.max(0, num(w.atk != null ? w.atk : w.attack));
      }
    }
    incomingDamage += heroHit;
    if (heroHit > 0 && heroHit < minHit) minHit = heroHit;
    const shieldHit = Number.isFinite(minHit) ? minHit : 0;

    let tauntAbsorb = 0;
    for (const m of arr(me.minions)) {
      if (isDead(m) || !m.taunt || m.stealth || m.dormant) continue;
      tauntAbsorb += unitHp(m);
      if (m.shield || m.divineShield) tauntAbsorb += shieldHit;
    }

    const o = opts && typeof opts === "object" ? opts : {};
    const defenseHints = collectDefenseHints(me, snap, o.db || null);
    const isThreatened = incomingDamage > 0 && incomingDamage - tauntAbsorb >= myEhp;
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

module.exports = { assessSurvivalThreat };
