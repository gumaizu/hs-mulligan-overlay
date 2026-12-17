"use strict";
const fs=require("fs"),os=require("os"),path=require("path"),assert=require("assert");
const {mkEmitter,mkSpy}=require("../helpers");
const {setupParserEvents}=require("../../../src/main/parserEvents");
const {MatchHistoryStore}=require("../../../src/core/matchHistory");
const eq=assert.strictEqual,deep=assert.deepStrictEqual,ok=assert.ok,nd=(fn)=>assert.doesNotThrow(fn);

function mk(store){
 const parser=Object.assign(mkEmitter(),{entities:new Map(),localPlayerId:1,displayTurn:0,mainGameStarted:false});
 const spy=mkSpy();
 const state={parser,decksParser:mkEmitter(),configStore:{get:()=>false},gameSeq:0,
  matchHistory:{recordMatch:e=>{spy.fn("recordMatch")(e);if(store)store.recordMatch(e);}}};
 setupParserEvents({state,flushTrackerPush(){},scheduleTrackerPush(){},recomputeMulliganAdvice(){},
  syncSlotStrip(){},pushPanelState(){},maybeApplyPowerFallback:()=>Promise.resolve()});
 const ent=(id,cardId,zone,controller=1)=>parser.entities.set(id,{id,cardId,zone,controller});
 const move=(id,zone,turn)=>{parser.entities.get(id).zone=zone;if(turn!=null)parser.displayTurn=turn;parser.emit("tracker:update");};
 return {state,parser,spy,ent,move};
}
const END=(fp,result="win")=>({result,fingerprint:fp,oppClassZh:"法师",friendlyClassZh:"战士",isCoin:false,turns:5});
const noKeys=(e)=>!("openingKept" in e)&&!("openingMulliganed" in e)&&!("drawnCards" in e);

function wired(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"hs-126-"));
 try{
  const store=new MatchHistoryStore(path.join(dir,"mh.json")),{parser,spy,ent,move}=mk(store);
  parser.emit("game:create");
  ent(101,"KEEP1","HAND");ent(102,"MULL1","HAND");ent(103,"DRAW1","DECK");
  ent(104,"REPL1","DECK");ent(105,"BOUNCE1","PLAY");ent(201,"OPP1","DECK",2);
  parser.emit("mulligan:start",{mulliganCards:[{entityId:101,cardId:"KEEP1"},{entityId:102,cardId:"MULL1"}]});
  move(102,"DECK");move(104,"HAND");parser.emit("mulligan:end");
  parser.mainGameStarted=true;move(103,"HAND",1);move(105,"HAND",2);move(201,"HAND",2);
  parser.emit("game:end",END("fp1"));
  const a=spy.calls.recordMatch[0][0];
  deep(a.openingKept,["KEEP1"]);deep(a.openingMulliganed,["MULL1"]);deep(a.drawnCards,["DRAW1"]);
  const mc=store.getStats().mulligan.cards;
  eq(mc.KEEP1.kept.total,1);eq(mc.MULL1.mulliganed.total,1);eq(mc.DRAW1.drawn.total,1);
  ok(!mc.REPL1&&!mc.BOUNCE1&&!mc.OPP1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

function reset(){
 const {parser,spy,ent,move}=mk();
 parser.emit("game:create");
 ent(101,"A","HAND");ent(102,"B","HAND");
 parser.emit("mulligan:start",{mulliganCards:[{entityId:101,cardId:"A"},{entityId:102,cardId:"B"}]});
 move(102,"DECK");parser.mainGameStarted=true;parser.displayTurn=2;parser.emit("tracker:update");
 parser.emit("game:end",END("g1"));
 deep(spy.calls.recordMatch[0][0].openingKept,["A"]);deep(spy.calls.recordMatch[0][0].openingMulliganed,["B"]);
 parser.emit("game:create");parser.emit("game:end",END("g2","loss"));
 ok(noKeys(spy.calls.recordMatch[1][0]));
 const b=mk();
 b.parser.emit("game:create");
 b.ent(301,"X","HAND");b.ent(302,"Y","HAND");b.ent(303,"OLD","DECK");b.ent(304,"NEW","DECK");
 b.parser.emit("mulligan:start",{mulliganCards:[{entityId:301,cardId:"X"},{entityId:302,cardId:"Y"}]});
 b.move(302,"DECK");b.parser.mainGameStarted=true;b.move(303,"HAND",3);
 b.parser.displayTurn=1;b.parser.emit("tracker:update");
 b.move(304,"HAND");b.parser.emit("game:end",END("g3"));
 const g3=b.spy.calls.recordMatch[0][0];
 ok(!("openingKept" in g3)&&!("openingMulliganed" in g3));
 deep(g3.drawnCards,["NEW"]);
}

function degraded(){
 const {state,parser,spy}=mk();
 parser.emit("game:create");
 nd(()=>parser.emit("mulligan:start"));nd(()=>parser.emit("tracker:update"));nd(()=>parser.emit("mulligan:end"));
 parser.emit("game:end",END("d1"));
 ok(noKeys(spy.calls.recordMatch[0][0]));
 parser.emit("game:create");
 nd(()=>parser.emit("mulligan:start",{mulliganCards:[null,{}, {entityId:1},{entityId:2,cardId:""}]}));
 parser.entities={forEach(){throw new Error("boom");}};
 nd(()=>parser.emit("tracker:update"));
 parser.emit("game:end",END("d2","loss"));
 ok(noKeys(spy.calls.recordMatch[1][0]));
 nd(()=>state.onSceneLeaveGameplay());
}

module.exports=async function section126(){
 console.log("\n=== 126. parserEvents 起手留牌与抽牌采集 ===");
 wired();reset();degraded();
 console.log("  [126] parser-mulligan-collect OK");
};
