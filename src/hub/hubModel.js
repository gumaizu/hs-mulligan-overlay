"use strict";
(function(root,factory){
const x=factory();
if(typeof module==="object"&&module.exports)module.exports=x;
else root.HsLightCompassModel=x;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
const EMPTY_TEXT="暂无对局记录 — 启动炉石传说对局后将自动记录并生成复盘";
const TABS=["all","loss","reviewed"];
const pad2=(n)=>String(Math.max(0,Number(n)||0)).padStart(2,"0");
const num=(v,d=0)=>(Number.isFinite(Number(v))?Number(v):d);
const arr=(v)=>(Array.isArray(v)?v.filter(Boolean):[]);
const nres=(r)=>{const s=String(r||"").toLowerCase();return s==="win"||s==="loss"||s==="tie"?s:"unknown";};
const rzh=(r)=>(r==="win"?"胜":r==="loss"?"负":r==="tie"?"平":"未知");
function formatTime(t){
if(t==null||t==="")return "--";
const d=new Date(t);
return Number.isFinite(d.getTime())?`${pad2(d.getMonth()+1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`:"--";
}
function parseCardSections(card){
const out={};
for(const raw of String(card||"").split(/\r?\n/)){
const m=/^(本局定位|核心问题|改进建议|云端状态)[:：]\s*(.*)$/.exec(raw.trim());
if(m)out[m[1]]=m[2].trim();
}
return out;
}
function buildHistoryRow(entry){
const e=entry||{},rev=e.review&&typeof e.review==="object"?e.review:null;
const result=nres(e.result||(rev&&rev.result));
const turns=Math.max(0,num(e.turns!=null?e.turns:rev&&rev.finalTurn));
const my=e.myName||(rev&&rev.myDeckName)||e.mySlug||"我方";
const opp=e.oppName||(rev&&rev.oppArchetype)||e.oppSlug||"对手";
const has=e.hasReview!=null?Boolean(e.hasReview):Boolean(rev);
return{id:String(e.id||""),result,title:`${my} vs ${opp}`,meta:`T${pad2(turns)} · ${formatTime(e.endedAt||(rev&&rev.ts))} · ${has?"已复盘":"无复盘"}`,hasReview:has};
}
function filterHistory(ents,tab){
const list=Array.isArray(ents)?ents:[];
if(tab==="loss")return list.filter((e)=>nres(e&&e.result)==="loss");
if(tab==="reviewed")return list.filter((e)=>Boolean(e&&(e.hasReview!=null?e.hasReview:e.review&&typeof e.review==="object")));
return list.slice();
}
function computeSummary(ents){
let wins=0,losses=0,reviewed=0;
const list=Array.isArray(ents)?ents:[];
for(const e of list){
const r=nres(e&&e.result);
if(r==="win")wins+=1;else if(r==="loss")losses+=1;
if(e&&(e.hasReview!=null?e.hasReview:e.review&&typeof e.review==="object"))reviewed+=1;
}
const decided=wins+losses;
return{total:list.length,wins,losses,reviewed,winRate:decided>0?`${Math.round((wins/decided)*100)}%`:"--"};
}
function buildReviewView(entry){
const e=entry||{},rev=e.review&&typeof e.review==="object"?e.review:{};
const parsed=parseCardSections(rev.card),st=rev.review&&typeof rev.review==="object"?rev.review:null;
const summary=st&&st.summary?String(st.summary):"",points=arr(st&&st.points);
const localIssues=arr(rev.localIssues),tps=arr(rev.turningPoints);
const result=nres(e.result||rev.result),turns=Math.max(0,num(e.turns!=null?e.turns:rev.finalTurn));
const my=e.myName||rev.myDeckName||rev.myClassZh||e.mySlug||"我方";
const opp=e.oppName||rev.oppArchetype||rev.oppClassZh||e.oppSlug||"对手";
const title=`${my} vs ${opp}`,position=[];
if(summary)position.push(summary);
position.push(parsed["本局定位"]||`${rzh(result)} · T${pad2(turns)} · ${title}`);
const lastTp=tps.length?tps[tps.length-1]:null;
if(lastTp&&lastTp.myHp!=null)position.push(`终局血量 我${num(lastTp.myHp)} / 敌${num(lastTp.oppHp)}`);
const issues=[];
if(localIssues.length)for(const it of localIssues)issues.push(`T${pad2(it.turn)} ${it.detail||it.type||""}`.trim());
else if(points.length)for(const p of points)issues.push(`T${pad2(p.turn)} ${p.reason||p.verdict||""}`.trim());
else if(parsed["核心问题"])issues.push(parsed["核心问题"]);
if(!issues.length)issues.push("本局未记录到可分析的回合数据");
const advice=[];
for(const p of points)if(p.lesson&&!advice.includes(String(p.lesson)))advice.push(String(p.lesson));
if(!advice.length&&parsed["改进建议"])advice.push(parsed["改进建议"]);
if(!advice.length)advice.push("结合关键回合复盘出牌与留牌顺序");
const map=new Map();
const ensure=(t)=>(map.has(t)?map.get(t):(map.set(t,{turn:t,local:"",cloud:""}),map.get(t)));
for(const t of tps)ensure(num(t.turn)).local=`我${num(t.myHp)}血/攻${num(t.myAtk)} vs 敌${num(t.oppHp)}血/攻${num(t.oppAtk)}；我出:${(t.myPlays||[]).join("、")||"无"}；敌出:${(t.oppPlays||[]).join("、")||"无"}`;
for(const p of points)ensure(num(p.turn)).cloud=`${p.verdict?`[${p.verdict}] `:""}${p.reason||""}${p.lesson?` -> ${p.lesson}`:""}`.trim();
const rows=Array.from(map.values()).sort((a,b)=>a.turn-b.turn).map((r,i)=>({no:pad2(i+1),turnText:`T${pad2(r.turn)}`,local:r.local||"本地无该回合快照",cloud:r.cloud||"云端未点评"}));
return{id:String(e.id||""),result,resultText:rzh(result),title,turnsText:`T${pad2(turns)}`,timeText:formatTime(e.endedAt||rev.ts),sourceTag:rev.source==="gemini"?"Gemini":rev.source==="history_telemetry"?"历史遥测":"本地摘要",sections:{position,issues,advice},rows};
}
return{EMPTY_TEXT,TABS,pad2,num,arr,nres,rzh,formatTime,parseCardSections,buildHistoryRow,filterHistory,computeSummary,buildReviewView};
});
