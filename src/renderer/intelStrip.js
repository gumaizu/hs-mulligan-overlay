"use strict";
// 对手情报条：奥秘候选 + 手牌角标 + 敌方复活池（无数据自动隐藏）。
(function(root,factory){
const exp=factory(root);
if(typeof module==="object"&&module.exports)module.exports=exp;
else root.HsIntelStrip=exp;
})(typeof globalThis!=="undefined"?globalThis:this,function(root){
const MAX=3,ESC={"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
const esc=(s)=>String(s==null?"":s).replace(/[&<>"']/g,(c)=>ESC[c]);
const ORIGIN_ZH={COIN:"幸运币",MULLIGAN_KEPT:"起手保留",MULLIGAN_REDRAW:"起手换入",DRAWN:"牌库抽取",CREATED:"衍生牌",STOLEN:"窃取牌",RETURNED:"回手牌"};
function secretRowHtml(s){
const cs=Array.isArray(s&&s.candidates)?s.candidates:[];
const n=Number.isFinite(Number(s&&s.candidateCount))?Number(s.candidateCount):cs.length;
const names=cs.length?cs.slice(0,MAX).map((c)=>esc((c&&(c.name||c.cardId))||"?")).join(" · ")+(n>MAX?` +${n-MAX}`:""):"未知";
const tip=`奥秘候选 ${n} 个：${cs.map((c)=>(c&&c.name)||"?").join(" / ")||"未知"}`;
return `<div class="secret-row intel-secret" title="${esc(tip)}"><span class="secret-tag">奥秘</span><span class="secret-cost">${esc(n)}</span><span class="secret-cands">${names}</span></div>`;
}
function handHtml(h){
if(!h||typeof h!=="object")return "";
const slots=Array.isArray(h.slots)?h.slots:[];
if(!(Number(h.handCount)>0)&&!slots.length)return "";
const pills=slots.map((s)=>{
const b=esc((s&&s.badge)||""),o=String((s&&s.origin)||"").toUpperCase();
const rev=Boolean((s&&s.knownCardId)||b.includes("明:")||b.includes("回:"));
const c=[];
if(o==="COIN")c.push("coin");
else if(o==="CREATED")c.push("created");
else if(o==="MULLIGAN_KEPT")c.push("kept");
else if(o==="MULLIGAN_REDRAW")c.push("redraw");
else if(o==="RETURNED"){c.push("returned");if(rev)c.push("revealed");}
else if(rev)c.push("revealed");
const tp=[ORIGIN_ZH[o]||o||"未知来源"];
if(o==="RETURNED"&&rev)tp.push("明牌");
const et=s&&s.enteredTurn;
if(et!=null&&Number.isFinite(Number(et)))tp.push(`第${Number(et)}回合入`);
return `<span class="hand-pill intel-slot${c.length?" "+c.join(" "):""}" title="${esc(tp.join(" · "))}"><span class="pill-text">${b}</span></span>`;
});
if(h.hasCoin&&!slots.some((x)=>String((x&&x.badge)||"").includes("币")))
pills.push(`<span class="hand-pill coin intel-slot"><span class="pill-text">[币]</span></span>`);
const stale=Number(h.staleHoldCount)>0?`<span class="hand-pill secret-count intel-stale" title="起手留牌滞留 ≥4 回合">滞留${esc(h.staleHoldCount)}</span>`:"";
return `<div class="opp-hand-bar intel-hand" title="${esc(h.summaryText||"")}">${pills.join("")}${stale}</div>`;
}
function graveyardHtml(gy){
const opp=gy&&typeof gy==="object"&&gy.opp&&typeof gy.opp==="object"?gy.opp:null;
const pool=opp&&Array.isArray(opp.resurrectPool)?opp.resurrectPool.filter(Boolean):[];
if(!pool.length)return "";
const total=Number(opp.minionCount)||pool.reduce((a,x)=>a+(Number(x.count)||1),0);
const fmt=(x)=>esc(x.name||x.cardId||"?")+(Number(x.count)>1?`×${esc(x.count)}`:"");
const names=pool.slice(0,MAX).map(fmt).join(" · ")+(pool.length>MAX?` +${pool.length-MAX}`:"");
const tip=`敌方复活池：${pool.map((x)=>`${x.name||x.cardId||"?"}${Number(x.count)>1?`×${x.count}`:""}`).join(" / ")}`;
return `<div class="secret-row intel-gy" title="${esc(tip)}"><span class="gy-tag">坟场</span><span class="gy-count">${esc(total)}</span><span class="gy-cands">${names}</span></div>`;
}
function buildIntelHtml(snapshot){
const s=snapshot&&typeof snapshot==="object"?snapshot:{};
const secs=(Array.isArray(s.oppSecrets)?s.oppSecrets.filter(Boolean):[]).map(secretRowHtml).join("");
const html=secs+handHtml(s.oppHand)+graveyardHtml(s.graveyard);
return{visible:Boolean(html),html};
}
function createIntelStrip({doc,el}={}){
const t=el||(doc&&typeof doc.getElementById==="function"?doc.getElementById("oppIntelStrip"):null);
function hide(){if(!t)return false;t.hidden=true;t.innerHTML="";return false;}
function render(snap){
if(!t)return false;
const b=buildIntelHtml(snap);
if(!b.visible)return hide();
t.hidden=false;t.innerHTML=b.html;return true;
}
return{render,hide};
}
function autoMount(){
if(!root||typeof root.document==="undefined")return null;
const doc=root.document,el=typeof doc.getElementById==="function"?doc.getElementById("oppIntelStrip"):null;
if(!el)return null;
const side=root.location&&typeof root.location.search==="string"?new URLSearchParams(root.location.search).get("side"):null;
const view=createIntelStrip({doc,el}),apply=side==="player"?()=>false:(s)=>view.render(s);
root.__applyOverlayIntel=apply;
try{
const api=root.hsOverlay;
if(api&&typeof api.onTrackerState==="function"){
api.onTrackerState((st)=>{
if(!st||typeof st!=="object")return;
const intel=st.overlayIntel||st.intelSnapshot||null;
if(intel)apply(intel);
});
}
}catch(_){}
return view;
}
if(typeof window!=="undefined"&&typeof document!=="undefined")autoMount();
return{createIntelStrip,buildIntelHtml};
});
