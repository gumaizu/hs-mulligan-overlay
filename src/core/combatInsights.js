"use strict";

/**
 * 实战反哺核心模块（纯 Node，零 Electron）：
 * 提取完整胜局 -> 归因原型并聚合 avgPlayTurn/combos -> 注入卡牌机制与核心终端 -> 反套话与 <20KB 导出。
 */

const { PowerLogParser } = require("./powerParser");
const { isCoinCardId, normalizeCardId } = require("./constants");
const { matchMetaDeck, formatWinRatePct, stripClassSuffix, normCardKey } = require("./metaFeedClient");
const { extractJson } = require("./planCoach");
const { BANNED_TONE_PHRASES, trimEllipsis } = require("./coachContext");

const MAX_GUIDE_FIELD_CHARS = 35;
const MAX_COMBOS = 3;
const MAX_OUTPUT_BYTES = 19800;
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
const CONSTRUCTED_TYPES = new Set(["M", "S", "W", "L", "H", "MINION", "SPELL", "WEAPON", "LOCATION", "HERO"]);
const cardNameOf = (id, fb, idx) => String(((id && idx && idx.get(String(id).trim())) || {}).name || fb || "").trim();

/** 构建中文卡名 -> { name, cost, text, type } 查找表，同名多版本优先匹配可收藏构造牌。 */
function buildCardNameIndex({ cardIdIndex = null, cardTextIndex = null } = {}) {
  const map = new Map();
  if (!cardIdIndex || typeof cardIdIndex.entries !== "function") return map;

  const isObj = cardTextIndex && typeof cardTextIndex === "object" && typeof cardTextIndex.get !== "function";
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
    const eCost = entry.cost !== "-" && entry.cost != null && entry.cost !== "" && Number.isFinite(Number(entry.cost)) ? Number(entry.cost) : null;
    const cost = sCost !== null ? sCost : eCost;
    if ((rawType === "H" || rawType === "HERO") && cost === null) continue;

    const text = String((textMap && (textMap.get(normId) || textMap.get(rawId))) || entry.text || "").trim();
    let score = (stat ? 100 : 0) + (text ? 30 : 0) + (cost !== null ? 15 : 0) + (CONSTRUCTED_TYPES.has(rawType) ? 10 : 0);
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
  const comboNames = combos.flatMap((c) => (Array.isArray(c.cards) ? c.cards : [])).filter(Boolean);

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
    for (const [rk] of [...refCounts.entries()].sort((a, b) => b[1] - a[1])) addCore(refNames.get(rk));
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

  const knownCards = [...new Set([...coreCards, ...keepNames, ...dropNames, ...turnNames, ...comboNames].map((n) => String(n || "").trim()).filter(Boolean))];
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

function extractWinningGamesFromLog(logText, { cardIdIndex = null } = {}) {
  if (!logText || typeof logText !== "string") return [];
  const parser = new PowerLogParser();
  const wins = [];
  let current = null;
  const ensure = () => (current || (current = { seenCards: new Set(), plays: [] }));

  parser.on("game:create", () => { current = { seenCards: new Set(), plays: [] }; });
  parser.on("mulligan:start", (p) => {
    const cur = ensure();
    for (const c of (p && p.mulliganCards) || []) {
      if (!c || isCoinCardId(c.cardId)) continue;
      const name = cardNameOf(c.cardId, c.entityName, cardIdIndex);
      if (name) cur.seenCards.add(name);
    }
  });
  parser.on("card:played", (ev) => {
    if (!ev || ev.isCoinCard || isCoinCardId(ev.cardId)) return;
    const ent = ev.entityId != null ? parser.entities.get(ev.entityId) : null;
    if (ent && ent.isCreated) return;
    const name = cardNameOf(ev.cardId, ev.name || (ent && ent.entityName), cardIdIndex);
    if (!name) return;
    const cur = ensure();
    cur.seenCards.add(name);
    cur.plays.push({ turn: Math.max(1, Number(ev.turn) || 1), name, cardId: String(ev.cardId || "") });
  });
  parser.on("game:end", (p) => {
    const cur = ensure();
    if (p && p.result === "win" && !p.ignoredMode) {
      if (p.localPlayerId != null) {
        for (const e of parser.entities.values()) {
          if (!e || e.controller !== p.localPlayerId || !e.cardId || e.isCreated || e.isCoinCard || isCoinCardId(e.cardId)) continue;
          if (e.cardType === "HERO" || e.cardType === "HERO_POWER" || e.cardType === "ENCHANTMENT") continue;
          const name = cardNameOf(e.cardId, e.entityName, cardIdIndex);
          if (name) cur.seenCards.add(name);
        }
      }
      wins.push({
        fingerprint: String(p.fingerprint || ""),
        friendlyClassZh: String(p.friendlyClassZh || ""),
        oppClassZh: String(p.oppClassZh || ""),
        turns: Number(p.turns) || 0,
        seenCards: [...cur.seenCards],
        plays: cur.plays,
      });
    }
    current = null;
  });

  parser.feedText(logText);
  return wins;
}

function aggregateCombatInsights(games, metaFeed, { maxCardsPerDeck = 16, maxCombos = MAX_COMBOS } = {}) {
  const bySlug = new Map();
  const seenFingerprints = new Set();

  for (const g of Array.isArray(games) ? games : []) {
    if (!g) continue;
    if (g.fingerprint) {
      if (seenFingerprints.has(g.fingerprint)) continue;
      seenFingerprints.add(g.fingerprint);
    }
    const match = matchMetaDeck(metaFeed, { hero: g.friendlyClassZh, seenCards: g.seenCards || [] });
    if (!match || !match.slug) continue;

    let acc = bySlug.get(match.slug);
    if (!acc) {
      acc = { cardStats: new Map(), comboCounts: new Map() };
      bySlug.set(match.slug, acc);
    }
    const byTurn = new Map();
    for (const play of Array.isArray(g.plays) ? g.plays : []) {
      if (!play || !play.name) continue;
      const turn = Math.max(1, Number(play.turn) || 1);
      const st = acc.cardStats.get(play.name) || { sumTurn: 0, count: 0 };
      st.sumTurn += turn;
      st.count += 1;
      acc.cardStats.set(play.name, st);
      const list = byTurn.get(turn) || [];
      list.push(play.name);
      byTurn.set(turn, list);
    }
    for (const seq of byTurn.values()) {
      for (let i = 0; i + 1 < seq.length; i++) {
        const a = seq[i];
        const b = seq[i + 1];
        if (!a || !b || a === b) continue;
        const key = `${a}\u0000${b}`;
        acc.comboCounts.set(key, (acc.comboCounts.get(key) || 0) + 1);
      }
    }
  }

  const insights = {};
  for (const [slug, acc] of bySlug.entries()) {
    const cards = [...acc.cardStats.entries()]
      .map(([name, st]) => ({ name, count: st.count, avg: Math.round((st.sumTurn / st.count) * 10) / 10 }))
      .sort((a, b) => b.count - a.count || a.avg - b.avg || a.name.localeCompare(b.name))
      .slice(0, maxCardsPerDeck)
      .sort((a, b) => a.avg - b.avg || b.count - a.count || a.name.localeCompare(b.name));
    const avgPlayTurn = {};
    for (const c of cards) avgPlayTurn[c.name] = c.avg;
    const combos = [...acc.comboCounts.entries()]
      .map(([key, count]) => ({ cards: key.split("\u0000"), count }))
      .sort((a, b) => b.count - a.count || a.cards[0].localeCompare(b.cards[0]))
      .slice(0, maxCombos);
    insights[slug] = { avgPlayTurn, combos };
  }
  return insights;
}

function hasBannedGuideText(text) {
  const s = String(text == null ? "" : text);
  if (GUIDE_JARGON_RE.test(s) || GUIDE_CLICHE_RE.test(s)) return true;
  return BANNED_TONE_PHRASES.some((phrase) => phrase && s.includes(phrase));
}

function hasConcreteAnchor(text, knownCards) {
  const s = String(text || "");
  if (!s) return false;
  for (const raw of Array.isArray(knownCards) ? knownCards : []) {
    const full = String(raw || "").trim();
    if (!full) continue;
    if (s.includes(full)) return true;
    for (const seg of full.split(/[，,·]/)) {
      const t = seg.trim();
      if (t.length >= 2 && s.includes(t)) return true;
    }
  }
  return CONCRETE_SYNERGY_RE.test(s);
}

function buildDeckGuidePrompt(deck, deckInsight = null, { correction = "", cardCatalog = null } = {}) {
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
  const combos = ctx.combos.map((c) => `${c.cards.join("→")}${c.count > 1 ? `(${c.count}次)` : ""}`).join("；");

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
    `铁律：1.每条严格≤${MAX_GUIDE_FIELD_CHARS}字，必须点出具体卡名配合、费用节奏或关键操作（如“2费XX接3费XX铺场”“先把克苏恩养到10攻再下XX”）；`,
    "2.严格使用标准卡名或完整常见简称，禁止生硬截断卡名、禁止使用省略号（…/...）；",
    `3.严禁出现 pp、SE、Δ、标准误、置信区间、胜率增益与书面套话（${BANNED_TONE_PHRASES.join("、")}）；`,
    "4.严禁万金油废话（如“打快攻别贪”“稳住场面就行”“打牧师记得防AOE/别把怪全交了”“太卡手容易被快攻抢死”）；",
    '5.宁缺毋滥：若某项缺少可靠牌面或节奏依据，直接填 ""，绝不凑废话。',
    ...(correction ? [`【上次不合格】${correction}。请按铁律重写，超字请精简句式，不要截断卡名或加省略号。`] : []),
    '仅输出JSON：{"early":"前期留牌与费用节奏","late":"中后期核心终端与致胜操作","trap":"具体错留或错打误区"}',
  ].join("\n");
}

function parseAndValidateGuide(raw, { knownCards = [] } = {}) {
  const obj = extractJson(raw);
  if (!obj) return { ok: false, reason: "JSON格式无效" };
  const out = {};
  for (const field of ["early", "late", "trap"]) {
    const val = String(obj[field] == null ? "" : obj[field]).trim();
    if (!val) continue;
    if (GUIDE_ELLIPSIS_RE.test(val)) return { ok: false, reason: `${field} 含省略号，禁止截断卡名或句尾` };
    if (val.length > MAX_GUIDE_FIELD_CHARS) {
      return { ok: false, reason: `${field} 超过${MAX_GUIDE_FIELD_CHARS}字(${val.length}字)，请精简句式` };
    }
    if (hasBannedGuideText(val)) return { ok: false, reason: `${field} 含统计黑话、套话或万金油废话` };
    if (knownCards.length > 0 && !hasConcreteAnchor(val, knownCards)) {
      return { ok: false, reason: `${field} 缺少具体卡名或费用配合，属泛泛空话` };
    }
    out[field] = val;
  }
  if (Object.keys(out).length === 0) return { ok: false, emptyAll: true, reason: "三项要点均为空" };
  return { ok: true, guide: out };
}

async function generateDeckGuide(deck, deckInsight = null, { requestText, maxRetries = 1, cardCatalog = null } = {}) {
  if (typeof requestText !== "function" || !deck) return null;
  const ctx = resolveDeckContext(deck, deckInsight, cardCatalog);
  if (!ctx.hasCardContext) return null;

  let correction = "";
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const prompt = buildDeckGuidePrompt(deck, deckInsight, { correction, cardCatalog });
      const raw = await requestText(prompt);
      const check = parseAndValidateGuide(raw, { knownCards: ctx.knownCards });
      if (check.ok) return check.guide;
      if (check.emptyAll) return null;
      correction = check.reason || "不符合字数或用语要求";
    } catch {
      return null;
    }
  }
  return null;
}

/** 组装最终 combat-insights.json 并强制控制在 < 20,000 B（默认 19,800 B 上限）。 */
function buildCombatInsightsPayload({
  insights = {},
  guides = {},
  source = "hs-mulligan-overlay",
  updatedAt = new Date().toISOString(),
  maxBytes = MAX_OUTPUT_BYTES,
} = {}) {
  const merged = {};
  for (const slug of new Set([...Object.keys(insights || {}), ...Object.keys(guides || {})])) {
    const base = (insights && insights[slug]) || {};
    const rawGuide = guides && guides[slug] ? guides[slug] : base.guide || null;
    const guide = rawGuide && Object.keys(rawGuide).length > 0 ? rawGuide : null;
    merged[slug] = {
      avgPlayTurn: { ...(base.avgPlayTurn || {}) },
      combos: Array.isArray(base.combos) ? base.combos.map((c) => ({ cards: [...c.cards], count: c.count })) : [],
      ...(guide ? { guide } : {}),
    };
  }

  const payload = { updatedAt, source, insights: merged };
  const byteSize = () => Buffer.byteLength(JSON.stringify(payload), "utf8");
  const keys = Object.keys(merged);

  while (byteSize() > maxBytes) {
    let trimmed = false;
    for (let i = keys.length - 1; i >= 0 && byteSize() > maxBytes; i--) {
      const ck = Object.keys(merged[keys[i]].avgPlayTurn);
      if (ck.length > 0) { delete merged[keys[i]].avgPlayTurn[ck[ck.length - 1]]; trimmed = true; }
    }
    if (trimmed) continue;
    for (let i = keys.length - 1; i >= 0 && byteSize() > maxBytes; i--) {
      if (merged[keys[i]].combos.length > 0) { merged[keys[i]].combos.pop(); trimmed = true; }
    }
    if (!trimmed) { if (keys.length > 0) delete merged[keys.pop()]; else break; }
  }
  return payload;
}

module.exports = {
  MAX_GUIDE_FIELD_CHARS,
  MAX_COMBOS,
  MAX_OUTPUT_BYTES,
  GUIDE_JARGON_RE,
  GUIDE_CLICHE_RE,
  GUIDE_ELLIPSIS_RE,
  buildCardNameIndex,
  resolveDeckContext,
  extractWinningGamesFromLog,
  aggregateCombatInsights,
  hasBannedGuideText,
  hasConcreteAnchor,
  buildDeckGuidePrompt,
  parseAndValidateGuide,
  generateDeckGuide,
  buildCombatInsightsPayload,
};
