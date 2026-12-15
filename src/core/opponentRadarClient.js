"use strict";

/**
 * 对手原型雷达数据客户端（纯 Node，零 Electron）：
 *   - 从 hs-mulligan.pages.dev/data/opponent-radar.json 异步拉取并本地缓存；
 *   - 断网 / 404 / 损坏时静默回退缓存或空态，绝不抛异常。
 */

const fs = require("fs");
const path = require("path");
const { SITE_ORIGIN } = require("./constants");
const { normalizeHeroZh } = require("./metaFeedClient");

const DEFAULT_OPPONENT_RADAR_URL = `${SITE_ORIGIN}/data/opponent-radar.json`;
const DEFAULT_OPPONENT_RADAR_TIMEOUT_MS = 8000;

function toNonNegNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function normalizeSigList(rawSig) {
  if (!Array.isArray(rawSig)) return [];
  const out = [];
  for (const item of rawSig) {
    if (Array.isArray(item)) {
      const name = String(item[0] || "").trim();
      const weight = toNonNegNum(item[1], 0);
      if (name && weight > 0) out.push({ name, weight });
    } else if (item && typeof item === "object") {
      const name = String(item.name || "").trim();
      const weight = toNonNegNum(item.weight != null ? item.weight : item.w, 0);
      if (name && weight > 0) out.push({ name, weight });
    }
  }
  return out;
}

function normalizeKeyCards(rawCards) {
  if (!Array.isArray(rawCards)) return [];
  const out = [];
  for (const item of rawCards) {
    if (Array.isArray(item)) {
      const name = String(item[0] || "").trim();
      const copies = Math.max(1, Math.round(toNonNegNum(item[1], 1)) || 1);
      if (name) out.push({ name, copies });
    } else if (item && typeof item === "object") {
      const name = String(item.name || "").trim();
      const copies = Math.max(1, Math.round(toNonNegNum(item.copies, 1)) || 1);
      if (name) out.push({ name, copies });
    }
  }
  return out;
}

function normalizeRadarDeck(slugKey, raw) {
  if (!raw || typeof raw !== "object") return null;
  const slug = String(raw.slug || slugKey || "").trim();
  const name = String(raw.name || "").trim();
  const cls = normalizeHeroZh(raw.cls || raw.hero || raw.classZh || "") || String(raw.cls || raw.hero || "").trim();
  if (!slug && !name) return null;
  return {
    slug: slug || name,
    name: name || slug,
    cls,
    share: toNonNegNum(raw.share, 0),
    sig: normalizeSigList(raw.sig),
    keyCards: normalizeKeyCards(raw.keyCards),
  };
}

/**
 * 解析 opponent-radar.json（兼容 decks 数组或 slug 字典形态）。
 */
function parseOpponentRadar(raw) {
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
    const deck = normalizeRadarDeck(key, value);
    if (!deck) continue;
    decks.push(deck);
    decksBySlug.set(deck.slug, deck);
  }
  if (!decks.length) return null;

  return {
    updatedAt: obj.updatedAt ? String(obj.updatedAt) : null,
    decks,
    decksBySlug,
  };
}

class OpponentRadarClient {
  constructor(options = {}) {
    const origin = String(options.origin || SITE_ORIGIN).replace(/\/+$/, "");
    this.url = options.url || `${origin}/data/opponent-radar.json`;
    this.cacheFile = options.cacheFile || null;
    this.timeoutMs =
      Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : DEFAULT_OPPONENT_RADAR_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;

    this.data = null;
    this.source = null; // "remote" | "cache" | "seed" | null
    this.lastError = null;
  }

  _applyParsed(parsed, source) {
    if (!parsed) return false;
    this.data = parsed;
    this.source = source;
    return true;
  }

  hydrateFromCache() {
    if (!this.cacheFile) return false;
    try {
      if (!fs.existsSync(this.cacheFile)) return false;
      const raw = fs.readFileSync(this.cacheFile, "utf8");
      return this._applyParsed(parseOpponentRadar(raw), "cache");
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
      // 缓存写失败不阻断主流程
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
      const parsed = parseOpponentRadar(text);
      if (!parsed) {
        throw new Error("invalid opponent-radar payload");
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
      if (!this.data) this.hydrateFromCache();
      return {
        ok: Boolean(this.data),
        source: this.data ? this.source || "cache" : null,
        deckCount: this.data ? this.data.decks.length : 0,
        updatedAt: this.data ? this.data.updatedAt : null,
        error: msg,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  seedOfflineData(raw) {
    const parsed = parseOpponentRadar(raw);
    if (!parsed) return false;
    this.lastError = null;
    return this._applyParsed(parsed, "seed");
  }

  getDecks() {
    return this.data && Array.isArray(this.data.decks) ? this.data.decks : [];
  }

  getStatus() {
    return {
      source: this.source,
      deckCount: this.data ? this.data.decks.length : 0,
      updatedAt: this.data ? this.data.updatedAt : null,
      lastError: this.lastError,
    };
  }
}

module.exports = {
  DEFAULT_OPPONENT_RADAR_URL,
  DEFAULT_OPPONENT_RADAR_TIMEOUT_MS,
  parseOpponentRadar,
  OpponentRadarClient,
};
