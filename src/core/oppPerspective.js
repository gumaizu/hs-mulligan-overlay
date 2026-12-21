"use strict";
const { spellFaceDamage: sfd, isCharge: ic, minCover: mc, getMeta: gm } = require("./twoTurnLethal");
const { classify: cls, lookupMeta: lm, remainOf: ro } = require("./drawOdds");
const { parseTutorFilter: ptf, matchesFilter: mf } = require("./tutorPredictor");
const { getCardEffectText: gt } = require("./cardTextIndex");
const DEF = 90;

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const alive = (m) => {
  if (!m || typeof m !== "object" || m.dead === true) return false;
  const h = m.hp != null ? m.hp : m.rem != null ? m.rem : m.health != null ? m.health : 1;
  return num(h, 1) > 0;
};
const mech = (m) => {
  const r = m && (Array.isArray(m.mechanics) ? m.mechanics : Array.isArray(m.mech) ? m.mech : []);
  return r.map((x) => String(x || "").toUpperCase());
};
const dis = (m) => Boolean(m.frozen === true || m.isFrozen === true || m.sleeping === true || m.dormant === true || m.isDormant === true);
const wf = (m) => m.windfury === true || m.hasWindfury === true || mech(m).includes("WINDFURY");
const tn = (m) => m.taunt === true || m.isTaunt === true || mech(m).includes("TAUNT");

function hpDmg(o) {
  const ts = [o && o.heroClass, o && o.class, o && o.playerClass, o && o.className].filter((v) => v != null && v !== "").map((v) => String(v).toLowerCase());
  for (const t of ts) {
    if (/hunter|猎人|雷克萨|rexxar/.test(t)) return 2;
    if (/mage|法师|吉安娜|jaina/.test(t)) return 1;
  }
  return 0;
}

function poolOf(inf) {
  const cs = inf && Array.isArray(inf.remainingKeyCards) ? inf.remainingKeyCards : [];
  const out = [];
  for (const row of cs) {
    if (!row || typeof row !== "object") continue;
    const remain = ro(row);
    if (remain > 0) out.push({ row, remain });
  }
  return out;
}

function tauntHp(me) {
  let hp = 0;
  for (const m of Array.isArray(me && me.minions) ? me.minions : []) {
    if (!m || !tn(m) || !alive(m)) continue;
    const r = m.hp != null ? m.hp : m.rem != null ? m.rem : m.health;
    hp += Math.max(0, num(r));
  }
  return hp;
}

function visDmg(snap, tHp) {
  const opp = snap.opp || {}, atks = [];
  for (const m of Array.isArray(opp.minions) ? opp.minions : []) {
    if (!m || !alive(m) || dis(m)) continue;
    const a = num(m.atk != null ? m.atk : m.attack);
    if (a <= 0) continue;
    atks.push(a);
    if (wf(m)) atks.push(a);
  }
  const w = opp.weapon;
  if (w && typeof w === "object") {
    const d = num(w.durability != null ? w.durability : w.rem), a = num(w.atk != null ? w.atk : w.attack);
    if (d > 0 && a > 0) atks.push(a);
  }
  const c = mc(atks, tHp);
  return (c.cleared ? c.total - c.used : 0) + hpDmg(opp);
}

function infDmg(pool, nextMana, db, idx) {
  const miss = nextMana === null || nextMana === undefined || nextMana === "";
  const cap = miss ? 10 : Math.max(0, num(nextMana, 10));
  const cs = [];
  for (const { row, remain } of pool) {
    const meta = gm(row, idx, db);
    if (!meta) continue;
    const cost = Number.isFinite(meta.cost) ? meta.cost : num(row.cost, NaN);
    if (!Number.isFinite(cost) || cost < 0 || cost > cap) continue;
    const sd = sfd(meta, 0);
    const dmg = sd > 0 ? sd : ic(meta, row) && meta.attack > 0 ? meta.attack : 0;
    if (dmg <= 0) continue;
    const name = String(meta.name || row.name || row.cardId || "").trim();
    if (name) cs.push({ name, cost, dmg, remain });
  }
  cs.sort((a, b) => b.dmg - a.dmg || a.cost - b.cost);
  let mana = cap, dmg = 0, picked = 0;
  const names = [];
  for (const c of cs) {
    for (let k = 0; k < c.remain && picked < 2; k++) {
      if (c.cost > mana) break;
      mana -= c.cost;
      dmg += c.dmg;
      picked++;
      if (!names.includes(c.name)) names.push(c.name);
    }
    if (picked >= 2) break;
  }
  return { dmg, names };
}

function lethalLine(snap, pool, nextMana, db, idx, threat) {
  const me = snap.me || {};
  const myEff = Math.max(0, num(me.hp) - num(me.damage)) + Math.max(0, num(me.armor));
  if (myEff <= 0) return "";
  const tHp = tauntHp(me);
  let vis;
  if (typeof threat === "number" && Number.isFinite(threat)) vis = threat;
  else if (threat && typeof threat === "object" && threat.oppVisibleDmg != null && Number.isFinite(Number(threat.oppVisibleDmg))) vis = Number(threat.oppVisibleDmg);
  else vis = visDmg(snap, tHp);
  const inf = infDmg(pool, nextMana, db, idx);
  if (inf.dmg <= 0) return "";
  const total = vis + inf.dmg;
  if (total < myEff - 4) return "";
  const names = inf.names.slice(0, 2).join("/");
  const cmp = total >= myEff ? "≥" : `差${myEff - total}`;
  return `【敌推断斩杀】明面${vis}+推断直伤${inf.dmg}=${total}${cmp}我${myEff}${tHp > 0 ? `(墙${tHp})` : ""}(怕${names})`;
}

function outsLine(snap, pool, db, idx) {
  let poolRemain = 0;
  const cnt = { aoe: 0, direct: 0, removal: 0 };
  for (const { row, remain } of pool) {
    poolRemain += remain;
    const meta = lm(row, idx, db);
    if (!meta) continue;
    const h = cls(meta);
    if (h.aoe) cnt.aoe += remain;
    if (h.direct) cnt.direct += remain;
    if (h.removal) cnt.removal += remain;
  }
  const dk = Number(snap.opp && snap.opp.deckCount);
  const total = Number.isFinite(dk) && dk > 0 ? Math.floor(dk) : poolRemain;
  if (total <= 0) return "";
  const defs = [["AOE", cnt.aoe], ["直伤", cnt.direct], ["单解", cnt.removal]];
  const parts = [];
  for (const [label, n] of defs) {
    if (n <= 0) continue;
    parts.push(`${label}${n}张(${Math.round((n / total) * 100)}%)`);
    if (parts.length >= 2) break;
  }
  if (!parts.length) return "";
  const hc = Number(snap.opp && snap.opp.handCount);
  const many = Number.isFinite(hc) && hc >= 5 ? "·手牌多" : "";
  return `【敌推断Outs】余${total}|${parts.join("·")}${many}`;
}

function effText(row, meta, idx) {
  const id = String(row.cardId || row.id || "").trim();
  let txt = "";
  if (id) {
    try {
      const hit = gt(id, idx);
      if (typeof hit === "string") txt = hit;
      else if (Array.isArray(hit)) txt = String(hit[2] || "");
      else if (hit && typeof hit === "object" && typeof hit.text === "string") txt = hit.text;
    } catch (_) { txt = ""; }
  }
  if (!txt && typeof row.text === "string") txt = row.text;
  if (!txt && meta && typeof meta.text === "string") txt = meta.text;
  return txt;
}

function tutorLine(pool, db, idx) {
  for (const { row } of pool) {
    const id = String(row.cardId || row.id || "").trim();
    const meta = gm(row, idx, db);
    const filter = ptf(effText(row, meta, idx));
    if (!filter) continue;
    const targets = [];
    let tRemain = 0;
    for (const { row: tr, remain: trem } of pool) {
      const tid = String(tr.cardId || tr.id || "").trim();
      if (id && tid && tid === id) continue;
      const tm = gm(tr, idx, db);
      if (!tm || !mf(tm, filter)) continue;
      const tname = String(tm.name || tr.name || tid).trim();
      if (!tname) continue;
      if (!targets.includes(tname)) targets.push(tname);
      tRemain += trem;
    }
    if (targets.length === 1 && tRemain === 1) {
      const name = String(row.name || (meta && meta.name) || id).trim();
      if (name) return `【敌检索】${name}若开必抽${targets[0]}`;
    }
  }
  return "";
}

function analyzeOppPerspective(boardSnapshot, opts = {}) {
  const snap = boardSnapshot && typeof boardSnapshot === "object" ? boardSnapshot : null;
  const out = { lethalLine: "", tutorLine: "", outsLine: "" };
  if (!snap || !snap.opp) return out;
  const o = opts && typeof opts === "object" ? opts : {};
  const pool = poolOf(o.oppInference);
  if (!pool.length) return out;
  const db = o.db || null, idx = o.cardTextIndex || null;
  try { out.lethalLine = lethalLine(snap, pool, o.oppNextMana, db, idx, o.oppThreat); } catch (_) { out.lethalLine = ""; }
  try { out.tutorLine = tutorLine(pool, db, idx); } catch (_) { out.tutorLine = ""; }
  try { out.outsLine = outsLine(snap, pool, db, idx); } catch (_) { out.outsLine = ""; }
  return out;
}

function buildOppPerspectiveLine(boardSnapshot, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const r = analyzeOppPerspective(boardSnapshot, o);
  const items = [r.lethalLine, r.tutorLine, r.outsLine].filter(Boolean);
  if (!items.length) return "";
  const raw = Number(o.maxChars);
  const cap = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEF;
  const sep = "；", out = [];
  let used = 0;
  for (const line of items) {
    const add = out.length ? sep.length + line.length : line.length;
    if (used + add <= cap) { out.push(line); used += add; continue; }
    if (!out.length) out.push(cap <= 1 ? "…" : `${line.slice(0, cap - 1)}…`);
    break;
  }
  return out.join(sep);
}

module.exports = { analyzeOppPerspective, buildOppPerspectiveLine };
