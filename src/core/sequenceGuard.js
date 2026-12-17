"use strict";
const defaultDb = require("./openCardDb");
const FLAGS = {
  SPELL_BEFORE_SPELLPOWER: ["high", "顺序倒置：应先下法强随从，再打伤害法术"],
  ATTACK_BEFORE_BUFF: ["high", "顺序倒置：应先打加攻 Buff，再进行攻击"],
  DRAW_OR_DISCOVER_LATE: ["medium", "顺序建议：优先打发现/过牌获取信息，再决定后续出牌"],
};
const rank = (s) => ({ high: 3, medium: 2, low: 1 }[s] || 0);
const cardType = (v) => { const s = String(v == null ? "" : v).trim().toUpperCase(); return /^(M|MINION|随从)$/.test(s) ? "M" : /^(S|SPELL|法术)$/.test(s) ? "S" : s; };
function parseStep(st) {
 if (!st) return null;
 if (typeof st === "string") {
  const s = st.trim();
  if (!s) return null;
  if (/结束回合|结束回和|end\s*turn/i.test(s)) return { op: "endTurn" };
  if (/英雄技能|火冲|射箭|图腾召唤/.test(s)) return { op: "heroPower" };
  const m = s.match(/^(?:\d+\s*[.、)]\s*)?(?:打出|使用|施放)\s*(.+)$/);
  if (m) { const ref = m[1].split(/\s*(?:→|->|：|:)\s*/)[0].trim(); return ref ? { op: "play", ref, name: ref } : null; }
  return { op: /攻击|撞|打脸/.test(s) ? "attack" : "other" };
 }
 if (typeof st !== "object") return null;
 const k = String(st.kind || st.op || "").toLowerCase(), raw = [st.name, st.ref, st.text].join(" ");
 if (/^(endturn|end_turn)$/.test(k) || /结束回合/.test(raw)) return { op: "endTurn" };
 if (/^(heropower|hero_power)$/.test(k) || /英雄技能/.test(raw)) return { op: "heroPower" };
 if (/^(attack|hit)$/.test(k)) return { op: "attack" };
 const ref = String(st.ref || st.name || st.card || st.cardName || st.entityName || st.cardId || st.id || "").trim(), cid = String(st.cardId || "").trim();
 if (/^(play|use|forge|trade)?$/.test(k) && (ref || cid)) return { op: "play", ref: ref || cid, name: String(st.name || st.cardName || st.entityName || ref).trim(), cardId: cid };
 return { op: /攻击|撞|打脸/.test(raw) ? "attack" : "other" };
}
function handOf(state) {
 const s = state && typeof state === "object" ? state.boardSnapshot || state : {}, me = s.me && typeof s.me === "object" ? s.me : s;
 return Array.isArray(me.hand) ? me.hand.filter((h) => h && typeof h === "object") : [];
}
function same(h, p) {
 const n = String(h.name || "").trim(), cid = String(h.cardId || "").trim(), hid = String(h.id != null ? h.id : h.entityId != null ? h.entityId : "").trim();
 return Boolean((p.cardId && p.cardId === cid) || (p.ref && (p.ref === n || p.ref === cid || p.ref === hid)));
}
function metaOf(p, hit, db) {
 const src = db || defaultDb, cid = String((hit && hit.cardId) || p.cardId || "").trim(), name = String((hit && hit.name) || p.name || p.ref || "").trim();
 try {
  const m = (cid && src.getCardMeta && src.getCardMeta(cid)) ||
   (src.cards && ((cid && src.cards[cid]) || (name && Object.values(src.cards).find((c) => c && c.name === name)))) ||
   (name && src.listOpenCards && src.listOpenCards((c) => c && c.name === name)[0]);
  return m || null;
 } catch (_) { return null; }
}
function resolveSteps(plan, state, db) {
 const p = plan && typeof plan === "object" ? plan : {};
 const steps = Array.isArray(plan) ? plan : typeof plan === "string" ? plan.split(/\r?\n|[；;]/) : Array.isArray(p.steps) ? p.steps : Array.isArray(p.actions) ? p.actions : typeof p.plan === "string" ? [p.plan] : [];
 const hand = handOf(state), out = [];
 for (const st of steps) {
  const x = parseStep(st);
  if (!x) continue;
  if (x.op !== "play") { out.push(x); continue; }
  const hit = hand.find((h) => same(h, x)) || null, meta = metaOf(x, hit, db), d = Object.assign({}, st && typeof st === "object" ? st : {}, hit || {}, meta || {});
  const type = cardType(d.type || d.cardType || (hit && hit.cardType) || (st && typeof st === "object" ? st.type : "")), text = String(d.text || (st && typeof st === "object" ? st.text : "") || "");
  out.push({ op: "play", name: String(d.name || x.name || x.ref || "").trim(), cardId: String((hit && hit.cardId) || d.cardId || d.id || x.cardId || "").trim(), type, text });
 }
 return out;
}
const isCoin = (c) => /幸运币/.test(c.name) || c.cardId === "GAME_005" || (/法力水晶/.test(c.text) && /本回合/.test(c.text));
const isCostReducer = (c) => /法力值消耗减少|减少.*法力值消耗|消耗减少|费用减少|减费/.test(c.text);
function isAttackBuff(t) {
 const s = String(t || "");
 if (!/获得\s*\+|\+\s*\d+\s*\/\s*\+\s*\d+/.test(s)) return false;
 const m = s.match(/\+\s*(\d+)\s*\/\s*\+\s*(\d+)/);
 return m ? Number(m[1]) > 0 : !(/(?:生命值|护甲|血量)/.test(s) && !/攻击/.test(s));
}
function isDrawDiscover(c) { if (c.op !== "play") return false; const s = String(c.text || ""); return /发现|抽/.test(s) && !/造成[^。；;]*伤害|消灭|摧毁|移回/.test(s); }
function auditPlaySequence(plan, state, options = {}) {
 try {
  const db = options && typeof options === "object" ? options.db : null, steps = resolveSteps(plan, state, db), flags = [], warnings = [];
  let severity = "none", sawDamageSpell = false, sawAttack = false, sawNormal = false;
  const mark = (flag) => {
   const [sev, msg] = FLAGS[flag];
   if (!flags.includes(flag)) flags.push(flag);
   if (!warnings.includes(msg)) warnings.push(msg);
   if (rank(sev) > rank(severity)) severity = sev;
  };
  for (const c of steps) {
   const play = c.op === "play";
   if (play && c.type === "S" && /造成/.test(c.text) && /伤害/.test(c.text)) sawDamageSpell = true;
   if (c.op === "attack") sawAttack = true;
   if (play && c.type !== "S" && /法术伤害\s*\+/.test(c.text) && sawDamageSpell) mark("SPELL_BEFORE_SPELLPOWER");
   if (isAttackBuff(c.text) && sawAttack) mark("ATTACK_BEFORE_BUFF");
   if (isDrawDiscover(c)) { if (sawNormal) mark("DRAW_OR_DISCOVER_LATE"); }
   else if (play && !isCoin(c) && !isCostReducer(c)) sawNormal = true;
  }
  return { flags, warnings, severity };
 } catch (_) { return { flags: [], warnings: [], severity: "none" }; }
}
module.exports = { auditPlaySequence };
