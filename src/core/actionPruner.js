"use strict";
// Action equivalence pruner: order sensitivity / canonical pruning / state fingerprint.
const openDb=require("./openCardDb");
const FLAGS=["isRandom","drawsCard","discovers","hasSpellDamage","hasCombo","isOutcast","isFinale","hasAdjacentBuff","triggersSecret"];
const MECHS=["COMBO","OUTCAST","FINALE","DISCOVER","SPELLPOWER"];
const arr=v=>Array.isArray(v)?v:[];
const num=(v,d=0)=>{const n=Number(v);return Number.isFinite(n)?n:d;};
const flag=(o,ks)=>!!o&&ks.some(k=>o[k]===true);
const FACES=["hero","enemyhero","enemy_hero","opphero","opp_hero","face","敌方英雄","对手英雄"];
function hand(s){if(!s||typeof s!=="object")return[];if(Array.isArray(s.hand))return s.hand;return s.me&&Array.isArray(s.me.hand)?s.me.hand:[];}
function handCount(s){if(!s||typeof s!=="object")return 0;const l=hand(s);if(l.length)return l.length;const me=s.me||{};return Math.max(0,num(s.handSize??s.handCount??me.handSize??me.handCount));}
function myMinions(s){if(!s||typeof s!=="object")return[];if(s.me&&Array.isArray(s.me.minions))return s.me.minions;if(Array.isArray(s.myMinions))return s.myMinions;return s.board&&Array.isArray(s.board.mine)?s.board.mine:[];}
function oppMinions(s){if(!s||typeof s!=="object")return[];if(s.opp&&Array.isArray(s.opp.minions))return s.opp.minions;if(Array.isArray(s.oppMinions))return s.oppMinions;return s.board&&Array.isArray(s.board.opp)?s.board.opp:[];}
function metaOf(a,db){const id=a&&(a.cardId??a.id);if(!id)return null;try{if(db&&typeof db.getCardMeta==="function")return db.getCardMeta(id);if(db&&db.cards&&typeof db.cards==="object")return db.cards[id]||null;return openDb.getCardMeta(id);}catch(_){return null;}}
function isOrderSensitiveAction(action,state,{db}={}){const s=state||{},a=action||{};if(num(s.oppSecretsCount)>0||s.hasOppSecret===true)return true;const opp=s.opp||s.opponent||{};if(num(opp.secretsCount??opp.secretCount)>0||arr(opp.secrets).length>0)return true;if(handCount(s)>=9||myMinions(s).length>=6)return true;if(flag(a,FLAGS))return true;const m=metaOf(a,db);if(m){if(arr(m.mechanics).some(x=>MECHS.includes(String(x).toUpperCase())))return true;if(num(m.spellDamage)>0)return true;}return arr(a.mechanics).some(x=>MECHS.includes(String(x).toUpperCase()));}
const typeOf=a=>String((a&&(a.type??a.actionType??a.kind))??"").toUpperCase();
function dedupKey(a){const o=a||{};return[typeOf(o),o.cardId??o.id??"",o.cost??"",o.attack??o.atk??"",o.health??o.hp??"",o.buffKey??"",o.targetId??""].join("|");}
const eidOf=a=>{const n=Number(a&&a.entityId);return Number.isFinite(n)?n:Infinity;};
function groupOf(a,state,db){if(!a||isOrderSensitiveAction(a,state,{db}))return null;const t=typeOf(a);if(/ATTACK/.test(t)||flag(a,["withHero","isHeroAttack","withWeapon"])){const raw=a.targetId??a.target??"";const face=flag(a,["isFace","face"])||raw==null||raw===""||FACES.includes(String(raw).toLowerCase());return face?"attack-face":null;}if(t==="PLAY"||t==="PLAY_CARD"||t==="PLAY_MINION"||t==="PLAY_SPELL"||a.kind==="play")return a.targetId==null||a.targetId===""?"play":null;return null;}
function pruneCandidateActions(actions,state,{prevAction,db}={}){const list=arr(actions);if(!list.length)return[];const win=new Map();for(let i=0;i<list.length;i++){const k=dedupKey(list[i]),cur=win.get(k);if(cur===undefined||eidOf(list[i])<eidOf(list[cur]))win.set(k,i);}const prev=prevAction&&typeof prevAction==="object"?prevAction:null;const pe=prev?eidOf(prev):Infinity;const pg=prev?groupOf(prev,state,db):null;const out=[];for(let i=0;i<list.length;i++){const a=list[i];if(win.get(dedupKey(a))!==i)continue;if(pg&&pe!==Infinity){const e=eidOf(a);if(groupOf(a,state,db)===pg&&e!==Infinity&&e<pe)continue;}out.push(a);}return out;}
function hero(s,side){const o=s||{};return side==="me"?(o.me||o.myHero||o.friendlyHero||{}):(o.opp||o.opponent||o.oppHero||o.enemyHero||o.opponentHero||{});}
const heroFp=h=>`${num(h.hp??h.health,30)}/${num(h.armor)}`;
const wpFp=w=>!w||typeof w!=="object"?"-":`${w.cardId??w.id??""}:${num(w.attack??w.atk)}:${num(w.durability??w.dur)}`;
const hpFp=h=>!h||typeof h!=="object"?"-":`${h.cardId??h.id??""}:${h.used===true||h.exhausted===true||h.usedThisTurn===true?1:0}`;
const hFeat=c=>c==null?"-":typeof c!=="object"?String(c):`${c.cardId??c.id??c.name??""}:${c.cost==null?"":num(c.cost)}`;
function mFeat(m){if(m==null)return"-";if(typeof m!=="object")return String(m);const f=`${m.taunt?"t":""}${m.divineShield?"d":""}${m.stealth?"s":""}${m.frozen?"f":""}`;return`${m.cardId??m.id??m.name??""}:${num(m.attack??m.atk)}:${num(m.health??m.hp??m.maxHealth)}${f?":"+f:""}`;}
function seq(a,fn,pos){const x=arr(a).map(fn);if(!pos)x.sort();return x.join(",");}
function computeStateFingerprint(state,{positionSensitive=false}={}){const s=state||{},m=s.mana||{};const av=num(m.avail??s.availableMana??s.manaAvail),mx=num(m.max??s.maxMana??s.manaMax,av);const me=hero(s,"me"),op=hero(s,"opp"),hd=hand(s),mm=myMinions(s),om=oppMinions(s),oh=arr(op.hand);return[`m${av}/${mx}`,`me${heroFp(me)}`,`opp${heroFp(op)}`,`w:${wpFp(me.weapon||s.myWeapon)}|${wpFp(op.weapon||s.oppWeapon)}`,`hp:${hpFp(me.heroPower||s.myHeroPower)}|${hpFp(op.heroPower||s.oppHeroPower)}`,`sec${num(s.oppSecretsCount??op.secretsCount)}`,`h${hd.length||handCount(s)}[${seq(hd,hFeat,positionSensitive)}]`,`oh${num(op.handCount??s.oppHandCount,oh.length)}[${seq(oh,hFeat,positionSensitive)}]`,`mb${mm.length}[${seq(mm,mFeat,positionSensitive)}]`,`ob${om.length}[${seq(om,mFeat,positionSensitive)}]`].join(";");}
module.exports={isOrderSensitiveAction,pruneCandidateActions,computeStateFingerprint};
