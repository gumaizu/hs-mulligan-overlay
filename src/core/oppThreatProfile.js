"use strict";
const { getCardEffectText: gt } = require("./cardTextIndex");
const T = ["aoe", "removal", "heal", "freeze", "burn"];
const C = {
  aoe: { text: /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有(?:敌方)?随从|对所有其他随从造成/, name: /烈焰风暴|地狱烈焰|暴风雪|奉献|横扫|绝命乱斗|斗|闪电风暴|亵渎|扭曲虚空|烈焰轰击|魔爆术|火山爆发|灭世/ },
  removal: { text: /消灭(?:一个|1个)?(?:敌方)?随从|摧毁(?:一个|1个)?(?:敌方)?随从|变形|变羊|妖术|沉默|移回|闷棍|刺杀|致命射击|斩杀|即死|消灭目标|随机消灭/, name: /变羊术|变形术|妖术|暗言术|刺杀|闷棍|致命射击|消失|埋葬|精神控制|破法者|猫头鹰|沉默|退化|衰变|变形|变羊|移回/ },
  heal: { text: /恢复[^。；]{0,10}生命|回复[^。；]{0,10}生命|治疗|获得[^。；]{0,10}护甲|叠甲|护甲值/, name: /治疗|圣疗|愈合|恢复|滋养|盾牌格挡|护甲|叠甲|生命之树|雷诺|老司机|大地之鳞|救赎|真言术：盾|神圣新星|绝望祷言/ },
  freeze: { text: /冻结|冰冻|无法攻击|不能攻击|锁场/, name: /暴风雪|冰霜新星|冰环|冰锥|寒冰箭|冰冻陷阱|冰冻|冰封|霜冻|冻结|冰枪|雪崩/ },
  burn: { text: /造成[^。；]{0,16}伤害|使[^。；]{0,12}受到[^。；]{0,8}伤害|直接伤害|直伤|打脸/, name: /火球术|寒冰箭|闪电箭|刺骨|杀戮命令|月火术|炎爆术|火把|熔岩爆裂|冰枪术|心灵震爆|灵魂之火|暗影箭|奥术飞弹|奥术冲击|爆炸射击|爆炸陷阱|直伤|火球|炎爆|月火|斩杀/ },
};
const H={aoe:"清场(慎铺杂毛)",removal:"单解/变形(慎单押大哥)",heal:"回血(慎空手交直伤)",freeze:"冰冻/锁场(防被拖节奏)",burn:"直伤/斩杀(留意血线)"};
const JP=["aoe","removal","freeze","burn","heal"];
const nm=v=>v==null||v===""?null:Number.isFinite(Number(v))?Number(v):null;
const ebt=()=>({aoe:[],removal:[],heal:[],freeze:[],burn:[]});
function lk(s,ks,pk){
  if(!s)return"";
  const cs=[s];
  if(s.cards)cs.push(s.cards);
  if(s.data)cs.push(s.data);
  for(const c of cs){
    if(!c)continue;
    if(c instanceof Map){for(const k of ks)if(c.has(k)){const t=pk(c.get(k));if(t)return t;}}
    else if(Array.isArray(c)){for(const k of ks){const h=c.find(x=>x&&(x.cardId===k||x.id===k||x.dbf===k||x.dbfId===k||x.name===k));const t=pk(h);if(t)return t;}}
    else if(typeof c==="object")for(const k of ks)if(c[k]!==undefined){const t=pk(c[k]);if(t)return t;}
  }
  return"";
}
function ct(card,idx,db){
  if(typeof card.text==="string"&&card.text.trim())return card.text.trim();
  const ks=[card.cardId,card.id,card.dbf,card.dbfId,card.name].filter(v=>v!=null&&v!=="");
  const pk=v=>typeof v==="string"?v:v&&typeof v==="object"?v.text||v.cardText||v.description||v.textZh||v.zhText||"":"";
  let t=idx?lk(idx,ks,pk):"";
  if(!t&&idx)for(const k of ks){try{t=gt(String(k),idx)||"";}catch(_){}if(t)break;}
  if(!t&&db)t=lk(db,ks,pk);
  return t||"";
}
function jl(n,ts){
  const a=ts.map((t,i)=>{
    let r=9;
    for(const x of t.types&&t.types.length?t.types:[t.type]){const k=JP.indexOf(x);if(k>=0&&k<r)r=k;}
    return{t,r,i};
  }).filter(x=>x.r<9).sort((x,y)=>x.r-y.r||x.i-y.i);
  const seen=new Set(),pick=[];
  for(const{t}of a){
    const k=String(t.name||t.cardId||"").toUpperCase();
    if(!k||seen.has(k))continue;
    seen.add(k);pick.push(t);
    if(pick.length===3)break;
  }
  if(!pick.length)return"";
  const s=(n===null?"【敌未交】可交:":`【敌下回合${n}费】可交:`)+pick.map(t=>`${t.name}(${t.cost}/${t.remain})`).join("、");
  return s.length<=65?s:s.slice(0,64)+"…";
}
function analyzeOpponentThreats(inf,opts={}){
  let nextMana=null;
  try{
    const o=opts&&typeof opts==="object"?opts:{};
    nextMana=nm(o.nextMana);
    const byType=ebt(),threats=[];
    const cards=inf&&Array.isArray(inf.remainingKeyCards)?inf.remainingKeyCards:[];
    for(const card of cards){
      if(!card||typeof card!=="object")continue;
      const remain=Number(card.remain);
      if(!Number.isFinite(remain)||remain<=0)continue;
      const cn=Number(card.cost),cost=Number.isFinite(cn)?cn:0;
      if(nextMana!==null&&cost>nextMana)continue;
      const name=String(card.name||card.cardId||"").trim();
      const txt=ct(card,o.cardTextIndex,o.db);
      if(!name&&!txt)continue;
      const m=T.filter(t=>(txt?C[t].text:C[t].name).test(txt||name));
      if(!m.length)continue;
      const base={cardId:String(card.cardId||""),name:name||String(card.cardId||""),cost,remain,types:m.slice()};
      threats.push({...base,type:m[0]});
      for(const t of m)byType[t].push({...base,type:t});
    }
    const parts=T.filter(t=>byType[t].length).map(t=>H[t]);
    const summary=parts.length?`${nextMana===null?"敌下回合未交":`敌下回合(${nextMana}费)未交`}：${parts.join("、")}`:"";
    return{nextMana,threats,byType,summary,judgeLine:jl(nextMana,threats)};
  }catch(_){
    return{nextMana,threats:[],byType:ebt(),summary:"",judgeLine:""};
  }
}
module.exports={analyzeOpponentThreats};
