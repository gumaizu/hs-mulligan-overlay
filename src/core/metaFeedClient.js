"use strict";

const fs = require("fs");
const path = require("path");
const { SITE_ORIGIN } = require("./constants");
const {
  normalizeHeroZh,
  toFiniteNum,
  normCardKey,
  stripClassSuffix,
  parseMetaFeed,
  matchMetaDeck,
} = require("./metaFeedMatcher");

const DEFAULT_META_FEED_URL = `${SITE_ORIGIN}/data/meta-feed.json`;
const DEFAULT_META_TIMEOUT_MS = 8000;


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

  _metaFile() {
    return this.cacheFile ? `${this.cacheFile}.meta.json` : null;
  }

  _readEtag() {
    const metaPath = this._metaFile();
    if (!metaPath) return null;
    try {
      if (!fs.existsSync(metaPath)) return null;
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      return meta && meta.etag ? String(meta.etag) : null;
    } catch {
      return null;
    }
  }

  _writeCache(rawText, etag = null) {
    if (!this.cacheFile || !rawText) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      fs.writeFileSync(this.cacheFile, rawText, "utf8");
      const metaPath = this._metaFile();
      if (metaPath) {
        fs.writeFileSync(
          metaPath,
          JSON.stringify({ etag: etag || null, savedAt: new Date().toISOString() }),
          "utf8"
        );
      }
    } catch {
      // 缓存写失败绝不阻断主流程
    }
  }

  async load({ timeoutMs, force = false, retries = 1 } = {}) {
    const ms =
      Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
        ? Number(timeoutMs)
        : this.timeoutMs;
    const maxRetries = Number.isInteger(retries) && retries >= 0 ? retries : 1;
    const headers = { "User-Agent": "hs-mulligan-overlay/0.1.0" };
    if (!force && this.cacheFile) {
      const etag = this._readEtag();
      if (etag) headers["If-None-Match"] = etag;
    }

    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), ms) : null;
      try {
        if (typeof this.fetchImpl !== "function") {
          throw new Error("fetch unavailable");
        }
        const res = await this.fetchImpl(this.url, {
          method: "GET",
          headers,
          signal: controller ? controller.signal : undefined,
        });
        if (res && res.status === 304) {
          if (!this.feed) this.hydrateFromCache();
          if (this.feed) {
            this.lastError = null;
            return {
              ok: true,
              source: this.source || "cache",
              notModified: true,
              deckCount: this.feed.decks.length,
              updatedAt: this.feed.updatedAt,
              error: null,
            };
          }
        }
        if (!res || !res.ok) {
          const httpErr = new Error(`HTTP ${(res && res.status) || 0}`);
          httpErr.status = res ? Number(res.status) || 0 : 0;
          throw httpErr;
        }
        const text = await res.text();
        const parsed = parseMetaFeed(text);
        if (!parsed) {
          throw new Error("invalid meta-feed payload");
        }
        const etag =
          res.headers && typeof res.headers.get === "function" ? res.headers.get("etag") : null;
        this._applyParsed(parsed, "remote");
        this.lastError = null;
        this._writeCache(text, etag);
        return {
          ok: true,
          source: "remote",
          deckCount: parsed.decks.length,
          updatedAt: parsed.updatedAt,
          error: null,
        };
      } catch (err) {
        lastErr = err;
        const status = err && typeof err.status === "number" ? err.status : 0;
        const retryable = !status || status === 408 || status === 429 || status >= 500;
        if (retryable && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
          continue;
        }
        break;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    const msg = (lastErr && lastErr.message) || String(lastErr || "fetch failed");
    this.lastError = msg;
    if (!this.feed) this.hydrateFromCache();
    return {
      ok: Boolean(this.feed),
      source: this.feed ? this.source || "cache" : null,
      deckCount: this.feed ? this.feed.decks.length : 0,
      updatedAt: this.feed ? this.feed.updatedAt : null,
      error: msg,
    };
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
