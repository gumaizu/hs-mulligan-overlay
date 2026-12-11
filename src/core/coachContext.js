"use strict";

/**
 * Pure Node macro game-sense (role + opponent AOE warning) and output anti-repetition guard.
 */

// 手牌动态状态差量（减费/身材/词条/拼装/附魔）已拆到独立零依赖模块，这里再导出保持旧引用可用。
const { MAX_DYNAMIC_STATE_CHARS, formatCardDynamicState } = require("./cardDynamicState");
const { isCoinCardId } = require("./constants");

const CLASS_AOE_BREAKPOINTS = {
  法师: [
    [4, "呼啦/烈焰波及等4费解"],
    [5, "扫场/群解法术"],
    [7, "烈焰风暴(全场5伤)"],
  ],
  牧师: [
    [4, "暗言术/低费群解"],
    [5, "净场/群体沉默解"],
    [7, "灵魂之镜/全清解"],
  ],
  术士: [
    [3, "地狱烈焰/多米诺等3-4费扫场"],
    [4, "亵渎/邪火连清"],
    [8, "扭曲虚空"],
  ],
  萨满祭司: [
    [3, "闪电风暴(全场3伤)"],
    [5, "余震/解场链"],
    [7, "群体清场/返场"],
  ],
  圣骑士: [
    [4, "奉献/生平一套(4费)"],
    [6, "守日/高费返场"],
  ],
  死亡骑士: [
    [4, "邪爆/尸爆术(3-5费)"],
    [5, "血沸/群解"],
    [8, "解场返场大牌"],
  ],
  战士: [
    [3, "剑刃风暴/乱斗预警(3-5费)"],
    [5, "绝命乱斗(5费)"],
  ],
  德鲁伊: [
    [4, "横扫(4费)/跳费展开"],
    [6, "高费铺场返场"],
  ],
  恶魔猎手: [
    [3, "献祭光环/刃舞清场"],
    [6, "爆发/群体解"],
  ],
  潜行者: [
    [3, "刀扇/闷棍抢节奏"],
    [5, "刺杀/返场爆发"],
  ],
  猎人: [
    [4, "侧翼/爆炸陷阱解场"],
    [6, "直伤抢血/突袭解"],
  ],
};

function inferDeckStyle(name) {
  const s = String(name || "").toLowerCase();
  if (!s) return "tempo";
  if (/(任务|otk|奇迹|法强|星灵|猪|决斗|点燃)/.test(s)) return "combo";
  if (/(快攻|海盗|鱼人|机械|野兽|暗牧|铺场|极限)/.test(s)) return "aggro";
  if (/(控制|防|宇宙|叠甲|星舰|血|龟|慢速)/.test(s)) return "control";
  return "tempo";
}

function inferTacticalRole({ boardSnapshot = null, deckName = "", oppArchetype = "" } = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const myHp = (Number(me.hp) || 30) + (Number(me.armor) || 0);
  const oppHp = (Number(opp.hp) || 30) + (Number(opp.armor) || 0);
  const myAtk = (me.minions || []).reduce((s, m) => s + (Number(m.atk) || 0), 0);
  const oppAtk = (opp.minions || []).reduce((s, m) => s + (Number(m.atk) || 0), 0);
  const myStyle = inferDeckStyle(deckName);
  const oppStyle = inferDeckStyle(oppArchetype);

  if (myHp <= 14 || (oppAtk >= myAtk + 5 && myStyle !== "aggro")) {
    return "保血解场";
  }
  if (myStyle === "aggro" || (oppHp <= 15 && myAtk >= oppAtk) || oppStyle === "combo") {
    return "主动抢血";
  }
  if (myStyle === "combo" && (me.handCount || 0) <= 4 && oppAtk < 6) {
    return "过牌找组件";
  }
  if (oppStyle === "control") {
    return "防清场压节奏";
  }
  return "控场防返场";
}

function buildOppWarning({ boardSnapshot = null, oppKeyCards = [] } = {}) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const oppMax = Number(mana.oppMax) || 0;
  const myMax = Number(mana.max) || 1;
  const nextMana = Math.min(10, oppMax > 0 ? oppMax + 1 : Math.min(10, myMax + 1));

  const liveThreats = (oppKeyCards || [])
    .filter(
      (c) =>
        c &&
        c.state !== "played" &&
        Number.isFinite(Number(c.cost)) &&
        Number(c.cost) <= nextMana &&
        (c.aoeLabel || c.tag === "解牌")
    )
    .slice(0, 2)
    .map((c) => `${c.name}(${c.cost}费${c.aoeLabel ? `·${c.aoeLabel}` : ""})`);

  if (liveThreats.length > 0) {
    return `对手下回合${nextMana}费，防${liveThreats.join("/")}`;
  }

  const cls = opp.classZh || "";
  const table = CLASS_AOE_BREAKPOINTS[cls] || [];
  let matchedHint = "";
  for (let i = table.length - 1; i >= 0; i--) {
    if (nextMana >= table[i][0]) {
      matchedHint = table[i][1];
      break;
    }
  }
  if (matchedHint) {
    return `对手下回合${nextMana}费(${cls})，留意${matchedHint}，勿盲目铺空手牌`;
  }
  return `对手下回合${nextMana}费，留后手防解牌`;
}

/**
 * 【大局观】一行：定位 + 职业预警。
 *
 * D57：`includeWarning=false` 时只留定位。发现（三选一）侧用它 —— 三选一的 Prompt 里
 * 再复读一次「留意横扫」会让 7B 不管拿到什么牌都往「保命防横扫」上套；
 * 出牌侧若已经注入更具体的「防关键回合」，也要把这里的通用预警让位（同一回合最多一处）。
 */
function buildMacroContextLine({
  boardSnapshot = null,
  deckName = "",
  oppArchetype = "",
  oppKeyCards = [],
  includeWarning = true,
} = {}) {
  const role = inferTacticalRole({ boardSnapshot, deckName, oppArchetype });
  if (!includeWarning) return `【大局观】定位: ${role}`;
  const warning = buildOppWarning({ boardSnapshot, oppKeyCards });
  return `【大局观】定位: ${role} | 预警: ${warning}`;
}

// 斩杀警戒阈值（D42）：本地没算出确定必斩，但已经「够得着」时提醒模型别漏
const NEAR_LETHAL_HP = 15;
const NEAR_LETHAL_GAP = 4;

function toNumOr(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 我方场面理论场攻（只算还能动的随从；风怒按剩余次数算）。 */
function boardAttackPotential(snapshot) {
  let total = 0;
  for (const m of (snapshot && snapshot.me && snapshot.me.minions) || []) {
    if (!m) continue;
    const rem = m.rem == null ? 1 : toNumOr(m.rem, 0);
    if (rem <= 0) continue;
    total += Math.max(0, toNumOr(m.atk)) * rem;
  }
  return total;
}

function countOppTaunts(snapshot) {
  return ((snapshot && snapshot.opp && snapshot.opp.minions) || []).filter((m) => m && m.taunt).length;
}

/** 手牌里 0 费跳费牌（幸运币 / 激活）的张数：发现找牌的费用上限要把它们算进去。 */
function countTempMana(snapshot) {
  let n = 0;
  for (const c of (snapshot && snapshot.me && snapshot.me.hand) || []) {
    if (!c) continue;
    const id = String(c.cardId || "");
    const name = String(c.name || "");
    // 币的识别只认 constants 那一处（D47 收拢）；「激活」不是币，单独判。
    if (c.isCoin || c.isCoinCard || isCoinCardId(id) || name === "激活" || id === "EX1_169") {
      n += 1;
    }
  }
  return n;
}

/**
 * 斩杀警戒（D42）。返回 true 表示「本地没算出必斩，但很接近，教练该多算一遍」。
 *
 * 三类触发（任一）：
 *   ① 敌方有效血量（血 + 甲）≤ 15；
 *   ② 明面总伤（场面 + 手牌直伤）≥ 敌方有效血量 - 4；
 *   ③ 场面理论场攻已经够斩杀，但被敌方嘲讽挡住。
 *
 * 注意 `tactical.hasLethal` 为 true 时不进这条线——那是红卡短路的活，不是「警戒」。
 */
function isNearLethal(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  const tac = tactical || {};
  if (!snap.active || !snap.isMyTurn) return false;
  if (tac.hasLethal) return false;

  const opp = snap.opp || {};
  const oppHp = Math.max(0, toNumOr(opp.hp)) + Math.max(0, toNumOr(opp.armor));
  if (oppHp <= 0) return false;
  if (oppHp <= NEAR_LETHAL_HP) return true;

  const total = Math.max(
    toNumOr(tac.maxTotalDamage),
    toNumOr(tac.boardFaceDamage) + toNumOr(tac.handAndPowerDamage)
  );
  if (total >= oppHp - NEAR_LETHAL_GAP) return true;

  return countOppTaunts(snap) > 0 && boardAttackPotential(snap) >= oppHp;
}

/** 【斩杀警戒】一行的正文（不含前缀），供出牌 Prompt 复用。 */
function buildLethalWatchLine(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  const oppHp = Math.max(0, toNumOr(opp.hp)) + Math.max(0, toNumOr(opp.armor));
  const taunts = countOppTaunts(snap);
  const total = Math.max(
    toNumOr(tactical && tactical.maxTotalDamage),
    toNumOr(tactical && tactical.boardFaceDamage) + toNumOr(tactical && tactical.handAndPowerDamage)
  );
  const gap = Math.max(0, oppHp - total);
  const parts = [`敌 ${oppHp} 血(含甲)`];
  if (taunts > 0) parts.push(`${taunts} 个嘲讽`);
  parts.push(gap > 0 ? `明面 ${total} 伤，差 ${gap}` : `明面 ${total} 伤已够，看能不能过墙`);
  return parts.join(" · ");
}

/**
 * 把「局面/场攻/剩余法力」压成一组数字，供发现找牌的费用闸使用。
 */
function lethalSearchContext(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  return {
    oppHp: Math.max(0, toNumOr(opp.hp)) + Math.max(0, toNumOr(opp.armor)),
    taunts: countOppTaunts(snap),
    boardAtk: boardAttackPotential(snap),
    mana: Math.max(0, toNumOr(snap.mana && snap.mana.avail)),
    tempMana: countTempMana(snap),
    near: isNearLethal(snap, tactical),
  };
}

// Display cap for order text. The local fallback must respect the same cap, otherwise a
// fallback one char over would be re-cut into a half "…" downstream.
// 2026-12-11：卡片改成竖排编号后放宽到 36，多一步也能完整显示。
const MAX_ORDER_CHARS = 36;

// 教练人设与禁用套话：两个 Prompt（出牌 / 发现）共用一处，改语气只改这里。
const COACH_PERSONA =
  "坐在旁边看牌的炉石老哥，说大白话，用炉石黑话（解怪、抢脸、防扫场、防AOE、卡手、过牌、站场、偷鸡、贪、卖血）";
const BANNED_TONE_PHRASES = ["有效解决", "减少敌方威胁", "同时留有后续", "合理利用", "提升胜率"];

/**
 * 敌方空场时不许出现的「针对敌方随从」话术。
 *
 * D41 只在出牌侧拦（`parseCoachResponse`），D46 提到这里给发现侧共用：
 * 三选一同样会编「解场」——实测「2费解场防跳费」出现在对面空场时。
 * 宁可少一行理由，也不给错理由，所以命中就整句清空。
 */
const OPP_MINION_TALK_RE = /高攻怪|解场|解怪|解掉|白吃|清场|解嘲讽|冻怪|冻结.*怪/;

function buildCoachToneLines(exampleLine) {
  return [
    `严禁书面套话：${BANNED_TONE_PHRASES.join("、")}。`,
    `口吻示例（只学语气，内容按本局重写）：${exampleLine}`,
  ];
}

/**
 * 截断但保留换行。trimEllipsis 会把 \n 压成空格，导致整段 Prompt 糊成一行、
 * 【局面】/【候选】的分段全丢。
 */
function clipText(text, maxChars) {
  const s = String(text || "");
  if (s.length <= maxChars) return s;
  if (maxChars <= 1) return s.slice(0, maxChars);
  return `${s.slice(0, maxChars - 1)}…`;
}

/**
 * 小模型偶尔把 JSON 模板里的占位说明原样当 reason 返回（"22字内一句大白话"）。
 * 这种不是理由，直接判空，宁可少一行也不展示模板话。
 */
const PLACEHOLDER_REASON_RE = /字内|一句大白话|推荐理由|中文牌名顺序|JSON/i;
function isPlaceholderReason(text) {
  const s = String(text || "").trim();
  return s.length > 0 && s.length <= 24 && PLACEHOLDER_REASON_RE.test(s);
}

const ACTION_KEYWORD_RE =
  /(英雄技能|技能|打脸|解场|解|换怪|白吃|撞|挂任务|幸运币|跳币|地标|空过|结束回合|站场|打出|攻击|武器)/;
const DIGIT_CHAIN_RE =
  /(?:\d+\s*[-–—~]\s*\d+|\d+\s*[-–—~_/\\]\s*\d+\s*[-–—~_/\\]\s*\d+)/;

/**
 * 单行截断（会把换行压成空格）。Prompt 分段场景请用 clipText。
 * 从 discoverCoach 下沉到此处：手牌效果与发现候选共用同一份清洗规则。
 */
function trimEllipsis(str, maxLen) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  if (maxLen <= 1) return s.slice(0, maxLen);
  return `${s.slice(0, maxLen - 1)}…`;
}

// 手牌效果的单张上限。D38 从 22 放宽到 58：
// 22 字会把「消耗过 4 点法力值」这类触发条件整段砍掉，模型只看得到前半句就瞎猜。
// 58 字能容下「触发条件 + 效果 + 目标」三段，又不会让 10 张手牌把 Prompt 顶爆（超限走压缩路径）。
const MAX_HAND_EFFECT_CHARS = 58;

/**
 * 剥掉炉石卡牌的 HTML 标签与格式标记（<b>、[x]、$、#、转义换行）。
 * 另外处理 `.preview/cards.latest.json` 里才有的动态计数占位：`（还剩{0}点！）`
 * 整段是「当前状态提示」，不是机制本身，整块删掉比留个「（还剩点！）」干净。
 *
 * D58 补两条脏字符：
 *   `&` —— 官方文本里的软换行分隔符（`亡语：&召唤…`），直接删（中文不需要空格）；
 *   `~GAMEPLAY ASPROXY <SET> <ID>` —— 旧爬虫 payload 夹带的内部占位，只删这段 ASCII 尾巴，
 *   后面若还有中文正文（理论上不该有）会保留。
 */
function stripCardText(rawText, maxLen = MAX_HAND_EFFECT_CHARS) {
  const cleaned = String(rawText || "")
    .replace(/（[^）]*\{\d+\}[^）]*）/g, "")
    .replace(/\{\d+\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[x\]/gi, "")
    .replace(/&/g, "")
    .replace(/~GAMEPLAY\b[\sA-Za-z0-9_\-]*/gi, "")
    .replace(/[$#]/g, "")
    .replace(/\\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // 上面已经归一过空白并 trim，这里不能再走 trimEllipsis（会白跑一遍 \s+ 正则）。
  if (cleaned.length <= maxLen) return cleaned;
  if (maxLen <= 1) return cleaned.slice(0, maxLen);
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function trimNatural(str, maxLen) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  if (maxLen <= 1) return s.slice(0, maxLen);
  const head = s.slice(0, maxLen);
  const minCut = Math.max(4, Math.floor(maxLen * 0.45));
  let cutIdx = -1;
  for (let i = head.length - 1; i >= minCut; i--) {
    if ("。！？；，,.;!?".includes(head[i])) {
      cutIdx = i;
      break;
    }
  }
  if (cutIdx !== -1) {
    const ch = head[cutIdx];
    const clean = "。！？.!?".includes(ch) ? head.slice(0, cutIdx + 1) : head.slice(0, cutIdx);
    return clean.trim();
  }
  return `${s.slice(0, maxLen - 1)}…`;
}

function compactOrderStep(step) {
  return String(step || "")
    .replace(/^打出\s*/, "")
    .replace(/^\d+\/\d+\s+/, "")
    .replace(/\s*\(\d+费[^)]*\)/g, "")
    .replace(/^使用?英雄技能.*$/, "英雄技能")
    .trim();
}

/**
 * 顺序文本超长时先做无损压缩（剥「打出」/身材/费用括号，英雄技能归一），
 * 避免 3B 常写的「4/3 迅猛龙先锋 → 打出 寒冰箭 (2费)」被切成半截。
 */
function compactOrderText(order) {
  return String(order || "")
    .split(" → ")
    .map(compactOrderStep)
    .filter(Boolean)
    .join(" → ");
}

/**
 * 顺序展示的最终形态：始终先压缩（剥「打出」/身材/费用括号、英雄技能归一），
 * 竖排列表只留牌名与动作，超长再按「→」边界丢尾步，仍超才切字。
 */
function fitOrderText(order, maxChars = MAX_ORDER_CHARS) {
  const s = String(order || "").trim();
  const compact = compactOrderText(s) || s;
  if (compact.length <= maxChars) return compact;
  const parts = compact.split(" → ");
  while (parts.length > 1 && parts.join(" → ").length + 1 > maxChars) parts.pop();
  const out = parts.join(" → ");
  return `${out.slice(0, maxChars - 1)}…`;
}

function fallbackOrderFromAlternatives(alternatives, pick) {
  const alts = Array.isArray(alternatives) ? alternatives : [];
  if (!alts.length) return "";
  const chosen = pick === "B" && alts[1] ? alts[1] : alts[0];
  if (!chosen) return "";
  if (Array.isArray(chosen.steps) && chosen.steps.length > 0) {
    const raw = chosen.steps.slice(0, 3).join(" → ");
    if (raw.length <= MAX_ORDER_CHARS) return raw;
    const compact = chosen.steps.slice(0, 3).map(compactOrderStep).filter(Boolean).join(" → ");
    if (compact.length <= MAX_ORDER_CHARS) return compact;
  }
  return String(chosen.summary || "").trim();
}

function isSuspiciousOrder(rawOrder, cleaned, knownNames) {
  if (DIGIT_CHAIN_RE.test(String(rawOrder || ""))) return true;
  const zhChars = String(cleaned || "").match(/[\u4e00-\u9fff]/g) || [];
  if (zhChars.length < 2) return true;
  if (
    knownNames.length > 0 &&
    !knownNames.some((n) => cleaned.includes(n)) &&
    !ACTION_KEYWORD_RE.test(cleaned)
  ) {
    return true;
  }
  return false;
}

/**
 * 逗号占位保护（D38）。
 *
 * 炉石里带逗号的卡名很常见：「伊瑟拉，翡翠守护巨龙」「阿莱克丝塔萨，生命的缚誓者」。
 * 拆步时若把名字里的逗号当分隔符，一张牌会被切成两步 —— 卡片上就变成
 * 「1. 伊瑟拉」「2. 翡翠守护巨龙」，后半截还是个不存在的牌。
 *
 * 做法：拆步之前，把「命中已知完整牌名的那些逗号」换成私有区哨兵字符，
 * 拆完再还原。这样逗号兜底（模型偶尔用逗号连步骤）仍然可用，
 * 而牌名内的逗号永远不会被切开。哨兵用 \u0001/\u0002，不与中文/标点冲突。
 */
const COMMA_SENTINEL_EN = "\u0001";
const COMMA_SENTINEL_ZH = "\u0002";
const COMMA_SENTINEL_RE = /[\u0001\u0002]/g;

function protectCommasInNames(text, names) {
  let out = String(text || "");
  const list = Array.isArray(names) ? names : [];
  for (const name of list) {
    if (!name || !/[,，]/.test(name) || !out.includes(name)) continue;
    const safe = name.split(",").join(COMMA_SENTINEL_EN).split("，").join(COMMA_SENTINEL_ZH);
    out = out.split(name).join(safe);
  }
  return out;
}

function restoreProtectedCommas(text) {
  return String(text || "").replace(COMMA_SENTINEL_RE, (ch) =>
    ch === COMMA_SENTINEL_EN ? "," : "，"
  );
}

/**
 * 旧协议兼容（D41 起真正的实现在 `coachSteps.sanitizeCoachSteps`）。
 * 字符串进、`→` 字符串出，只有历史测试与旧渲染路径还在调；
 * 延迟 require 是为了打断 coachContext ↔ coachSteps 的循环依赖。
 */
function sanitizeCoachOrder(rawOrder, ctx) {
  const { sanitizeCoachOrder: impl } = require("./coachSteps");
  return impl(rawOrder, ctx);
}

module.exports = {
  CLASS_AOE_BREAKPOINTS,
  MAX_ORDER_CHARS,
  MAX_HAND_EFFECT_CHARS,
  MAX_DYNAMIC_STATE_CHARS,
  COACH_PERSONA,
  BANNED_TONE_PHRASES,
  OPP_MINION_TALK_RE,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  stripCardText,
  formatCardDynamicState,
  protectCommasInNames,
  restoreProtectedCommas,
  DIGIT_CHAIN_RE,
  isSuspiciousOrder,
  compactOrderStep,
  compactOrderText,
  fitOrderText,
  fallbackOrderFromAlternatives,
  isPlaceholderReason,
  inferDeckStyle,
  inferTacticalRole,
  buildOppWarning,
  buildMacroContextLine,
  NEAR_LETHAL_HP,
  NEAR_LETHAL_GAP,
  boardAttackPotential,
  countOppTaunts,
  countTempMana,
  isNearLethal,
  buildLethalWatchLine,
  lethalSearchContext,
  sanitizeCoachOrder,
  trimNatural,
};
