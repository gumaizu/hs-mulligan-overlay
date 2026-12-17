"use strict";
const { extractDirectSpellDamage: ddOf, resolveCardBasic, stripCorePrefix: strip } = require("./cardNormalize");
const {DANGER_HP}=require("./turnOrderRuleData");
const NAKED_SPELL_POWER_PENALTY = -95, ILLEGAL_TARGET_PENALTY = -999;
const SP_RE=/法术伤害\s*[+＋]|Spell Damage\s*\+/i;
const FRIEND_RE = /友方|我方|己方|friendly|ally/i;
const clean=(s)=>String(s||"").replace(/<[^>]+>/g," ").trim();
const nameOf=(p)=>String((p&&(p.name||p.entityName))||"").trim();
const typeOf=(p)=>String((p&&(p.type||p.cardType))||"").toUpperCase();
const txt=(p,ix)=>!p?"":clean(p.text)||(p.cardId?clean(resolveCardBasic(p.cardId,ix).text):"");
const isSP = (p, ix) => {
if (!p) return false;
const t = typeOf(p);
if (t && t !== "M" && t !== "MINION") return false;
return Number(p.spellPower || p.spellDamage || p.sp) > 0 || strip(p.cardId || "") === "END_022" || nameOf(p) === "时光扭曲先知" || SP_RE.test(txt(p, ix));
};
const isDmg = (p, ix) => {
if (!p) return false;
const t = typeOf(p);
if (t && t !== "S" && t !== "SPELL") return false;
const d = ddOf(p, ix);
return d.baseDamage > 0 || d.damage > 0 || d.isAoeDamage || d.isRandomSplitDamage;
};
const isMinionOnly = (p, ix) => {
if (!p) return false;
const id = strip(p.cardId || ""), nm = nameOf(p);
if (id === "SW_108T" || id === "SW_108" || nm === "传承之火") return true;
if (!isDmg(p, ix)) return false;
const d = ddOf(p, ix);
return !d.isAoeDamage && !d.isRandomSplitDamage && d.canFace === false;
};
const refsOf = (p) => {
const out = [];
for (const k of ["target", "targetName", "targetId"]) {
const v = p && p[k];
if (typeof v === "string" && v.trim()) out.push(v.trim());
else if (v && typeof v === "object") for (const kk of ["ref", "name", "id"]) if (typeof v[kk] === "string" && v[kk].trim()) out.push(v[kk].trim());
}
return out;
};
function friendlyTarget(p, snap) {
if (!p) return false;
if(p.targetIsFriendly||p.friendlyTarget)return true;
if (/friendly|ally|self|own|友方|我方|己方/.test(String(p.targetSide || p.targetOwner || "").toLowerCase())) return true;
const refs = refsOf(p);
if(refs.some((r)=>FRIEND_RE.test(r)))return true;
if (!snap) return false;
const me = snap.me || {}, opp = snap.opp || {};
const fids = (me.minions || []).map((m) => String(m && m.id));
const fnames = (me.minions || []).map(nameOf);
const enames = (opp.minions || []).map(nameOf);
const tid = p.targetId != null ? String(p.targetId) : p.target && p.target.id != null ? String(p.target.id) : "";
return Boolean((tid && fids.includes(tid)) || refs.some((r) => fnames.includes(r) && !enames.includes(r)));
}
const legalMinion = (m) => {
if (!m) return false;
const hp = m.hp != null ? Number(m.hp) : Number(m.health != null ? m.health : 0) - Number(m.damage || 0);
return Number.isFinite(hp) && hp > 0 && !m.stealth && !m.immune && !m.dormant && !m.elusive;
};
const oppMinions = (snap) => {
if (!snap) return null;
const o = snap.opp || snap.opponent || null;
return o && Array.isArray(o.minions) ? o.minions : Array.isArray(snap.opponentMinions) ? snap.opponentMinions : null;
};
function reasonOf(p, snap, ix) {
if (!p) return "";
if (friendlyTarget(p, snap)) return "friendly-target";
if (!isMinionOnly(p, ix)) return "";
const refs = refsOf(p), list = oppMinions(snap);
if (refs.some((r) => /face|英雄|hero/i.test(r))) return "invalid-target";
if (!list) return "";
const legal = list.filter(legalMinion);
if (!legal.length) return "no-legal-target";
if (refs.length && !legal.some((m) => refs.some((r) => String(m.id) === r || nameOf(m) === r)) && refs.every((r) => !/敌|enemy|opponent/i.test(r))) return "invalid-target";
return "";
}
const filterPlays = (plays, snap, ix) => (Array.isArray(plays) ? plays : []).filter((p) => !reasonOf(p, snap, ix));
function urgent(snap, o = {}) {
if(o&&(o.urgent||o.lethal||o.rescue))return true;
if (!snap) return false;
const me = snap.me || {}, opp = snap.opp || {};
const hp = Number(me.hp != null ? me.hp : 30 - Number(me.damage || 0)) + Number(me.armor || 0);
if (hp <= DANGER_HP) return true;
const atk = (opp.minions || []).reduce((s, m) => s + (legalMinion(m) ? Number(m.atk || 0) : 0), 0);
return atk > 0 && atk >= hp;
}
function overdraw(snap, o = {}) {
if(o&&(o.overdraw||o.mill))return true;
if (!snap) return false;
const me = snap.me || {};
return (me.handCount != null ? Number(me.handCount) : Array.isArray(me.hand) ? me.hand.length : 0) >= 10;
}
function nakedPenalty(plays, snap, o = {}) {
const list = Array.isArray(plays) ? plays : [], ix = o && o.cardTextIndex ? o.cardTextIndex : null;
if (!list.some((p) => isSP(p, ix)) || list.some((p) => isDmg(p, ix))) return 0;
return urgent(snap, o) || overdraw(snap, o) ? 0 : NAKED_SPELL_POWER_PENALTY;
}
function linePenalty(plays, snap, o = {}) {
const list = Array.isArray(plays) ? plays : [], ix = o && o.cardTextIndex ? o.cardTextIndex : null;
return (list.some((p) => reasonOf(p, snap, ix)) ? ILLEGAL_TARGET_PENALTY : 0) + nakedPenalty(list, snap, o);
}
function filterFallback(plays, tactical, turnSim) {
const list = Array.isArray(plays) ? plays : [];
let snap = null;
for (const a of [tactical, turnSim]) if (a && typeof a === "object") snap = a.boardSnapshot || a.snapshot || a.snap || (a.opp && Array.isArray(a.opp.minions) ? a : null) || (Array.isArray(a.opponentMinions) ? a : null) || snap;
const ix = (tactical && tactical.cardTextIndex) || null;
const o = { urgent: !!(tactical && (tactical.urgent || tactical.hasLethal)), overdraw: Number(tactical && tactical.handCount) >= 10 };
const safe = list.filter((p) => p && !reasonOf(p, snap, ix));
const dmg = safe.some((p) => isDmg(p, ix));
return safe.filter((p) => !(isSP(p, ix) && !dmg && !urgent(snap, o) && !overdraw(snap, o)));
}
module.exports={NAKED_SPELL_POWER_PENALTY,ILLEGAL_TARGET_PENALTY,isSpellPowerMinion:isSP,isDamageSpell:isDmg,isMinionOnlyDamageSpell:isMinionOnly,guardPlayReason:reasonOf,filterGuardedPlays:filterPlays,nakedSpellPowerPenalty:nakedPenalty,lineGuardPenalty:linePenalty,filterFallbackPlays:filterFallback};
