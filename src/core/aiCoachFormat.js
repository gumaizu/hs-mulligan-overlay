"use strict";

const {
  COACH_PERSONA,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  isNearLethal,
  buildLethalWatchLine,
} = require("./coachContext");
const { getCardEffectText } = require("./cardTextIndex");
const { detectLethal, suggestBestTrades } = require("./combatSolver");
const { simulateFromTactical } = require("./turnSimulator");
const { buildTradeoffRule } = require("./tradeoffLine");
const { GROUNDING_RULE, COIN_DISCIPLINE_RULE } = require("./questContext");
const { nextMana } = require("./tacticalPosture");
const { assessSurvivalThreat } = require("./survivalGuard");
const { analyzeDrawOutsAndFatigue } = require("./drawOutsAdvisor");
const { buildSecretProbeAdvice } = require("./secretProbeAdvisor");
const { arbitrateCoachSignals: arb } = require("./coachSignalArbiter");
const { analyzeOpponentThreats: aot } = require("./oppThreatProfile");
const { COACH_PICKS } = require("./coachResponseParser");

const COACH_JSON_SCHEMA = {
  type: "object",
  properties: {
    pick: { type: "string", enum: COACH_PICKS },
    // D41：`order` 单字符串 + `→` 拼接退役，改成一条命令一个元素的数组
    steps: { type: "array", items: { type: "string" } },
    reason: { type: "string" },
    // D77：只在存在备选线时要求；单路线模型不写也不影响（不列入 required）
    tradeoff: { type: "string" },
  },
  required: ["pick", "steps", "reason"],
};

function formatOptionsBlock(tactical) {
  const sug = tactical && tactical.playSuggestion;
  const alts = sug && Array.isArray(sug.alternatives) ? sug.alternatives : [];
  if (alts.length > 0) {
    return alts
      .slice(0, 2)
      .map((opt, idx) => {
        const lbl = opt.label || (idx === 0 ? "A" : "B");
        const tag = idx === 0 ? "(本地推荐)" : "(备选)";
        const route = (opt.steps && opt.steps.length ? opt.steps.slice(0, 4).join("；") : opt.summary) || "空过";
        return `${lbl}${tag}: ${trimEllipsis(route, 72)}`;
      })
      .join("\n");
  }
  if (sug) {
    const route = (sug.steps && sug.steps.length ? sug.steps.slice(0, 4).join("；") : sug.summary) || "空过";
    return `A(本地推荐): ${trimEllipsis(route, 72)}`;
  }
  return "A(本地推荐): 空过 / 结束回合";
}

function buildCoachGuardTip(snap, { myDeck, oppSecrets, cardTextIndex, oppThreats, oppInference }) {
  const s=assessSurvivalThreat(snap,{cardTextIndex}),d=analyzeDrawOutsAndFatigue(snap,{cardTextIndex,myDeck}),p=buildSecretProbeAdvice(snap,{oppSecrets,cardTextIndex});
  const ot=(typeof oppThreats==="string"?oppThreats:oppThreats?.summary)||oppInference&&aot(oppInference,{nextMana:nextMana(snap,"opp"),cardTextIndex}).summary||"";
  return arb([{type:"survival",text:s.isThreatened?s.summary:""},{type:"probe",text:p.summary},{type:"oppThreats",text:ot},{type:"draw",text:d.summary}],{isThreatened:s.isThreatened}).text;
}

function formatWatchLine(snap, tactical, handList, cardTextIndex) {
  const nearLethal = isNearLethal(snap, tactical);
  const canDig = handList.some((c) => /发现|抽/.test(getCardEffectText(c.cardId, cardTextIndex)));
  return nearLethal
    ? `【斩杀警戒】${buildLethalWatchLine(snap, tactical)}。先把手牌效果、过墙手段、Buff/法强/跳费全算一遍，能本回合斩杀就别拖；${
        canDig
          ? "手牌有发现/过牌，先打它找过墙或补伤，别先把随从全撞在墙上。"
          : "别先把随从全撞在墙上，留够补伤。"
      }`
    : "";
}

function buildCombatAndSimLines(snap, tactical, turnSim) {
  const lethal = detectLethal(snap, { tactical });
  const tradeText = lethal.isLethal
    ? ""
    : suggestBestTrades(snap, { lethal, tactical });
  const combatLine = lethal.isLethal
    ? `【必杀线】${lethal.summary}；优先走斩杀路线，勿多余解场。`
    : tradeText
      ? `【推荐交换】${tradeText}`
      : "";

  // D65 单回合局部推演：只在没有【必杀线】时给一句最优终局路线；有必杀线就让位不重复。
  // 显式传入 turnSim（外部算好）优先，否则从 tactical 的备选现算；异常一律静默回退。
  let simLine = "";
  if (!lethal.isLethal) {
    const sim = turnSim || simulateFromTactical(snap, tactical, { cardIdIndex: null });
    if (sim && sim.summary && sim.score > 0) simLine = `【最优推演】${clipText(sim.summary, 55)}`;
  }
  return { combatLine, simLine };
}

function buildCoachHeader({ anchorBlock, beatdownLine, handReadLine, lineCompareBlock, postureLine, guardTip, combatLine, simLine, playbookLine, questRule, requireTradeoff, oppMinionCount, watchLine }) {
  return [
    `你是${COACH_PERSONA}。本地已排除斩杀；备选只是按数值算的参考，你可以挑一个、微调顺序，或者给出更好的自主方案C。`,
    GROUNDING_RULE,
    // D86 本局锚点 / 下回合前瞻：整局层面的前提，排在所有盘面细节之前、定位之后。
    ...(anchorBlock ? [anchorBlock] : []),
    // D75 攻防定位：整局的宏观前提，必须排在所有盘面细节之前。
    ...(beatdownLine ? [beatdownLine] : []),
    // D76 读牌：紧跟定位之后。没有长捏牌时是空串，不留空行也不占字数。
    ...(handReadLine ? [handReadLine] : []),
    // D77 备选对比：定位 → 读牌 → 备选。单路线静默时同样是空串。
    ...(lineCompareBlock ? [lineCompareBlock] : []),
    ...(postureLine ? [postureLine] : []),
    ...(guardTip ? [guardTip] : []),
    ...(combatLine ? [combatLine] : []),
    ...(simLine ? [simLine] : []),
    ...(playbookLine ? [playbookLine] : []),
    ...(questRule ? [questRule] : []),
    // D79：steps 规则压短并把「具体牌名」提到最硬的一条；空话会被 parser 判废。
    "steps 每条一句直白操作命令：动词+具体牌名/随从名（如「打出 滑行者巨怪」「寒冰箭 解 3/2 海盗」），一张牌一条；禁止→串联、纯序号、编牌，禁止「优先解场/稳住血线/合理分配费用」这类空话。",
    // D77：只有存在可比备选线时才要求取舍句，单路线不占字数也不给假约束。
    ...(requireTradeoff ? [buildTradeoffRule()] : []),
    "按牌面效果配合：过牌/发现再花余费，战吼法术联动，别只看身材拍怪；有适费牌禁只点技能，技能仅余费兜底并排在出牌之后，除非需要抽牌或补刀解场；方案C须够费。有【二段斩杀】/【定向抽】规划跨回合节奏，别白交直伤/解牌；遇【组合技】/【防爆牌】多回合防破坏，缺组件切PlanB。出牌前换对手视角验最痛反制(解场/反杀/破坏)，避开白送节奏。",
    oppMinionCount === 0
      ? "敌方场上没有任何随从：只谈站场、抢脸、留解牌、过牌，严禁出现「高攻怪、解场、解怪、解掉、白吃、清场、解嘲讽、冻怪」这类针对敌方随从的话。"
      : "对面有随从时再谈解怪，解不掉就别硬撞。",
    COIN_DISCIPLINE_RULE,
    "效果里写了触发条件就照做：战吼、连击、法力渴求、消耗过法力值、本回合已施法、手牌里有龙等，满足再打别白瞎；括号里的「原N费」「原A/B」是印刷值，说明这牌被减费/加过身材。",
    ...buildCoachToneLines("能打满就打满，打不满留牌等下回合 / 血线压不住了先站场"),
    ...(watchLine ? [watchLine] : []),
    '仅输出JSON：{"pick":"A"|"B"|"C","steps":["打出 牌名","点英雄技能"],"reason":"22字内一句大白话"}',
    "",
  ].join("\n");
}

module.exports = {
  COACH_JSON_SCHEMA,
  formatOptionsBlock,
  buildCoachGuardTip,
  formatWatchLine,
  buildCombatAndSimLines,
  buildCoachHeader,
};
