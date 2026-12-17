"use strict";

const fs=require("fs"),os=require("os"),path=require("path");
const {assert}=require("../helpers");
const dc=require("../../../src/core/dataClient"),dcp=require("../../../src/core/dataClientParse");
const R=path.join(__dirname,"../../.."),eq=assert.strictEqual;

function testGuards(){
 const dcP=path.join(R,"src/core/dataClient.js"),dcpP=path.join(R,"src/core/dataClientParse.js");
 assert(fs.statSync(dcP).size<=13500&&fs.statSync(dcpP).size<=5500,"core size");
 assert(fs.statSync(__filename).size<=3500,"section 134 <= 3500 B");
 assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(dcP,"utf8")+"\n"+fs.readFileSync(dcpP,"utf8")),"no electron");
 assert(dc.parseMulliganIndexJs===dcp.parseMulliganIndexJs&&dc.parseArchShardJs===dcp.parseArchShardJs);
 assert(dc.buildCardIdIndex===dcp.buildCardIdIndex&&dc.buildDbfIdIndex===dcp.buildDbfIdIndex&&typeof dc.DataClient==="function");
}

function testParsers(){
 eq(dcp.parseMulliganIndexJs('window.FIRESTONE_MULLIGAN_DATA={"卡组列表":[{"卡组代码":"C1"}]};')["卡组列表"][0]["卡组代码"],"C1");
 assert.throws(()=>dcp.parseMulliganIndexJs("bad"),/Invalid mulligan_data\.js/);
 eq(dcp.parseArchShardJs('window.FIRESTONE_ARCH["a-b"]=[{"卡组代码":"C1"}];\nwindow.FIRESTONE_ARCH_META={};',"a-b")[0]["卡组代码"],"C1");
 eq(dcp.parseArchShardJs('window.FIRESTONE_ARCH["x"]=[{"卡组代码":"C2"}];',"a-b")[0]["卡组代码"],"C2");
 assert.throws(()=>dcp.parseArchShardJs("nope","a-b"),/missing FIRESTONE_ARCH/);
 const raw={0:["Z1","Z","-","M"],10:["C1","C",3,"S",-1,1]},bc=dcp.buildCardIdIndex(raw),bd=dcp.buildDbfIdIndex(raw);
 assert(bc.get("Z1").cost==="-"&&bc.get("C1").isQuest&&bc.get("C1").isDamage&&!bd.has(0)&&bd.get(10).cardId==="C1");
 const lN={payload:{数据更新时间:"2026-12-05T00:00:00Z"},dataUpdatedAt:"2026-12-05T00:00:00Z"};
 const ts=(t,c)=>({payload:{数据更新时间:t},fromCache:c});
 eq(dcp.selectIndexCandidate(lN,ts("2026-12-01T00:00:00Z",false)).source,"local");
 eq(dcp.selectIndexCandidate(lN,ts("2026-12-05T00:00:00Z",true)).source,"local");
 eq(dcp.selectIndexCandidate(lN,ts("2026-12-08T00:00:00Z",true)).source,"cache");
 const old=new Map([["C1",{卡组代码:"C1",卡组原型英文:"a",先后手留牌:{先手:{}}}]]),in1=[{卡组代码:"C1",卡组原型英文:"a"}];
 const k=dcp.mergeIndexDecks(in1,old,false),d=dcp.mergeIndexDecks(in1,old,true);
 assert(k.decks[0]["先后手留牌"]&&k.loadedShards[0]==="a"&&!d.decks[0]["先后手留牌"]&&!d.loadedShards.length);
}

async function testProbe(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"hs-134-"));
 try{
  eq(dcp.diagnoseLocalSourceError([dir],null),"local_payload_not_found");
  const file=path.join(dir,"mulligan_data.js");
  fs.writeFileSync(file,"window.FIRESTONE_MULLIGAN_DATA={bad};","utf8");
  eq(await dcp.readLocalCandidateAsync([dir]),null);
  eq(dcp.diagnoseLocalSourceError([dir],null),"local_payload_invalid");
  fs.writeFileSync(file,'window.FIRESTONE_MULLIGAN_DATA={"数据更新时间":"2026-12-05","卡组列表":[{"卡组代码":"A"}]};',"utf8");
  const res=await dcp.readLocalCandidateAsync([dir]);
  assert(res&&res.deckCount===1&&dcp.diagnoseLocalSourceError([dir],res)===null);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

module.exports=async function section134(){
 console.log("\n=== 134. dataClient slim ===");
 testGuards();testParsers();await testProbe();
 console.log("  [PASS] dataClient <= 13.5KB + dataClientParse <= 5.5KB + parse ok");
};
