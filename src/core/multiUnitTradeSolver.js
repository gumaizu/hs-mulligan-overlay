"use strict";
const defaultDb = require("./openCardDb");
const HIGH_ATK = 4;
const MAX_ATTACKERS = 3;
const AOE_RE = /对所有(敌方)?随从造成\s*(\d+)\s*点伤害/;
const num = (v, f = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : f;
};
const isSnap = (s) => Boolean(s && s.me && typeof s.me === "object" && s.opp && typeof s.opp === "object");
const unitHp = (u) =>
  !u ? 0 : u.hp != null ? Math.max(0, num(u.hp)) : Math.max(0, num(u.health) - num(u.damage));
const unitAtk = (u) => Math.max(0, num(u && u.atk));
function canAttackMinion(u) {
  if (!u || unitAtk(u) <= 0) return false;
  if (u.cantAttack || u.frozen || u.dormant) return false;
  if (u.rem != null) return num(u.rem) > 0;
  if (u.exhausted) return false;
  return !(num(u.numAttacksThisTurn) >= 1 && !(num(u.windfury) > 0 || u.megaWindfury));
}
const normUnit = (u, enemy) => {
  const o = {
    atk: unitAtk(u),
    hp: unitHp(u),
    shield: Boolean(u.divineShield || u.shield),
    poisonous: Boolean(u.poisonous),
  };
  if (enemy) {
    o.taunt = Boolean(u.taunt);
    o.reborn = Boolean(u.reborn);
  }
  return o;
};
function extract(state) {
  const snap = isSnap(state);
  const me = snap ? state.me : null;
  const opp = snap ? state.opp : null;
  const fr = (snap ? me.minions : state && state.friendlyMinions) || [];
  const en = (snap ? opp.minions : state && state.opponentMinions) || [];
  const hd = (snap ? me.hand : state && state.friendlyHand) || [];
  return {
    friends: (Array.isArray(fr) ? fr : []).filter(canAttackMinion).map((u) => normUnit(u, false)),
    enemies: (Array.isArray(en) ? en : []).map((u) => normUnit(u, true)).filter((e) => e.hp > 0),
    mana: snap ? num(state.mana && state.mana.avail) : num(state && state.availableMana),
    spellPower: snap
      ? num(me.spellPower != null ? me.spellPower : state.spellPower)
      : num(state && state.spellPower),
    hand: Array.isArray(hd) ? hd : [],
    isMyTurn: !state || state.isMyTurn !== false,
  };
}
const attackerDies = (a, t) =>
  !a.shield && t.atk > 0 && (t.poisonous || t.atk >= a.hp);
function simulate(seq, target) {
  let shield = target.shield;
  let hp = target.hp;
  let reborn = target.reborn ? 1 : 0;
  let alive = true;
  let deaths = 0;
  let overkill = 0;
  let used = 0;
  for (const a of seq) {
    if (!alive) break;
    used++;
    if (shield) shield = false;
    else if (a.poisonous) hp = 0;
    else {
      const next = hp - a.atk;
      if (next < 0) overkill += -next;
      hp = next;
    }
    if (hp <= 0) {
      if (reborn > 0) {
        reborn -= 1;
        hp = 1;
      } else alive = false;
    }
    if (attackerDies(a, target)) deaths++;
  }
  return { kills: !alive && used === seq.length, deaths, overkill };
}
const targetReachable = (t, enemies) =>
  !enemies.some((e) => e.taunt) || Boolean(t.taunt);
const fmtUnit = (a) => `${a.atk}/${a.hp}`;
function formatCoord(seq, target) {
  const who = target.taunt ? "嘲讽" : "高攻随从";
  if (target.shield) {
    const rest = seq.slice(1).map(fmtUnit).join("、");
    return `协同解场：先用 ${fmtUnit(seq[0])} 破圣盾 -> 再用 ${rest} 击杀 敌方${who}`;
  }
  return `协同解场：先用 ${seq.map(fmtUnit).join("、")} 击杀 敌方${who}`;
}
function solveCoordinatedKills(data) {
  const out = [];
  const { friends, enemies } = data;
  if (friends.length < 2) return out;
  for (const target of enemies) {
    if (!(target.taunt || target.atk >= HIGH_ATK)) continue;
    if (!targetReachable(target, enemies)) continue;
    if (friends.some((f) => simulate([f], target).kills)) continue;
    let best = null;
    const maxLen = Math.min(MAX_ATTACKERS, friends.length);
    const walk = (seq, usedIdx) => {
      if (seq.length >= 2) {
        const r = simulate(seq, target);
        if (r.kills) {
          const score =
            r.deaths * 1000 + r.overkill * 10 + (target.shield ? seq[0].atk : 0) + seq.length;
          if (!best || score < best.score) best = { score, seq: seq.slice() };
        }
      }
      if (seq.length >= maxLen) return;
      for (let i = 0; i < friends.length; i++) {
        if (usedIdx.has(i)) continue;
        usedIdx.add(i);
        seq.push(friends[i]);
        walk(seq, usedIdx);
        seq.pop();
        usedIdx.delete(i);
      }
    };
    walk([], new Set());
    if (best) {
      out.push({
        threat: target.atk * 1.5 + (target.taunt ? 3 : 0) + target.hp * 0.4,
        text: formatCoord(best.seq, target),
      });
    }
  }
  out.sort((a, b) => b.threat - a.threat);
  return out.map((x) => x.text);
}
function safeMeta(db, cardId) {
  try {
    return db && typeof db.getCardMeta === "function" ? db.getCardMeta(cardId) : null;
  } catch (_) {
    return null;
  }
}
function parseAoe(meta) {
  if (!meta) return null;
  if (meta.type && String(meta.type).toUpperCase() !== "SPELL") return null;
  const m = AOE_RE.exec(typeof meta.text === "string" ? meta.text : "");
  return m ? { base: num(m[2]), name: meta.name || "" } : null;
}
function cardCost(card, meta) {
  for (const v of [card && card.cost, card && card.lastKnownCost, meta && meta.cost]) {
    if (v != null && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}
function solveShieldAoe(data, db) {
  const out = [];
  if (!data.friends.length || !data.enemies.length || !data.hand.length) return out;
  for (const card of data.hand) {
    if (!card || typeof card !== "object") continue;
    const cardId = card.cardId || card.id;
    if (!cardId) continue;
    const meta = safeMeta(db, cardId);
    const aoe = parseAoe(meta);
    if (!aoe) continue;
    const cost = cardCost(card, meta);
    if (cost == null || cost > data.mana) continue;
    const dmg = aoe.base + data.spellPower;
    if (dmg <= 0) continue;
    const directKills = data.enemies.filter((e) => !e.shield && e.hp <= dmg).length;
    const targets = data.enemies.filter(
      (e) => e.shield && e.hp <= dmg && targetReachable(e, data.enemies)
    );
    if (!targets.length) continue;
    let best = null;
    for (const e of targets) {
      for (const a of data.friends) {
        const score = (attackerDies(a, e) ? 100 : 0) + a.atk * 10 + a.hp;
        if (!best || score < best.score) best = { score, a, e };
      }
    }
    if (best) {
      const spellName = (meta && meta.name) || card.name || card.entityName || "AOE法术";
      out.push({
        kills: directKills + 1,
        text: `破盾AOE：先用 ${fmtUnit(best.a)} 破 敌方${fmtUnit(best.e)} 圣盾 -> 再打 ${spellName}，共清 ${directKills + 1} 怪`,
      });
    }
  }
  out.sort((a, b) => b.kills - a.kills);
  return out.map((x) => x.text);
}
function suggestCoordinatedTrades(state, opts = {}) {
  try {
    if (!state || typeof state !== "object" || state.active === false) return [];
    const max = Math.max(0, Math.floor(num(opts && opts.maxSuggestions, 2)));
    if (max <= 0) return [];
    const data = extract(state);
    if (!data.isMyTurn) return [];
    const db = (opts && opts.db) || defaultDb;
    const s1 = solveCoordinatedKills(data);
    const s2 = solveShieldAoe(data, db);
    const merged = [s1[0], s2[0]].filter(Boolean);
    for (let i = 1; i < Math.max(s1.length, s2.length); i++) {
      if (s1[i]) merged.push(s1[i]);
      if (s2[i]) merged.push(s2[i]);
    }
    return [...new Set(merged)].slice(0, max);
  } catch (_) {
    return [];
  }
}
module.exports = { suggestCoordinatedTrades };
