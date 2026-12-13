"use strict";

const fs = require("fs");
const path = require("path");
const { SITE_ORIGIN } = require("./constants");
const {
  parseMulliganDataJs,
  readLocalPayload,
  statLocalPayload,
  compareTimestamps,
  resolveLocalPayload,
} = require("./localDataSource");

/**
 * Safely extract JSON literal from `window.FIRESTONE_MULLIGAN_DATA = {...};` without eval/new Function.
 */
function parseMulliganIndexJs(jsText) {
  return parseMulliganDataJs(jsText);
}

/**
 * Safely extract JSON array from `window.FIRESTONE_ARCH["<en>"] = [...];` without eval/new Function.
 */
function parseArchShardJs(jsText, archEn) {
  const text = String(jsText || "");
  const marker = `window.FIRESTONE_ARCH[${JSON.stringify(String(archEn || ""))}]`;
  let assignIdx = text.indexOf(marker);
  if (assignIdx === -1) {
    // Fallback: match any bracketed key assignment
    const m = text.match(/window\.FIRESTONE_ARCH\[[^\]]+\]\s*=/);
    if (!m) {
      throw new Error(`Invalid mulligan_arch_${archEn}.js: missing FIRESTONE_ARCH assignment`);
    }
    assignIdx = m.index;
  }
  const eqIdx = text.indexOf("=", assignIdx);
  const startBracket = text.indexOf("[", eqIdx);
  if (startBracket === -1) {
    throw new Error(`Invalid mulligan_arch_${archEn}.js: missing opening bracket`);
  }

  const nextMetaIdx = text.indexOf("window.FIRESTONE_ARCH_META", startBracket);
  const searchEnd = nextMetaIdx !== -1 ? nextMetaIdx : text.length;
  const endBracket = text.lastIndexOf("]", searchEnd);
  if (endBracket <= startBracket) {
    throw new Error(`Invalid mulligan_arch_${archEn}.js: missing closing bracket`);
  }

  const jsonStr = text.slice(startBracket, endBracket + 1);
  return JSON.parse(jsonStr);
}

/**
 * Build an in-memory reverse index `cardId (string) -> { dbfId, cardId, name, cost, type }`
 * from `/api/dbf-map.json` (which is keyed by numeric string `dbfId`).
 */
function buildCardIdIndex(rawDbfMap) {
  const byCardId = new Map();
  if (!rawDbfMap || typeof rawDbfMap !== "object") return byCardId;

  for (const [dbfKey, row] of Object.entries(rawDbfMap)) {
    if (!Array.isArray(row) || !row[0]) continue;
    const cardId = String(row[0]).trim();
    if (!cardId) continue;

    const dbfId = Number(dbfKey);
    const entry = {
      dbfId: Number.isFinite(dbfId) ? dbfId : null,
      cardId,
      name: String(row[1] || cardId),
      cost: row[2] === "-" || row[2] == null ? "-" : Number(row[2]),
      type: String(row[3] || ""),
      isDamage: Boolean(row[5]),
      isQuest: row[4] === -1,
    };

    const existing = byCardId.get(cardId);
    if (!existing || (!existing.name && entry.name)) {
      byCardId.set(cardId, entry);
    }
  }
  return byCardId;
}

/**
 * Build an in-memory index `dbfId (number) -> { dbfId, cardId, name, cost, type }`
 * from `/api/dbf-map.json` (used to map decoded deckstrings to cardIds/names/costs).
 */
function buildDbfIdIndex(rawDbfMap) {
  const byDbfId = new Map();
  if (!rawDbfMap || typeof rawDbfMap !== "object") return byDbfId;

  for (const [dbfKey, row] of Object.entries(rawDbfMap)) {
    const dbfId = Number(dbfKey);
    if (!Number.isFinite(dbfId) || dbfId <= 0) continue;
    if (!Array.isArray(row) || !row[0]) continue;
    const cardId = String(row[0]).trim();
    if (!cardId) continue;

    byDbfId.set(dbfId, {
      dbfId,
      cardId,
      name: String(row[1] || cardId),
      cost: row[2] === "-" || row[2] == null ? "-" : Number(row[2]),
      type: String(row[3] || ""),
      isDamage: Boolean(row[5]),
      isQuest: row[4] === -1,
    });
  }
  return byDbfId;
}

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
    // Optional sibling-repo output dirs. When a payload is found there it competes
    // with the remote source on `数据更新时间` (newer wins), and a local win skips
    // every arch shard request because the detail is already inline.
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
    // "local" | "remote" | "cache" — which source the current dataset came from.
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

  async fetchWithCache(relPath, cacheKey, { force = false, retries } = {}) {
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
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;

      try {
        if (typeof this.fetchImpl !== "function") {
          throw new Error("Global fetch is unavailable");
        }
        const res = await this.fetchImpl(url, {
          method: "GET",
          headers,
          signal: controller ? controller.signal : undefined,
        });

        if (res.status === 304 && cached) {
          return { text: cached.body, fromCache: true, status: 304 };
        }

        if (!res.ok) {
          const httpErr = new Error(`HTTP ${res.status} for ${relPath}`);
          httpErr.status = res.status;
          throw httpErr;
        }

        const text = await res.text();
        const etag =
          res.headers && typeof res.headers.get === "function" ? res.headers.get("etag") : null;
        this._writeDiskCache(cacheKey, text, etag);
        return { text, fromCache: false, status: res.status };
      } catch (err) {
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

    if (cached) {
      return { text: cached.body, fromCache: true, status: 0, error: lastErr };
    }
    throw lastErr;
  }

  /** Cheap mtime/size probe of the local payload, for the change watcher. */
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
    if (!this.localSourceDirs) return null;
    const found = resolveLocalPayload(this.localSourceDirs);
    if (!found) return null;
    try {
      const [st, text] = await Promise.all([
        fs.promises.stat(found.filePath),
        fs.promises.readFile(found.filePath, "utf8"),
      ]);
      const payload = parseMulliganDataJs(text);
      if (!payload || typeof payload !== "object") return null;
      const decks = Array.isArray(payload["卡组列表"]) ? payload["卡组列表"] : null;
      if (!decks) return null;
      return {
        payload,
        filePath: found.filePath,
        dir: found.dir,
        mtimeMs: st.mtimeMs,
        size: st.size,
        signature: `${st.mtimeMs}:${st.size}`,
        dataUpdatedAt: payload["数据更新时间"] || null,
        syncedAt: payload["自动同步时间"] || null,
        deckCount: decks.length,
      };
    } catch {
      return null;
    }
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

  /**
   * Explain *why* the local source produced nothing.
   *
   * Both cases fall back to the remote source, but they need different fixes:
   * a missing file means the sibling repo was never scraped, while an invalid
   * file means the scrape wrote something we cannot parse. Reporting the first
   * message for both sends the next debugging session down the wrong path.
   */
  _localErrorCode(local) {
    if (!this.localSourceDirs || local) return null;
    return resolveLocalPayload(this.localSourceDirs)
      ? "local_payload_invalid"
      : "local_payload_not_found";
  }

  _applyPayload(payload, { source, fromCache }) {
    this.indexPayload = payload;
    this.syncedAt = payload["自动同步时间"] || null;
    this.dataUpdatedAt = payload["数据更新时间"] || null;
    this.source = source;

    const incoming = Array.isArray(payload["卡组列表"]) ? payload["卡组列表"] : [];
    const oldByCode = this.decksByCode;
    const merged = [];
    const nextByCode = new Map();

    for (const d of incoming) {
      const code = String(d["卡组代码"] || "");
      const prev = oldByCode.get(code);
      // Preserve already-loaded shard detail fields if not forcing refresh
      const item =
        !fromCache && prev && prev["先后手留牌"] ? Object.assign({}, prev, d) : { ...d };
      merged.push(item);
      if (code) nextByCode.set(code, item);
    }

    this.decks = merged;
    this.decksByCode = nextByCode;

    // A local payload is the un-sharded superset: every deck already carries
    // `先后手留牌`, so no arch shard request is ever needed.
    this.loadedShards.clear();
    for (const deck of merged) {
      const archEn = String(deck["卡组原型英文"] || "").trim();
      if (archEn && deck["先后手留牌"]) this.loadedShards.add(archEn);
    }

    return merged;
  }

  /**
   * Load the deck index from the newer of {local sibling repo, remote/cache}.
   *
   * Selection rule: compare `数据更新时间`. On a tie the local payload wins,
   * because it already contains the per-deck shard detail and therefore costs
   * zero further requests. If the remote fetch fails outright, local is used.
   */
  async loadIndex({ force = false } = {}) {
    const local = this._readLocalCandidate();

    let remote = null;
    let remoteError = null;
    try {
      const { text, fromCache } = await this.fetchWithCache(
        "/output/mulligan_index.js",
        "mulligan_index",
        { force }
      );
      remote = { payload: parseMulliganIndexJs(text), fromCache };
    } catch (err) {
      remoteError = err;
    }

    if (!local && !remote) throw remoteError || new Error("No deck data source available");

    let chosen;
    let source;
    if (local && remote) {
      const cmp = compareTimestamps(local.dataUpdatedAt, remote.payload["数据更新时间"]);
      if (cmp >= 0) {
        chosen = local;
        source = "local";
      } else {
        chosen = { payload: remote.payload, fromCache: remote.fromCache };
        source = remote.fromCache ? "cache" : "remote";
      }
    } else if (local) {
      chosen = local;
      source = "local";
    } else {
      chosen = { payload: remote.payload, fromCache: remote.fromCache };
      source = remote.fromCache ? "cache" : "remote";
    }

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

  async loadArchShard(archEn, { force = false } = {}) {
    const key = String(archEn || "").trim();
    if (!key) return [];
    if (!force && this.loadedShards.has(key)) {
      return this.decks.filter((d) => d["卡组原型英文"] === key);
    }

    const { text } = await this.fetchWithCache(
      `/output/mulligan_arch_${encodeURIComponent(key)}.js`,
      `mulligan_arch_${key}`,
      { force }
    );
    const fullList = parseArchShardJs(text, key);
    const fullByCode = new Map();
    for (const item of fullList) {
      const code = String(item["卡组代码"] || "");
      if (code) fullByCode.set(code, item);
    }

    for (const deck of this.decks) {
      const code = String(deck["卡组代码"] || "");
      const full = fullByCode.get(code);
      if (full) {
        Object.assign(deck, full);
      }
    }

    // If index wasn't loaded yet, still populate decksByCode with shard items
    if (this.decks.length === 0) {
      for (const item of fullList) {
        const code = String(item["卡组代码"] || "");
        if (code) this.decksByCode.set(code, item);
      }
    }

    this.loadedShards.add(key);
    return fullList;
  }

  async loadDbfMap({ force = false } = {}) {
    const { text, fromCache } = await this.fetchWithCache(
      "/api/dbf-map.json",
      "dbf_map",
      { force }
    );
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

  async getDeckFull(deckCode, { force = false } = {}) {
    if (!this.decks.length) {
      await this.loadIndex({ force });
    }
    const deck = this.decksByCode.get(String(deckCode || "")) || this.decks[0] || null;
    if (!deck) return null;

    const archEn = deck["卡组原型英文"];
    if (archEn && (force || !deck["先后手留牌"])) {
      await this.loadArchShard(archEn, { force });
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
