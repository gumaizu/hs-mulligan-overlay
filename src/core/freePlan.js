"use strict";

/**
 * D87：自由规划的 Prompt 与 JSON 解析（纯 core，无网络、无状态）。
 */

const { trimEllipsis, lethalSearchContext } = require("./coachContext");
const { suggestBoardTrades } = require("./boardTrades");
const { getCardEffectText } = require("./cardTextIndex");
const { extractJson } = require("./planCoach");
const { MAX_TRIGGER_CHARS } = require("./gamePlan");
const { MAX_ACTIONS } = require("./planValidator");
const { oppIncomingThreat } = require("./oppCounterSim");
const { oppSecretBrief } = require("./oppEffect");
const { formatMetaPromptLine } = require("./metaFeedClient");
const { packEnrichedPromptBlocks } = require("./promptContextPacker");
const {
  buildActiveQuestLine,
  buildQuestRuleLine,
  buildHandOverflowWarning,
  buildDiscountHint,
  GROUNDING_RULE,
  COIN_DISCIPLINE_RULE,
} = require("./questContext");
const {
  formatCardFullEffect,
  formatWeaponBrief,
  formatLocationsBrief,
} = require("./cardLineFormat");

const FREE_PLAN_TIMEOUT_MS = 10000;
const FREE_PLAN_TOTAL_BUDGET_MS = 18000;
const FREE_PLAN_MIN_RETRY_MS = 1800;
const FREE_PLAN_REASONING_EFFORT = "low";
const MAX_FREE_PROMPT_CHARS = 2800;
const MAX_FREE_REASON_CHARS = 40;
const MAX_EFFECT_CHARS = 100;
const MAX_THINK_CHARS = 40;
const MAX_ARITH_CHARS = 120;

// D93 防过墙：敌方明面总攻压到血甲时，墙要按「攻击频率」而不是「血量池」算。
// 0/2 嘲讽只能挡 1 次攻击，3 只怪围殴就是 3 次频率，拍小墙等于白送。
// 末尾半句管奥秘：知道有奥秘还拿核心牌头铁去撞，等于把节奏交给对手。
const DEFENSE_RULE =
  "【防过墙】敌明面≥我血甲先数墙挡频(低血墙挡1次)，挡不住先解/回血；有奥秘先低费试探，防法反或爆炸符文。";

// D91 牌序铁律：与本地 sortPlayActions（D60/D64）同口径，云端只出主意也要守序。
const ORDER_RULE =
  "【牌序】未满10手先过牌/发现(依赖结果只写到该步)；先随机后定向；先Buff/法强再攻/直伤；先算7格；同档费用从低到高，跳费/币先出；满手先腾位。兹伊5/5给纯己方战吼，勿喂敌抽牌(敌≥8手除外)。场有可攻怪且有兆示牌时先拍兆示(放左侧)再打脸，非斩杀也勿白丢加攻；高攻风怒对大墙优先法术/小怪补残血，勿连撞自杀。";

// D91：卡表没有英雄技能 text，常见技能用极短简表补效果；未收录的标「效果未知」而非凭空猜。
// D95：简表与兹伊进度文案抽到 `heroPowerBrief.js`，与 `lookahead` 共用一份。
const { heroPowerBrief } = require("./heroPowerBrief");
const {
  HERALD_SOLDIER_ID,
  HERALD_SOLDIER_NAME,
  resolveHeraldState,
  formatOmenBrief,
  computeBestHeraldFaceGain,
} = require("./heraldCombat");
const { normalizeCardId, isCoinCardId } = require("./constants");

// 路线B：兆示说明全局只出一次（顶部一行），不再给每张带兆示的牌重复拼接。
function isOmenEffect(effect) {
  return Boolean(effect && effect.includes("兆示") && !effect.includes("奥拉基尔的士兵"));
}

function omenLine(snap, cardTextIndex, heraldBonus) {
  const me = (snap && snap.me) || {};
  const list = [...(Array.isArray(me.hand) ? me.hand : []), ...(Array.isArray(me.minions) ? me.minions : [])];
  const hit = list.some(
    (c) =>
      c &&
      normalizeCardId(c.cardId).toUpperCase() !== HERALD_SOLDIER_ID &&
      isOmenEffect(formatCardFullEffect(String(c.cardId || ""), cardTextIndex, "", MAX_EFFECT_CHARS))
  );
  return hit ? formatOmenBrief(heraldBonus) : "";
}

// 不可打的高费牌只给名+费；但带减费/触发词的仍注全文（它们会改变本回合算费）。
const KEEP_TEXT_RE = /减少|变为|消耗为|费用|法力值消耗/;

function needsFullText(c, avail, cardTextIndex) {
  const cost = Number(c && c.cost);
  if (!c || c.isCoin || !Number.isFinite(cost) || cost <= avail) return true;
  const baseCost = c.base && c.base.cost != null ? Number(c.base.cost) : NaN;
  if (Number.isFinite(baseCost) && cost < baseCost) return true;
  return KEEP_TEXT_RE.test(String(getCardEffectText(String(c.cardId || ""), cardTextIndex) || ""));
}

// 场上随从的战吼已结算，且已进 tags 的关键词不必在效果正文复读。
function stripMinionRedundant(effect, m) {
  let out = String(effect || "").replace(/战吼：[^。]*。?/g, "");
  if (m && m.taunt) out = out.replace(/嘲讽[，、。]?\s*/g, "");
  if (m && m.stealth) out = out.replace(/潜行[，、。]?\s*/g, "");
  if (m && m.charge) out = out.replace(/冲锋[，、。]?\s*/g, "");
  if (m && m.rush) out = out.replace(/突袭[，、。]?\s*/g, "");
  return out.replace(/^[，、。\s]+/, "").trim();
}

function hasCoinInHand(snap) {
  const hand = (snap && snap.me && snap.me.hand) || [];
  return hand.some((c) => {
    if (!c) return false;
    const id = String(c.cardId || "");
    return Boolean(c.isCoin || c.isCoinCard || isCoinCardId(id) || c.name === "激活" || id === "EX1_169");
  });
}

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
  },
  required: ["steps", "reason"],
};

function clip(text, maxChars) {
  const s = String(text == null ? "" : text).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length <= maxChars ? s : `${s.slice(0, Math.max(1, maxChars - 1))}…`;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 本地算术喂饭：复用 lethalSearchContext 的现成口径，缺 tactical 就整行不出现。 */
function arithmeticLine(boardSnapshot, tactical, cardTextIndex = null) {
  if (!tactical || typeof tactical !== "object") return "";
  const ctx = lethalSearchContext(boardSnapshot, tactical);
  const hp = Math.max(0, num(ctx.oppHp));
  if (!hp) return "";
  const face = Math.max(0, num(tactical.boardFaceDamage));
  const hand = Math.max(0, num(tactical.handAndPowerDamage));
  const heraldGain = computeBestHeraldFaceGain(boardSnapshot, cardTextIndex);
  const extraHerald = Math.max(0, heraldGain - Math.max(0, num(tactical.heraldFaceGain)));
  const total = Math.max(num(tactical.maxTotalDamage), face + hand) + extraHerald;
  const gap = Math.max(0, hp - total);
  // D93 双向算术：上面是我方斩杀，这里补敌方下回合反打。
  // 致死判定用「明面」boardAtk（incoming 含手牌爆发缓冲，不能当明面用）。
  const me = (boardSnapshot && boardSnapshot.me) || {};
  const opp = (boardSnapshot && boardSnapshot.opp) || {};
  const myHp = Math.max(0, num(me.hp) + num(me.armor));
  const threat = oppIncomingThreat({
    myMinions: me.minions,
    oppMinions: opp.minions,
    myHp,
    oppWeaponAtk: opp.weapon && opp.weapon.atk,
    oppHandCount: opp.handCount,
    oppSpeed: "",
  });
  const def = threat.lethal
    ? ` · 敌方明面${threat.boardAtk}≥我血甲${myHp}${threat.wallHolds ? "" : "，墙挡不住多频率"}`
    : ` · 敌方明面${threat.boardAtk}伤(潜在${threat.incoming})/我血甲${myHp}`;
  const heraldTag = heraldGain > 0 ? `(含兆示+${heraldGain}攻)` : "";
  const text =
    `我方场攻${Math.max(0, num(ctx.boardAtk))}(可打脸${face})` +
    ` · 明面总伤${total}${heraldTag}/敌${hp}血${gap > 0 ? `，差${gap}` : "，已够看能否过墙"}` +
    ` · 嘲讽${Math.max(0, num(ctx.taunts))}${def}`;
  return clip(text, MAX_ARITH_CHARS);
}

/** 本地白吃参考：复用 boardTrades 现成结论，最多 2 条，无解则整行不出现。 */
function tradeHintLine(boardSnapshot) {
  const me = (boardSnapshot && boardSnapshot.me) || {};
  const opp = (boardSnapshot && boardSnapshot.opp) || {};
  const attackers = (Array.isArray(me.minions) ? me.minions : [])
    .filter((m) => m && num(m.rem) > 0 && num(m.atk) > 0)
    .map((m) => ({
      ...m,
      shield: Boolean(m.divineShield || m.shield),
      canHitFace: m.canHitFace !== false,
    }));
  const { tradeSteps } = suggestBoardTrades(attackers, opp.minions, null);
  if (!Array.isArray(tradeSteps) || !tradeSteps.length) return "";
  return clip(`本地白吃参考：${tradeSteps.slice(0, 2).join("；")}`, MAX_ARITH_CHARS);
}

function cardEffect(card, cardTextIndex) {
  return formatCardFullEffect(String((card && card.cardId) || ""), cardTextIndex, "", MAX_EFFECT_CHARS);
}

function handText(snap, cardTextIndex) {
  const hand = (snap.me && snap.me.hand) || [];
  const coins = hand.filter((c) => c && c.isCoin).length;
  const avail = num(snap.mana && snap.mana.avail) + coins;
  return (
    hand
      .slice(0, 10)
      .map((c) => {
        const cost = c && c.cost != null ? c.cost : "?";
        const baseCost = c && c.base && c.base.cost != null ? Number(c.base.cost) : NaN;
        const costTxt =
          Number.isFinite(baseCost) && cost !== "?" && Number(cost) !== baseCost
            ? `${cost}费(原${baseCost}费)`
            : `${cost}费`;
        const type = String((c && c.type) || "S").toUpperCase();
        const name = c && c.name ? c.name : "手牌";
        if (!needsFullText(c, avail, cardTextIndex)) return `${name}(id=${c && c.id},${costTxt},${type})`;
        const effect = cardEffect(c, cardTextIndex);
        const flags = [c && c.charge ? "冲锋" : "", c && c.rush ? "突袭" : "", c && c.isCoin ? "硬币" : ""]
          .filter(Boolean)
          .join("/");
        return `${name}(id=${c && c.id},${costTxt},${type}${flags ? `,${flags}` : ""}${effect ? `,${effect}` : ""})`;
      })
      .join("; ") || "空"
  );
}

function minionText(list, includeRem, cardTextIndex = null, heraldBonus = 1) {
  if (!Array.isArray(list) || !list.length) return "空(无随从)";
  return list
    .slice(0, 7)
    .map((m) => {
      const tags = [
        m && m.taunt ? "嘲讽" : "",
        m && m.stealth ? "潜行" : "",
        m && m.charge ? "冲锋" : "",
        m && m.rush ? "突袭" : "",
        m && m.frozen ? "冻结" : "",
        m && m.dormant ? "休眠" : "",
        m && m.elusive ? "魔免" : "",
        m && m.cantAttack ? "不可攻击" : "",
        m && m.immune ? "免疫" : "",
      ]
        .filter(Boolean)
        .join("/");
      const rem = includeRem && m && m.rem != null ? `,可攻${m.rem}` : "";
      const isSoldier =
        (m && normalizeCardId(m.cardId).toUpperCase() === HERALD_SOLDIER_ID) ||
        (m && m.name === HERALD_SOLDIER_NAME);
      const liveBonus = Math.max(1, num(m && m.scriptDataNum1) || heraldBonus || 1);
      const rawEff = stripMinionRedundant(
        formatCardFullEffect(m && m.cardId, cardTextIndex, "", MAX_EFFECT_CHARS),
        m
      );
      const eff = isSoldier
        ? `相邻随从+${liveBonus}攻`
        : rawEff;
      return `${m && m.name ? m.name : "随从"}(id=${m && m.id},${m && m.atk || 0}/${m && m.hp || 0}${rem}${tags ? `,${tags}` : ""}${eff ? `,${eff}` : ""})`;
    })
    .join("; ");
}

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
  extraContext = null,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const climb = anchorLines || (plan && typeof plan.promptText === "function" ? plan.promptText() : "");
  const ledger = String(ledgerLines || "").trim();
  const enriched = packEnrichedPromptBlocks(snap, extraContext && extraContext.simResult, { ...extraContext, ledgerLines: ledger, cardTextIndex });
  const intelSnippet = require("./decisionIntelBridge").formatCoachContextSnippet(extraContext && extraContext.overlayIntel, me.hand, {
    state: snap,
    myDeck: extraContext && (extraContext.myDeck || (extraContext.turnIntelligence && extraContext.turnIntelligence.myDeck)),
    cardTextIndex,
  }) || "";
  const triggers = plan && Array.isArray(plan.triggers) ? plan.triggers.slice(0, 4) : [];
  const oppDesc = [opp.classZh || "对手", oppArchetype || opp.archetype].filter(Boolean).join("-");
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
  const heroAtk = Number(me.atk);
  const heroRem = Number(me.rem);
  const heroBlocked = Boolean(
    me.cantAttack || me.exhausted || me.frozen || me.dormant || me.ready === false
  );
  const heroCanAttack =
    !heroBlocked && Number.isFinite(heroAtk) && heroAtk > 0 && Number.isFinite(heroRem) && heroRem > 0;
  const myHeroText = ` | 我方英雄 攻${heroAtk > 0 ? heroAtk : 0}${heroCanAttack ? `，可攻${heroRem}` : "，不可攻"}`;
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
  const discountHint = buildDiscountHint(snap, cardTextIndex);
  const heraldBonus = resolveHeraldState(snap).atkBonus;
  const omen = omenLine(snap, cardTextIndex, heraldBonus);
  const arith = arithmeticLine(snap, tactical, cardTextIndex);
  const tradeHint = tradeHintLine(snap);
  const metaLine = formatMetaPromptLine(metaMatch, opp.classZh);
  const lines = [
    "炉石老哥：规划本回合出牌序列。",
    GROUNDING_RULE,
    ...(hasCoinInHand(snap) ? [COIN_DISCIPLINE_RULE] : []),
    `【局面】T${snap.displayTurn || snap.turn || 1} ${trimEllipsis(deckName || "我方", 12)} vs ${trimEllipsis(oppDesc, 14)} | 法力 ${mana.avail != null ? mana.avail : 0}/${mana.max || 0} | 血甲 ${hpPart(me)} vs ${hpPart(opp)} | 手牌 ${handCount}/10 | 敌下回${oppNextMana}费`,
    ...(intelSnippet && [intelSnippet]),
    ...(metaLine ? [metaLine] : []),
    ...(questLine ? [questLine] : []),
    ...(questRule ? [questRule] : []),
    ...(millWarning ? [millWarning] : []),
    ...(discountHint ? [discountHint] : []),
    ...(String(climb || "").trim() ? [String(climb).trim()] : []),
    ...(triggers.length ? [`【关键条件】${triggers.map((t) => clip(t, MAX_TRIGGER_CHARS)).join(" / ")}`] : []),
    ...(enriched.ledger ? [enriched.ledger] : []),
    ...(omen ? [`【兆示】${omen}`] : []),
    `【手牌】${handText(snap, cardTextIndex)}`,
    `【我方场】${minionText(me.minions, true, cardTextIndex, heraldBonus)}${locText}${myWpnText}${myHeroText}${heroPowerText}`,
    `【敌方场】${minionText(opp.minions, false, cardTextIndex)}${oppLocText}${oppWpnText}${oppSecretText}`,
    ...enriched.lines,
    ...(arith ? [`【算术】${arith}`] : []),
    ...(tradeHint ? [`【交换参考】${tradeHint}`] : []),
    `【协议】steps≤${MAX_ACTIONS}；play填id/name(币useCoin:true)；attack填id/name+target(id/name|"face")；hero_power填name:"英雄技能"。标注不可攻时禁止安排英雄攻击；嘲讽禁打脸/非嘲讽；禁指潜行；新怪无冲锋/突袭禁攻。`,
    ORDER_RULE,
    DEFENSE_RULE,
    ...(String(correction || "").trim()
      ? [`【上次错误】${clip(correction, 60)}。请整份重出，避开这条错误。`]
      : []),
    `仅输出JSON(空字段省略)：{"steps":[{"kind":"play","name":"牌名","entityId":"id"}],"reason":"20字内"}，step.reason仅关键序写(≤8字)`,
    "",
  ].join("\n");

  return lines.length <= MAX_FREE_PROMPT_CHARS
    ? lines
    : `${lines.slice(0, MAX_FREE_PROMPT_CHARS - 1)}…`;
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
  return { steps, reason: clip(obj.reason || obj.summary, MAX_FREE_REASON_CHARS), think };
}

module.exports = {
  FREE_PLAN_TIMEOUT_MS,
  FREE_PLAN_TOTAL_BUDGET_MS,
  FREE_PLAN_MIN_RETRY_MS,
  FREE_PLAN_REASONING_EFFORT,
  MAX_FREE_PROMPT_CHARS,
  MAX_FREE_REASON_CHARS,
  MAX_THINK_CHARS,
  ORDER_RULE,
  FREE_PLAN_JSON_SCHEMA,
  buildFreePlanPrompt,
  parseFreePlanResponse,
};
