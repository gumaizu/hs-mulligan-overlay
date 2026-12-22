"use strict";
// 对手列表常驻 Tab：已出牌 / 墓地（UMD，无 Electron 依赖）。
(function(root,factory){
const exp=factory(root);
if(typeof module==="object"&&module.exports)module.exports=exp;
else root.HsOppListTabs=exp;
})(typeof globalThis!=="undefined"?globalThis:this,function(root){
function readGraveyardPool(st){
const srcs=[st&&st.overlayIntel,st&&st.intelSnapshot,st];
for(const src of srcs){
const opp=src&&src.graveyard&&src.graveyard.opp;
if(opp&&Array.isArray(opp.resurrectPool))return opp.resurrectPool.filter(Boolean);
}
return [];
}
function createOppListTabs(opts){
const o=opts||{},doc=o.doc||(root&&root.document);
const $=(id)=>(doc&&typeof doc.getElementById==="function"?doc.getElementById(id):null);
const tabs=$("oppListTabs"),playedTab=$("oppTabPlayed"),graveTab=$("oppTabGraveyard");
const list=$("trackerList"),graveList=$("oppGraveyardList");
let oppTab="played";
function applyOppTab(){
const gv=oppTab==="graveyard";
if(playedTab){playedTab.classList.toggle("active",!gv);playedTab.setAttribute("aria-selected",String(!gv));}
if(graveTab){graveTab.classList.toggle("active",gv);graveTab.setAttribute("aria-selected",String(gv));}
if(list)list.hidden=gv;
if(graveList)graveList.hidden=!gv;
}
function setTab(tab){
oppTab=tab==="graveyard"?"graveyard":"played";
applyOppTab();
if(typeof o.onChange==="function")o.onChange(oppTab);
}
if(playedTab)playedTab.addEventListener("click",()=>setTab("played"));
if(graveTab)graveTab.addEventListener("click",()=>setTab("graveyard"));
function update(opp,st,renderPlayed,renderGraveyard){
const played=(opp&&opp.playedCards)||[];
const playedTotal=played.reduce((s,c)=>s+(Number(c.count)||0),0);
const pool=readGraveyardPool(st);
const poolTotal=pool.reduce((s,c)=>s+(Number(c.count)||1),0);
if(tabs)tabs.hidden=false;
if(playedTab)playedTab.textContent=`已出牌 (${playedTotal})`;
if(graveTab)graveTab.textContent=`墓地 (${poolTotal})`;
if(list)list.innerHTML=renderPlayed(played,false);
if(graveList)graveList.innerHTML=renderGraveyard(pool);
applyOppTab();
return{played,pool};
}
function hide(){
if(tabs)tabs.hidden=true;
if(graveList)graveList.hidden=true;
if(list)list.hidden=false;
}
function activeList(){return oppTab==="graveyard"&&graveList?graveList:list;}
return{applyOppTab,setTab,update,hide,activeList,getTab:()=>oppTab};
}
return{readGraveyardPool,createOppListTabs};
});
