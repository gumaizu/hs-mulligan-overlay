"use strict";

const {
  buildMacroContextLine,
  trimNatural,
  MAX_ORDER_CHARS,
  COACH_PERSONA,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  isNearLethal,
  buildLethalWatchLine,
  OPP_MINION_TALK_RE,
} = require("./coachContext");
const {
  sanitizeCoachSteps,
  fitStepsText,
} = require("./coachSteps");
// D77：响应解析（含取舍句抽取）与费用闸整体搬到 coachResponseParser，这里只 re-export。
const {
  MAX_TOTAL_DISPLAY_CHARS,
  COACH_PICKS,
  planCostWithinBudget,
  parseCoachResponse,
} = require("./coachResponseParser");
const { buildTradeoffRule } = require("./tradeoffLine");
const { getCardEffectText } = require("./cardTextIndex");
const { derivePosture, buildKeyTurnWarning, buildPostureLine, nextMana } = require("./tacticalPosture");
const { detectLethal, suggestBestTrades } = require("./combatSolver");
const { buildOppEffectLine } = require("./oppEffect");
const { simulateFromTactical } = require("./turnSimulator");
const {
  buildActiveQuestLine,
  buildQuestRuleLine,
  buildHandOverflowWarning,
  buildDiscountHint,
  GROUNDING_RULE,
  COIN_DISCIPLINE_RULE,
} = require("./questContext");
const { assessSurvivalThreat } = require("./survivalGuard"), { analyzeDrawOutsAndFatigue } = require("./drawOutsAdvisor");
const { buildSecretProbeAdvice } = require("./secretProbeAdvisor"), { arbitrateCoachSignals: arb } = require("./coachSignalArbiter"), { analyzeOpponentThreats: aot } = require("./oppThreatProfile");

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const DEFAULT_OLLAMA_MODEL = "qwen2.5:7b";
// D56：实测热态 150 token / 1169 token prompt 约 4.4~6.4s，12s 只剩 2x 余量，
// 显存不足时 7B 会甩 16% 层到 CPU，抖动一下就误杀 → 15s
const DEFAULT_TIMEOUT_MS = 15000;
// D56：未预热（冷启动实测 72s，其中加载 36.7s）的首次请求单独放宽，预热命中后不再走这条
const COLD_TIMEOUT_MS = 25000;
// 放宽云端预算以透传全部手牌、场上随从、武器与地标的完整中文原文（100字上限）。
const MAX_PROMPT_CHARS = 2600;
const MAX_PROMPT_CHARS_EXTREME = 2800;
const NORMAL_PROMPT_BUDGET = 2200;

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

// 敌方空场时不许出现的「针对敌方随从」话术（7B 特别爱套「冻结高攻怪保命」）。
// 规则本体在 `coachContext.OPP_MINION_TALK_RE`，发现侧共用同一份。

// 盘面指纹与新牌检测已拆到 `boardSignature.js`（D47），这里 re-export 保持旧引用可用。
const {
  buildBoardSignature,
  detectNewHandCards,
  hasNewKnownHandCard,
} = require("./boardSignature");

// D57：一张牌一行的格式化拆到 `cardLineFormat.js`，这里 re-export 保持旧引用可用。
const {
  handManaBudget,
  formatMinionTags,
  formatHandCard,
  buildHandText,
  formatWeaponBrief,
  formatLocationsBrief,
} = require("./cardLineFormat");

/**
 * Local lethal ALWAYS takes precedence over LLM advice to prevent missed lethal.
 */
function shouldSkipAiCoach(boardSnapshot, tactical) {
  if (!boardSnapshot || !boardSnapshot.active) {
    return { skip: true, reason: "inactive" };
  }
  if (!boardSnapshot.isMyTurn) {
    return { skip: true, reason: "not_my_turn" };
  }
  if (tactical && tactical.hasLethal === true) {
    return { skip: true, reason: "lethal_local" };
  }
  return { skip: false, reason: null };
}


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

/**
 * Build a compact multiple-choice prompt from boardSnapshot + playAdvisor options.
 */
function buildCoachPrompt({
  boardSnapshot,
  tactical,
  deckName = "",
  oppArchetype = "",
  oppKeyCards = [],
  cardTextIndex = null,
  playbookHint = "",
  turnSim = null,
  beatdownLine = "",
  handReadLine = "",
  lineCompareBlock = "",
  requireTradeoff = false,
  ledgerLines = "",
  anchorLines = "",
  myDeck = null,
  oppSecrets = [], oppThreats = "", oppInference = null,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const s=assessSurvivalThreat(snap,{cardTextIndex}),d=analyzeDrawOutsAndFatigue(snap,{cardTextIndex,myDeck}),p=buildSecretProbeAdvice(snap,{oppSecrets,cardTextIndex});
  const ot=(typeof oppThreats==="string"?oppThreats:oppThreats?.summary)||oppInference&&aot(oppInference,{nextMana:nextMana(snap,"opp"),cardTextIndex}).summary||"";
  const guardTip=arb([{type:"survival",text:s.isThreatened?s.summary:""},{type:"probe",text:p.summary},{type:"oppThreats",text:ot},{type:"draw",text:d.summary}],{isThreatened:s.isThreatened}).text;

  const myClass = deckName || "我方";
  const oppDesc = [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");
  const myHp = `${me.hp ?? 30}+${me.armor || 0}`;
  const oppHp = `${opp.hp ?? 30}+${opp.armor || 0}`;
  const wpnTxt = formatWeaponBrief(me.weapon, cardTextIndex);
  const locTxt = formatLocationsBrief(me.locations, cardTextIndex) || "无";

  const myBoard = (me.minions || []).slice(0, 7).map((m) => formatMinionTags(m, true, cardTextIndex)).join("; ") || "空场";
  // 空场写「空(无随从)」，防 7B 脑补有怪
  const oppMinionCount = (opp.minions || []).length;
  const oppBoard = oppMinionCount
    ? (opp.minions || []).slice(0, 7).map((m) => formatMinionTags(m, false, cardTextIndex)).join("; ")
    : "空(无随从)";

  const handList = (me.hand || []).slice(0, 10);
  const { budget } = handManaBudget(mana, me.hand);
  // 常规路径：所有已知手牌都补效果；超长时才逐级降级（见下方压缩阶梯）
  const handTxt = buildHandText(handList, cardTextIndex, budget, "all");

  const optionsTxt = formatOptionsBlock(tactical);
  // D57：buildOppWarning 与 buildKeyTurnWarning 同回合去重，优先更具体者。
  const keyWarning = buildKeyTurnWarning({ boardSnapshot: snap, oppKeyCards });
  const macroLine = buildMacroContextLine({
    boardSnapshot: snap,
    deckName,
    oppArchetype,
    oppKeyCards,
    includeWarning: !keyWarning,
  });

  // D42 斩杀警戒：本地没算出必斩但已经够得着时，逼模型把「过墙 / 补伤 / 先找牌」算一遍。
  // 手牌里有发现/过牌时，额外提醒先找牌——这是 7B 最容易漏的一步。
  const nearLethal = isNearLethal(snap, tactical);
  const canDig = handList.some((c) => /发现|抽/.test(getCardEffectText(c.cardId, cardTextIndex)));
  const watchLine = nearLethal
    ? `【斩杀警戒】${buildLethalWatchLine(snap, tactical)}。先把手牌效果、过墙手段、Buff/法强/跳费全算一遍，能本回合斩杀就别拖；${
        canDig
          ? "手牌有发现/过牌，先打它找过墙或补伤，别先把随从全撞在墙上。"
          : "别先把随从全撞在墙上，留够补伤。"
      }`
    : "";

  // D45 战术定调：本地四态（保命/叫杀/抢血/运营）决定这一回合的第一优先级，
  // 并附一条「对手下回合到费就要防的那一手」。7B 一次只记得住一句，所以放 header 最前。
  const posture = derivePosture({ boardSnapshot: snap, tactical, deckName, oppArchetype, cardTextIndex });
  const postureLine = buildPostureLine(posture, keyWarning);

  // D63：本地硬算优先于模型心算。必杀线用 tactical 真值（缺时用 combatSolver 兜底）；
  // 没斩杀才给最多两条已证明赚的交换，绝不把「可能是好交换」甩给 7B 自己加身材。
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

  // D46 敌方持续效果：对面头上的法强、挂着的奥秘、场上的光环随从。
  // 真机症状——对面挂了光环/奥秘，建议里只写「防下回合5费」，像是完全不知道。
  const oppEffectLine = buildOppEffectLine({ boardSnapshot: snap, cardTextIndex });

  // D59 卡组攻略：由 core/deckPlaybook 按需提取（≤90 字），这里是唯一注入点。
  // 它是加分项，超 1200 预算时先丢攻略 —— 姿态与 steps 规则永不让位。
  const playbookLine = String(playbookHint || "").trim()
    ? `【卡组思路】${String(playbookHint).trim()}`
    : "";

  // D86 锚点 / 前瞻：要进 header，必须在拼 header 之前算好；空串零字数。
  const anchorBlock = String(anchorLines || "").trim();
  const questLine = buildActiveQuestLine(snap, cardTextIndex);
  const questRule = buildQuestRuleLine(snap);
  const millWarning = buildHandOverflowWarning(snap, { mode: "play" });
  const discountHint = buildDiscountHint(snap, cardTextIndex);

  let header = [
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
    "steps 每条一句直白操作命令：动词+具体牌名/随从名（如「打出 滑行者巨怪」「寒冰箭 解 3/2 海盗」），一张牌一条；禁止→串联、纯序号、编牌。steps 每一步必须写出具体牌名或随从名，禁止「优先解场/稳住血线/合理分配费用」这类空话。",
    // D77：只有存在可比备选线时才要求取舍句，单路线不占字数也不给假约束。
    ...(requireTradeoff ? [buildTradeoffRule()] : []),
    "按牌面效果配合：先过牌/发现再花剩余法力，战吼与法术联动，别只看身材拍怪；有适费手牌时禁止只点英雄技能，普通英雄技能默认仅作余费兜底并排在出牌之后，除非需要抽牌或补刀解场；自主方案C必须当前法力打得起。",
    oppMinionCount === 0
      ? "敌方场上没有任何随从：只谈站场、抢脸、留解牌、过牌，严禁出现「高攻怪、解场、解怪、解掉、白吃、清场、解嘲讽、冻怪」这类针对敌方随从的话。"
      : "对面有随从时再谈解怪，解不掉就别硬撞。",
    COIN_DISCIPLINE_RULE,
    "效果里写了触发条件就照做：战吼、连击、法力渴求、消耗过法力值、本回合已施法、手牌里有龙等，条件满足再打，别白瞎触发；括号里的「原N费」「原A/B」是印刷值，说明这牌被减费/加过身材。",
    ...buildCoachToneLines("能打满就打满，打不满留牌等下回合 / 血线压不住了先站场"),
    ...(watchLine ? [watchLine] : []),
    '仅输出JSON：{"pick":"A"|"B"|"C","steps":["打出 牌名","点英雄技能"],"reason":"22字内一句大白话"}',
    "",
  ].join("\n");

  // D85 对局台账：剩余牌库 + 双方已交牌。空串时一个字都不加（无数据不占预算）。
  let ledgerBlock = String(ledgerLines || "").trim();

  // 先命名再拼数组：压缩阶梯原先按 bodyLines[0..3]/[5] 取下标，
  // 插一行就会整体错位（D46 已经踩过一次），这里改成按变量拼，后续再加行不会再错。
  const lineSituation = `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(myClass, 12)} vs ${trimEllipsis(oppDesc, 14)} | 法力 ${mana.avail || 0}/${mana.max || 0} | 血甲 ${myHp} vs ${oppHp} | 刀 ${wpnTxt} | 地标 ${locTxt}`;
  const lineMyBoard = `【我方场】${myBoard}`;
  // D46 敌方持续效果（法强 / 奥秘候选 / 光环随从）并进同一元素而不是新增一行，
  // 免得再挤一次压缩阶梯的位置。
  const lineOppBoard = `【敌方场】${oppBoard}${oppEffectLine ? `\n${oppEffectLine}` : ""}`;
  const lineHand = `【手牌】${handTxt}`;
  const lineOptions = `【备选】\n${optionsTxt}`;

  const bodyLines = [
    lineSituation,
    ...(questLine ? [questLine] : []),
    ...(millWarning ? [millWarning] : []),
    ...(discountHint ? [discountHint] : []),
    macroLine,
    lineMyBoard,
    lineOppBoard,
    lineHand,
    ...(ledgerBlock ? [ledgerBlock] : []),
    lineOptions,
  ];

  let prompt = header + bodyLines.join("\n");
  // 预算守卫（D59）：1200 字是硬线，攻略是加分项 —— 宁可丢它，
  // 也不能挤掉姿态与 steps 规则（那两行才是 7B 真正照着做的）。
  // 从 `header` 变量本身删，后续压缩阶梯复用同一个 header，不会把丢掉的行又加回来。
  if (playbookLine && prompt.length > NORMAL_PROMPT_BUDGET) {
    header = header.replace(`${playbookLine}\n`, "");
    prompt = prompt.replace(`${playbookLine}\n`, "");
  }
  // D65：推演行低于必杀线、高于攻略；攻略让完还不够才丢它。
  if (simLine && prompt.length > NORMAL_PROMPT_BUDGET) {
    header = header.replace(`${simLine}\n`, "");
    prompt = prompt.replace(`${simLine}\n`, "");
  }
  // D63：战斗硬算高于攻略但低于姿态与 steps；超线时最后才让位。
  if (combatLine && prompt.length > NORMAL_PROMPT_BUDGET) {
    header = header.replace(`${combatLine}\n`, "");
    prompt = prompt.replace(`${combatLine}\n`, "");
  }
  // D85：台账排在让位链最后——牌库/已交牌有用，但 steps 规则与姿态永远优先。
  if (ledgerBlock && prompt.length > NORMAL_PROMPT_BUDGET) {
    prompt = prompt.replace(`${ledgerBlock}\n`, "");
    ledgerBlock = "";
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    // 阶梯 1：只砍「当前法力打不起」那几张的效果，场面/备选原样保留
    const playableOnly = [
      lineSituation,
      ...(questLine ? [questLine] : []),
      ...(millWarning ? [millWarning] : []),
      ...(discountHint ? [discountHint] : []),
      macroLine,
      lineMyBoard,
      lineOppBoard,
      `【手牌】${buildHandText(handList, cardTextIndex, budget, "playable")}`,
      ...(ledgerBlock ? [ledgerBlock] : []),
      lineOptions,
    ].join("\n");
    prompt = header + playableOnly;
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    // 阶梯 2：效果全砍，同时压场面与大局观，只保结构与备选
    const shrunkBody = [
      lineSituation,
      ...(questLine ? [trimEllipsis(questLine, 90)] : []),
      trimEllipsis(macroLine, 100),
      `【我方场】${trimEllipsis(myBoard, 140)}`,
      `【敌方场】${trimEllipsis(oppBoard, 140)}`,
      `【手牌】${trimEllipsis(buildHandText(handList, null, budget, "none"), 240)}`,
      ...(ledgerBlock ? [trimEllipsis(ledgerBlock, 120)] : []),
      lineOptions,
    ].join("\n");
    prompt = header + shrunkBody;
  }
  return clipText(prompt, MAX_PROMPT_CHARS_EXTREME);
}

module.exports = {
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS,
  COLD_TIMEOUT_MS,
  MAX_PROMPT_CHARS,
  NORMAL_PROMPT_BUDGET,
  MAX_PROMPT_CHARS_EXTREME,
  MAX_TOTAL_DISPLAY_CHARS,
  MAX_ORDER_CHARS,
  COACH_JSON_SCHEMA,
  COACH_PICKS,
  buildBoardSignature,
  detectNewHandCards,
  hasNewKnownHandCard,
  shouldSkipAiCoach,
  buildCoachPrompt,
  buildHandText,
  formatHandCard,
  formatMinionTags,
  parseCoachResponse,
  planCostWithinBudget,
  handManaBudget,
  buildMacroContextLine,
  sanitizeCoachSteps,
  fitStepsText,
  trimNatural,
};
