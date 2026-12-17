"use strict";

// 云端方案防呆护栏（纯 Node）。
const defaultDb = require("./openCardDb");
const { auditPlaySequence } = require("./sequenceGuard");
const { assessSurvivalThreat } = require("./survivalGuard");
const SYNERGY_RE = /法术伤害|受伤时|连击|斩杀/;
const DEF_RE = /解场|交换|嘲讽|回血|恢复|护甲|冻结|吸血|消灭|架墙|清场|AOE/i;
const empty = () => ({ severity: "none", warnings: [], flags: [] });
const arr = (v) => (Array.isArray(v) ? v : []);

function planText(plan) {
  if (typeof plan === "string") return plan;
  if (Array.isArray(plan)) return plan.map(planText).join(" ");
  if (plan && typeof plan === "object") {
    if (Array.isArray(plan.steps)) return planText(plan.steps);
    if (Array.isArray(plan.actions)) return planText(plan.actions);
    return ["plan", "name", "cardName", "entityName", "ref", "card", "text", "note"].map((k) => (typeof plan[k] === "string" ? plan[k] : "")).join(" ");
  }
  return "";
}

function hasDefense(text, hints) {
  const s = String(text || "");
  if (DEF_RE.test(s)) return true;
  return Array.isArray(hints) && hints.some((n) => n && s.includes(n));
}

function normState(state) {
  const snap = state && typeof state === "object" && state.boardSnapshot ? state.boardSnapshot : state || {};
  const me = (snap && snap.me) || {}, opp = (snap && snap.opp) || {};
  const turn = Number(snap && (snap.displayTurn || snap.turn)) || 0;
  const hpRaw = Number(me.hp != null ? me.hp : me.health);
  const hand = arr(me.hand).filter(Boolean), oppMinions = arr(opp.minions).filter((m) => m && !m.dead);
  const oppAtk = oppMinions.reduce((s, m) => { const a = Number(m.atk != null ? m.atk : m.attack); return s + (Number.isFinite(a) && a > 0 ? a : 0); }, 0);
  return { turn, hp: Number.isFinite(hpRaw) ? hpRaw : 30, hand, oppMinions, oppAtk };
}
function parseStepText(text) {
  const s = String(text == null ? "" : text).trim();
  const m = s.match(/^(?:\d+\s*[.、)]\s*)?(?:打出|使用|施放)\s*(.+)$/);
  if (!m) return null;
  const ref = m[1].split(/\s*(?:→|->|：|:)\s*/)[0].trim();
  return ref ? { ref, name: ref, cardId: "" } : null;
}
function parseStepObject(step) {
  if (!step || typeof step !== "object") return null;
  const kind = String(step.kind || step.type || "").toLowerCase();
  if (kind && !["play", "use", "forge", "trade"].includes(kind)) return null;
  const ref = String(step.ref || step.name || step.card || step.cardName || step.entityName || step.cardId || step.id || "").trim();
  const cardId = String(step.cardId || "").trim();
  return ref || cardId ? { ref: ref || cardId, name: String(step.name || step.cardName || step.entityName || ref).trim(), cardId } : null;
}

function collectPlayed(plan) {
  const steps = Array.isArray(plan) ? plan : typeof plan === "string" ? plan.split(/\r?\n|[；;]/) : plan && typeof plan === "object" ? (Array.isArray(plan.steps) ? plan.steps : Array.isArray(plan.actions) ? plan.actions : typeof plan.plan === "string" ? [plan.plan] : []) : [];
  return steps.map((s) => (typeof s === "string" ? parseStepText(s) : parseStepObject(s))).filter(Boolean);
}
function sameCard(h, e) {
  const n = String(h.name || "").trim(), cid = String(h.cardId || "").trim();
  const hid = String(h.id != null ? h.id : h.entityId != null ? h.entityId : "").trim();
  return Boolean((e.cardId && e.cardId === cid) || (e.ref && e.ref === n) || (e.ref && (e.ref === cid || e.ref === hid)));
}
function lookupMeta(e, h, db) {
  const src = db && typeof db === "object" ? db : defaultDb, cid = String((h && h.cardId) || e.cardId || "").trim(), name = String((h && h.name) || e.name || e.ref || "").trim();
  try {
    if (cid && typeof src.getCardMeta === "function") { const hit = src.getCardMeta(cid); if (hit) return hit; }
    if (src.cards && typeof src.cards === "object") {
      if (cid && src.cards[cid]) return src.cards[cid];
      const hit = name && Object.values(src.cards).find((c) => c && c.name === name);
      if (hit) return hit;
    }
    if (name && typeof src.listOpenCards === "function") { const hit = src.listOpenCards((c) => c && c.name === name)[0]; if (hit) return hit; }
  } catch (_) {}
  return null;
}
function auditCoachPlan(plan, state, options = {}) {
  try {
    const res = empty();
    const db = options && typeof options === "object" ? options.db : null;
    const threat = assessSurvivalThreat(state, { db });
    const missedMsg = `敌方明牌叫杀(场攻${threat.incomingDamage}>=我方${threat.myEhp}血)，方案漏防：必须解场/架墙/回血/冻结`;
    const played = collectPlayed(plan);
    const defended = threat.isThreatened && hasDefense(planText(plan), threat.defenseHints);
    if (!played.length) {
      if (threat.isThreatened && !defended) {
        res.warnings = [missedMsg];
        res.flags = ["MISSED_DEFENSE"];
        res.severity = "high";
      }
      return res;
    }
    const { turn, hp, hand, oppMinions, oppAtk } = normState(state);
    const warnings = [];
    const flags = new Set();
    const add = (text, flag) => {
      if (flag) flags.add(flag);
      if (text && !warnings.includes(text)) warnings.push(text);
    };
    const handKey = (h) => {
      const n = String(h.name || "").trim();
      return n ? `name:${n}` : `id:${String(h.cardId || h.id || "").trim()}`;
    };
    const counts = new Map();
    for (const h of hand) {
      const k = handKey(h); if (k !== "id:") counts.set(k, (counts.get(k) || 0) + 1);
    }
    const used = new Map(), resolved = [];
    for (const e of played) {
      const hits = hand.filter((h) => sameCard(h, e)), hit = hits[0] || null;
      const label = String((hit && hit.name) || e.name || e.ref || "未知卡牌").trim();
      if (!hit) {
        add(`方案推荐打出不在手牌的牌：${label}`, "MISSING_CARD");
        continue;
      }
      const key = `name:${String(hit.name || label).trim()}`, held = counts.get(handKey(hit)) || hits.length || 1;
      const n = (used.get(key) || 0) + 1;
      used.set(key, n);
      if (n > held) add(`同名卡「${label}」推荐打出 ${n} 次，手牌实际仅 ${held} 张`, "DUPLICATE_PLAY");
      resolved.push({ e, hit, label, key });
    }
    if (turn >= 1 && turn <= 3 && hp >= 20 && (oppMinions.length === 0 || oppAtk <= 2)) {
      const warned = new Set();
      for (const it of resolved) {
        if (warned.has(it.key)) continue;
        const meta = lookupMeta(it.e, it.hit, db);
        const type = String((meta && (meta.type || meta.cardType)) || it.hit.type || it.hit.cardType || "").toUpperCase();
        if (!/^(M|MINION|随从)/.test(type)) continue;
        if (!SYNERGY_RE.test(String((meta && meta.text) || ""))) continue;
        warned.add(it.key);
        add(`前期空场慎裸卖法强/组件：${it.label}`, "EARLY_NAKED_SYNERGY");
      }
    }
    if (threat.isThreatened && !defended) add(missedMsg, "MISSED_DEFENSE");
    res.severity = flags.has("MISSING_CARD") || flags.has("DUPLICATE_PLAY") || flags.has("MISSED_DEFENSE") ? "high" : flags.size ? "warn" : "none";
    const seq = auditPlaySequence(plan, state, { db });
    for (const f of seq.flags) flags.add(f); for (const w of seq.warnings) add(w);
    res.warnings = warnings; res.flags = Array.from(flags);
    const R = { high: 3, medium: 2, warn: 2, low: 1 };
    if ((R[seq.severity] || 0) > (R[res.severity] || 0)) res.severity = seq.severity;
    return res;
  } catch (_) {
    return empty();
  }
}
module.exports = { auditCoachPlan };
