"use strict";
const fs=require("fs"),os=require("os"),path=require("path"),assert=require("assert");
const M=require("../../../src/core/mulliganStats"),A=M.aggregateMulliganStats,F=M.formatMulliganCalibrationLine;
const {MatchHistoryStore}=require("../../../src/core/matchHistory");
const {normalizeEntry}=require("../../../src/main/matchHistoryStore");
const eq=assert.strictEqual,deep=assert.deepStrictEqual,ok=assert.ok;
const mk=(result,extra={})=>({result,deckName:"D1",oppClassZh:"WAR",isCoin:false,openingKept:["FIRE"],openingMulliganed:["ICE"],drawnCards:["MISS"],...extra});
const ms=[
 mk("win",{drawnCards:["FIRE"]}),mk("loss"),mk("win",{drawnCards:["FIRE"]}),mk("loss"),mk("win",{drawnCards:["FIRE"]}),
 mk("win",{oppClassZh:"SHA",isCoin:true,openingMulliganed:[],drawnCards:[]}),
 mk("loss",{deckName:"D2",openingKept:["ICE"],openingMulliganed:[],drawnCards:[]}),
 mk("tie"),
];

function basic(){
 const s=A(ms,{deckKey:"D1",oppClass:"WAR",side:"first"});
 eq(s.total,5);eq(s.wins,3);eq(s.baseline.winrate,60);
 const fb=s.cards.FIRE;
 eq(fb.kept.total,5);eq(fb.kept.winrate,60);eq(fb.kept.deltaPct,0);
 eq(fb.mulliganed.total,0);eq(fb.drawn.total,3);eq(fb.drawn.winrate,100);eq(fb.total,5);eq(fb.sufficient,true);
 const ice=s.cards.ICE;
 eq(ice.kept.total,0);eq(ice.mulliganed.total,5);eq(ice.mulliganed.winrate,60);
 eq(s.cards.MISS.drawn.total,2);eq(s.cards.MISS.drawn.deltaPct,-20);
 deep([A(ms,{side:"coin"}).total,A(ms,{oppClass:"SHA"}).total,A(ms,{deckKey:"D2"}).total],[1,1,1]);
 const byId=A([{result:"win",openingKept:[{cardId:"C1",name:"FIRE"}]},{result:"loss",openingKept:["FIRE"]}],{minSamples:1});
 ok(byId.cards.C1&&byId.cards.FIRE&&byId.cards.C1.kept.total===1,"cardId");
}

function calibrate(){
 const s=A(ms,{deckKey:"D1",oppClass:"WAR",side:"first"});
 const line=F(s,"FIRE",{minSamples:5});
 ok(line.includes("留牌60%")&&line.includes("+17.1%")&&line.includes("较基准"),line);
 eq(F(s,"FIRE",{minSamples:6}),"");
 eq(F(s,"NOPE",{minSamples:1}),"");
 ok(F(s,"MISS",{minSamples:2}).includes("-20%"));
 const low=A(ms,{deckKey:"D1",oppClass:"WAR",side:"first",minSamples:99});
 eq(low.cards.FIRE.sufficient,false);eq(F(low,"FIRE",{minSamples:99}),"");
}

function historyCompat(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"hs-124-"));
 try{
  const store=new MatchHistoryStore(path.join(dir,"mh.json"));
  store.recordMatch({fingerprint:"f1",timestamp:Date.now(),deckName:"D1",oppClassZh:"WAR",isCoin:false,result:"win",openingKept:["FIRE"],openingMulliganed:["ICE"],drawnCards:["MISS"]});
  store.recordMatch({fingerprint:"f2",timestamp:Date.now()+1,deckName:"D1",oppClassZh:"WAR",isCoin:false,result:"loss"});
  const st=store.getStats();
  deep([st.overall.total,st.overall.wins,st.overall.winrate,st.bySide.first.total,st.recent.length],[2,1,50,2,2]);
  const a=st.recent.find((m)=>m.fingerprint==="f1"),b=st.recent.find((m)=>m.fingerprint==="f2");
  ok(a&&a.openingKept[0]==="FIRE"&&a.drawnCards[0]==="MISS","saved");
  ok(b&&!("openingKept" in b)&&!("openingMulliganed" in b)&&!("drawnCards" in b),"old untouched");
  ok(st.mulligan&&st.mulligan.cards.FIRE.kept.total===1,"mounted");
  const e0=normalizeEntry({id:"old",result:"win"});
  ok(!("openingKept" in e0)&&!Array.isArray(e0.drawnCards),"norm old");
  const e1=normalizeEntry({id:"new",result:"loss",openingKept:[" FIRE ","",null,{cardId:"B1",name:"ICE"}],openingMulliganed:"bad",drawnCards:[]});
  deep(e1.openingKept,["FIRE",{cardId:"B1",name:"ICE"}]);ok(!("openingMulliganed" in e1));deep(e1.drawnCards,[]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

function malformed(){
 for(const inp of [null,undefined,"x",[]]){const s=A(inp);eq(s.total,0);deep(s.cards,{});}
 eq(F(A([]),"x"),"");
 const old=A([{result:"win",deckName:"x"}],{});eq(old.total,1);deep(old.cards,{});
 assert.doesNotThrow(()=>A([null,5,"x",{},{result:"win",openingKept:"bad",drawnCards:5}],{minSamples:"bad"}));
 assert.doesNotThrow(()=>A([{result:"win",get openingKept(){throw new Error("x");}}]));
 assert.doesNotThrow(()=>F(null,"x"));assert.doesNotThrow(()=>F({cards:{}},"x",null));
 const boom={};Object.defineProperty(boom,"cards",{get(){throw new Error("x");}});
 eq(F(boom,"FIRE"),"");
 eq(F(A(ms),"FIRE",{minSamples:"bad"}),F(A(ms),"FIRE",{minSamples:5}));
}

module.exports=async function section124(){
 console.log("\n=== 124. 起手留牌胜率统计底座 ===");
 basic();calibrate();historyCompat();malformed();
 console.log("  [124] mulligan-stats OK");
};
