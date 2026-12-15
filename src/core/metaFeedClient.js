"use strict";

const fs = require("fs");
const path = require("path");
const { SITE_ORIGIN, CLASS_ENUM_TO_ZH, CLASS_ENUM_TO_EN } = require("./constants");

const DEFAULT_META_FEED_URL = `${SITE_ORIGIN}/data/meta-feed.json`;
const DEFAULT_META_TIMEOUT_MS = 8000;

const HERO_ALIASES = new Map([
  ["死亡骑士", "死亡骑士"],
  ["死骑", "死亡骑士"],
  ["dk", "死亡骑士"],
  ["恶魔猎手", "恶魔猎手"],
  ["恶魔瞎", "恶魔猎手"],
  ["瞎", "恶魔猎手"],
  ["瞎子", "恶魔猎手"],
  ["dh", "恶魔猎手"],
  ["德鲁伊", "德鲁伊"],
  ["小德", "德鲁伊"],
  ["德", "德鲁伊"],
  ["猎人", "猎人"],
  ["猎", "猎人"],
  ["法师", "法师"],
  ["法", "法师"],
  ["圣骑士", "圣骑士"],
  ["圣骑", "圣骑士"],
  ["骑士", "圣骑士"],
  ["骑", "圣骑士"],
  ["牧师", "牧师"],
  ["牧", "牧师"],
  ["潜行者", "潜行者"],
  ["盗贼", "潜行者"],
  ["贼", "潜行者"],
  ["萨满祭司", "萨满祭司"],
  ["萨满", "萨满祭司"],
  ["萨", "萨满祭司"],
  ["术士", "术士"],
  ["术", "术士"],
  ["战士", "战士"],
  ["战", "战士"],
]);

for (const [enEnum, zh] of Object.entries(CLASS_ENUM_TO_ZH)) {
  HERO_ALIASES.set(enEnum.toLowerCase(), zh);
  const enLower = CLASS_ENUM_TO_EN[enEnum];
  if (enLower) HERO_ALIASES.set(enLower.toLowerCase(), zh);
}
HERO_ALIASES.set("death knight", "死亡骑士");
HERO_ALIASES.set("death-knight", "死亡骑士");
HERO_ALIASES.set("demon hunter", "恶魔猎手");
HERO_ALIASES.set("demon-hunter", "恶魔猎手");

const CLASS_SUFFIX_RE = /(?:死亡骑士|恶魔猎手|圣骑士|萨满祭司|德鲁伊|潜行者|dk|dh|死骑|圣骑|盗贼|萨满|猎人|法师|牧师|术士|战士|瞎|德|猎|法|骑|牧|贼|萨|术|战)$/i;

function normalizeHeroZh(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  return HERO_ALIASES.get(s.toLowerCase()) || "";
}

function toFiniteNum(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeCardStats(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const name = String(item.name || "").trim();
    if (!name) continue;
    out.push({ name, gain: toFiniteNum(item.gain) });
  }
  return out;
}

function normalizeMatchupList(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const hero = normalizeHeroZh(item.hero) || String(item.hero || "").trim();
    if (!hero) continue;
    out.push({ hero, winRate: toFiniteNum(item.winRate) });
  }
  return out;
}

function normalizeDeckEntry(slugKey, raw) {
  if (!raw || typeof raw !== "object") return null;
  const slug = String(raw.slug || slugKey || "").trim();
  const name = String(raw.name || "").trim();
  const hero = normalizeHeroZh(raw.hero) || String(raw.hero || "").trim();
  if (!slug && !name) return null;
  return {
    slug: slug || name,
    name: name || slug,
    hero,
    winRate: toFiniteNum(raw.winRate),
    games: Math.max(0, toFiniteNum(raw.games) || 0),
    mullKeep: normalizeCardStats(raw.mullKeep),
    mullDrop: normalizeCardStats(raw.mullDrop),
    favored: normalizeMatchupList(raw.favored),
    unfavored: normalizeMatchupList(raw.unfavored),
  };
}

/**
 * 解析 meta-feed.json（兼容对象字典或数组形态，unfavored 兼容单对象/数组/缺失）。
 */
function parseMetaFeed(raw) {
  let obj = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rawDecks = obj.decks;
  if (!rawDecks || typeof rawDecks !== "object") return null;

  const decks = [];
  const decksBySlug = new Map();
  const entries = Array.isArray(rawDecks)
    ? rawDecks.map((d, idx) => [String((d && d.slug) || idx), d])
    : Object.entries(rawDecks);

  for (const [key, value] of entries) {
    const entry = normalizeDeckEntry(key, value);
    if (!entry) continue;
    decks.push(entry);
    decksBySlug.set(entry.slug, entry);
  }
  if (!decks.length) return null;

  return {
    updatedAt: obj.updatedAt ? String(obj.updatedAt) : null,
    decks,
    decksBySlug,
  };
}

function normCardKey(name) {
  return String(name == null ? "" : name)
    .trim()
    .toLowerCase()
    .replace(/[·•,，:：\s]/g, "");
}

function sanitizeDeckName(rawName) {
  const s = String(rawName == null ? "" : rawName)
    .trim()
    .replace(/^未知/, "")
    .trim();
  if (!s) return "";
  if (normalizeHeroZh(s)) return "";
  return s;
}

function stripClassSuffix(name) {
  return String(name || "").replace(CLASS_SUFFIX_RE, "").trim();
}

function bigramsOrChars(text) {
  const s = String(text || "").toLowerCase().replace(/[\s\-_·]/g, "");
  return new Set(Array.from(s));
}

function scoreNameMatch(queryName, queryEn, deck) {
  const qEn = String(queryEn || "").trim().toLowerCase();
  const slugLower = String(deck.slug || "").toLowerCase();
  if (qEn && slugLower && qEn === slugLower) {
    return { score: 100, tag: "slug" };
  }

  const qName = sanitizeDeckName(queryName);
  const dName = String(deck.name || "").trim();
  if (!qName || !dName) return { score: 0, tag: "" };

  const qLower = qName.toLowerCase();
  const dLower = dName.toLowerCase();
  if (qLower === dLower) return { score: 80, tag: "name_exact" };

  if (qLower.length >= 2 && dLower.length >= 2) {
    if (dLower.includes(qLower) || qLower.includes(dLower)) {
      const overlap = Math.min(qLower.length, dLower.length);
      return { score: 50 + Math.min(20, overlap * 3), tag: "name_contain" };
    }
  }

  const qStem = stripClassSuffix(qLower);
  const dStem = stripClassSuffix(dLower);
  if (qStem.length >= 2 && dStem.length >= 2) {
    if (qStem === dStem) return { score: 65, tag: "stem_exact" };
    if (dStem.includes(qStem) || qStem.includes(dStem)) {
      const overlap = Math.min(qStem.length, dStem.length);
      return { score: 40 + Math.min(18, overlap * 3), tag: "stem_contain" };
    }
  }

  const a = bigramsOrChars(qStem || qLower);
  const b = bigramsOrChars(dStem || dLower);
  if (a.size >= 2 && b.size >= 2) {
    let inter = 0;
    for (const ch of a) {
      if (b.has(ch)) inter += 1;
    }
    const union = a.size + b.size - inter;
    const jaccard = union > 0 ? inter / union : 0;
    if (inter >= 2 && jaccard >= 0.4) {
      return { score: Math.round(jaccard * 30), tag: "name_fuzzy" };
    }
  }
  return { score: 0, tag: "" };
}

/**
 * 匹配最接近的原型：按职业过滤，结合卡组名/slug 与已出现卡牌（mullKeep/mullDrop 重合度）打分。
 */
function matchMetaDeck(
  feedOrDecks,
  { hero = "", deckName = "", archetypeEn = "", seenCards = [], allowHeroFallback = false } = {}
) {
  const decks = Array.isArray(feedOrDecks)
    ? feedOrDecks
    : feedOrDecks && Array.isArray(feedOrDecks.decks)
      ? feedOrDecks.decks
      : [];
  if (!decks.length) return null;

  const rawHero = String(hero || "").trim();
  const normHero = normalizeHeroZh(rawHero);
  if (rawHero && !normHero) return null;

  const pool = normHero ? decks.filter((d) => d && d.hero === normHero) : decks;
  if (!pool.length) return null;

  const seenExact = new Set();
  const seenNorm = new Set();
  for (const c of Array.isArray(seenCards) ? seenCards : []) {
    const raw = String(c == null ? "" : c).trim();
    if (!raw) continue;
    seenExact.add(raw);
    const nk = normCardKey(raw);
    if (nk) seenNorm.add(nk);
  }

  let best = null;
  for (const deck of pool) {
    const nameHit = scoreNameMatch(deckName, archetypeEn, deck);
    let keepHits = 0;
    let dropHits = 0;
    const matchedCards = [];

    if (seenExact.size > 0) {
      for (const item of deck.mullKeep || []) {
        if (seenExact.has(item.name) || seenNorm.has(normCardKey(item.name))) {
          keepHits += 1;
          matchedCards.push(item.name);
        }
      }
      for (const item of deck.mullDrop || []) {
        if (seenExact.has(item.name) || seenNorm.has(normCardKey(item.name))) {
          dropHits += 1;
          matchedCards.push(item.name);
        }
      }
    }

    const score = nameHit.score + keepHits * 22 + dropHits * 14;
    if (score <= 0 && !allowHeroFallback) continue;

    const cand = {
      slug: deck.slug,
      deck,
      score,
      confidence: score >= 60 ? "high" : score > 0 ? "medium" : "low",
      keepHits,
      dropHits,
      matchedCards,
      matchedBy: [
        nameHit.tag,
        keepHits > 0 ? `keep:${keepHits}` : "",
        dropHits > 0 ? `drop:${dropHits}` : "",
      ].filter(Boolean),
    };

    if (
      !best ||
      cand.score > best.score ||
      (cand.score === best.score && cand.keepHits > best.keepHits) ||
      (cand.score === best.score &&
        cand.keepHits === best.keepHits &&
        cand.deck.games > best.deck.games)
    ) {
      best = cand;
    }
  }

  return best;
}

/**
 * 从主进程运行时 state 提取己方职业、卡组名及已露面卡牌，返回当前最匹配的原型。
 */
function resolveStateMetaMatch(state) {
  if (!state || !state.metaFeedClient || typeof state.metaFeedClient.matchDeck !== "function") {
    return null;
  }
  const game = state.parser && typeof state.parser.getState === "function" ? state.parser.getState() : {};
  const cardIdIndex = state.dataClient && state.dataClient.cardIdIndex ? state.dataClient.cardIdIndex : null;
  const deck = state.selectedDeckFull || null;
  const auto = state.autoMatch || null;

  const gameHero = normalizeHeroZh(game.friendlyClassZh || "");
  const deckHero = normalizeHeroZh((deck && deck["职业"]) || "");
  const autoHero = normalizeHeroZh((auto && auto.classZh) || "");
  const hero = gameHero || deckHero || autoHero;

  const deckMatchesHero = !gameHero || !deckHero || gameHero === deckHero;
  const autoMatchesHero = !gameHero || !autoHero || gameHero === autoHero;

  const deckName =
    (deckMatchesHero && deck && deck["卡组原型"]) ||
    (autoMatchesHero && auto && (auto.archetype || auto.userDeckName)) ||
    (deckMatchesHero && state.trackerEngine && state.trackerEngine.initialDeckName) ||
    "";
  const archetypeEn = (deckMatchesHero && deck && deck["卡组原型英文"]) || "";

  const seenSet = new Set();
  const addCardName = (cardId, fallbackName) => {
    const cid = String(cardId || "").trim();
    const meta = cid && cardIdIndex && typeof cardIdIndex.get === "function" ? cardIdIndex.get(cid) : null;
    const name = String((meta && meta.name) || fallbackName || "").trim();
    if (name) seenSet.add(name);
  };

  for (const c of Array.isArray(game.mulliganCards) ? game.mulliganCards : []) {
    addCardName(c && c.cardId, c && c.entityName);
  }
  const entities = state.parser && state.parser.entities;
  const localPid = game.localPlayerId;
  if (entities && typeof entities.values === "function" && localPid != null) {
    for (const e of entities.values()) {
      if (!e || e.controller !== localPid || !e.cardId) continue;
      if (e.cardType === "HERO" || e.cardType === "HERO_POWER" || e.cardType === "ENCHANTMENT") continue;
      addCardName(e.cardId, e.entityName);
    }
  }
  const initCounts = state.trackerEngine && state.trackerEngine.initialDeckCounts;
  if (deckMatchesHero && initCounts && typeof initCounts.keys === "function") {
    for (const cid of initCounts.keys()) {
      addCardName(cid, "");
    }
  }

  return state.metaFeedClient.matchDeck({
    hero,
    deckName,
    archetypeEn,
    seenCards: [...seenSet],
  });
}

function unwrapDeck(matchOrDeck) {
  if (!matchOrDeck || typeof matchOrDeck !== "object") return null;
  return matchOrDeck.deck && typeof matchOrDeck.deck === "object" ? matchOrDeck.deck : matchOrDeck;
}

function formatWinRatePct(value) {
  const n = toFiniteNum(value);
  return n === null ? "" : `${n.toFixed(1)}%`;
}

function formatGainPct(value) {
  const n = toFiniteNum(value);
  if (n === null) return "";
  return `${n > 0 ? "+" : n < 0 ? "-" : ""}${Math.abs(n).toFixed(1)}%`;
}

function resolveMatchup(matchOrDeck, opponentClassZh) {
  const deck = unwrapDeck(matchOrDeck);
  const opp = normalizeHeroZh(opponentClassZh) || String(opponentClassZh || "").trim();
  if (!deck || !opp) return { status: "neutral", hero: opp, winRate: null, winRateText: "" };

  const fav = (deck.favored || []).find((m) => normalizeHeroZh(m.hero) === opp || m.hero === opp);
  if (fav) {
    return {
      status: "favored",
      hero: opp,
      winRate: fav.winRate,
      winRateText: formatWinRatePct(fav.winRate),
    };
  }
  const unfav = (deck.unfavored || []).find((m) => normalizeHeroZh(m.hero) === opp || m.hero === opp);
  if (unfav) {
    return {
      status: "unfavored",
      hero: opp,
      winRate: unfav.winRate,
      winRateText: formatWinRatePct(unfav.winRate),
    };
  }
  return { status: "neutral", hero: opp, winRate: null, winRateText: "" };
}

/**
 * 组装起手换牌提示卡片数据（mullKeep 前 4、mullDrop 前 2、favored/unfavored 对局提醒）。
 */
function buildMulliganMetaHint(matchOrDeck, opponentClassZh = "") {
  const deck = unwrapDeck(matchOrDeck);
  if (!deck || !deck.name) return null;

  const keep = (deck.mullKeep || []).slice(0, 4).map((c) => ({
    name: c.name,
    gain: c.gain,
    gainText: formatGainPct(c.gain),
  }));
  const drop = (deck.mullDrop || []).slice(0, 2).map((c) => ({
    name: c.name,
    gain: c.gain,
    gainText: formatGainPct(c.gain),
  }));
  const favored = (deck.favored || []).slice(0, 2).map((m) => ({
    hero: m.hero,
    winRate: m.winRate,
    winRateText: formatWinRatePct(m.winRate),
  }));
  const unfavored = (deck.unfavored || []).slice(0, 2).map((m) => ({
    hero: m.hero,
    winRate: m.winRate,
    winRateText: formatWinRatePct(m.winRate),
  }));

  return {
    slug: deck.slug,
    name: deck.name,
    hero: deck.hero,
    winRate: deck.winRate,
    winRateText: formatWinRatePct(deck.winRate),
    games: deck.games || 0,
    keep,
    drop,
    favored,
    unfavored,
    matchup: resolveMatchup(deck, opponentClassZh),
  };
}

/**
 * 组装发往云端大模型的【环境参考】单行，严禁出现 pp / SE / Δ 等统计黑话。
 */
function formatMetaPromptLine(
  matchOrDeck,
  opponentClassZh = "",
  { maxKeep = 4, includeGain = true } = {}
) {
  const deck = unwrapDeck(matchOrDeck);
  if (!deck || !deck.name) return "";

  const parts = [];
  const wrText = formatWinRatePct(deck.winRate);
  parts.push(`卡组「${deck.name}」${wrText ? `胜率${wrText}` : ""}`);

  const matchup = resolveMatchup(deck, opponentClassZh);
  if (matchup.status === "favored") {
    parts.push(`对${matchup.hero}优势${matchup.winRateText ? `(${matchup.winRateText})` : ""}`);
  } else if (matchup.status === "unfavored") {
    parts.push(`对${matchup.hero}劣势${matchup.winRateText ? `(${matchup.winRateText})` : ""}`);
  }

  const keepList = (deck.mullKeep || []).slice(0, maxKeep).map((c) => {
    const g = includeGain ? formatGainPct(c.gain) : "";
    return g ? `${c.name}(${g})` : c.name;
  });
  if (keepList.length) {
    parts.push(`核心留牌：${keepList.join("、")}`);
  }

  return `【环境参考】${parts.join(" | ")}`;
}

class MetaFeedClient {
  constructor(options = {}) {
    const origin = String(options.origin || SITE_ORIGIN).replace(/\/+$/, "");
    this.url = options.url || `${origin}/data/meta-feed.json`;
    this.cacheFile = options.cacheFile || null;
    this.timeoutMs =
      Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : DEFAULT_META_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;

    this.feed = null;
    this.source = null; // "remote" | "cache" | "seed" | null
    this.lastError = null;
  }

  _applyParsed(parsed, source) {
    if (!parsed) return false;
    this.feed = parsed;
    this.source = source;
    return true;
  }

  hydrateFromCache() {
    if (!this.cacheFile) return false;
    try {
      if (!fs.existsSync(this.cacheFile)) return false;
      const raw = fs.readFileSync(this.cacheFile, "utf8");
      const parsed = parseMetaFeed(raw);
      return this._applyParsed(parsed, "cache");
    } catch {
      return false;
    }
  }

  _writeCache(rawText) {
    if (!this.cacheFile || !rawText) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      fs.writeFileSync(this.cacheFile, rawText, "utf8");
    } catch {
      // 缓存写失败绝不阻断主流程
    }
  }

  async load({ timeoutMs } = {}) {
    const ms =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
        ? Number(timeoutMs)
        : this.timeoutMs;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), ms) : null;

    try {
      if (typeof this.fetchImpl !== "function") {
        throw new Error("fetch unavailable");
      }
      const res = await this.fetchImpl(this.url, {
        method: "GET",
        headers: { "User-Agent": "hs-mulligan-overlay/0.1.0" },
        signal: controller ? controller.signal : undefined,
      });
      if (!res || !res.ok) {
        throw new Error(`HTTP ${(res && res.status) || 0}`);
      }
      const text = await res.text();
      const parsed = parseMetaFeed(text);
      if (!parsed) {
        throw new Error("invalid meta-feed payload");
      }
      this._applyParsed(parsed, "remote");
      this.lastError = null;
      this._writeCache(text);
      return {
        ok: true,
        source: "remote",
        deckCount: parsed.decks.length,
        updatedAt: parsed.updatedAt,
        error: null,
      };
    } catch (err) {
      const msg = (err && err.message) || String(err || "fetch failed");
      this.lastError = msg;
      if (!this.feed) this.hydrateFromCache();
      return {
        ok: Boolean(this.feed),
        source: this.feed ? this.source || "cache" : null,
        deckCount: this.feed ? this.feed.decks.length : 0,
        updatedAt: this.feed ? this.feed.updatedAt : null,
        error: msg,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  matchDeck(query = {}) {
    if (!this.feed) return null;
    return matchMetaDeck(this.feed, query);
  }

  seedOfflineData(raw) {
    const parsed = parseMetaFeed(raw);
    if (!parsed) return false;
    this.lastError = null;
    return this._applyParsed(parsed, "seed");
  }

  getStatus() {
    return {
      source: this.source,
      deckCount: this.feed ? this.feed.decks.length : 0,
      updatedAt: this.feed ? this.feed.updatedAt : null,
      lastError: this.lastError,
    };
  }
}

module.exports = {
  DEFAULT_META_FEED_URL,
  DEFAULT_META_TIMEOUT_MS,
  normalizeHeroZh,
  normCardKey,
  stripClassSuffix,
  parseMetaFeed,
  matchMetaDeck,
  resolveStateMetaMatch,
  formatWinRatePct,
  formatGainPct,
  resolveMatchup,
  buildMulliganMetaHint,
  formatMetaPromptLine,
  MetaFeedClient,
};
