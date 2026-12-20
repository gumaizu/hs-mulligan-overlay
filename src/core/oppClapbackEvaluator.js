"use strict";

// 对手下回合反打（1-Ply Clapback）与亡语/复生残局修正（D99）。
// 输入：回合前 boardSnapshot + 带 metrics 的推演候选 + 上下文（oppDeckInference/cardTextIndex）。
// 输出：{ horizonDelta, riskTags, riskTag, ... }；正数=加分，负数=扣分。
// 无 metrics 的候选（手写/旧调用）零修正，不影响既有行为。纯 Node 零 Electron。

const { getDeathrattleEffect } = require("./standardDeathrattleEffects");
const { getCardEffectText } = require("./cardTextIndex");
const { holdProb } = require("./oppCounterSim");
const { hpOf, isAlive, hasShield } = require("./unitState");

const LETHAL_PENALTY = 55;
const NEAR_RATIO = 0.75;
const RESIDUAL_RATE = 4;
const AOE_MAX_DISCOUNT = 18;
const CHAIN_MAX_BONUS = 18;
const AURA_WEIGHT = 2;
const AOE_TEXT_RE = /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成/;
const AOE_NAME_RE = /烈焰风暴|地狱烈焰|暴风雪|奉献|横扫|绝命乱斗|斗|闪电风暴|亵渎|扭曲虚空|烈焰轰击|魔爆术|火山爆发|灭世/;

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const alive = (l) => (Array.isArray(l) ? l : []).filter(isAlive);
const mVal = (m) => num(m && m.atk) + Math.min(hpOf(m, 1), 6) * 0.5;
const textOf = (c, ctx) => (c ? `${c.text || ""} ${getCardEffectText(String(c.cardId || ""), ctx && ctx.cardTextIndex)}`.trim() : "");

function aoeDmgOf(card, ctx) {
  const txt = `${textOf(card, ctx)} ${String((card && card.name) || "")}`;
  if (/消灭所有随从/.test(txt)) return 99;
  const m = txt.match(/对所有(?:敌方)?(?:随从|角色|敌人)造成\$?(\d+)点伤害/);
  if (m) return num(m[1]);
  return AOE_NAME_RE.test(String((card && card.name) || "")) ? 2 : 0;
}

// 用子集和匹配终局场攻，反推存活/阵亡随从；无场攻时保留攻击力最高的一批（保守估威胁）。
function splitBoard(before, afterCount, afterAtk) {
  const list = Array.isArray(before) ? before : [];
  const n = list.length;
  if (!Number.isFinite(afterCount)) return { surviving: list.slice(), killed: [] };
  const k = Math.max(0, Math.min(n, Math.round(afterCount)));
  if (k >= n) return { surviving: list.slice(), killed: [] };
  if (k === 0) return { surviving: [], killed: list.slice() };
  let best = null, bestScore = -Infinity;
  const idxs = [];
  const walk = (start, left, sum) => {
    if (left === 0) {
      const sc = Number.isFinite(afterAtk) ? -Math.abs(sum - afterAtk) : sum;
      if (sc > bestScore) { bestScore = sc; best = idxs.slice(); }
      return;
    }
    for (let i = start; i <= n - left; i++) { idxs.push(i); walk(i + 1, left - 1, sum + num(list[i].atk)); idxs.pop(); }
  };
  walk(0, k, 0);
  const keep = new Set(best || []);
  return { surviving: list.filter((_, i) => keep.has(i)), killed: list.filter((_, i) => !keep.has(i)) };
}

const empty = () => ({ horizonDelta: 0, riskTags: [], riskTag: "", clapbackAtk: 0, clapbackLethal: false, residualPenalty: 0, aoeDiscount: 0, aoeBonus: 0 });

function evaluateCandidateHorizon(snapshot, candidate, context = {}) {
  const snap = snapshot || {};
  const cand = candidate && typeof candidate === "object" ? candidate : null;
  if (!snap.active || !cand) return empty();
  const metrics = cand.metrics && typeof cand.metrics === "object" ? cand.metrics : null;
  if (!metrics) return empty();
  if (metrics.lethal) return { ...empty(), lethal: true };

  const ctx = context && typeof context === "object" ? context : {};
  const me = snap.me || {}, opp = snap.opp || {};
  const meHp = Number.isFinite(Number(metrics.meHp)) ? Math.max(0, Number(metrics.meHp)) : Math.max(0, num(me.hp, 30)) + num(me.armor);
  const oppBefore = alive(opp.minions);
  const oppCnt = Number.isFinite(Number(metrics.oppMinions)) ? Math.max(0, Number(metrics.oppMinions)) : oppBefore.length;
  const oppAtkAfter = Number.isFinite(Number(metrics.oppBoardAtk)) ? Number(metrics.oppBoardAtk) : null;
  const { surviving, killed } = splitBoard(oppBefore, oppCnt, oppAtkAfter);
  const myBefore = alive(me.minions);
  const myCnt = Number.isFinite(Number(metrics.meMinions)) ? Math.max(0, Number(metrics.meMinions)) : myBefore.length;
  const myAtkAfter = Number.isFinite(Number(metrics.meBoardAtk)) ? Number(metrics.meBoardAtk) : null;
  const { killed: myKilled } = splitBoard(myBefore, myCnt, myAtkAfter);

  const tags = [];
  let clapPen = 0, clapLethal = false, residualPen = 0, aoeDisc = 0, aoeBonus = 0;

  // 1) 下回合反打：存活场攻 + 武器 + 持续威胁权重（threatAura）对比我血甲
  const w = opp.weapon;
  const weaponAtk = w && (w.durability == null || num(w.durability) > 0) ? num(w.atk) : num(ctx.oppWeaponAtk);
  let aura = 0;
  for (const m of surviving) {
    const eff = getDeathrattleEffect(m.cardId, m.name);
    if (eff && eff.threatAura) aura += num(eff.threatAura) * AURA_WEIGHT;
  }
  const boardAtk = oppAtkAfter != null ? oppAtkAfter : surviving.reduce((s, m) => s + num(m.atk), 0);
  const clapAtk = Math.max(0, boardAtk) + Math.max(0, weaponAtk) + aura;
  if (meHp > 0 && clapAtk > 0) {
    if (clapAtk >= meHp) {
      clapLethal = true;
      clapPen = LETHAL_PENALTY + Math.min(25, Math.round((clapAtk - meHp) * 2));
      tags.push(`下回合被反杀(敌${Math.round(clapAtk)}≥我血甲${Math.round(meHp)})`);
    } else if (clapAtk >= meHp * NEAR_RATIO) {
      clapPen = Math.min(30, Math.round(10 + (clapAtk - meHp * NEAR_RATIO) * 2));
      tags.push(`下回合高压(敌${Math.round(clapAtk)}/我血甲${Math.round(meHp)})`);
    }
  }

  // 2) 敌方疑余清场且下回合费用够 → 真实阈值/圣盾豁免/超几何概率折价
  const inf=ctx.oppDeckInference;
  if(inf&&Array.isArray(inf.remainingKeyCards)&&inf.remainingKeyCards.length){
    const nm=ctx.oppNextMana!=null?num(ctx.oppNextMana):Math.min(10,num(snap.mana&&snap.mana.oppMax)+1);
    let cc=null,cd=0;
    for(const k of inf.remainingKeyCards){
      if(!k||num(k.remain,1)<=0||num(k.cost,99)>nm)continue;
      if(!AOE_TEXT_RE.test(textOf(k,ctx))&&!AOE_NAME_RE.test(String(k.name||"")))continue;
      const d=aoeDmgOf(k,ctx)||3;if(!cc||d>cd){cc=k;cd=d;}
    }
    if(cc){
      const hand=Array.isArray(me.hand)?me.hand:[],pm=[];
      for(const p of Array.isArray(cand.plays)?cand.plays:[]){
        if(!p)continue;const hc=hand.find((c)=>c&&((p.cardId&&c.cardId===p.cardId)||(p.name&&c.name===p.name)));
        if(hc&&/^(M|MINION)$/i.test(String(hc.type||"")))pm.push(hc);
      }
      const v=(m,dh)=>(cd>=99||!hasShield(m))&&hpOf(m,dh)<=cd;
      const low=Math.min(myBefore.filter((m)=>v(m,1)).length,Math.max(0,myCnt-pm.length))+pm.filter((c)=>v(c,3)).length;
      if(low>=2){
        const od=num(ctx.oppDeckCount!=null?ctx.oppDeckCount:opp.deckCount,0),oh=num(ctx.oppHandCount!=null?ctx.oppHandCount:opp.handCount,0);
        const ph=od>0?holdProb(oh,od+oh,Math.max(1,num(cc.remain,1))):1;
        aoeDisc=Math.round(Math.min(AOE_MAX_DISCOUNT,4+(low-1)*4)*ph);
        if(aoeDisc>0)tags.push(`防${String(cc.name||"AOE").slice(0,6)}清场${od>0?`(${Math.round(ph*100)}%)`:""}`);
      }
    }
  }

  // 3) 亡语/复生残局：未补刀扣残值；aoeDamage 亡语补算连锁清场
  const cleared = (m, eff) => {
    if (cand.clearsTokens === true || ctx.clearsTokens === true) return true;
    const names = Array.isArray(cand.clearedTokens) ? cand.clearedTokens : Array.isArray(ctx.clearedTokens) ? ctx.clearedTokens : [];
    if (names.includes(m.name) || names.includes(m.cardId) || names.includes(String(m.id))) return true;
    const need = eff.reborn ? 1 : eff.summon ? num(eff.summon[1], 1) : 0;
    if (need > 0) for (const p of Array.isArray(cand.plays) ? cand.plays : []) if (aoeDmgOf(p, ctx) >= need) return true;
    return false;
  };
  const chainOf = (eff) => {
    const d = num(eff.aoeDamage, 0);
    const hit = d > 0 ? surviving.filter((x) => hpOf(x, 1) <= d) : [];
    return hit.length ? { bonus: Math.min(CHAIN_MAX_BONUS, hit.reduce((s, x) => s + Math.max(4, Math.round(mVal(x) * 3)), 0)), count: hit.length } : null;
  };
  for (const m of killed) {
    const eff = getDeathrattleEffect(m.cardId, m.name);
    if (!eff) continue;
    const ok = cleared(m, eff);
    if (eff.reborn && !ok) {
      const a = num(eff.reborn[0]);
      residualPen += Math.round((a + 0.5) * RESIDUAL_RATE);
      tags.push(`复生未清(余${a}/1)`);
    }
    if (eff.summon && !ok) {
      const a = num(eff.summon[0]), h = num(eff.summon[1]);
      residualPen += Math.min(24, Math.round((a + Math.min(h, 6) * 0.5) * RESIDUAL_RATE));
      tags.push(`亡语衍生物未清(${a}/${h})`);
    }
    if (eff.aoeDamage) {
      const c = chainOf(eff);
      if (c) { aoeBonus += c.bonus; tags.push(`亡语连锁清场+${c.count}`); }
    }
  }
  for (const m of myKilled) {
    const eff = getDeathrattleEffect(m.cardId, m.name);
    if (!eff || !eff.aoeDamage) continue;
    const c = chainOf(eff);
    if (c) { aoeBonus += c.bonus; tags.push(`己方亡语清场+${c.count}`); }
  }

  return {
    horizonDelta: Math.round(aoeBonus - clapPen - aoeDisc - residualPen),
    riskTags: tags,
    riskTag: tags.join("；"),
    clapbackAtk: Math.round(clapAtk),
    clapbackLethal: clapLethal,
    residualPenalty: residualPen,
    aoeDiscount: aoeDisc,
    aoeBonus,
  };
}

module.exports = { LETHAL_PENALTY,splitBoard,evaluateCandidateHorizon };
