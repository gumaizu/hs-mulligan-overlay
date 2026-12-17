"use strict";
const ALPHA=4;
const num=(v,d=0)=>{const n=Number(v);return Number.isFinite(n)?n:d;};
const round1=(v)=>Math.round((v+Number.EPSILON)*10)/10;
const keyOf=(v)=>(typeof v==="string"||typeof v==="number"?String(v).trim():"");
function normalizeCardList(v){
 if(!Array.isArray(v))return undefined;
 const out=[];
 for(const x of v){try{
  if(typeof x==="string"||typeof x==="number"){const s=keyOf(x);if(s)out.push(s);}
  else if(x&&typeof x==="object"){const cardId=keyOf(x.cardId!=null?x.cardId:x.id),name=keyOf(x.name);if(cardId&&name)out.push({cardId,name});else if(cardId)out.push({cardId});else if(name)out.push({name});}
 }catch(_){}}
 return out;
}
function keysOf(v){
 const out=[];
 for(const x of normalizeCardList(v)||[]){const k=typeof x==="string"?x:keyOf(x.cardId||x.name);if(k)out.push(k);}
 return out;
}
const emptyBucket=()=>({total:0,wins:0,winrate:null,deltaPct:0});
const smoothDelta=(wins,total,base)=>{if(total<=0)return 0;return round1((((wins+ALPHA*base)/(total+ALPHA))-base)*100);};
const finishBucket=(b,base)=>({total:b.total,wins:b.wins,winrate:b.total>0?round1((b.wins/b.total)*100):null,deltaPct:smoothDelta(b.wins,b.total,base)});
function aggregateMulliganStats(matches,opts={}){
 try{
  const o=opts&&typeof opts==="object"?opts:{};
  const minSamples=Math.max(1,Math.floor(num(o.minSamples,5)));
  const deckKey=keyOf(o.deckKey),oppClass=keyOf(o.oppClass),side=o.side==="first"||o.side==="coin"?o.side:null;
  const rows=[];
  for(const m of Array.isArray(matches)?matches:[]){try{
   if(!m||typeof m!=="object"||(m.result!=="win"&&m.result!=="loss"))continue;
   if(deckKey&&keyOf(m.deckKey!=null?m.deckKey:m.deckName!=null?m.deckName:m.mySlug)!==deckKey)continue;
   if(oppClass&&keyOf(m.oppClass!=null?m.oppClass:m.oppClassZh!=null?m.oppClassZh:m.oppSlug)!==oppClass)continue;
   if(side){const s=m.side==="first"||m.side==="coin"?m.side:m.isCoin===false?"first":m.isCoin===true?"coin":null;if(s!==side)continue;}
   rows.push(m);
  }catch(_){}}
  const total=rows.length,wins=rows.filter((m)=>m.result==="win").length,base=total>0?wins/total:0.5;
  const cards=new Map();
  rows.forEach((m,idx)=>{
   const win=m.result==="win";
   const fields=[["kept",keysOf(m.openingKept)],["mulliganed",keysOf(m.openingMulliganed)],["drawn",keysOf(m.drawnCards)]];
   for(const [field,keys] of fields)for(const key of new Set(keys)){
    let c=cards.get(key);
    if(!c){c={cardKey:key,kept:emptyBucket(),mulliganed:emptyBucket(),drawn:emptyBucket(),total:0,wins:0,seen:new Set()};cards.set(key,c);}
    c[field].total+=1;if(win)c[field].wins+=1;
    if(!c.seen.has(idx)){c.seen.add(idx);c.total+=1;if(win)c.wins+=1;}
   }
  });
  const outCards={};
  for(const [key,c] of cards)outCards[key]={cardKey:key,kept:finishBucket(c.kept,base),mulliganed:finishBucket(c.mulliganed,base),drawn:finishBucket(c.drawn,base),total:c.total,wins:c.wins,winrate:c.total>0?round1((c.wins/c.total)*100):null,deltaPct:smoothDelta(c.wins,c.total,base),sufficient:c.total>=minSamples};
  return {total,wins,baseline:{total,wins,winrate:total>0?round1((wins/total)*100):null},minSamples,cards:outCards};
 }catch(_){return {total:0,wins:0,baseline:{total:0,wins:0,winrate:null},minSamples:5,cards:{}};}
}
function formatMulliganCalibrationLine(stats,cardKey,opts={}){
 try{
  const o=opts&&typeof opts==="object"?opts:{},minSamples=Math.max(1,Math.floor(num(o.minSamples,5))),key=keyOf(cardKey);
  if(!stats||typeof stats!=="object"||!stats.cards||!key)return "";
  const card=stats.cards[key]||Object.values(stats.cards).find((c)=>c&&keyOf(c.cardKey).toLowerCase()===key.toLowerCase());
  if(!card||num(card.total)<minSamples)return "";
  const parts=[];
  const seg=(label,b)=>{if(!b||num(b.total)<=0)return;const d=num(b.deltaPct);parts.push(`${label}${b.winrate}%(n=${b.total},较基准${d>0?"+":""}${d}%)`);};
  seg("留牌",card.kept);seg("换牌",card.mulliganed);seg("摸到",card.drawn);
  return parts.length?`起手校准 ${card.cardKey}：${parts.join("｜")}`:"";
 }catch(_){return "";}
}
module.exports={aggregateMulliganStats,formatMulliganCalibrationLine,normalizeCardList};
