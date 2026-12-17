"use strict";

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const fail = () => ({ hasLethal: false, totalDamage: 0, enemyEhp: 0, spellPowerGain: 0, steps: [], summary: "" });
const BAD = /战吼|亡语|召唤|下一个法术|本回合中|双方玩家|每回合|激励|随机|如果|每当|连击|荣誉消灭|暴怒|抉择|休眠|重复|(?:自然|火焰|冰霜|奥术|暗影|神圣)法术/;

function metaOf(db,id,dbf){
 try{
  if(db&&typeof db.getCardMeta==="function")return (id&&db.getCardMeta(id))||(dbf!=null&&typeof db.getCardByDbfId==="function"&&db.getCardByDbfId(dbf))||null;
  if(db&&db.cards)return (id&&db.cards[id])||null;
  const o=require("./openCardDb");return (id&&o.getCardMeta(id))||(dbf!=null&&o.getCardByDbfId(dbf))||null;
 }catch(_){return null;}
}

function faceDmg(text){
 if(!text||BAD.test(text))return 0;
 let m=/对敌方英雄造成\s*\$?(\d+)\s*点伤害/.exec(text);
 if(m)return num(m[1]);
 if(text.includes("随从"))return 0;
 m=/造成\s*\$?(\d+)\s*点伤害/.exec(text);
 return m?num(m[1]):0;
}

function hasTaunt(ms,db){
 return (Array.isArray(ms)?ms:[]).some((m)=>{
  if(!m||typeof m!=="object"||(m.hp!=null&&num(m.hp)<=0))return false;
  if(m.taunt)return true;
  return String(m.text||((metaOf(db,m.cardId,m.dbfId)||{}).text)||"").includes("嘲讽");
 });
}

function boardDmg(me,taunt){
 if(taunt)return 0;
 let d=0;
 for(const m of Array.isArray(me.minions)?me.minions:[]){
  if(!m||typeof m!=="object"||m.frozen||m.cantAttack||m.dormant||m.canHitFace===false)continue;
  const a=num(m.atk);
  if(a>0&&!(m.hp!=null&&num(m.hp)<=0))d+=a*(m.rem!=null?Math.max(0,num(m.rem)):m.exhausted?0:1);
 }
 const a=num(me.atk);
 if(a>0&&!me.frozen&&!me.dormant&&!me.cantAttack&&me.canHitFace!==false)d+=a*Math.max(0,me.heroRem!=null?num(me.heroRem):me.canHeroAttack===true?1:0);
 return d;
}

function heroPower(me,taunt){
 const hp=me.heroPower;
 if(!hp||!hp.ready)return null;
 const n=String(hp.name||""),c=Math.max(0,num(hp.cost,2));
 if(n.includes("火焰冲击"))return{name:n,cost:c,dmg:1,hp:true};
 if(n.includes("稳固射击"))return{name:n,cost:c,dmg:2,hp:true};
 if(n.includes("恶魔之爪"))return taunt?null:{name:n,cost:num(hp.cost,1),dmg:1,hp:true};
 return null;
}

function detectHandSpellPowerLethal(state, { db } = {}) {
 try {
  if (!state || typeof state !== "object") return fail();
  const me = state.me && typeof state.me === "object" ? state.me : {};
  const opp = state.opp && typeof state.opp === "object" ? state.opp : {};
  const ehp = Math.max(0, num(opp.hp) + num(opp.armor));
  if (ehp <= 0) return fail();

  const taunt = hasTaunt(opp.minions, db);
  const board = boardDmg(me, taunt);
  const baseSp = Math.max(0, num(me.spellPower));
  const avail = Math.max(0, num(me.mana && me.mana.avail != null ? me.mana.avail : state.mana && state.mana.avail));
  const hand = (Array.isArray(me.hand) ? me.hand : []).slice(0, 16);
  const slots = Math.max(0, 7 - (Array.isArray(me.minions) ? me.minions.length : 0));

  const spMins = [], items = [];
  let coinsAvail = 0;
  for (const c of hand) {
   if (!c || typeof c !== "object") continue;
   const meta = metaOf(db, c.cardId || c.id, c.dbfId);
   const nm = String(c.name || c.entityName || (meta && meta.name) || c.cardId || c.id || "卡牌");
   if (c.isCoin === true || String(c.cardId || c.id || "") === "GAME_005" || nm === "幸运币") { coinsAvail++; continue; }
   const type = String(c.type || (meta && meta.type) || "").toUpperCase();
   const isM = type === "M" || type === "MINION", isS = type === "S" || type === "SPELL";
   if (!isM && !isS) continue;
   const text = String(c.text || (meta && meta.text) || "");
   const cost = Math.max(0, num(c.cost != null ? c.cost : c.lastKnownCost != null ? c.lastKnownCost : meta && meta.cost, 0));
   if (isM) {
    if (text && !BAD.test(text)) {
     const m = /法术伤害\s*\+\s*(\d+)/.exec(text);
     if (m && num(m[1]) > 0) spMins.push({ name: nm, cost, sp: num(m[1]) });
    }
   } else {
    const dmg = faceDmg(text);
    if (dmg > 0) items.push({ name: nm, cost, dmg, hp: false });
   }
  }
  const hpOpt = heroPower(me, taunt);
  if (hpOpt) items.push(hpOpt);

  const budget = Math.min(10, avail + coinsAvail);
  const maxPick = Math.min(2, slots, spMins.length);
  const combos = [[]];
  if (maxPick >= 1) for (let i = 0; i < spMins.length; i++) combos.push([i]);
  if (maxPick >= 2) for (let i = 0; i < spMins.length; i++) for (let j = i + 1; j < spMins.length; j++) combos.push([i, j]);

  let best = { total: board, spGain: 0, minions: [], picks: [], coins: 0 };
  for (const combo of combos) {
   let mc = 0, sg = 0;
   for (const i of combo) { mc += spMins[i].cost; sg += spMins[i].sp; }
   if (mc > budget) continue;
   const rem = budget - mc, dp = [];
   for (let b = 0; b <= rem; b++) dp.push({ d: 0, p: [] });
   for (let k = 0; k < items.length; k++) {
    const it = items[k], c = Math.max(0, it.cost);
    if (c > rem) continue;
    const d = it.dmg + (it.hp ? 0 : baseSp + sg);
    for (let b = rem; b >= c; b--) {
     const pv = dp[b - c], cd = pv.d + d;
     if (cd > dp[b].d) dp[b] = { d: cd, p: pv.p.concat(k) };
    }
   }
   let bd = 0, bp = [];
   for (let b = 0; b <= rem; b++) if (dp[b].d > bd) { bd = dp[b].d; bp = dp[b].p; }
   let cs = mc;
   for (const k of bp) cs += Math.max(0, items[k].cost);
   const cd = { total: board + bd, spGain: sg, minions: combo.slice(), picks: bp, coins: Math.max(0, cs - avail) };
   if (cd.coins <= coinsAvail && (cd.total > best.total || (cd.total === best.total && cd.picks.length + cd.minions.length < best.picks.length + best.minions.length))) best = cd;
  }

  const steps = [];
  if (best.coins > 0) steps.push(best.coins > 1 ? `幸运币×${best.coins}` : "幸运币");
  for (const i of best.minions) steps.push(spMins[i].name);
  for (const k of best.picks) steps.push(items[k].name);
  const hasLethal = best.total >= ehp && best.picks.length > 0;
  let summary = "";
  if (hasLethal) {
   const lead = best.spGain > 0 ? `先下法强(+${best.spGain})后共打${best.total}伤` : `共打${best.total}伤`;
   summary = `手牌法强斩杀：敌方${ehp}血，${lead}（${steps.join(" -> ")}）`;
  }
  return { hasLethal, totalDamage: best.total, enemyEhp: ehp, spellPowerGain: best.spGain, steps, summary };
 } catch (_) {
  return fail();
 }
}

module.exports = { detectHandSpellPowerLethal };
