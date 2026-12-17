"use strict";
const MB=1048576,R="[REDACTED]",U="[Unreadable]",T=Object.freeze({warnRssMB:350,criticalRssMB:600,peakWarnMB:500,peakCriticalMB:800,baselineDriftWarnMB:180,baselineDriftCriticalMB:350,baselineRatioWarn:2,baselineRatioCritical:3,minBaselineForRatioMB:32});
const SEC=/api[_-]?key|token|secret|password|passwd|auth(?:orization)?|cookie|credential|bearer|private[_-]?key/i;
const rnd=(v,k=10)=>Math.round((v+Number.EPSILON)*k)/k,obj=(v)=>!!(v&&typeof v==="object"),fin=(v)=>typeof v==="number"&&Number.isFinite(v),A=Array.isArray;
const get=(o,k)=>{try{return obj(o)?o[k]:undefined;}catch(_){return undefined;}};
const mb=(b,m)=>fin(m)&&m>=0?rnd(m):fin(b)&&b>=0?rnd(b/MB):null;
const RX=[[/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,`Bearer ${R}`],[/\b(?:sk|rk|pk|ghp|gho|xox[baprs])-[A-Za-z0-9_-]{8,}\b/gi,"[REDACTED_KEY]"],[/((?:api[_-]?key|token|secret|password|passwd)=)([^&\s"']+)/gi,`$1${R}`],[/([A-Za-z]:[\\/]+Users[\\/]+)([^\\/\s"']+)/gi,"$1<USER>"],[/(\/(?:Users|home)\/)([^/\s"']+)/g,"$1<USER>"],[/[\w\u4e00-\u9fa5.-]{2,24}#\d{3,6}/g,"<BATTLETAG>"]];
function redactText(t){let s=typeof t==="string"?t:String(t??"");for(const[p,q]of RX)s=s.replace(p,q);return s.length>500?`${s.slice(0,500)}...(truncated)`:s;}
function san(v,d=0,seen=new WeakSet()){
 const t=typeof v,rt=redactText;
 if(v==null||t==="boolean")return v??null;if(t==="string")return rt(v);if(t==="number")return fin(v)?v:null;if(t==="bigint")return String(v);if(t!=="object")return undefined;
 if(v instanceof Date)return fin(v.getTime())?v.toISOString():null;
 if(v instanceof Error)return{name:rt(v.name||"Error"),message:rt(v.message||"")};
 if(seen.has(v))return "[Circular]";if(d>6)return "[Truncated]";seen.add(v);
 try{
  if(A(v))return v.slice(0,50).map((x)=>san(x,d+1,seen)??null);
  const out={};let ks;try{ks=Object.keys(v);}catch(_){return U;}
  for(const k of ks.slice(0,60)){
   let w;try{w=v[k];}catch(_){out[k]=U;continue;}
   if(w===undefined||typeof w==="function"||typeof w==="symbol")continue;
   if(SEC.test(k)&&w!==null&&w!=="")out[k]=R;else{const y=san(w,d+1,seen);if(y!==undefined)out[k]=y;}
  }
  return out;
 }finally{seen.delete(v);}
}
function evaluateMemoryHealth(sample,opts={}){
 const o=obj(opts)?opts:{},c=get(o,"thresholds"),th={...T};
 for(const k in T){const v=get(c,k)??get(o,k);if(fin(v)&&v>=0)th[k]=v;}
 const pk=(x,k)=>mb(get(x,k+"Bytes")??get(x,k),get(x,k+"MB")),pv=(k)=>pk(o,k)??pk(sample,k);
 const rss=typeof sample==="number"?mb(sample):pk(sample,"rss"),heap=pk(sample,"heapUsed"),ep=pv("peakRss"),base=pv("baselineRss");
 const ok=rss!=null,peak=ok?(ep!=null?rnd(Math.max(rss,ep)):rss):ep,delta=ok&&base!=null?rnd(rss-base):null,ratio=ok&&base>0?rnd(rss/base,100):null;
 const reasons=[];let level="ok";
 if(ok){
  const rs=[[rss,"warnRssMB","criticalRssMB","RSS"],[peak,"peakWarnMB","peakCriticalMB","峰值"],[delta,"baselineDriftWarnMB","baselineDriftCriticalMB","增+"]];
  if(base>=th.minBaselineForRatioMB&&ratio!=null)rs.push([ratio,"baselineRatioWarn","baselineRatioCritical","基线","x"]);
  for(const[v,wk,ck,p,u="MB"]of rs){if(v==null)continue;if(v>=th[ck]){reasons.push(`${p}${v}${u}>=${th[ck]}${u}`);level="critical";}else if(v>=th[wk]){reasons.push(`${p}${v}${u}>=${th[wk]}${u}`);if(level==="ok")level="warn";}}
 }
 const tag=level==="critical"?"严重":level==="warn"?"预警":"正常";
 return{valid:ok,level,rssMB:rss,peakRssMB:peak,baselineRssMB:base,deltaMB:delta,baselineRatio:ratio,heapUsedMB:heap,thresholds:th,reasons,summary:!ok?"无采样":reasons.length?`${tag}:${reasons.join(";")}`:`${tag}:RSS ${rss}MB`};
}
function buildDiagnosticsSnapshot(input={},opts={}){
 const s=obj(input)?input:{},o=obj(opts)?opts:{},K=Object.keys;
 let ts="";try{const d=new Date(o.now??Date.now());if(fin(d.getTime()))ts=d.toISOString();}catch(_){}if(!ts)ts=new Date().toISOString();
 const memory=evaluateMemoryHealth(get(s,"memory"),get(o,"memoryOpts")||o),out={schemaVersion:1,generatedAt:ts,status:"ok"};
 for(const k of["app","logConfig","watcher","aiCoach","game","extra"])out[k]=san(get(s,k))||{};
 const re=get(s,"errors"),errors=A(re)?san(re.slice(-10)):[],{logConfig:lc,watcher:w,aiCoach:ai,game:g}=out,ns=[];
 const hasLc=!!K(lc).length,hasW=!!K(w).length,badLc=hasLc&&(lc.exists===false||lc.configured===false),badW=hasW&&!w.logsDir,badAi=!!(ai.lastError||ai.error);
 const missLim=hasLc&&(lc.fileSizeLimitUnlimited===false||(A(lc.missingKeys)&&lc.missingKeys.some((k)=>/FileSizeLimit/i.test(k))));
 ns.push(...[
  badLc?"未配置log.config:一键写入配置并重启":missLim?"缺FileSizeLimit=0:重写入防截断":hasLc&&lc.fullyConfigured===false?"log.config缺键:补全Verbose":"",
  badW?"未定位Logs:手动选Logs 文件夹":hasW&&!w.powerLogPath&&!w.filePath?"未见Power.log:重启进对战":"",
  memory.level==="critical"?"内存严重阈值:局后重启":memory.level==="warn"?"内存偏高:留意增长":"",
  ai.enabled!==false&&(badAi||ai.timeoutCount>0)?"AI异常:查127.0.0.1与代理":"",
  errors.length||g.parserErrors>0?"异常:导出JSON附Power.log":""
 ].filter(Boolean));
 if(!ns.length)ns.push("状态正常");
 if(memory.level==="critical"||badLc||badW)out.status="critical";
 else if(memory.level==="warn"||errors.length||(hasLc&&lc.fullyConfigured===false)||badAi)out.status="warn";
 return{...out,memory,errors,nextSteps:ns};
}
module.exports={DEFAULT_MEMORY_THRESHOLDS:T,redactText,evaluateMemoryHealth,buildDiagnosticsSnapshot};
