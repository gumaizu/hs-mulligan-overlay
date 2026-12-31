"use strict";

/**
 * D87：自由规划的 Prompt 与 JSON 解析（纯 core，无网络、无状态）。
 */

const { trimEllipsis } = require("./coachContext");
const { extractJson } = require("./planCoach");
const { MAX_TRIGGER_CHARS, MAX_WATCH_OUT_CHARS, clipPlanText } = require("./gamePlan");
const { MAX_ACTIONS } = require("./planValidator");
const { oppSecretBrief } = require("./oppEffect");
const { formatMetaPromptLine } = require("./metaFeedClient");
const { buildOppLethalWatchLine } = require("./reviewDigest");
const { packEnrichedPromptBlocks } = require("./promptContextPacker");
const {
  buildActiveQuestLine,
  buildQuestRuleLine,
  buildHandOverflowWarning,
  buildDiscountHint,
  GROUNDING_RULE,
  COIN_DISCIPLINE_RULE,
} = require("./questContext");
const { formatWeaponBrief, formatLocationsBrief } = require("./cardLineFormat");
const {
  clip,
  omenLine,
  hasCoinInHand,
  arithmeticLine,
  tradeHintLine,
  handText,
  minionText,
} = require("./freePlanFormat");
const { derivePosture, buildKeyTurnWarning, buildPostureLine } = require("./tacticalPosture");
const { analyzeDrawOutsAndFatigue } = require("./drawOutsAdvisor");
const { buildPositioningHint } = require("./positioningHint");
const { getCardEffectText } = require("./cardTextIndex");

// 实测 grey-freePlan ~3KB（reasoning_effort=medium）最高 13.4s，放宽到 20s 留足余量。
const FREE_PLAN_TIMEOUT_MS = 20000;
const FREE_PLAN_TOTAL_BUDGET_MS = 20000;
const FREE_PLAN_MIN_RETRY_MS = 1800;
const FREE_PLAN_REASONING_EFFORT = "medium";
const MAX_FREE_PROMPT_CHARS = 3800;
const MAX_FREE_REASON_CHARS = 40;
const MAX_THINK_CHARS = 120;

// 分块优先级装配：高优锚点（尾 JSON/协议/牌序/防过墙/防意外斩杀/手牌与场面）保底，
// 低优长说明（台账/环境/开场白）最后才裁。
const FREE_PLAN_KEEP_ORDER = [
  "tail", "proto", "order", "def", "lethal", "pos", "posture", "hand", "myBoard", "oppBoard",
  "enr0", "enr1", "enr2", "enr3", "enr4", "enr5", "enr6", "enr7",
  "corr", "triggers", "climb", "intel", "arith", "trade", "omen", "positioning", "ground", "coin",
  "quest", "questRule", "mill", "drawOuts", "discount",
];

function packFreePlanBlocks(blocks, max) {
  const full = `${blocks.map((b) => b.t).join("\n")}\n`;
  if (full.length <= max) return full;
  const byKey = new Map(blocks.map((b) => [b.k, b.t]));
  const keys = [
    ...FREE_PLAN_KEEP_ORDER,
    ...blocks.filter((b) => b.k.startsWith("enr")).map((b) => b.k),
    "meta",
    "ledger",
    "intro",
  ];
  const kept = new Map();
  let left = max;
  for (const k of keys) {
    const t = byKey.get(k);
    if (!t || kept.has(k)) continue;
    const need = t.length + 1;
    if (need <= left) {
      kept.set(k, t);
      left -= need;
    }
  }
  if (left > 24) {
    for (const k of keys) {
      if (kept.has(k) || !byKey.get(k)) continue;
      kept.set(k, `${byKey.get(k).slice(0, left - 2)}…`);
      break;
    }
  }
  const out = blocks.filter((b) => kept.has(b.k)).map((b) => kept.get(b.k));
  return out.length ? `${out.join("\n")}\n` : "";
}

// D93 防过墙：敌方明面总攻压到血甲时，墙要按「攻击频率」而不是「血量池」算。
// 0/2 嘲讽只能挡 1 次攻击，3 只怪围殴就是 3 次频率，拍小墙等于白送。
// 末尾半句管奥秘：知道有奥秘还拿核心牌头铁去撞，等于把节奏交给对手。
const DEFENSE_RULE =
  "【防过墙】敌明面≥我血甲先数墙挡频(低血墙挡1次)，挡不住先解/回血；有奥秘先低费试探，防法反或爆炸符文；关键组件防破坏，劣势止损切Plan B。";

// D91 牌序铁律：与本地 sortPlayActions（D60/D64）同口径，云端只出主意也要守序。
const ORDER_RULE =
  "【牌序】未满10手先过牌/发现(依赖结果只写到该步)；先随机后定向；先Buff/法强再攻/直伤；先算7格；同档费用从低到高，跳费/币先出；满手先腾位。兹伊5/5给纯己方战吼，勿喂敌抽牌(敌≥8手除外)。场有可攻怪且有兆示牌时先拍兆示(放左侧)再打脸，非斩杀也勿白丢加攻；高攻风怒对大墙优先法术/小怪补残血，勿连撞自杀。";

// D91：卡表没有英雄技能 text，常见技能用极短简表补效果；未收录的标「效果未知」而非凭空猜。
// D95：简表与兹伊进度文案抽到 `heroPowerBrief.js`，与 `lookahead` 共用一份。
const { heroPowerBrief } = require("./heroPowerBrief");
const { resolveHeraldState } = require("./heraldCombat");


const FREE_PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    // 可选：先比两条线再定序的一句话草稿；不进 required，缺字段照样合法。
    think: { type: "string" },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["play", "attack", "hero_power", "location", "forge", "trade"] },
          name: { type: "string" },
          entityId: { type: "string" },
          cardId: { type: "string" },
          target: { type: "string" },
          targetId: { type: "string" },
          useCoin: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["kind", "name"],
      },
    },
    reason: { type: "string" },
    watch_out: { type: "string" },
  },
  required: ["steps", "reason"],
};


/**
 * 自由规划 Prompt。纠错重试时把校验器的中文原因塞进【上次错误】，
 * 并明确要求「整份重出」，避免模型只补一句解释。
 */
function buildFreePlanPrompt({
  boardSnapshot = null,
  ledgerLines = "",
  anchorLines = "",
  plan = null,
  deckName = "",
  oppArchetype = "",
  cardTextIndex = null,
  correction = "",
  tactical = null,
  metaMatch = null,
  reviewEntries = null,
  extraContext = null,
  isArena = boardSnapshot?.isArena,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  if (isArena) {
    oppArchetype = "";
    // 战局记忆与教练摘要各有推断兜底，只清理副本，保留本局牌库、奥秘等情报。
    const { turnIntelligence, overlayIntel } = extraContext || {};
    extraContext = {
      ...extraContext,
      oppKeyCards: [],
      oppDeckInference: null,
      turnIntelligence: turnIntelligence && { ...turnIntelligence, oppDeck: null },
      overlayIntel: overlayIntel && { ...overlayIntel, oppDeckInference: null, oppInference: null, oppThreats: null },
    };
  }
  const climb = anchorLines || (plan && typeof plan.promptText === "function" ? plan.promptText() : "");
  const ledger = String(ledgerLines || "").trim();
  const enriched = packEnrichedPromptBlocks(snap, extraContext && extraContext.simResult, { ...extraContext, ledgerLines: ledger, cardTextIndex });
  const myDeck = extraContext && (extraContext.myDeck || (extraContext.turnIntelligence && extraContext.turnIntelligence.myDeck));
  const intelSnippet = require("./decisionIntelBridge").formatCoachContextSnippet(extraContext && extraContext.overlayIntel, me.hand, {
    state: { ...snap, isArena },
    myDeck,
    oppDeckInference: extraContext && (extraContext.oppDeckInference || (extraContext.turnIntelligence && extraContext.turnIntelligence.oppDeck)) || null,
    cardTextIndex,
  }) || "";
  const triggers = plan && Array.isArray(plan.triggers) ? plan.triggers.slice(0, 4) : [];
  const oppDesc = isArena ? opp.classZh || "对手" : [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");
  const hpPart = (u) => `${u && u.hp != null ? u.hp : 30}+${(u && u.armor) || 0}`;
  const oppNextMana = Math.min(10, Number(mana.oppMax || (opp && opp.max) || 0) + 1);
  const heroPower = me.heroPower || {};
  const myLocStr = formatLocationsBrief(me.locations, cardTextIndex, {
    includeIds: true,
    includeCooldown: true,
  });
  const locText = myLocStr ? ` | 地标 ${myLocStr}` : "";
  const myWpnText = me.weapon ? ` | 武器 ${formatWeaponBrief(me.weapon, cardTextIndex)}` : "";
  // 英雄攻击状态必须与 planValidator 同口径：校验器按 me.rem 判「重复攻击」，
  // 早先把这项漏在 Prompt 外，模型只能凭空猜，两次都规划了非法英雄攻击。
  const heroAtk = Math.max(Number(me.atk) || 0, Number(me.weapon && me.weapon.atk) || 0);
  const heroRemRaw = Number(me.rem);
  const heroBlocked = Boolean(
    me.cantAttack || me.exhausted || me.frozen || me.dormant || me.ready === false
  );
  const heroRem =
    Number.isFinite(heroRemRaw) && heroRemRaw > 0
      ? heroRemRaw
      : heroAtk > 0 && !heroBlocked
        ? 1
        : heroRemRaw;
  const heroCanAttack =
    !heroBlocked && heroAtk > 0 && Number.isFinite(heroRem) && heroRem > 0;
  const handCards = Array.isArray(me.hand) ? me.hand : [];
  const handHasArm = handCards.some((c) => {
    if (!c) return false;
    const t = String(c.type || c.cardType || "").toUpperCase();
    if (t === "W" || t === "WEAPON") return true;
    const txt = String(c.text || "") || getCardEffectText(String(c.cardId || ""), cardTextIndex);
    return /(?:你的英雄|使你的英雄)[^。；]*获得\+?\d+\s*攻击力/.test(txt);
  });
  const heroPending = !heroCanAttack && !heroBlocked && heroAtk <= 0 && handHasArm;
  const myHeroText = ` | 我方英雄 攻${heroAtk > 0 ? heroAtk : 0}${heroCanAttack ? `，可攻${heroRem}` : heroPending ? "，先提刀/加攻后可攻" : "，不可攻"}`;
  const hpName = String(heroPower.name || "英雄技能");
  const hpBrief = heroPowerBrief(heroPower);
  const heroPowerText = ` | 技能「${hpName}」${heroPower.cost != null ? heroPower.cost : 2}费(${heroPower.ready === false ? "已用" : "可用"})：${hpBrief}`;
  const oppLocStr = formatLocationsBrief(opp.locations, cardTextIndex, { includeCooldown: true });
  const oppLocText = oppLocStr ? ` | 地标 ${oppLocStr}` : "";
  const oppWpnText = opp.weapon ? ` | 武器 ${formatWeaponBrief(opp.weapon, cardTextIndex)}` : "";
  // D93：奥秘身份未知，只给数量+候选；0 个时整段不出现，不能留空标题占预算。
  const oppSecretText = oppSecretBrief(opp);
  const handCount = Number(
    me.handCount != null ? me.handCount : Array.isArray(me.hand) ? me.hand.length : 0
  ) || 0;
  const questLine = buildActiveQuestLine(snap, cardTextIndex);
  const questRule = buildQuestRuleLine(snap);
  const millWarning = buildHandOverflowWarning(snap, { mode: "play" });
  const drawOuts = analyzeDrawOutsAndFatigue(snap, { cardTextIndex, myDeck });
  const drawOutsLine = drawOuts && drawOuts.summary ? `【牌库与疲劳】${drawOuts.summary}` : "";
  const discountHint = buildDiscountHint(snap, cardTextIndex);
  const posture = derivePosture({ boardSnapshot: snap, tactical, deckName, oppArchetype, cardTextIndex });
  const keyWarning = buildKeyTurnWarning({
    boardSnapshot: snap,
    oppKeyCards: (extraContext && extraContext.oppKeyCards) || [],
  });
  const postureLine = buildPostureLine(posture, keyWarning, tactical && tactical.planBAlert);
  const positioningLine = buildPositioningHint(snap, cardTextIndex);
  const heraldBonus = resolveHeraldState(snap).atkBonus;
  const omen = omenLine(snap, cardTextIndex, heraldBonus);
  const arith = arithmeticLine(snap, tactical, cardTextIndex);
  const tradeHint = tradeHintLine(snap);
  const metaLine = isArena ? "" : formatMetaPromptLine(metaMatch, opp.classZh);
  // 赛后复盘回流：同对手历史上被意外斩杀 → 提示 watch_out 优先防直伤。
  const lethalWatchLine = buildOppLethalWatchLine(reviewEntries, {
    oppArchetype,
    oppClassZh: opp.classZh || "",
    myDeckName: deckName,
  });
  const blocks = [
    { k: "intro", t: "炉石老哥：规划本回合出牌序列。" },
    { k: "ground", t: GROUNDING_RULE },
    ...(hasCoinInHand(snap) ? [{ k: "coin", t: COIN_DISCIPLINE_RULE }] : []),
    ...(isArena ? [{ k: "arena", t: "【地下竞技场】重场面交换、曲线与单卡质量，非必要不交幸运币。" }] : []),
    { k: "pos", t: `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(deckName || (isArena ? "地下竞技场" : "我方"), 12)} vs ${trimEllipsis(oppDesc, 14)} | 法力 ${mana.avail != null ? mana.avail : 0}/${mana.max || 0} | 血甲 ${hpPart(me)} vs ${hpPart(opp)} | 手牌 ${handCount}/10 | 敌下回${oppNextMana}费` },
    ...(postureLine ? [{ k: "posture", t: postureLine }] : []),
    ...(intelSnippet ? [{ k: "intel", t: intelSnippet }] : []),
    ...(lethalWatchLine ? [{ k: "lethal", t: lethalWatchLine }] : []),
    ...(metaLine ? [{ k: "meta", t: metaLine }] : []),
    ...(questLine ? [{ k: "quest", t: questLine }] : []),
    ...(questRule ? [{ k: "questRule", t: questRule }] : []),
    ...(millWarning ? [{ k: "mill", t: millWarning }] : []),
    ...(drawOutsLine ? [{ k: "drawOuts", t: drawOutsLine }] : []),
    ...(discountHint ? [{ k: "discount", t: discountHint }] : []),
    ...(String(climb || "").trim() ? [{ k: "climb", t: String(climb).trim() }] : []),
    ...(triggers.length ? [{ k: "triggers", t: `【关键条件】${triggers.map((t) => clip(t, MAX_TRIGGER_CHARS)).join(" / ")}` }] : []),
    ...(enriched.ledger ? [{ k: "ledger", t: enriched.ledger }] : []),
    ...(omen ? [{ k: "omen", t: `【兆示】${omen}` }] : []),
    ...(positioningLine ? [{ k: "positioning", t: positioningLine }] : []),
    { k: "hand", t: `【手牌】${handText(snap, cardTextIndex)}` },
    { k: "myBoard", t: `【我方场】${minionText(me.minions, true, cardTextIndex, heraldBonus)}${locText}${myWpnText}${myHeroText}${heroPowerText}` },
    { k: "oppBoard", t: `【敌方场】${minionText(opp.minions, false, cardTextIndex)}${oppLocText}${oppWpnText}${oppSecretText}` },
    ...enriched.lines.map((t, i) => ({ k: `enr${i}`, t })),
    ...(arith ? [{ k: "arith", t: `【算术】${arith}` }] : []),
    ...(tradeHint ? [{ k: "trade", t: `【交换参考】${tradeHint}` }] : []),
    { k: "proto", t: `【协议】steps≤${MAX_ACTIONS}；play填id/name(币useCoin:true，指向牌必写target)；attack填id/name+target(id/name|"face")；hero_power填name:"英雄技能"(指向技能必写target)。${hasCoinInHand(snap) ? "币仅在总耗>当前可用法力时用；" : ""}标注不可攻时禁止安排英雄攻击；嘲讽禁打脸/非嘲讽；禁指潜行；新怪无冲锋/突袭禁攻。` },
    { k: "order", t: ORDER_RULE },
    { k: "def", t: DEFENSE_RULE },
    ...(String(correction || "").trim() ? [{ k: "corr", t: `【上次错误】${clip(correction, 60)}。请整份重出，避开这条错误。` }] : []),
    { k: "tail", t: `仅输出JSON(空省)：{"steps":[{"kind":"play","name":"牌名","entityId":"id"}],"reason":"≤20字","watch_out":"防什么≤${MAX_WATCH_OUT_CHARS}字/可空"}，step.reason≤8字` },
  ];
  return packFreePlanBlocks(blocks, MAX_FREE_PROMPT_CHARS);
}

/** 解析自由规划 JSON：步骤数上限与校验器同源，空 / 废 JSON 一律返回 null。 */
function parseFreePlanResponse(rawInput) {
  const obj = extractJson(rawInput);
  if (!obj) return null;
  const raw = Array.isArray(obj.steps) ? obj.steps : Array.isArray(obj.actions) ? obj.actions : [];
  const steps = raw
    .filter((item) => item && (typeof item === "string" || typeof item === "object"))
    .slice(0, MAX_ACTIONS);
  if (!steps.length) return null;
  const think = obj.think != null ? clip(obj.think, MAX_THINK_CHARS) : "";
  const watchOut = clipPlanText(obj.watch_out || obj.watchOut, MAX_WATCH_OUT_CHARS);
  return { steps, reason: clip(obj.reason || obj.summary, MAX_FREE_REASON_CHARS), think, watchOut };
}

module.exports = {
  FREE_PLAN_TIMEOUT_MS,
  FREE_PLAN_TOTAL_BUDGET_MS,
  FREE_PLAN_MIN_RETRY_MS,
  FREE_PLAN_REASONING_EFFORT,
  MAX_FREE_PROMPT_CHARS,
  MAX_FREE_REASON_CHARS,
  MAX_THINK_CHARS,
  MAX_WATCH_OUT_CHARS,
  ORDER_RULE,
  FREE_PLAN_JSON_SCHEMA,
  buildFreePlanPrompt,
  parseFreePlanResponse,
};
