"use strict";

/**
 * Pure Node macro game-sense (role + opponent AOE warning) and output anti-repetition guard.
 */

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

function buildMacroContextLine({ boardSnapshot = null, deckName = "", oppArchetype = "", oppKeyCards = [] } = {}) {
  const role = inferTacticalRole({ boardSnapshot, deckName, oppArchetype });
  const warning = buildOppWarning({ boardSnapshot, oppKeyCards });
  return `【大局观】定位: ${role} | 预警: ${warning}`;
}

// Display cap for order text. The local fallback must respect the same cap, otherwise a
// fallback one char over would be re-cut into a half "…" downstream.
// 2026-12-11：卡片改成竖排编号后放宽到 36，多一步也能完整显示。
const MAX_ORDER_CHARS = 36;

// 教练人设与禁用套话：两个 Prompt（出牌 / 发现）共用一处，改语气只改这里。
const COACH_PERSONA =
  "坐在旁边看牌的炉石老哥，说大白话，用炉石黑话（解怪、抢脸、防扫场、防AOE、卡手、过牌、站场、偷鸡、贪、卖血）";
const BANNED_TONE_PHRASES = ["有效解决", "减少敌方威胁", "同时留有后续", "合理利用", "提升胜率"];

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
 */
function stripCardText(rawText, maxLen = MAX_HAND_EFFECT_CHARS) {
  const cleaned = String(rawText || "")
    .replace(/（[^）]*\{\d+\}[^）]*）/g, "")
    .replace(/\{\d+\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[x\]/gi, "")
    .replace(/[$#]/g, "")
    .replace(/\\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return trimEllipsis(cleaned, maxLen);
}

// 手牌动态状态的展示词条：只有真的挂上了才出现，顺序即展示顺序。
const HAND_TAG_LABELS = [
  ["taunt", "嘲讽"],
  ["divineShield", "圣盾"],
  ["rush", "突袭"],
  ["charge", "冲锋"],
  ["lifesteal", "吸血"],
  ["reborn", "复生"],
  ["megaWindfury", "超级风怒"],
  ["windfury", "风怒"],
  ["poisonous", "剧毒"],
  ["elusive", "魔免"],
  ["stealth", "潜行"],
];

// 一张手牌的动态状态整体上限。超过这个长度会挤掉后面的效果文本，得不偿失。
const MAX_DYNAMIC_STATE_CHARS = 25;

/**
 * 手牌动态状态差量（D38，纯函数）。
 *
 * 静态牌面看不出「这牌现在几费 / 现在多大 / 有没有被贴词条 / 有没有附魔」，
 * 而这三件事恰好决定它现在能不能打、打了值不值。所以只输出**与印刷值的差量**：
 *   `2费(原4费)` `5/6(原3/4)` `[圣盾/嘲讽]` `[强化:黑暗之赐]`
 * 没有任何变化时返回空串 —— 一条手牌多一个空格都不加，避免把 Prompt 撑长。
 *
 * `effectOf` 可选，`(cardId) => 效果文本`，用来给附魔补一句效果；不传就只显示附魔名。
 */
function formatCardDynamicState(card, baseMeta, effectOf = null) {
  if (!card) return "";
  const base = baseMeta || {};
  const parts = [];

  const costNum = Number(card.cost);
  const baseCost = Number(base.cost);
  if (Number.isFinite(costNum) && Number.isFinite(baseCost) && costNum !== baseCost) {
    parts.push(`${costNum}费(原${baseCost}费)`);
  }

  const atkNum = Number(card.atk);
  const hpNum = Number(card.hp);
  const baseAtk = Number(base.atk);
  const baseHp = Number(base.hp);
  if (
    Number.isFinite(atkNum) &&
    Number.isFinite(hpNum) &&
    Number.isFinite(baseAtk) &&
    Number.isFinite(baseHp) &&
    (atkNum !== baseAtk || hpNum !== baseHp)
  ) {
    parts.push(`${atkNum}/${hpNum}(原${baseAtk}/${baseHp})`);
  }

  const tags = HAND_TAG_LABELS.filter(([key]) => card[key]).map(([, label]) => label);
  if (tags.length > 0) parts.push(`[${tags.slice(0, 3).join("/")}]`);

  const enchants = Array.isArray(card.enchantments) ? card.enchantments : [];
  if (enchants.length > 0) {
    const first = enchants[0] || {};
    const rawName = String(first.name || "").trim();
    const rawId = String(first.cardId || "").trim();
    // 附魔 cardId（END_007e1 这类）解析不出中文名时不要塞进 Prompt，只留「强化」二字：
    // 模型看不懂牌号，但「这牌被强化过」本身就是决策信息。
    const named = rawName && rawName !== rawId && /[\u4e00-\u9fff]/.test(rawName);
    let enText = "";
    if (typeof effectOf === "function" && first.cardId) {
      enText = trimEllipsis(effectOf(first.cardId) || "", 10);
    }
    const label = named ? `强化:${trimEllipsis(rawName, 8)}` : "强化";
    parts.push(`[${label}${enText ? `/${enText}` : ""}]`);
  }

  if (parts.length === 0) return "";
  // 不加前导空格：拼接方自己决定要不要隔开，纯函数只管内容
  return trimEllipsis(parts.join(" "), MAX_DYNAMIC_STATE_CHARS);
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
 * Deduplicate hallucinated repeated plays against real hand counts & board attackers,
 * and block pure-number/ungrounded gibberish by falling back to local alternatives.
 */
function sanitizeCoachOrder(rawOrder, { boardSnapshot = null, alternatives = null, pick = "A" } = {}) {
  const snap = boardSnapshot || {};
  const handCountByName = new Map();
  for (const c of (snap.me && snap.me.hand) || []) {
    const n = String((c && c.name) || "").trim();
    if (n) handCountByName.set(n, (handCountByName.get(n) || 0) + 1);
  }
  const boardAtkByName = new Map();
  for (const m of (snap.me && snap.me.minions) || []) {
    const n = String((m && m.name) || "").trim();
    const rem = Number(m && m.rem) || 0;
    if (n && rem > 0) boardAtkByName.set(n, (boardAtkByName.get(n) || 0) + 1);
  }
  const locNames = [];
  for (const l of (snap.me && snap.me.locations) || []) {
    const n = String((l && l.name) || "").trim();
    if (n) locNames.push(n);
  }

  const allNames = [...new Set([...handCountByName.keys(), ...boardAtkByName.keys(), ...locNames])].sort(
    (a, b) => b.length - a.length
  );

  if (DIGIT_CHAIN_RE.test(String(rawOrder || ""))) {
    return fallbackOrderFromAlternatives(alternatives, pick);
  }

  const normalized = String(rawOrder || "")
    .replace(/\s+\d+[.)、]\s*/g, "\n")
    .replace(/^\d+[.)、]\s*/, "")
    .trim();

  // 先给「完整牌名里的逗号」上哨兵，再拆步；拆完还原。
  // 逗号只是兜底分隔符（模型偶尔用「，」连步骤），牌名内的逗号绝不切开。
  const guarded = protectCommasInNames(normalized, allNames);
  const rawSteps = guarded
    .split(/(?:\s*->\s*|\s*→\s*|[;；,，\n+]+)+/)
    .map((s) => restoreProtectedCommas(s).replace(/^\d+[.)、]\s*/, "").trim())
    .filter(Boolean);

  if (!rawSteps.length) {
    return fallbackOrderFromAlternatives(alternatives, pick);
  }

  const usedHand = new Map();
  const usedBoard = new Map();
  const kept = [];

  for (const step of rawSteps) {
    const matchedName = allNames.find((n) => step.includes(n)) || null;
    const isAttack = /(打脸|撞|解|白吃|换|破|攻|剧毒)/.test(step);

    if (matchedName) {
      const boardLimit = boardAtkByName.get(matchedName) || 0;
      const handLimit = handCountByName.get(matchedName) || 0;
      const usedB = usedBoard.get(matchedName) || 0;
      const usedH = usedHand.get(matchedName) || 0;

      if (isAttack && usedB < boardLimit) {
        usedBoard.set(matchedName, usedB + 1);
        kept.push(step);
        continue;
      }
      if (handLimit > 0) {
        if (usedH < handLimit) {
          usedHand.set(matchedName, usedH + 1);
          kept.push(step);
        }
        continue;
      }
      if (boardLimit > 0) {
        if (usedB < boardLimit) {
          usedBoard.set(matchedName, usedB + 1);
          kept.push(step);
        }
        continue;
      }
    }

    if (kept.length > 0 && kept[kept.length - 1] === step) {
      continue;
    }
    kept.push(step);
  }

  if (kept.length === 0) {
    return fallbackOrderFromAlternatives(alternatives, pick);
  }
  const cleaned = kept.join(" → ");
  if (isSuspiciousOrder(rawOrder, cleaned, allNames)) {
    return fallbackOrderFromAlternatives(alternatives, pick);
  }
  return cleaned;
}

module.exports = {
  CLASS_AOE_BREAKPOINTS,
  MAX_ORDER_CHARS,
  MAX_HAND_EFFECT_CHARS,
  MAX_DYNAMIC_STATE_CHARS,
  COACH_PERSONA,
  BANNED_TONE_PHRASES,
  buildCoachToneLines,
  clipText,
  trimEllipsis,
  stripCardText,
  formatCardDynamicState,
  protectCommasInNames,
  restoreProtectedCommas,
  compactOrderStep,
  compactOrderText,
  fitOrderText,
  fallbackOrderFromAlternatives,
  isPlaceholderReason,
  inferDeckStyle,
  inferTacticalRole,
  buildOppWarning,
  buildMacroContextLine,
  sanitizeCoachOrder,
  trimNatural,
};
