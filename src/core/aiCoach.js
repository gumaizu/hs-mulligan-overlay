"use strict";

const {
  buildMacroContextLine,
  trimNatural,
  MAX_ORDER_CHARS,
  clipText,
  trimEllipsis,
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
const { derivePosture, buildKeyTurnWarning, buildPostureLine } = require("./tacticalPosture");
const { buildOppEffectLine } = require("./oppEffect");
const {
  GROUNDING_RULE,
  COIN_DISCIPLINE_RULE,
  buildActiveQuestLine,
  buildQuestRuleLine,
  buildHandOverflowWarning,
  buildDiscountHint,
} = require("./questContext");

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
const ARENA_PROMPT_BUDGET = 1200;
const ARENA_PRINCIPLE = "【地下竞技场】优先打满曲线、做有利交换争节奏、保单卡质量与即时价值；解牌留给关键威胁，并防对手职业AoE费用点与反击。";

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
const {
  COACH_JSON_SCHEMA,
  formatOptionsBlock,
  buildCoachGuardTip,
  formatWatchLine,
  buildCombatAndSimLines,
  buildCoachHeader,
} = require("./aiCoachFormat");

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



/**
 * Build a compact multiple-choice prompt from boardSnapshot + playAdvisor options.
 */
function buildCoachPrompt(ctx = {}) {
  const {
    boardSnapshot, tactical, cardTextIndex = null, turnSim = null, myDeck = null,
    oppSecrets = [], isArena: explicitArena = false,
  } = ctx;
  const isArena = explicitArena || ctx.trackerSnapshot?.isArena;
  // 先选模式再解包，避免读取构筑画像，也不接收带攻略的锚点或预拼文本。
  const {
    deckName = "", oppArchetype = "", oppKeyCards = [], oppThreats = "", oppInference = null,
    playbookHint = "", beatdownLine = "", handReadLine = "", lineCompareBlock = "",
    requireTradeoff = false, ledgerLines = "", anchorLines = "", tutorLine = "",
  } = isArena ? {} : ctx;
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const guardTip = buildCoachGuardTip(snap, { myDeck, oppSecrets, cardTextIndex, oppThreats, oppInference });

  const myClass = (isArena ? me.classZh : deckName) || "我方";
  const oppDesc = isArena ? opp.classZh || "对手" : [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");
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
  const keyWarning = isArena ? "" : buildKeyTurnWarning({ boardSnapshot: snap, oppKeyCards });
  const macroLine = buildMacroContextLine({
    isArena,
    boardSnapshot: snap,
    deckName,
    oppArchetype,
    oppKeyCards,
    includeWarning: !keyWarning,
  });

  // D42 斩杀警戒：本地没算出必斩但已经够得着时，逼模型把「过墙 / 补伤 / 先找牌」算一遍。
  // 手牌里有发现/过牌时，额外提醒先找牌——这是 7B 最容易漏的一步。
  const watchLine = formatWatchLine(snap, tactical, handList, cardTextIndex);

  // D45 战术定调：本地四态（保命/叫杀/抢血/运营）决定这一回合的第一优先级，
  // 并附一条「对手下回合到费就要防的那一手」。7B 一次只记得住一句，所以放 header 最前。
  const posture = derivePosture({ boardSnapshot: snap, tactical, deckName, oppArchetype, cardTextIndex });
  const postureLine = buildPostureLine(posture, keyWarning, !isArena && tactical && tactical.planBAlert);

  // D63：本地硬算优先于模型心算。必杀线用 tactical 真值（缺时用 combatSolver 兜底）；
  // 没斩杀才给最多两条已证明赚的交换，绝不把「可能是好交换」甩给 7B 自己加身材。
  const { combatLine, simLine } = buildCombatAndSimLines(snap, tactical, turnSim);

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
  const lineSituation = `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(myClass, 12)} vs ${trimEllipsis(oppDesc, 14)} | 法力 ${mana.avail || 0}/${mana.max || 0} | 血甲 ${myHp} vs ${oppHp} | 刀 ${wpnTxt} | 地标 ${locTxt}`;

  if (isArena) {
    // 给职业费用点、硬算和备选预留空间。满场时先去效果，再按剩余预算补通用情报。
    const lines = [
      ARENA_PRINCIPLE, GROUNDING_RULE, COIN_DISCIPLINE_RULE,
      'steps 每条一句直白操作命令，写具体牌名和目标，不能超费。优先走必杀线。仅输出JSON：{"pick":"A"|"B"|"C","steps":["打出 牌名"],"reason":"22字内一句大白话"}',
      trimEllipsis(lineSituation, 120), macroLine, postureLine, combatLine, simLine,
      `【备选】\n${clipText(optionsTxt, 180)}`,
    ].filter(Boolean);
    const boardLines = (mine, theirs, hand) => [`【我方场】${mine}`, `【敌方场】${theirs}`, `【手牌】${hand}`];
    const room = ARENA_PROMPT_BUDGET - lines.join("\n").length - 1;
    let cards = boardLines(myBoard, oppBoard, handTxt);
    if (cards.join("\n").length > room) {
      const brief = (side, friendly) => (side.minions || []).slice(0, 7)
        .map((m) => formatMinionTags(m, friendly)).join("; ") || "空";
      cards = boardLines(brief(me, true), brief(opp, false), buildHandText(handList, null, budget, "none"))
        .map((line) => trimEllipsis(line, Math.floor((room - 2) / 3)));
    }
    lines.push(...cards);
    const extra = [guardTip, watchLine, oppEffectLine, millWarning, questLine, questRule, discountHint,
      ...(Array.isArray(ctx.arenaIntel) ? ctx.arenaIntel : [])];
    for (const line of extra) {
      if (line && lines.join("\n").length + 1 + line.length <= ARENA_PROMPT_BUDGET) lines.push(line);
    }
    return clipText(lines.join("\n"), ARENA_PROMPT_BUDGET);
  }

  let header = buildCoachHeader({ anchorBlock, beatdownLine, handReadLine, lineCompareBlock, postureLine, guardTip, combatLine, simLine, playbookLine, questRule, requireTradeoff, oppMinionCount, watchLine });
  // 定向检索：有命中才插一行，空串零字符变化。
  const tutorBlock = String(tutorLine || "").trim();
  if (tutorBlock) {
    const hLines = header.split("\n");
    const cut = hLines.length && hLines[hLines.length - 1] === "" ? hLines.length - 1 : hLines.length;
    hLines.splice(cut, 0, tutorBlock);
    header = hLines.join("\n");
  }

  // D85 对局台账：剩余牌库 + 双方已交牌。空串时一个字都不加（无数据不占预算）。
  let ledgerBlock = String(ledgerLines || "").trim();

  // 先命名再拼数组：压缩阶梯原先按 bodyLines[0..3]/[5] 取下标，
  // 插一行就会整体错位（D46 已经踩过一次），这里改成按变量拼，后续再加行不会再错。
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
  ARENA_PRINCIPLE,
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_TIMEOUT_MS,
  COLD_TIMEOUT_MS,
  MAX_PROMPT_CHARS,
  NORMAL_PROMPT_BUDGET,
  MAX_PROMPT_CHARS_EXTREME,
  COACH_JSON_SCHEMA,
  buildBoardSignature,
  detectNewHandCards,
  hasNewKnownHandCard,
  shouldSkipAiCoach,
  buildCoachPrompt,
  buildHandText,
  formatMinionTags,
  parseCoachResponse,
  planCostWithinBudget,
  buildMacroContextLine,
};
