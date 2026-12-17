"use strict";
// 过牌链 Outs（纯函数，零 Electron）
const openCardDb=require("./openCardDb");
const CATS=["burn","defense","aoe","spellPower"],LABEL={burn:"直伤",defense:"保命",aoe:"AOE",spellPower:"法强"};
const RE={burn:/造成\d+点伤害|对敌方英雄造成|造成相等的伤害/,spellPower:/法术伤害\+\d|法术伤害增加|法术伤害|法强/,aoe:/对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成/,defense:/嘲讽|恢复|治疗|护甲|冻结|吸血|消灭|圣盾/,draw:/抽(?:取)?(?:[一二两三四五六七八九十\d]+张)?牌|抽(?:取)?[一二两三四五六七八九十\d]+张|过牌|发现一张/};
const CN={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
const num=(v,d=0)=>{const n=Number(v);return Number.isFinite(n)?n:d;};
const list=(v)=>Array.isArray(v)?v:[];
const clean=(v)=>(typeof v==="string"||typeof v==="number"?String(v):"").replace(/<[^>]*>/g,"").replace(/\$/g,"").replace(/\s+/g," ").trim();
const round1=(v)=>Math.round((v+Number.EPSILON)*10)/10;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const isObj=(v)=>!!(v&&typeof v==="object");
const handCap=(o,s)=>{for(const v of[o.maxHandSize,isObj(s.me)?s.me.maxHandSize:undefined,s.maxHandSize]){if(typeof v==="number"||(typeof v==="string"&&v.trim())){const n=+v;if(Number.isFinite(n))return clamp(Math.floor(n),10,12);}}return 10;};
const empty=(maxHandSize=10)=>({hasDrawChain:false,usableDrawCount:0,extraDraws:0,millRisk:false,baselinePct:0,chainedPct:0,maxHandSize,targets:[],summary:""});
function cardText(card,db,idx){
 let t=clean(card&&card.text);
 const ks=[card&&card.cardId,card&&card.id,card&&card.name].filter((v)=>v!=null&&v!=="").map(String);
 if(!t&&ks.length){const d=db||openCardDb;for(const k of ks){try{const m=d&&typeof d.getCardMeta==="function"?d.getCardMeta(k):null;if(m&&m.text){t=clean(m.text);if(t)break;}}catch(_){}}}
 if(!t&&idx&&ks.length){for(const k of ks){try{const r=typeof idx.get==="function"?idx.get(k)||idx.get(k.replace(/^CORE_/,"")):idx[k];t=clean(typeof r==="string"?r:Array.isArray(r)?r[2]:r&&(r.text||r.cardText||r.description));if(t)break;}catch(_){}}}
 return t;
}
function cardCost(card,db){
 let c=card&&card.cost;
 if((c==null||c==="")&&card&&(card.cardId||card.id)){const d=db||openCardDb;try{const m=d&&typeof d.getCardMeta==="function"?d.getCardMeta(String(card.cardId||card.id)):null;if(m&&m.cost!=null)c=m.cost;}catch(_){}}
 return num(c,0);
}
function drawCount(t){
 t=String(t||"");
 if(!RE.draw.test(t))return 0;
 const m=/抽(?:取)?\s*([一二两三四五六七八九十\d]+)\s*张/.exec(t);
 if(!m)return 1;
 const n=/^\d+$/.test(m[1])?Number(m[1]):CN[m[1]]||0;
 return clamp(Math.floor(n||1),1,10);
}
function hitPct(n,k,d){
 const N=Math.max(0,Math.floor(num(n))),K=clamp(Math.floor(num(k)),0,N),D=clamp(Math.floor(num(d)),0,N);
 if(N<=0||K<=0||D<=0)return 0;
 if(K>=N)return 100;
 let miss=1;
 for(let i=0;i<D;i++){const left=N-K-i;if(left<=0){miss=0;break;}miss*=left/(N-i);}
 return round1(clamp(1-miss,0,1)*100);
}
function analyzeDrawChainOuts(stateOrSnap,opts={}){
 try{
  const s=isObj(stateOrSnap)?stateOrSnap:{};
  const o=isObj(opts)?opts:{};
  const mh=handCap(o,s);
  const deck=isObj(o.myDeck)?o.myDeck:null;
  const rem=deck?Math.max(0,Math.floor(num(deck.remainingTotal))):0;
  if(!deck||rem<=0)return empty(mh);
  const db=o.db||openCardDb,idx=o.cardTextIndex||s.cardTextIndex||null;
  const hand=Array.isArray(o.handCards)?o.handCards:list(s.me&&s.me.hand);
  const mn=Number(o.availableMana),mana=o.availableMana!=null&&o.availableMana!==""&&Number.isFinite(mn)?mn:null;
  let u=0,req=0;
  for(const c of hand){if(!isObj(c))continue;const d=drawCount(cardText(c,db,idx));if(d<=0)continue;if(mana!==null&&cardCost(c,db)>mana)continue;u++;req+=d;}
  if(!u)return empty(mh);
  const hs=clamp(hand.length,0,mh),cap=Math.max(0,mh-hs+u);
  const extra=Math.min(req,cap,Math.max(0,rem-1)),mill=req>extra,draws=1+extra;
  const es=list(deck.cards).filter(isObj).map((c)=>({c,cp:Math.max(0,Math.floor(num(c.remainCopies!=null?c.remainCopies:c.count))),t:cardText(c,db,idx)})).filter((e)=>e.cp>0);
  const targets=[],seen=new Set(),norm=(v)=>String(v==null?"":v).trim().toLowerCase();
  for(const raw of list(o.targetNames)){
   const t=typeof raw==="string"?raw:raw&&(raw.name||raw.cardId||raw.id),key=norm(t);
   if(!key||seen.has(key))continue;
   seen.add(key);
   let count=0;
   for(const e of es){const c=e.c;if([c.cardId,c.id,c.name].filter(Boolean).map(norm).includes(key))count+=e.cp;}
   if(count>0)targets.push({key:`name:${String(t).trim()}`,label:String(t).trim(),type:"named",count});
  }
  const cnt={burn:0,defense:0,aoe:0,spellPower:0};
  for(const e of es)for(const c of CATS)if(RE[c].test(e.t))cnt[c]+=e.cp;
  for(const c of CATS)if(cnt[c]>0)targets.push({key:c,label:LABEL[c],type:"category",count:cnt[c]});
  for(const t of targets){t.baselinePct=hitPct(rem,t.count,1);t.chainedPct=Math.max(t.baselinePct,hitPct(rem,t.count,draws));}
  const p=extra>0?targets.find((t)=>t.chainedPct>t.baselinePct)||null:null;
  const summary=p?`过牌链(可过${extra}${mill?"/防爆上限":""})：${p.label}${p.baselinePct}%→${p.chainedPct}%`:"";
  return {hasDrawChain:extra>0,usableDrawCount:u,extraDraws:extra,millRisk:mill,baselinePct:p?p.baselinePct:0,chainedPct:p?p.chainedPct:0,maxHandSize:mh,targets,summary};
 }catch(_){return empty();}
}
module.exports={analyzeDrawChainOuts};
