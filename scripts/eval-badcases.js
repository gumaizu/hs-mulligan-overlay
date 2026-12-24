"use strict";
const fs=require("fs"),path=require("path");
const {assessSurvivalThreat}=require("../src/core/survivalGuard");
const {buildSecretProbeAdvice}=require("../src/core/secretProbeAdvisor");
const {computeBoardAttackSummary}=require("../src/core/hudMetrics");
const {arbitrateCoachSignals}=require("../src/core/coachSignalArbiter");
const {checkBadCaseInvariants}=require("./audit/invariants");
const isObj=(v)=>Boolean(v&&typeof v==="object"&&!Array.isArray(v)),isArr=Array.isArray;
const must=(ok,m)=>{if(!ok)throw new Error(m);};
const HB=["myLethal","oppLethal","oppHasTaunt","meHasTaunt"];
function validateRecord(rec){
if(!isObj(rec))return "root not object";
const ss=rec.stateSnapshot;
if(!isObj(ss))return "missing stateSnapshot";
if(rec.blunderType!=null&&typeof rec.blunderType!=="string")return "blunderType";
if(rec.severity!=null&&typeof rec.severity!=="number")return "severity";
for(const k of["blunder","coachPlan","expect"])if(rec[k]!=null&&!isObj(rec[k]))return k;
if((ss.me!=null&&!isObj(ss.me))||(ss.opp!=null&&!isObj(ss.opp)))return "me/opp";
for(const[o,k]of[[ss.me,"hand"],[ss.me,"minions"],[ss.opp,"minions"]])if(o&&o[k]!=null&&!isArr(o[k]))return k;
return "";
}
function checkExpect(e,r){
const{surv,sec,hud,arb}=r;
for(const k of HB)if(e[k]!=null)must(hud&&hud[k]===e[k],`expect.${k}:${hud?hud[k]:"none"}!=${e[k]}`);
if(e.isThreatened!=null)must(surv&&surv.isThreatened===e.isThreatened,`expect.isThreatened:${surv?surv.isThreatened:"none"}!=${e.isThreatened}`);
const t=[surv&&surv.summary,sec&&sec.summary,hud&&hud.text,arb&&arb.text].filter(Boolean).join("\n");
for(const[k,w]of[["summaryIncludes",true],["summaryExcludes",false]]){
if(e[k]==null)continue;
must(isArr(e[k]),`expect.${k} not array`);
for(const s of e[k])must(t.includes(String(s))===w,`expect.${k}:${s}`);
}
}
function runChecks(rec){
const ss=rec.stateSnapshot,me=isObj(ss.me)?ss.me:{},opp=isObj(ss.opp)?ss.opp:{};
let ran=0,surv=null,sec=null,hud=null,arb=null;
if((isObj(ss.me)&&(me.hp!=null||me.health!=null||me.armor!=null))||(isObj(ss.opp)&&(isArr(opp.minions)||opp.atk!=null||isObj(opp.weapon)))){
surv=assessSurvivalThreat(ss);
must(isObj(surv)&&typeof surv.isThreatened==="boolean"&&typeof surv.summary==="string"&&Number.isFinite(+surv.incomingDamage)&&Number.isFinite(+surv.myEhp),"survivalGuard shape");ran++;
}
const hasSec=(isArr(rec.oppSecrets)&&rec.oppSecrets.length)||(isObj(ss.opp)&&(Number(opp.secretCount)>0||(isArr(opp.secretHints)&&opp.secretHints.length)))||(isArr(ss.oppSecrets)&&ss.oppSecrets.length);
if(hasSec){
sec=buildSecretProbeAdvice(ss,{oppSecrets:rec.oppSecrets||ss.oppSecrets||[]});
must(isObj(sec)&&typeof sec.hasSecrets==="boolean"&&typeof sec.summary==="string","secretProbeAdvisor shape");ran++;
}
if(ss.active===true&&isObj(ss.me)&&isObj(ss.opp)){
hud=computeBoardAttackSummary(ss);
must(isObj(hud)&&hud.valid===true&&typeof hud.text==="string"&&typeof hud.myAttack==="number"&&typeof hud.oppAttack==="number"&&HB.every((k)=>typeof hud[k]==="boolean"),"hudMetrics shape");ran++;
}
let s=isArr(rec.signals)?rec.signals:isArr(rec.coachSignals)?rec.coachSignals:isArr(ss.signals)?ss.signals:null;
if(!s&&rec.guardAudit&&isArr(rec.guardAudit.warnings)&&rec.guardAudit.warnings.length)s=rec.guardAudit.warnings.map((w)=>({type:/斩杀|保命|漏防|致命/.test(String(w))?"survival":"extra",text:String(w)}));
if(!s&&typeof rec.note==="string"&&rec.note.trim())s=[{type:"extra",text:rec.note}];
if(s){
arb=arbitrateCoachSignals(s,{isThreatened:s.some((x)=>x&&x.type==="survival")});
must(isObj(arb)&&typeof arb.text==="string"&&isArr(arb.kept)&&isArr(arb.dropped),"coachSignalArbiter shape");ran++;
}
if(isObj(rec.discoverCase)||isObj(rec.lethalCase)||isObj(rec.greyCase))ran++;
if(isObj(rec.expect)){checkExpect(rec.expect,{surv,sec,hud,arb});ran++;}
const inv=checkBadCaseInvariants(rec);
must(inv.ok,"invariants: "+inv.errors.join("; "));
return ran;
}
function evaluateBadCases(dir){
const out={dir:String(dir||""),total:0,pass:0,skip:0,fail:0,errors:[]};
let files=[];
try{files=fs.readdirSync(dir).filter((f)=>f.endsWith(".json")).sort();}
catch(e){if(e&&e.code!=="ENOENT"){out.fail++;out.errors.push(`${dir}: ${e.message}`);}return out;}
out.total=files.length;
for(const f of files){
try{
const rec=JSON.parse(fs.readFileSync(path.join(dir,f),"utf8"));
const bad=validateRecord(rec);
if(bad)throw new Error(`structure: ${bad}`);
if(runChecks(rec)>0)out.pass++;else out.skip++;
}catch(e){out.fail++;out.errors.push(`${f}: ${e.message}`);}
}
return out;
}
function main(){
const r=evaluateBadCases(process.argv[2]||path.join(__dirname,"..","bad-cases"));
for(const e of r.errors)console.error("[eval:badcases] FAIL "+e);
console.log(`[eval:badcases] total=${r.total} pass=${r.pass} skip=${r.skip} fail=${r.fail}`);
process.exitCode=r.fail>0?1:0;
}
if(require.main===module)main();
module.exports={evaluateBadCases,validateRecord,runChecks};
