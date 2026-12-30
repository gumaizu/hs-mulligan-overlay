"use strict";
const {createOverlayIntelBridge:mk}=require("./overlayIntelBridge");
const {createBlockStack:mkBs}=require("./blockStack");
const {checkHandBuff:hb,checkHandDiscount:hd,handleCardMarkTag:ht}=require("./handMarkDetector");
const {createSecretEventRouter:mkSr,buildSecretCtx:mkCx}=require("./secretEventRouter");
const COIN="GAME_005",H="HAND",S="SECRET",G="GRAVEYARD",P="PLAY",M="MINION",TCK="TAG_CHANGE",ZP="ZONE_POSITION";
const LN=/^D\s+\S+\s+GameState\.DebugPrintPower\(\)\s*-\s*(.*)$/;
const TL=/^tag=(\w+)\s+value=(.+)$/;
const TC=/^TAG_CHANGE\s+Entity=(.+?)\s+tag=(\w+)\s+value=(.+)$/;
const BR=/^\[.*?id=(\d+).*?zone=(\w+).*?cardId=(\w*).*?player=(\d+)/;
const PL=/^Player\s+EntityID=(\d+)\s+PlayerID=(\d+)\b/;
const FE=/^FULL_ENTITY\s+-\s+Creating\s+ID=(\d+)\s+CardID=(\S*)/;
const SH=/^(?:SHOW|CHANGE)_ENTITY\s+-\s+Updating\s+Entity=(?:\[.*?id=(\d+).*?\]|(\d+))\s+CardID=(\S*)/;
const HI=/^HIDE_ENTITY\s+-\s+Entity=(?:\[.*?id=(\d+).*?\]|(\d+))/;
const BL=/^BLOCK_START\b(.*)$/,BE=/^BLOCK_END\b/;
function createLiveIntelAdapter(o={}){
const {db,standardSets,deferOnGame:df}=o||{};
const dL=+(o&&o.localPlayerId)||1,dO=+(o&&o.oppPlayerId)||(dL===1?2:1);
let br,sec,es,blk,fid,turn,mul,secs,pc,pids,loc,opp,pn,buf,bs=mkBs(),sr=mkSr(em);
const U=v=>String(v||"").toUpperCase(),N=v=>+v||0;
function en(){
const l=loc||1,p=opp||(l===1?2:1),s=fid!=null&&fid===loc;
if(!br||s!==sec){br=mk({db,standardSets,localPlayerId:l,oppPlayerId:p,oppGoingSecond:s});sec=s;}
return br;
}
function em(t,p){try{en().feedEvent({type:t,payload:p});}catch(_){}}
function E(id){let e=es.get(id);if(!e)es.set(id,e={id,cardId:"",controller:null,zone:"",zonePos:0,cardType:"",cost:null,creator:0});return e;}
function tk(t){
const s=String(t||"").trim();
if(/^\d+$/.test(s))return{i:+s};
const m=BR.exec(s);
return m?{i:+m[1],z:U(m[2]),c:m[3],p:+m[4]}:null;
}
const ty=(e,c)=>e&&e.cardType?U(e.cardType):U(c&&db&&db.cards&&db.cards[c]&&db.cards[c].type);
const cx=()=>mkCx(es,ty,opp),ge=ev=>sr.queue(ev,cx());
function zc(e,to,pos){
const f=U(e.zone),t=U(to),id=e.id,c=e.controller,cid=e.cardId||"";
e.zone=t;if(pos!=null)e.zonePos=N(pos);
if(c===opp){
if(t===S&&f!==S){secs.add(id);em("SECRET_PLAYED",bs.meta({entityId:id,secretClass:pc[opp]||"",cost:e.cost,oppClass:pc[opp]||null}));}
else if(f===S&&t!==S&&secs.delete(id)){sr.markTriggered();em("SECRET_REMOVED",{entityId:id});}
if(t===H||f===H)em("ZONE_CHANGE",bs.meta({entityId:id,controller:opp,fromZone:f,toZone:t,zonePosition:t===H?e.zonePos:0,cardId:cid,isCoin:cid===COIN},es,e.creator));
}else if(c===loc&&f===H&&(t===P||t===S)){
const k=ty(e,cid);
if(k===M)ge("PLAY_MINION");else if(k==="SPELL")ge("PLAY_SPELL");
}
if(t===G&&f!==G&&cid&&(c===loc||c===opp)){const k=ty(e,cid);em("GRAVEYARD_ADD",{entityId:id,controller:c,cardId:cid,cardType:k,fromZone:f,turn});if(c===opp&&f===P&&k===M)ge("OPP_MINION_DIED");}
}
function fl(){
const b=blk;if(!b)return;blk=null;
if(b.k==="p")return;
const t=b.t,e=E(b.id),pc0=e.cost;
if(t.CONTROLLER!=null)e.controller=+t.CONTROLLER;
if(t.CARDTYPE)e.cardType=U(t.CARDTYPE);
if(t.CLASS&&e.controller!=null)pc[e.controller]=U(t.CLASS);
if(t.COST!=null&&isFinite(t.COST))e.cost=+t.COST;
if(t.CREATOR!=null)e.creator=+t.CREATOR||0;
hb(e,t,es,opp,em);
if(t[ZP]!=null&&e.zonePos!==N(t[ZP]))em(TCK,{entityId:e.id,tag:ZP,value:e.zonePos=N(t[ZP])});
const to=U(t.ZONE)||e.zone||"";
if(!to)return;
let f=e.zone||"";
if(!f&&to===H&&e.controller===opp)f=e.cardId===COIN?"GAME":e.creator?"SETASIDE":mul?"DECK":"SETASIDE";
e.zone=f;zc(e,to,e.zonePos);hd(e,pc0,db,opp,em);
}
function clr(){es=new Map();blk=fid=br=null;turn=0;mul=sec=false;secs=new Set();pc={};pids={};buf=[];bs.reset();sr.reset();}
function reset(d){clr();pn=!!(d&&df);loc=pn?null:dL;opp=pn?null:dO;en();}
function pb(b){
let x=TL.exec(b);
if(x){
if(!blk)return;
const k=U(x[1]),v=x[2].trim();
if(blk.k==="p"){if(k==="FIRST_PLAYER"&&v==="1"){fid=blk.pid;en();}else if(k==="CURRENT_PLAYER"&&v==="1")sr.onCurrentPlayer(blk.pid);return;}
blk.t[k]=v;return;
}
fl();
if((x=PL.exec(b))){pids[+x[1]]=+x[2];blk={k:"p",pid:+x[2]};return;}
if((x=FE.exec(b))){const e=E(+x[1]);e.cardId=x[2];blk={k:"c",id:e.id,t:{}};return;}
if((x=SH.exec(b))){
const id=+(x[1]||x[2]),cid=x[3],e=E(id);
if(cid){e.cardId=cid;const p={entityId:id,cardId:cid};em("REVEAL",p);if(secs.delete(id)){sr.markTriggered();em("SECRET_REVEALED",p);}}
else if(b[0]==="C"){e.cardId="";em("HIDE",{entityId:id});}
blk={k:"c",id,t:{}};return;
}
if((x=HI.exec(b)))return em("HIDE",{entityId:+(x[1]||x[2])});
if((x=BL.exec(b))){
const r=x[1],tp=U((/BlockType=(\w+)/.exec(r)||[])[1]),id=+((/Entity=.*?\bid=(\d+)/.exec(r)||[])[1])||0,e=id?E(id):null;
const cid=(/Entity=.*?\bcardId=(\w*)/.exec(r)||[])[1]||(e&&e.cardId)||undefined;
if(e&&cid&&!e.cardId)e.cardId=cid;
em("BLOCK_START",bs.push(tp,id,cid));sr.onBlockStart(tp,e,r,ty,cx,es,loc);return;
}
if(BE.test(b)){sr.onBlockEnd();em("BLOCK_END",bs.pop());return;}
if(!(x=TC.exec(b)))return;
const raw=x[1].trim(),tag=U(x[2]),val=x[3].trim(),tok=tk(raw);
if(/^(GameEntity|1)$/.test(raw)){
if(tag==="STEP"){const s=U(val);mul=s==="BEGIN_MULLIGAN";em("STEP",{step:s});sr.onStep(s,turn,fid,loc,opp,cx);}
else if(tag==="TURN")em("TURN",{turn:turn=+val||0});
return;
}
if(tag==="FIRST_PLAYER"&&val==="1"&&tok&&tok.p){fid=tok.p;en();return;}
if(tag==="CURRENT_PLAYER"&&val==="1"&&tok)return sr.onCurrentPlayer(tok.p||pids[tok.i]||0);
if(!tok)return;
const e=E(tok.i);
if(tok.p&&e.controller==null)e.controller=tok.p;
if(tok.c&&!e.cardId)e.cardId=tok.c;
if(tag==="ZONE"){if(!e.zone&&tok.z)e.zone=tok.z;zc(e,val,e.zonePos);}
else if(ht(e,tag,val,{local:loc,opp,es,bs,em}))return;
else if(tag===ZP||tag==="FORGED")em(TCK,{entityId:tok.i,tag,value:tag===ZP?(e.zonePos=N(val)):val});
else if(tag==="CLASS"&&e.controller!=null)pc[e.controller]=U(val);
}
function setPlayers(l,p){
const a=+l,b=+p;
if(!(a>0&&b>0&&a!==b)||(!pn&&loc===a&&opp===b))return;
const q=buf;clr();loc=a;opp=b;pn=false;en();
for(const s of q)pb(s);
}
function feedLine(line){
try{
if(typeof line!=="string")return;
const m=LN.exec(line);if(!m)return;
const b=m[1].trim();
if(/^CREATE_GAME\b/.test(b))return reset(df);
if(pn){if(buf.length<4000)buf.push(b);return;}
pb(b);
}catch(_){}
}
const getSnapshot=()=>{try{if(!pn)fl();return en().getIntelSnapshot({currentTurn:pn?0:turn});}catch(_){return{oppSecrets:[],oppHand:{handCount:0,slots:[]}};}};
reset();
return{feedLine,getSnapshot,reset,setPlayers};
}
module.exports={createLiveIntelAdapter};
