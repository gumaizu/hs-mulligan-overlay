"use strict";

/**
 * 实战打法要点生成与校验模块（纯 Node，零 Electron）：
 *   1. 卡牌机制查找表（buildCardNameIndex）与核心终端/节奏上下文提取（resolveDeckContext）；
 *   2. 高分段实战速记 Prompt 构建（buildDeckGuidePrompt）；
 *   3. 简称锚点匹配、黑话/套话拦截、分级重试与单字段挽救（generateDeckGuideDetailed）。
 */

const { normalizeCardId } = require("./constants");
const { formatWinRatePct, stripClassSuffix, normCardKey } = require("./metaFeedClient");
const { extractJson } = require("./planCoach");
const { BANNED_TONE_PHRASES, trimEllipsis } = require("./coachContext");

const MAX_GUIDE_FIELD_CHARS = 45;
const GUIDE_PROMPT_TARGET_CHARS = 42;
const DEFAULT_GUIDE_MAX_RETRIES = 2;

const GUIDE_JARGON_RE =
  /(?:^|[^a-z])(?:pp|SE)(?=$|[^a-z])|Δ|标准误|置信区间|胜率增益|百分点|显著性|p值|t检验|方差/i;
const GUIDE_ELLIPSIS_RE = /…|\.{3,}/;
const GUIDE_CLICHE_RE =
  /(?:打快攻别贪|别贪高费|前期别太贪|起手别贪|稳住(?:前期)?(?:场面|血线|节奏)(?:就行|即可|不崩)?|稳扎稳打抢节奏|按费拍怪就行|(?:记得|注意)?防\s*AOE|别把怪全交了|别一口气把怪全交|别盲目铺满场|(?:太)?卡手.*(?:被快攻抢死|抢死)|(?:前[一二三\d]回合)?空过.*(?:被快攻抢死|抢死)|容易被快攻抢死)/i;
const NON_CONSTRUCTED_ID_RE =
  /^(?:BG\d*_|BGS_|TB_|LT\d*_|LETTUCE_|PVPDR_|BOM_|STORY_|TU4_|HERO_|PROLOGUE|RLK_Prologue)/i;
const DERIVED_ID_RE = /[0-9][te]\d*$/;
const CONCRETE_SYNERGY_RE =
  /(?:\d+|[一二三四五六七八九十])费.{0,8}(?:接|配|连|转|跳).{0,6}(?:\d+|[一二三四五六七八九十])费|(?:\+\d+\/\+\d+|\d+\/\d+|养到\d+攻|\d+攻以上|\d+点直伤|\d+血斩杀)/;
const REF_CARD_RE =
  /你的([\u4e00-\u9fff·\-]{2,8}?)(?=(?:获得|至少|具有|在|造成|死亡|的|时|，|。|$))/g;
const CONSTRUCTED_TYPES = new Set([
  "M",
  "S",
  "W",
  "L",
  "H",
  "MINION",
  "SPELL",
  "WEAPON",
  "LOCATION",
  "HERO",
]);
const ANCHOR_STOP_WORDS = new Set([
  "力量",
  "任务",
  "奥秘",
  "随从",
  "法术",
  "武器",
  "召唤",
  "打击",
  "守护",
  "契约",
]);

/** 构建中文卡名 -> { name, cost, text, type } 查找表，同名多版本优先匹配可收藏构造牌。 */
function buildCardNameIndex({ cardIdIndex = null, cardTextIndex = null } = {}) {
  const map = new Map();
  if (!cardIdIndex || typeof cardIdIndex.entries !== "function") return map;

  const isObj =
    cardTextIndex && typeof cardTextIndex === "object" && typeof cardTextIndex.get !== "function";
  const textMap = isObj ? cardTextIndex.map || null : cardTextIndex;
  const baseStats = isObj ? cardTextIndex.baseStats || null : null;
  const best = new Map();

  for (const [key, entry] of cardIdIndex.entries()) {
    if (!entry || typeof entry !== "object") continue;
    const rawId = String(key || entry.cardId || "").trim();
    const normId = normalizeCardId(rawId);
    const name = String(entry.name || "").trim();
    const nk = normCardKey(name);
    if (!nk) continue;

    const rawType = String(entry.type || "").toUpperCase();
    if (rawType === "ENCHANTMENT" || rawType === "HERO_POWER") continue;

    const stat = baseStats ? baseStats.get(normId) || baseStats.get(rawId) || null : null;
    const sCost = stat && Number.isFinite(Number(stat.cost)) ? Number(stat.cost) : null;
    const eCost =
      entry.cost !== "-" &&
      entry.cost != null &&
      entry.cost !== "" &&
      Number.isFinite(Number(entry.cost))
        ? Number(entry.cost)
        : null;
    const cost = sCost !== null ? sCost : eCost;
    if ((rawType === "H" || rawType === "HERO") && cost === null) continue;

    const text = String(
      (textMap && (textMap.get(normId) || textMap.get(rawId))) || entry.text || ""
    ).trim();
    let score =
      (stat ? 100 : 0) +
      (text ? 30 : 0) +
      (cost !== null ? 15 : 0) +
      (CONSTRUCTED_TYPES.has(rawType) ? 10 : 0);
    if (NON_CONSTRUCTED_ID_RE.test(rawId) || NON_CONSTRUCTED_ID_RE.test(normId)) score -= 60;
    if (DERIVED_ID_RE.test(rawId)) score -= 25;

    const prev = best.get(nk);
    if (!prev || score > prev.score || (score === prev.score && normId.length < prev.idLen)) {
      best.set(nk, { score, idLen: normId.length });
      map.set(nk, { name, cost, text, type: rawType });
    }
  }
  return map;
}

function lookupCardInfo(cardCatalog, name) {
  if (!cardCatalog || typeof cardCatalog.get !== "function" || !name) return null;
  return cardCatalog.get(normCardKey(name)) || cardCatalog.get(name) || null;
}

function findCardByStem(cardCatalog, stem) {
  const sk = normCardKey(stem);
  if (!sk || sk.length < 2 || !cardCatalog) return null;
  const exact = lookupCardInfo(cardCatalog, stem);
  if (exact) return exact;
  if (typeof cardCatalog.values !== "function") return null;
  for (const c of cardCatalog.values()) {
    if (!c || !c.name) continue;
    if (normCardKey(String(c.name).split(/[，,·]/)[0]) === sk) return c;
  }
  return null;
}

/** 提取卡组核心终端、关键牌机制及完整前/中/后期实测曲线。 */
function resolveDeckContext(deck, deckInsight = null, cardCatalog = null) {
  const d = deck || {};
  const keepNames = (d.mullKeep || []).slice(0, 4).map((c) => c && c.name).filter(Boolean);
  const dropNames = (d.mullDrop || []).slice(0, 3).map((c) => c && c.name).filter(Boolean);
  const playTurns = Object.entries((deckInsight && deckInsight.avgPlayTurn) || {});
  const turnNames = playTurns.map(([n]) => n).filter(Boolean);
  const combos = ((deckInsight && deckInsight.combos) || []).slice(0, 3);
  const comboNames = combos
    .flatMap((c) => (Array.isArray(c.cards) ? c.cards : []))
    .filter(Boolean);

  const coreMap = new Map();
  const addCore = (name) => {
    const clean = String(name || "").trim();
    const nk = normCardKey(clean);
    if (nk && !coreMap.has(nk) && coreMap.size < 3) coreMap.set(nk, clean);
  };

  const stemCard = findCardByStem(cardCatalog, stripClassSuffix(d.name || ""));
  if (stemCard) addCore(stemCard.name);

  if (cardCatalog) {
    const refCounts = new Map();
    const refNames = new Map();
    for (const n of new Set([...keepNames, ...turnNames, ...comboNames, ...dropNames])) {
      const info = lookupCardInfo(cardCatalog, n);
      if (!info || !info.text) continue;
      REF_CARD_RE.lastIndex = 0;
      let m;
      while ((m = REF_CARD_RE.exec(info.text)) !== null) {
        const refCard = findCardByStem(cardCatalog, m[1]);
        if (!refCard) continue;
        const rk = normCardKey(refCard.name);
        refCounts.set(rk, (refCounts.get(rk) || 0) + 1);
        refNames.set(rk, refCard.name);
      }
    }
    for (const [rk] of [...refCounts.entries()].sort((a, b) => b[1] - a[1])) {
      addCore(refNames.get(rk));
    }
  }

  const coreCards = [...coreMap.values()];
  const keyCards = [];
  const seenKey = new Set();
  for (const name of [...coreCards, ...comboNames, ...keepNames, ...turnNames, ...dropNames]) {
    const nk = normCardKey(name);
    if (!nk || seenKey.has(nk)) continue;
    seenKey.add(nk);
    keyCards.push({ name, info: lookupCardInfo(cardCatalog, name) });
    if (keyCards.length >= 12) break;
  }

  const knownCards = [
    ...new Set(
      [...coreCards, ...keepNames, ...dropNames, ...turnNames, ...comboNames]
        .map((n) => String(n || "").trim())
        .filter(Boolean)
    ),
  ];

  return {
    coreCards,
    keyCards,
    knownCards,
    hasCardContext: knownCards.length > 0,
    earlyTurns: playTurns.filter(([, t]) => t <= 3.5),
    midTurns: playTurns.filter(([, t]) => t > 3.5 && t < 5),
    lateTurns: playTurns.filter(([, t]) => t >= 5),
    combos,
  };
}

function hasBannedGuideText(text) {
  const s = String(text == null ? "" : text);
  if (GUIDE_JARGON_RE.test(s) || GUIDE_CLICHE_RE.test(s)) return true;
  return BANNED_TONE_PHRASES.some((phrase) => phrase && s.includes(phrase));
}

function stripAnchorPunct(text) {
  return String(text || "").replace(/[，,·•\-—–：:\s]/g, "");
}

function expandAnchorTerms(knownCards) {
  const terms = new Set();
  const addTerm = (t) => {
    const clean = String(t || "").trim();
    if (clean.length >= 2 && !ANCHOR_STOP_WORDS.has(clean)) terms.add(clean);
  };

  for (const raw of Array.isArray(knownCards) ? knownCards : []) {
    const full = String(raw || "").trim();
    if (!full) continue;
    terms.add(full);
    const noPunct = stripAnchorPunct(full);
    if (noPunct.length >= 2) terms.add(noPunct);

    for (const seg of full.split(/[，,·•\-—–：:\s]+/)) addTerm(seg);
    for (const seg of full.split("的")) addTerm(seg);

    if (full.length >= 5) {
      const zheIdx = full.indexOf("者");
      if (zheIdx >= 1 && zheIdx < full.length - 1) {
        addTerm(full.slice(0, zheIdx + 1));
        addTerm(full.slice(zheIdx + 1));
      }
    }
    if (full.length >= 6) {
      const suf = full.match(/[\u4e00-\u9fff]{1,2}之[\u4e00-\u9fff]{1,2}$/);
      if (suf && suf[0].length >= 3) addTerm(suf[0]);
    }
  }
  return [...terms];
}

function hasConcreteAnchor(text, knownCards) {
  const s = String(text || "");
  if (!s) return false;
  const sNoPunct = stripAnchorPunct(s);
  for (const term of expandAnchorTerms(knownCards)) {
    if (s.includes(term)) return true;
    const tNoPunct = stripAnchorPunct(term);
    if (tNoPunct.length >= 2 && sNoPunct.includes(tNoPunct)) return true;
  }
  return CONCRETE_SYNERGY_RE.test(s);
}

function buildDeckGuidePrompt(
  deck,
  deckInsight = null,
  { correction = "", cardCatalog = null } = {}
) {
  const d = deck || {};
  const ctx = resolveDeckContext(d, deckInsight, cardCatalog);
  const wr = formatWinRatePct(d.winRate);
  const keeps = (d.mullKeep || []).slice(0, 4).map((c) => c.name).join("、") || "无";
  const drops = (d.mullDrop || []).slice(0, 3).map((c) => c.name).join("、") || "无";
  const fav = (d.favored || []).slice(0, 2).map((m) => m.hero).join("/") || "无";
  const unfav = (d.unfavored || []).slice(0, 2).map((m) => m.hero).join("/") || "无";

  const fmtSpec = (name, info) => {
    if (!info) return name;
    const meta = [info.cost != null ? `${info.cost}费` : "", info.text ? trimEllipsis(info.text, 42) : ""]
      .filter(Boolean)
      .join("：");
    return meta ? `${name}(${meta})` : name;
  };
  const coreLine = ctx.coreCards.map((n) => fmtSpec(n, lookupCardInfo(cardCatalog, n))).join("、");
  const mechList = ctx.keyCards
    .filter((k) => k.info && (k.info.cost !== null || k.info.text))
    .slice(0, 8)
    .map((k) => fmtSpec(k.name, k.info))
    .join("；");

  const turnBands = [
    ["前期", ctx.earlyTurns],
    ["中期", ctx.midTurns],
    ["后期", ctx.lateTurns],
  ]
    .filter(([, arr]) => arr.length > 0)
    .map(([label, arr]) => `${label}：${arr.map(([n, t]) => `${n}(${t}回)`).join("、")}`);
  const combos = ctx.combos
    .map((c) => `${c.cards.join("→")}${c.count > 1 ? `(${c.count}次)` : ""}`)
    .join("；");

  return [
    "你是国服高分段炉石老玩家，请用实战速记口吻写卡组要点，直给干货、说大白话。",
    `【卡组】${d.name || d.slug || "未知"}（${d.hero || ""}）${wr ? ` 胜率${wr}` : ""}`,
    ...(coreLine ? [`【核心终端】${coreLine}`] : []),
    `【留牌参考】起手必留：${keeps} | 起手慎留：${drops}`,
    "注意：起手慎留只代表起手易卡手或属功能/针对牌，严禁将慎留牌直接误当成卡组制胜终端。",
    `【对局特征】优势：${fav} | 劣势：${unfav}`,
    ...(mechList ? [`【关键牌机制与费用】${mechList}`] : []),
    ...(turnBands.length ? [`【实测胜局节奏】${turnBands.join(" | ")}`] : []),
    ...(combos ? [`【同回合高频连招】${combos}`] : []),
    `铁律：1.每条建议≤${GUIDE_PROMPT_TARGET_CHARS}字（硬上限${MAX_GUIDE_FIELD_CHARS}字），必须点出具体卡名配合、费用节奏或关键操作（如“2费XX接3费XX铺场”“先把克苏恩养到10攻再下XX”）；`,
    "2.严格使用标准卡名或完整常见简称，禁止生硬截断卡名、禁止使用省略号（…/...）；",
    `3.严禁出现 pp、SE、Δ、标准误、置信区间、胜率增益与书面套话（${BANNED_TONE_PHRASES.join("、")}）；`,
    "4.严禁万金油废话（如“打快攻别贪”“稳住场面就行”“打牧师记得防AOE/别把怪全交了”“太卡手容易被快攻抢死”）；",
    '5.宁缺毋滥：若某项缺少可靠牌面或节奏依据，直接填 ""，绝不凑废话。',
    ...(correction
      ? [`【上次不合格字段与原因】${correction}。请逐项修正不合格字段，其余合格字段可保留，不要截断卡名或加省略号。`]
      : []),
    '仅输出JSON：{"early":"前期留牌与费用节奏","late":"中后期核心终端与致胜操作","trap":"具体错留或错打误区"}',
  ].join("\n");
}

function validateGuideFields(raw, { knownCards = [] } = {}) {
  const obj = extractJson(raw);
  if (!obj) {
    return {
      ok: false,
      invalidJson: true,
      validFields: {},
      failures: [],
      reasonCode: "llm-error",
      reason: "JSON格式无效",
    };
  }

  const validFields = {};
  const failures = [];
  for (const field of ["early", "late", "trap"]) {
    const val = String(obj[field] == null ? "" : obj[field]).trim();
    if (!val) continue;
    if (GUIDE_ELLIPSIS_RE.test(val)) {
      failures.push({ field, code: "over-length", detail: `${field} 含省略号(禁止截断)` });
      continue;
    }
    if (val.length > MAX_GUIDE_FIELD_CHARS) {
      failures.push({
        field,
        code: "over-length",
        detail: `${field} 超${MAX_GUIDE_FIELD_CHARS}字(${val.length}字)`,
      });
      continue;
    }
    if (hasBannedGuideText(val)) {
      failures.push({ field, code: "cliche", detail: `${field} 命中黑话或套话` });
      continue;
    }
    if (knownCards.length > 0 && !hasConcreteAnchor(val, knownCards)) {
      failures.push({ field, code: "no-anchor", detail: `${field} 缺具体卡名` });
      continue;
    }
    validFields[field] = val;
  }

  if (failures.length === 0 && Object.keys(validFields).length > 0) {
    return { ok: true, guide: validFields, validFields, failures: [], reasonCode: null, reason: "" };
  }
  if (failures.length === 0) {
    return {
      ok: false,
      emptyAll: true,
      validFields: {},
      failures: [],
      reasonCode: "no-context",
      reason: "三项要点均为空",
    };
  }
  return {
    ok: false,
    validFields,
    failures,
    reasonCode: failures[0].code,
    reason: failures.map((f) => f.detail).join("；"),
  };
}

function parseAndValidateGuide(raw, opts = {}) {
  const res = validateGuideFields(raw, opts);
  if (res.ok) return res;
  return {
    ok: false,
    reason: res.reason,
    reasonCode: res.reasonCode,
    emptyAll: Boolean(res.emptyAll),
    validFields: res.validFields,
    failures: res.failures,
  };
}

/** 分级重试 + 末次单字段挽救，返回结构化诊断结果（pass / partial / skip）。 */
async function generateDeckGuideDetailed(
  deck,
  deckInsight = null,
  { requestText, maxRetries = DEFAULT_GUIDE_MAX_RETRIES, cardCatalog = null } = {}
) {
  if (typeof requestText !== "function" || !deck) {
    return {
      status: "skip",
      guide: null,
      reasonCode: "llm-error",
      reason: "缺少请求函数或卡组信息",
      keptFields: [],
      droppedFields: [],
      attempts: 0,
    };
  }
  const ctx = resolveDeckContext(deck, deckInsight, cardCatalog);
  if (!ctx.hasCardContext) {
    return {
      status: "skip",
      guide: null,
      reasonCode: "no-context",
      reason: "缺少已知卡牌上下文",
      keptFields: [],
      droppedFields: [],
      attempts: 0,
    };
  }

  let correction = "";
  let bestPartial = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let raw;
    try {
      const prompt = buildDeckGuidePrompt(deck, deckInsight, { correction, cardCatalog });
      raw = await requestText(prompt);
    } catch (err) {
      if (bestPartial) return bestPartial;
      return {
        status: "skip",
        guide: null,
        reasonCode: "llm-error",
        reason: (err && err.message) || "模型请求失败",
        keptFields: [],
        droppedFields: [],
        attempts: attempt + 1,
      };
    }

    const check = validateGuideFields(raw, { knownCards: ctx.knownCards });
    if (check.ok) {
      return {
        status: "pass",
        guide: check.guide,
        reasonCode: null,
        reason: "",
        keptFields: Object.keys(check.guide),
        droppedFields: [],
        attempts: attempt + 1,
      };
    }
    if (check.emptyAll) {
      return {
        status: "skip",
        guide: null,
        reasonCode: "no-context",
        reason: check.reason,
        keptFields: [],
        droppedFields: [],
        attempts: attempt + 1,
      };
    }

    const validKeys = Object.keys(check.validFields);
    if (validKeys.length > 0 && (!bestPartial || validKeys.length >= bestPartial.keptFields.length)) {
      bestPartial = {
        status: "partial",
        guide: check.validFields,
        reasonCode: check.reasonCode,
        reason: check.reason,
        keptFields: validKeys,
        droppedFields: check.failures.map((f) => f.field),
        attempts: attempt + 1,
      };
    }
    correction = check.reason || "不符合字数或用语要求";

    if (attempt === maxRetries) {
      if (validKeys.length > 0) {
        return {
          status: "partial",
          guide: check.validFields,
          reasonCode: check.reasonCode,
          reason: check.reason,
          keptFields: validKeys,
          droppedFields: check.failures.map((f) => f.field),
          attempts: attempt + 1,
        };
      }
      if (bestPartial) return { ...bestPartial, attempts: attempt + 1 };
      return {
        status: "skip",
        guide: null,
        reasonCode: check.reasonCode || "llm-error",
        reason: check.reason,
        keptFields: [],
        droppedFields: check.failures.map((f) => f.field),
        attempts: attempt + 1,
      };
    }
  }

  return {
    status: "skip",
    guide: null,
    reasonCode: "llm-error",
    reason: "超出最大重试次数",
    keptFields: [],
    droppedFields: [],
    attempts: maxRetries + 1,
  };
}

async function generateDeckGuide(deck, deckInsight = null, opts = {}) {
  const res = await generateDeckGuideDetailed(deck, deckInsight, opts);
  return res.guide;
}

module.exports = {
  MAX_GUIDE_FIELD_CHARS,
  GUIDE_PROMPT_TARGET_CHARS,
  DEFAULT_GUIDE_MAX_RETRIES,
  GUIDE_JARGON_RE,
  GUIDE_CLICHE_RE,
  GUIDE_ELLIPSIS_RE,
  buildCardNameIndex,
  resolveDeckContext,
  hasBannedGuideText,
  expandAnchorTerms,
  hasConcreteAnchor,
  buildDeckGuidePrompt,
  validateGuideFields,
  parseAndValidateGuide,
  generateDeckGuideDetailed,
  generateDeckGuide,
};
