"use strict";

const fs = require("fs");
const path = require("path");
const { SITE_ORIGIN } = require("./constants");
const { readLocalPayload, statLocalPayload } = require("./localDataSource");
const {
  parseMulliganIndexJs,
  parseArchShardJs,
  buildCardIdIndex,
  buildDbfIdIndex,
  readLocalCandidateAsync,
  diagnoseLocalSourceError,
  selectIndexCandidate,
  mergeIndexDecks,
} = require("./dataClientParse");

class DataClient {
  constructor(options = {}) {
    this.origin = (options.origin || SITE_ORIGIN).replace(/\/+$/, "");
    this.cacheDir = options.cacheDir || null;
    this.timeoutMs = options.timeoutMs || 12000;
    this.retries = Number.isInteger(options.retries) && options.retries >= 0 ? options.retries : 2;
    this.retryDelayMs =
      Number.isFinite(options.retryDelayMs) && options.retryDelayMs >= 0
        ? options.retryDelayMs
        : 400;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    // Local payloads include inline details.
    this.localSourceDirs = Array.isArray(options.localSourceDirs) && options.localSourceDirs.length
      ? options.localSourceDirs
      : null;

    this.indexPayload = null;
    this.decks = [];
    this.decksByCode = new Map();
    this.loadedShards = new Set();
    this.cardIdIndex = new Map();
    this.dbfIdIndex = new Map();
    this.syncedAt = null;
    this.dataUpdatedAt = null;
    this.source = null;
    this.localSignature = null;
    this.lastError = null;
  }

  _cachePaths(cacheKey) {
    if (!this.cacheDir) return null;
    const safe = String(cacheKey).replace(/[^a-zA-Z0-9._-]/g, "_");
    return {
      bodyPath: path.join(this.cacheDir, `${safe}.cache`),
      metaPath: path.join(this.cacheDir, `${safe}.meta.json`),
    };
  }

  _readDiskCache(cacheKey) {
    const paths = this._cachePaths(cacheKey);
    if (!paths) return null;
    try {
      if (!fs.existsSync(paths.bodyPath)) return null;
      const body = fs.readFileSync(paths.bodyPath, "utf8");
      let meta = {};
      if (fs.existsSync(paths.metaPath)) {
        meta = JSON.parse(fs.readFileSync(paths.metaPath, "utf8"));
      }
      return { body, etag: meta.etag || null, savedAt: meta.savedAt || null };
    } catch {
      return null;
    }
  }

  _writeDiskCache(cacheKey, body, etag) {
    const paths = this._cachePaths(cacheKey);
    if (!paths) return;
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(paths.bodyPath, body, "utf8");
      fs.writeFileSync(
        paths.metaPath,
        JSON.stringify({ etag: etag || null, savedAt: new Date().toISOString() }),
        "utf8"
      );
    } catch {
      // Ignore cache write errors
    }
  }

  async fetchWithCache(relPath, cacheKey, { force = false, retries, signal, isCurrent } = {}) {
    const url = `${this.origin}${relPath}`;
    const cached = this._readDiskCache(cacheKey);

    const headers = {
      "User-Agent": "hs-mulligan-overlay/0.1.0",
    };
    if (!force && cached && cached.etag) {
      headers["If-None-Match"] = cached.etag;
    }

    const maxRetries =
      Number.isInteger(retries) && retries >= 0 ? retries : this.retries;
    let lastErr = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      signal?.throwIfAborted();
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;

      try {
        if (typeof this.fetchImpl !== "function") {
          throw new Error("Global fetch is unavailable");
        }
        const res = await this.fetchImpl(url, {
          method: "GET",
          headers,
          signal: signal ? AbortSignal.any([signal, controller.signal]) : controller?.signal,
        });

        signal?.throwIfAborted();
        if (res.status === 304 && cached) {
          return { text: cached.body, fromCache: true, status: 304 };
        }

        if (!res.ok) {
          const httpErr = new Error(`HTTP ${res.status} for ${relPath}`);
          httpErr.status = res.status;
          throw httpErr;
        }

        const text = await res.text();
        signal?.throwIfAborted();
        const etag =
          res.headers && typeof res.headers.get === "function" ? res.headers.get("etag") : null;
        if (!isCurrent || isCurrent()) this._writeDiskCache(cacheKey, text, etag);
        return { text, fromCache: false, status: res.status };
      } catch (err) {
        signal?.throwIfAborted();
        lastErr = err;
        const status = err && typeof err.status === "number" ? err.status : null;
        const retryable = !status || status === 408 || status === 429 || status >= 500;
        if (retryable && attempt < maxRetries) {
          const delay = this.retryDelayMs * (attempt + 1);
          if (delay > 0) {
            await new Promise((r) => setTimeout(r, delay));
          }
          continue;
        }
        break;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    signal?.throwIfAborted();
    if (cached) {
      return { text: cached.body, fromCache: true, status: 0, error: lastErr };
    }
    throw lastErr;
  }

  peekLocalSignature() {
    if (!this.localSourceDirs) return null;
    const st = statLocalPayload(this.localSourceDirs);
    return st ? st.signature : null;
  }

  _readLocalCandidate() {
    if (!this.localSourceDirs) return null;
    return readLocalPayload(this.localSourceDirs);
  }

  async _readDiskCacheAsync(cacheKey) {
    const paths = this._cachePaths(cacheKey);
    if (!paths) return null;
    try {
      const body = await fs.promises.readFile(paths.bodyPath, "utf8");
      let meta = {};
      try {
        meta = JSON.parse(await fs.promises.readFile(paths.metaPath, "utf8"));
      } catch {
        meta = {};
      }
      return { body, etag: meta.etag || null, savedAt: meta.savedAt || null };
    } catch {
      return null;
    }
  }

  async _readLocalCandidateAsync() {
    return readLocalCandidateAsync(this.localSourceDirs);
  }

  /** 启动期先读本地/磁盘缓存（零网络），让界面先出数据，远端随后静默刷新。 */
  async hydrateFromLocalOrCache() {
    let hasIndex = false;
    let hasDbf = false;
    let localFile = null;
    try {
      const local = await this._readLocalCandidateAsync();
      let chosen = local ? { payload: local.payload, source: "local" } : null;
      if (local) localFile = local.filePath;
      if (!chosen) {
        const cachedIdx = await this._readDiskCacheAsync("mulligan_index");
        if (cachedIdx && cachedIdx.body) {
          chosen = { payload: parseMulliganIndexJs(cachedIdx.body), source: "cache" };
        }
      }
      if (chosen && chosen.payload) {
        this._applyPayload(chosen.payload, {
          source: chosen.source,
          fromCache: chosen.source === "cache",
        });
        if (local) this.localSignature = local.signature;
        hasIndex = true;
      }
    } catch {
      // 缓存缺失/损坏静默回退远端
    }
    try {
      const cachedDbf = await this._readDiskCacheAsync("dbf_map");
      if (cachedDbf && cachedDbf.body) {
        const rawMap = JSON.parse(cachedDbf.body);
        this.cardIdIndex = buildCardIdIndex(rawMap);
        this.dbfIdIndex = buildDbfIdIndex(rawMap);
        hasDbf = true;
      }
    } catch {
      // 静默忽略
    }
    return {
      hasIndex,
      hasDbf,
      deckCount: this.decks.length,
      cardIndexSize: this.cardIdIndex.size,
      source: this.source,
      syncedAt: this.syncedAt,
      dataUpdatedAt: this.dataUpdatedAt,
      localFile,
    };
  }

  _localErrorCode(local) {
    return diagnoseLocalSourceError(this.localSourceDirs, local);
  }

  _applyPayload(payload, { source, fromCache }) {
    this.indexPayload = payload;
    this.syncedAt = payload["自动同步时间"] || null;
    this.dataUpdatedAt = payload["数据更新时间"] || null;
    this.source = source;

    const { decks, decksByCode, loadedShards } = mergeIndexDecks(
      payload["卡组列表"],
      this.decksByCode,
      fromCache
    );
    this.decks = decks;
    this.decksByCode = decksByCode;
    this.loadedShards.clear();
    for (const archEn of loadedShards) this.loadedShards.add(archEn);
    return decks;
  }

  async loadIndex({ force = false, signal, isCurrent } = {}) {
    const local = this._readLocalCandidate();

    let remote = null;
    let remoteError = null;
    try {
      const { text, fromCache } = await this.fetchWithCache(
        "/output/mulligan_index.js",
        "mulligan_index",
        { force, signal, isCurrent }
      );
      remote = { payload: parseMulliganIndexJs(text), fromCache };
    } catch (err) {
      remoteError = err;
    }

    signal?.throwIfAborted();
    if (isCurrent && !isCurrent()) return null;
    if (!local && !remote) throw remoteError || new Error("No deck data source available");

    const { chosen, source } = selectIndexCandidate(local, remote);
    const merged = this._applyPayload(chosen.payload, {
      source,
      fromCache: source === "cache",
    });
    this.localSignature = local ? local.signature : null;

    return {
      decks: this.decks,
      syncedAt: this.syncedAt,
      dataUpdatedAt: this.dataUpdatedAt,
      totalGames: chosen.payload["总对局样本"] || 0,
      fromCache: source === "cache",
      source,
      deckCount: merged.length,
      localFile: local ? local.filePath : null,
      localError: this._localErrorCode(local),
      remoteError: remoteError ? remoteError.message : null,
    };
  }

  async loadArchShard(archEn, { force = false, signal, isCurrent } = {}) {
    const key = String(archEn || "").trim();
    if (!key) return [];
    if (!force && this.loadedShards.has(key)) {
      return this.decks.filter((d) => d["卡组原型英文"] === key);
    }

    const index = this.decksByCode;
    const valid = () => index === this.decksByCode && (!isCurrent || isCurrent());
    const { text } = await this.fetchWithCache(
      `/output/mulligan_arch_${encodeURIComponent(key)}.js`,
      `mulligan_arch_${key}`,
      { force, signal, isCurrent: valid }
    );
    signal?.throwIfAborted();
    if (!valid()) return [];
    const fullList = parseArchShardJs(text, key);
    const fullByCode = new Map();
    for (const item of fullList) {
      const code = String(item["卡组代码"] || "");
      if (code) fullByCode.set(code, item);
    }
    for (const deck of this.decks) {
      const full = fullByCode.get(String(deck["卡组代码"] || ""));
      if (full) Object.assign(deck, full);
    }
    if (this.decks.length === 0) {
      for (const item of fullList) {
        const code = String(item["卡组代码"] || "");
        if (code) this.decksByCode.set(code, item);
      }
    }
    this.loadedShards.add(key);
    return fullList;
  }

  async loadDbfMap({ force = false, signal } = {}) {
    const { text, fromCache } = await this.fetchWithCache(
      "/api/dbf-map.json",
      "dbf_map",
      { force, signal }
    );
    signal?.throwIfAborted();
    const rawMap = JSON.parse(text);
    this.cardIdIndex = buildCardIdIndex(rawMap);
    this.dbfIdIndex = buildDbfIdIndex(rawMap);
    return {
      size: this.cardIdIndex.size,
      fromCache,
      cardIdIndex: this.cardIdIndex,
      dbfIdIndex: this.dbfIdIndex,
    };
  }

  async getDeckFull(deckCode, options = {}) {
    const { force, signal } = options;
    if (!this.decks.length) {
      const index = this.decksByCode;
      const isCurrent = () => index === this.decksByCode && (!options.isCurrent || options.isCurrent());
      const loaded = await this.loadIndex({ force, signal, isCurrent });
      if (!loaded || loaded.decks !== this.decks) return null;
      signal?.throwIfAborted();
    }
    const deck = this.decksByCode.get(String(deckCode || "")) || this.decks[0] || null;
    if (!deck) return null;

    const archEn = deck["卡组原型英文"];
    if (archEn && (force || !deck["先后手留牌"])) {
      await this.loadArchShard(archEn, options);
      if (this.decksByCode.get(deck["卡组代码"]) !== deck) return null;
    }
    return deck;
  }

  seedOfflineData({ indexPayload, shardDecks = [], rawDbfMap = null }) {
    if (indexPayload) {
      this.indexPayload = indexPayload;
      this.syncedAt = indexPayload["自动同步时间"] || null;
      this.dataUpdatedAt = indexPayload["数据更新时间"] || null;
      this.source = "seed";
      this.decks = (indexPayload["卡组列表"] || []).map((d) => ({ ...d }));
      this.decksByCode = new Map(this.decks.map((d) => [String(d["卡组代码"] || ""), d]));
    }
    for (const full of shardDecks) {
      const code = String(full["卡组代码"] || "");
      const target = this.decksByCode.get(code);
      if (target) {
        Object.assign(target, full);
      } else if (code) {
        const clone = { ...full };
        this.decks.push(clone);
        this.decksByCode.set(code, clone);
      }
      if (full["卡组原型英文"]) {
        this.loadedShards.add(full["卡组原型英文"]);
      }
    }
    if (rawDbfMap) {
      this.cardIdIndex = buildCardIdIndex(rawDbfMap);
      this.dbfIdIndex = buildDbfIdIndex(rawDbfMap);
    }
  }
}

module.exports = {
  parseMulliganIndexJs,
  parseArchShardJs,
  buildCardIdIndex,
  buildDbfIdIndex,
  DataClient,
};
