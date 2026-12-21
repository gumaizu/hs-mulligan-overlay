"use strict";

/**
 * 二段斩杀（两回合叫杀）确定性估算：纯 Node，零 Electron / IO。
 *
 * 模型：本回合 + 下回合贪心排期（直伤法术 / 冲锋 / 英雄技能 / 武器），
 * 敌方嘲讽先用最小必要场攻抵扣再算打脸；武器耐久跨回合每回合最多 1 刀。
 * 双档对比：idealTwoTurn（完整存活）vs safeTwoTurn（扣我方最高攻 1 怪，模拟对手单解）。
 */

const DMG_CN_RE = /造成\s*(\d+)\s*点伤害/;
const DMG_EN_RE = /Deal\s+(\d+)\s+damage/i;
const RANGE_GAP = 6;

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function aliveMinion(m) {
  if (!m || typeof m !== "object") return false;
  const hp = m.hp != null ? num(m.hp, 1) : m.rem != null ? num(m.rem, 1) : 1;
  return hp > 0;
}

function canAttackNow(m) {
  if (typeof m.canAttack === "boolean") return m.canAttack;
  return num(m.rem, 1) > 0;
}

function getMeta(card, cardTextIndex, db) {
  if (!card) return null;
  const id = String(card.cardId || card.id || "");
  let idx = null;
  if (id && cardTextIndex) {
    if (typeof cardTextIndex.get === "function") idx = cardTextIndex.get(id);
    else if (typeof cardTextIndex === "object") idx = cardTextIndex[id];
  }
  let dbm = null;
  if (id && db && typeof db.getCardMeta === "function") {
    try {
      dbm = db.getCardMeta(id);
    } catch {
      dbm = null;
    }
  }
  const arr = Array.isArray(idx) ? idx : null;
  const rawType = card.type || (dbm && dbm.type) || "";
  const costRaw =
    card.cost != null ? card.cost : arr && arr[1] != null ? arr[1] : dbm ? dbm.cost : NaN;
  const atkRaw =
    card.attack != null
      ? card.attack
      : card.atk != null
        ? card.atk
        : dbm && dbm.attack != null
          ? dbm.attack
          : dbm && dbm.atk;
  return {
    name: card.name || (arr && arr[0]) || (dbm && dbm.name) || "",
    type: String(rawType).toUpperCase(),
    cost: Number(costRaw),
    text: String(card.text || (arr && arr[2]) || (dbm && dbm.text) || ""),
    attack: num(atkRaw, 0),
    mechanics: Array.isArray(card.mechanics) ? card.mechanics : [],
  };
}

function isSpell(meta) {
  const t = meta.type || "";
  return t === "S" || t === "SPELL" || t === "法术" || t.startsWith("SPELL");
}

function isCharge(meta, card) {
  const mech = (meta.mechanics || []).map((x) => String(x).toUpperCase());
  if (mech.includes("CHARGE")) return true;
  if (card && Array.isArray(card.mechanics) && card.mechanics.includes("CHARGE")) return true;
  return /冲锋|Charge/i.test(meta.text || "");
}

/** 手牌直伤法术对脸伤害（法强加成；排除随机分配 / 仅随从 / 仅友方）。 */
function spellFaceDamage(meta, spellPower) {
  if (!meta || !isSpell(meta)) return 0;
  const text = meta.text || "";
  if (!text) return 0;
  const m = DMG_CN_RE.exec(text) || DMG_EN_RE.exec(text);
  if (!m) return 0;
  if (/随机/.test(text)) return 0;
  const minionOnly = /所有随从|一个随从|一个敌方随从|一个友方随从/.test(text);
  if (minionOnly && !/敌方英雄|所有敌人|所有敌方角色/.test(text)) return 0;
  const base = Number(m[1]) || 0;
  return base > 0 ? base + Math.max(0, num(spellPower)) : 0;
}

/** 最小必要场攻抵扣：找攻击力子集和 >= need 的最小和。 */
function minCover(atks, need) {
  const total = atks.reduce((s, a) => s + a, 0);
  if (need <= 0) return { used: 0, cleared: true, total };
  if (total < need) return { used: total, cleared: false, total };
  const n = Math.min(atks.length, 12);
  let best = Infinity;
  for (let mask = 1; mask < 1 << n; mask++) {
    let s = 0;
    for (let i = 0; i < n; i++) if (mask & (1 << i)) s += atks[i];
    if (s >= need && s < best) best = s;
  }
  if (!Number.isFinite(best)) return { used: total, cleared: total >= need, total };
  return { used: best, cleared: true, total };
}

function extractDeck(myDeck) {
  if (!myDeck) return [];
  const list = Array.isArray(myDeck)
    ? myDeck
    : Array.isArray(myDeck.cards)
      ? myDeck.cards
      : Array.isArray(myDeck.remaining)
        ? myDeck.remaining
        : [];
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== "object") continue;
    const cardId = c.cardId || c.id || "";
    const remain = num(
      c.remain != null
        ? c.remain
        : c.remaining != null
          ? c.remaining
          : c.remainCopies != null
            ? c.remainCopies
            : c.count,
      0
    );
    if (cardId && remain > 0) out.push({ cardId, remain });
  }
  return out;
}

/** 单次模拟：removedAtkMinion=true 时扣除我方最高攻 1 怪。 */
function simulate(snap, opts, removedAtkMinion) {
  const { myDeck, db, cardTextIndex } = opts || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const manaNow = Math.max(0, num(snap.mana && snap.mana.avail));
  const manaNext = Math.min(10, Math.max(0, num(snap.mana && snap.mana.max)) + 1);
  const spellPower = Math.max(0, num(me.spellPower != null ? me.spellPower : me.spellDamage));

  const myMinions = ((Array.isArray(me.minions) && me.minions) || [])
    .filter((m) => aliveMinion(m) && num(m.atk) > 0)
    .map((m) => ({ atk: num(m.atk), canNow: canAttackNow(m) }));
  if (removedAtkMinion && myMinions.length) {
    let idx = 0;
    for (let i = 1; i < myMinions.length; i++) if (myMinions[i].atk > myMinions[idx].atk) idx = i;
    myMinions.splice(idx, 1);
  }

  const oppTaunts = ((Array.isArray(opp.minions) && opp.minions) || []).filter(
    (m) => m && (m.taunt || m.isTaunt) && aliveMinion(m)
  );
  let tauntHp = oppTaunts.reduce(
    (s, m) => s + Math.max(0, num(m.hp != null ? m.hp : m.rem)),
    0
  );

  const weapon = me.weapon || null;
  const weaponAtk = weapon ? num(weapon.atk != null ? weapon.atk : weapon.attack) : 0;
  const weaponDur = weapon
    ? Math.max(0, num(weapon.durability != null ? weapon.durability : weapon.rem))
    : 0;
  const heroCanNow = me.canAttack !== false && num(me.rem, 1) > 0;
  const heroAtk = weapon ? (weaponDur > 0 ? weaponAtk : 0) : num(me.atk);

  const hand = Array.isArray(me.hand) ? me.hand.filter(Boolean) : [];
  const pool = [];
  for (const c of hand) {
    const meta = getMeta(c, cardTextIndex, db);
    if (!meta) continue;
    if (!Number.isFinite(meta.cost) || meta.cost < 0) continue;
    const sd = spellFaceDamage(meta, spellPower);
    if (sd > 0) {
      pool.push({ kind: "spell", cost: meta.cost, dmg: sd });
      continue;
    }
    if (isCharge(meta, c) && meta.attack > 0) {
      pool.push({ kind: "charge", cost: meta.cost, dmg: meta.attack, nextAtk: meta.attack });
    }
  }

  const hp = me.heroPower || null;
  let hpCost = 0;
  let hpDmg = 0;
  let hpReadyNow = false;
  if (hp) {
    const hpMeta = getMeta(hp, cardTextIndex, db);
    const text = String(hp.text || (hpMeta && hpMeta.text) || "");
    const hm = DMG_CN_RE.exec(text) || DMG_EN_RE.exec(text);
    if (hm && !/随机/.test(text) && !/一个随从|所有随从/.test(text)) {
      hpDmg = Number(hm[1]) || 0;
      hpCost = Math.max(0, num(hp.cost != null ? hp.cost : hpMeta && hpMeta.cost, 2));
      hpReadyNow = hp.ready !== false;
    }
  }

  const playTurn = (mana, items) => {
    const order = items
      .map((_, i) => i)
      .sort((a, b) => items[b].dmg - items[a].dmg || items[a].cost - items[b].cost);
    const picked = [];
    let left = mana;
    let dmg = 0;
    for (const i of order) {
      const it = items[i];
      if (it.cost <= left) {
        left -= it.cost;
        dmg += it.dmg;
        picked.push(it);
      }
    }
    return { dmg, picked };
  };

  // ── 回合 1：场攻过墙 + 手牌贪心 + 武器/英雄一刀 ──
  const atk1 = myMinions.filter((m) => m.canNow).map((m) => m.atk);
  if (heroAtk > 0 && heroCanNow) atk1.push(heroAtk);
  const cover1 = minCover(atk1, tauntHp);
  const boardFace1 = cover1.cleared ? cover1.total - cover1.used : 0;
  tauntHp = cover1.cleared ? 0 : Math.max(0, tauntHp - cover1.total);
  const swing1 = weapon && heroCanNow && weaponDur > 0 ? 1 : 0;

  const items1 = pool.slice();
  if (hpDmg > 0 && hpReadyNow) items1.push({ kind: "hp", cost: hpCost, dmg: hpDmg });
  const t1 = playTurn(manaNow, items1);
  const usedPool = new Set(t1.picked.map((p) => pool.indexOf(p)).filter((i) => i >= 0));
  const chargeNextAtk = t1.picked
    .filter((p) => p.kind === "charge")
    .reduce((s, p) => s + p.nextAtk, 0);
  const dmgThisTurn = boardFace1 + t1.dmg;

  // ── 回合 2：存活随从全刷新 + 回合1冲锋怪 + 剩余耐久武器 ──
  const atk2 = myMinions.map((m) => m.atk);
  if (chargeNextAtk > 0) atk2.push(chargeNextAtk);
  const heroCanNext = weapon ? weaponDur - swing1 > 0 : heroAtk > 0;
  if (heroAtk > 0 && heroCanNext) atk2.push(heroAtk);
  const cover2 = minCover(atk2, tauntHp);
  const boardFace2 = cover2.cleared ? cover2.total - cover2.used : 0;

  const items2 = pool.filter((_, i) => !usedPool.has(i));
  if (hpDmg > 0) items2.push({ kind: "hp", cost: hpCost, dmg: hpDmg });
  const t2 = playTurn(manaNext, items2);
  const dmgNext = boardFace2 + t2.dmg;

  return { total: dmgThisTurn + dmgNext, thisTurn: dmgThisTurn, next: dmgNext };
}

function analyzeTwoTurnLethal(boardSnapshot, opts = {}) {
  const snap = boardSnapshot;
  if (!snap || !snap.active || !snap.isMyTurn) return null;
  const tactical = opts.tactical || null;
  if (tactical && (tactical.hasLethal || tactical.isLethal)) return null;
  const opp = snap.opp || {};
  const effOppHp =
    Math.max(0, num(opp.hp) - num(opp.damage)) + Math.max(0, num(opp.armor));
  if (effOppHp <= 0) return null;

  const { myDeck, db, cardTextIndex } = opts;
  const ideal = simulate(snap, opts, false);
  const hasMinion = ((Array.isArray(snap.me && snap.me.minions) && snap.me.minions) || []).some(
    (m) => aliveMinion(m) && num(m.atk) > 0
  );
  const safe = hasMinion ? simulate(snap, opts, true) : ideal;

  if (ideal.total < effOppHp - RANGE_GAP) return null;

  const entries = extractDeck(myDeck);
  let deckTotal = 0;
  let outs = 0;
  for (const e of entries) {
    deckTotal += e.remain;
    const meta = getMeta({ cardId: e.cardId }, cardTextIndex, db);
    if (!meta) continue;
    if (spellFaceDamage(meta, 0) > 0 || (isCharge(meta, null) && meta.attack > 0)) {
      outs += e.remain;
    }
  }
  const deckTrusted = deckTotal > 0;
  const pct = deckTrusted ? Math.min(100, Math.round((100 * outs) / deckTotal)) : 0;

  return {
    effOppHp,
    leftHp: Math.max(0, effOppHp - safe.thisTurn),
    idealThisTurn: ideal.thisTurn,
    safeThisTurn: safe.thisTurn,
    idealTwoTurn: ideal.total,
    safeTwoTurn: safe.total,
    outs,
    pct,
    deckTrusted,
  };
}

function buildTwoTurnLethalLine(boardSnapshot, opts = {}, maxChars = 72) {
  const r = analyzeTwoTurnLethal(boardSnapshot, opts);
  if (!r) return "";
  let line = "";
  if (r.safeTwoTurn >= r.effOppHp) {
    line = `【二段斩杀】稳叫杀:本回合压至${r.leftHp}血，下回合保底${r.safeTwoTurn}(溢${r.safeTwoTurn - r.effOppHp}，已扣最高攻1怪)`;
  } else if (r.idealTwoTurn >= r.effOppHp) {
    line = `【二段斩杀】可叫杀(怕单解/奶):理想总伤${r.idealTwoTurn}/保底${r.safeTwoTurn} vs 敌${r.effOppHp}`;
  } else if (r.idealTwoTurn >= r.effOppHp - RANGE_GAP && r.deckTrusted) {
    line = `【二段斩杀】差${r.effOppHp - r.idealTwoTurn}血(理想总伤${r.idealTwoTurn} vs 敌${r.effOppHp})${
      r.outs > 0 ? `；牌库直伤${r.outs}张(${r.pct}%)` : ""
    }`;
  }
  if (!line) return "";
  const cap = Math.max(8, num(maxChars, 72));
  return line.length <= cap ? line : `${line.slice(0, cap - 1)}…`;
}

module.exports = {
  analyzeTwoTurnLethal,
  buildTwoTurnLethalLine,
  spellFaceDamage,
  isCharge,
  minCover,
  getMeta,
};
