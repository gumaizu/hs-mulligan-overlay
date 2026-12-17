const fs=require("fs"),path=require("path"),assert=require("assert");
const {analyzeDrawChainOuts:A}=require("../../../src/core/drawChainAdvisor");
const eq=assert.strictEqual,ok=assert.ok;
const idx=new Map([["DR1",["抽一",1,"抽一张牌"]],["DR2",["抽二",2,"抽两张牌"]],["NOPE",["白板",1,"白板随从"]]]);
const deck={remainingTotal:10,cards:[
 {cardId:"B1",name:"火球术",text:"造成3点伤害",remainCopies:2},
 {cardId:"D1",name:"盾牌格挡",text:"获得5点护甲",remainCopies:1},
 {cardId:"A1",name:"烈焰风暴",text:"对所有敌方随从造成伤害",remainCopies:1},
 {cardId:"S1",name:"法强随从",text:"法术伤害+1",remainCopies:1},
 {cardId:"F1",name:"白板",text:"白板随从",remainCopies:1}]};
const st=(h)=>({me:{hand:h}}),fill=(n)=>Array.from({length:n},(_,i)=>({cardId:"F"+i,cost:1}));
const run=(h,o={})=>A(st(h),{myDeck:deck,cardTextIndex:idx,...o});

function sizes(){ok(fs.statSync(path.join(__dirname,"../../../src/core/drawChainAdvisor.js")).size<=5500,"size");}
function zero(){
 for(const [s,o] of [[{},{}],[null,null],[undefined,{}]])eq(A(s,o).summary,"");
 eq(run([{cardId:"DR2",cost:2}],{myDeck:{remainingTotal:0,cards:deck.cards}}).summary,"");
 eq(run([{cardId:"NOPE",cost:1}]).summary,"");
 eq(run([{cardId:"DR2",cost:2}],{myDeck:{remainingTotal:5,cards:[{cardId:"X",text:"白板随从",remainCopies:1}]}}).summary,"");
 const r=run([{cardId:"DR2",cost:2}]);
 ok(r.hasDrawChain&&r.summary==="过牌链(可过2)：直伤20%→53.3%",r.summary);
}
function mana(){
 const one=run([{cardId:"DR1",cost:1}],{availableMana:1});
 eq(one.usableDrawCount,1);eq(one.extraDraws,1);eq(one.baselinePct,20);eq(one.chainedPct,37.8);
 const two=run([{cardId:"DR1",cost:1},{cardId:"DR2",cost:2}],{availableMana:3});
 eq(two.usableDrawCount,2);eq(two.extraDraws,3);eq(two.chainedPct,66.7);ok(two.chainedPct>one.chainedPct);
 const poor=run([{cardId:"DR1",cost:1},{cardId:"DR2",cost:2}],{availableMana:1});
 eq(poor.usableDrawCount,1);eq(poor.extraDraws,1);eq(poor.chainedPct,37.8);
 eq(run([{cardId:"DR2",cost:9}]).usableDrawCount,1);
}
function cap(){
 const nine=run([...fill(8),{cardId:"DR2",cost:2}]);
 eq(nine.extraDraws,2);eq(nine.millRisk,false);ok(!nine.summary.includes("防爆上限"));eq(nine.chainedPct,53.3);
 const ten=run([...fill(9),{cardId:"DR2",cost:2}]);
 eq(ten.extraDraws,1);eq(ten.millRisk,true);ok(ten.summary.includes("可过1/防爆上限"),ten.summary);eq(ten.chainedPct,37.8);
 const ten1=run([...fill(9),{cardId:"DR1",cost:1}]);
 eq(ten1.extraDraws,1);eq(ten1.millRisk,false);
 const thin={remainingTotal:2,cards:[{cardId:"B1",name:"火球术",text:"造成3点伤害",remainCopies:1}]};
 const t2=run([{cardId:"DR2",cost:2}],{myDeck:thin});
 eq(t2.extraDraws,1);eq(t2.millRisk,true);eq(t2.chainedPct,100);ok(t2.summary.includes("50%→100%"));
 eq(run([{cardId:"DR2",cost:2}],{myDeck:{remainingTotal:1,cards:thin.cards}}).summary,"");
 const full=run([...fill(8),{cardId:"DR1",cost:1},{cardId:"DR2",cost:2}]);
 eq(full.extraDraws,2);ok(full.chainedPct<=100);
}
function named(){
 const r=run([{cardId:"DR2",cost:2}],{targetNames:["火球术","不存在"]});
 eq(r.targets[0].type,"named");eq(r.targets[0].label,"火球术");eq(r.targets[0].count,2);
 eq(r.chainedPct,53.3);ok(r.summary.includes("火球术20%→53.3%"));
 ok(!r.targets.some((t)=>t.label==="不存在"));
 eq(run([{cardId:"DR2",cost:2}],{targetNames:[{cardId:"B1"}]}).targets[0].count,2);
 eq(run([{cardId:"DR2",cost:2}],{targetNames:"bad"}).targets.length,4);
}
function malformed(){
 for(const b of [null,undefined,0,"x",[],5,true]){let r;assert.doesNotThrow(()=>{r=A(b,b);});ok(r&&r.summary==="");}
 assert.doesNotThrow(()=>A(st([null,5,"x",{}]),{myDeck:{remainingTotal:"bad",cards:"bad"},cardTextIndex:idx}));
 assert.doesNotThrow(()=>A({me:{hand:[{cardId:"DR1"}]}},{myDeck:{remainingTotal:5,cards:[null,5,{remainCopies:1}]},cardTextIndex:{get(){throw new Error("x");}}}));
 const boom={};Object.defineProperty(boom,"remainingTotal",{get(){throw new Error("x");}});
 eq(A({}, {myDeck:boom}).summary,"");
 const bh={me:{hand:[{get cardId(){throw new Error("x");}}]}};
 eq(A(bh,{myDeck:deck,cardTextIndex:idx}).summary,"");
 assert.doesNotThrow(()=>run([{cardId:"DR1",cost:1}],{db:{getCardMeta(){throw new Error("x");}}}));
}

module.exports=async function section122(){
 console.log("\n=== 122. 过牌链联动 Outs ===");
 sizes();zero();mana();cap();named();malformed();
 console.log("  [122] draw-chain-advisor OK");
};
