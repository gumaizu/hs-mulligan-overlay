"use strict";
const {createOverlayIntelBridge:mk}=require("./overlayIntelBridge");
const {createBlockStack:mkBs}=require("./blockStack");
const {checkHandBuff:hb,checkHandDiscount:hd,handleCardMarkTag:ht}=require("./handMarkDetector");
const {createSecretEventRouter:mkSr,buildSecretCtx:mkCx}=require("./secretEventRouter");
const COIN="GAME_005",LOCAL=1,OPP=2;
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
const {db,standardSets}=o||{};
let br=null,sec=false,es=new Map(),blk=null,fid=null,turn=0,mul=false;
let secs=new Set(),pc={},pids={},bs=mkBs(),sr=mkSr(em);
const U=(v)=>String(v||"").toUpperCase(),N=(v)=>Number(v)||0;
function en(){
const s=fid===LOCAL;
if(!br||s!==sec){br=mk({db,standardSets,oppPlayerId:OPP,oppGoingSecond:s});sec=s;}
return br;
}
function em(t,p){try{en().feedEvent({type:t,payload:p});}catch(_){}}
function E(id){
let e=es.get(id);
if(!e){e={id,cardId:"",controller:null,zone:"",zonePos:0,cardType:"",cost:null,creator:0};es.set(id,e);}
return e;
}
function tk(t){
const s=String(t||"").trim();
if(/^\d+$/.test(s))return{i:+s};
const m=BR.exec(s);
return m?{i:+m[1],z:U(m[2]),c:(m[3]||"").trim(),p:+m[4]}:null;
}
function ty(e,cid){
if(e&&e.cardType)return U(e.cardType);
const m=cid&&db&&db.cards&&db.cards[cid];
return m&&m.type?U(m.type):"";
}
const cx=()=>mkCx(es,ty,OPP),ge=(ev)=>sr.queue(ev,cx());
function zc(e,to,pos){
const f=U(e.zone),t=U(to);
e.zone=t;if(pos!=null)e.zonePos=N(pos);
const c=e.controller,cid=e.cardId||"";
if(c===OPP){
if(t==="SECRET"&&f!=="SECRET"){
secs.add(e.id);
em("SECRET_PLAYED",bs.meta({entityId:e.id,secretClass:pc[OPP]||"",cost:e.cost,oppClass:pc[OPP]||null}));
}else if(f==="SECRET"&&t!=="SECRET"&&secs.has(e.id)){secs.delete(e.id);sr.markTriggered();em("SECRET_REMOVED",{entityId:e.id});}
if(t==="HAND"||f==="HAND")em("ZONE_CHANGE",bs.meta({entityId:e.id,controller:OPP,fromZone:f,toZone:t,zonePosition:t==="HAND"?e.zonePos:0,cardId:cid,isCoin:cid===COIN},es,e.creator));
}else if(c===LOCAL&&f==="HAND"&&(t==="PLAY"||t==="SECRET")){
const k=ty(e,cid);
if(k==="MINION")ge("PLAY_MINION");else if(k==="SPELL")ge("PLAY_SPELL");
}
if(t==="GRAVEYARD"&&f!=="GRAVEYARD"&&cid&&(c===LOCAL||c===OPP)){const k=ty(e,cid);em("GRAVEYARD_ADD",{entityId:e.id,controller:c,cardId:cid,cardType:k,fromZone:f,turn});if(c===OPP&&f==="PLAY"&&k==="MINION")ge("OPP_MINION_DIED");}
}
function fl(){
const b=blk;if(!b)return;blk=null;
if(b.k==="p")return;
const t=b.t,e=E(b.id),pc0=e.cost;
if(t.CONTROLLER!=null)e.controller=+t.CONTROLLER;
if(t.CARDTYPE)e.cardType=U(t.CARDTYPE);
if(t.CLASS&&e.controller!=null)pc[e.controller]=U(t.CLASS);
if(t.COST!=null&&isFinite(+t.COST))e.cost=+t.COST;
if(t.CREATOR!=null)e.creator=+t.CREATOR||0;
hb(e,t,es,OPP,em);
const pos=t.ZONE_POSITION!=null?N(t.ZONE_POSITION):null;
if(pos!=null&&e.zonePos!==pos){e.zonePos=pos;em("TAG_CHANGE",{entityId:e.id,tag:"ZONE_POSITION",value:pos});}
const nz=t.ZONE?U(t.ZONE):"",to=nz||e.zone||"";
if(!to)return;
let f=e.zone||"";
if(!f&&to==="HAND"&&e.controller===OPP)f=e.cardId===COIN?"GAME":e.creator?"SETASIDE":mul?"DECK":"SETASIDE";
e.zone=f;zc(e,to,e.zonePos);hd(e,pc0,db,OPP,em);
}
function reset(){
es=new Map();blk=null;fid=null;turn=0;mul=false;secs=new Set();pc={};pids={};bs.reset();sr.reset();br=null;en();
}
function feedLine(line){
try{
if(typeof line!=="string"||!line)return;
const m=LN.exec(line);if(!m)return;
const b=m[1].trim(),tl=TL.exec(b);
if(tl){
if(!blk)return;
const k=tl[1].toUpperCase(),v=tl[2].trim();
if(blk.k==="p"){if(k==="FIRST_PLAYER"&&v==="1"){fid=blk.pid;en();}else if(k==="CURRENT_PLAYER"&&v==="1")sr.onCurrentPlayer(blk.pid);return;}
blk.t[k]=v;return;
}
fl();
if(/^CREATE_GAME\b/.test(b)){reset();return;}
let x=PL.exec(b);
if(x){pids[+x[1]]=+x[2];blk={k:"p",pid:+x[2]};return;}
x=FE.exec(b);
if(x){const e=E(+x[1]);e.cardId=(x[2]||"").trim();blk={k:"c",id:e.id,t:{}};return;}
x=SH.exec(b);
if(x){
const id=+(x[1]||x[2]),cid=(x[3]||"").trim(),e=E(id);
if(cid){e.cardId=cid;em("REVEAL",{entityId:id,cardId:cid});if(secs.has(id)){secs.delete(id);sr.markTriggered();em("SECRET_REVEALED",{entityId:id,cardId:cid});}}
else if(b[0]==="C"){e.cardId="";em("HIDE",{entityId:id});}
blk={k:"c",id,t:{}};return;
}
x=HI.exec(b);
if(x){em("HIDE",{entityId:+(x[1]||x[2])});return;}
x=BL.exec(b);
if(x){
const r=x[1],bt=/BlockType=(\w+)/.exec(r),type=bt?bt[1].toUpperCase():"";
const emt=/Entity=.*?\bid=(\d+)/.exec(r),id=emt?+emt[1]:0,e=id?E(id):null;
const cdm=/Entity=.*?\bcardId=([A-Za-z0-9_]*)/.exec(r),cid=(cdm&&cdm[1])||(e&&e.cardId)||undefined;
if(e&&cid&&!e.cardId)e.cardId=cid;
em("BLOCK_START",bs.push(type,id,cid));
sr.onBlockStart(type,e,r,ty,cx,es,LOCAL);
return;
}
if(BE.test(b)){sr.onBlockEnd();em("BLOCK_END",bs.pop());return;}
x=TC.exec(b);if(!x)return;
const raw=x[1].trim(),tag=U(x[2]),val=x[3].trim(),tok=tk(raw);
if(/^(GameEntity|1)$/.test(raw)){
if(tag==="STEP"){const s=U(val);mul=s==="BEGIN_MULLIGAN";em("STEP",{step:s});sr.onStep(s,turn,fid,LOCAL,OPP,cx);}
else if(tag==="TURN"){turn=+val||0;em("TURN",{turn});}
return;
}
if(tag==="FIRST_PLAYER"&&val==="1"&&tok&&tok.p){fid=tok.p;en();return;}
if(tag==="CURRENT_PLAYER"&&val==="1"&&tok){sr.onCurrentPlayer(tok.p||pids[tok.i]||0);return;}
if(!tok)return;
const e=E(tok.i);
if(tok.p&&e.controller==null)e.controller=tok.p;
if(tok.c&&!e.cardId)e.cardId=tok.c;
if(tag==="ZONE"){if(!e.zone&&tok.z)e.zone=tok.z;zc(e,val,e.zonePos);}
else if(ht(e,tag,val,{local:LOCAL,opp:OPP,es,bs,em}))return;
else if(tag==="ZONE_POSITION"){e.zonePos=N(val);em("TAG_CHANGE",{entityId:tok.i,tag,value:e.zonePos});}
else if(tag==="FORGED")em("TAG_CHANGE",{entityId:tok.i,tag,value:val});
else if(tag==="CLASS"&&e.controller!=null)pc[e.controller]=U(val);
}catch(_){}
}
const getSnapshot=()=>{try{fl();return en().getIntelSnapshot({currentTurn:turn});}catch(_){return{oppSecrets:[],oppHand:{handCount:0,slots:[]}};}};
reset();
return{feedLine,getSnapshot,reset};
}
module.exports={createLiveIntelAdapter};
