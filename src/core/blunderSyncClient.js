"use strict";

/**
 * 错斩/伏笔云端同步与离线补传队列（纯 Node，零 Electron）：
 *   - 本地双用：抓捕记录先落盘 blunders-local.json（保留最近 100 条），无 Token/断网立即可回流；
 *   - 静默上云：配置 blunderToken 后对局结束 POST /api/blunders，失败留在待传队列（上限 50 条）等待补传；
 *   - 同对局拉取：GET /api/blunders?deck=...&opp=...&limit=6 并与本地按 dedupeKey 去重合并。
 */

const fs = require("fs");
const path = require("path");
const { SITE_ORIGIN } = require("./constants");

const DEFAULT_BLUNDER_ENDPOINT = `${SITE_ORIGIN}/api/blunders`;
const MAX_LOCAL_BLUNDERS = 100;
const MAX_QUEUE_SIZE = 50;
const DEFAULT_SYNC_TIMEOUT_MS = 8000;

function resolveBlunderConfig({ config = {}, env = process.env } = {}) {
  const endpoint = String(
    (config && config.blunderEndpoint) ||
      (env && env.HS_BLUNDER_ENDPOINT) ||
      DEFAULT_BLUNDER_ENDPOINT
  ).trim();
  const token = String(
    (config && config.blunderToken) ||
      (env && env.HS_BLUNDER_TOKEN) ||
      ""
  ).trim();
  return { endpoint: endpoint || DEFAULT_BLUNDER_ENDPOINT, token };
}

function safeReadJsonArray(filePath) {
  if (!filePath) return [];
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeWriteJson(filePath, data) {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
  } catch {
    // 写盘失败绝不阻断对局
  }
}

function mergeBlundersByDedupe(primary = [], secondary = [], limit = 100) {
  const map = new Map();
  for (const item of [...primary, ...secondary]) {
    if (!item || !item.dedupeKey) continue;
    if (!map.has(item.dedupeKey)) map.set(item.dedupeKey, item);
  }
  return [...map.values()]
    .sort(
      (a, b) =>
        (Number(b.severity) || 0) - (Number(a.severity) || 0) ||
        String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
    )
    .slice(0, limit);
}

class BlunderSyncClient {
  constructor(options = {}) {
    const resolved = resolveBlunderConfig({ config: options.config, env: options.env });
    this.endpoint = String(options.endpoint || resolved.endpoint).replace(/\/+$/, "");
    this.token = options.token != null ? String(options.token).trim() : resolved.token;
    this.storageDir = options.storageDir || null;
    this.localFile =
      options.localFile || (this.storageDir ? path.join(this.storageDir, "blunders-local.json") : null);
    this.queueFile =
      options.queueFile || (this.storageDir ? path.join(this.storageDir, "blunders-queue.json") : null);
    this.timeoutMs =
      Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : DEFAULT_SYNC_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;

    this.localRecords = [];
    this.pending = [];
    this.loadLocal();
  }

  loadLocal() {
    this.localRecords = safeReadJsonArray(this.localFile).slice(0, MAX_LOCAL_BLUNDERS);
    this.pending = safeReadJsonArray(this.queueFile).slice(0, MAX_QUEUE_SIZE);
    return { localCount: this.localRecords.length, pendingCount: this.pending.length };
  }

  recordLocal(blunder) {
    if (!blunder || !blunder.dedupeKey) return false;
    const deduped = [blunder, ...this.localRecords.filter((x) => x && x.dedupeKey !== blunder.dedupeKey)];
    this.localRecords = deduped.slice(0, MAX_LOCAL_BLUNDERS);
    safeWriteJson(this.localFile, this.localRecords);
    return true;
  }

  enqueue(blunder) {
    if (!blunder || !blunder.dedupeKey) return false;
    const deduped = [...this.pending.filter((x) => x && x.dedupeKey !== blunder.dedupeKey), blunder];
    this.pending = deduped.slice(-MAX_QUEUE_SIZE);
    safeWriteJson(this.queueFile, this.pending);
    return true;
  }

  async _fetchWithTimeout(url, init) {
    if (typeof this.fetchImpl !== "function") throw new Error("fetch unavailable");
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: controller ? controller.signal : undefined,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async recordAndSync(blunder) {
    if (!blunder || !blunder.dedupeKey) {
      return { savedLocal: false, uploaded: false, queued: false, reason: "invalid" };
    }
    this.recordLocal(blunder);
    if (!this.token) {
      return { savedLocal: true, uploaded: false, queued: false, reason: "no-token" };
    }
    this.enqueue(blunder);
    const flush = await this.flushQueue();
    const stillQueued = this.pending.some((x) => x && x.dedupeKey === blunder.dedupeKey);
    return {
      savedLocal: true,
      uploaded: !stillQueued && flush.sent > 0,
      queued: stillQueued,
      remaining: this.pending.length,
    };
  }

  async flushQueue() {
    if (!this.token || !this.pending.length || typeof this.fetchImpl !== "function") {
      return { ok: true, sent: 0, remaining: this.pending.length };
    }
    const nextPending = [];
    let sent = 0;

    let dropped = 0;

    for (let i = 0; i < this.pending.length; i++) {
      const item = this.pending[i];
      try {
        const res = await this._fetchWithTimeout(this.endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Blunder-Token": this.token,
          },
          body: JSON.stringify(item),
        });
        const status = res ? Number(res.status) || 0 : 0;
        if (res && res.ok) {
          sent += 1;
        } else if (status === 400 || status === 404 || status === 413 || status === 422) {
          // 服务端明确拒绝的坏记录直接丢弃，防止永久卡死待传队列
          dropped += 1;
        } else {
          nextPending.push(item);
        }
      } catch {
        nextPending.push(...this.pending.slice(i));
        break;
      }
    }

    this.pending = nextPending.slice(-MAX_QUEUE_SIZE);
    safeWriteJson(this.queueFile, this.pending);
    return { ok: this.pending.length === 0, sent, dropped, remaining: this.pending.length };
  }

  getLocalMatchupBlunders(mySlug, oppSlug, limit = 6) {
    if (!oppSlug || oppSlug === "unknown") return [];
    const matched = this.localRecords.filter(
      (b) =>
        b &&
        b.oppSlug === oppSlug &&
        (!mySlug || mySlug === "unknown" || !b.mySlug || b.mySlug === "unknown" || b.mySlug === mySlug)
    );
    return mergeBlundersByDedupe(matched, [], limit);
  }

  async fetchMatchupBlunders(mySlug, oppSlug, { limit = 6 } = {}) {
    if (!oppSlug || oppSlug === "unknown") return [];
    const local = this.getLocalMatchupBlunders(mySlug, oppSlug, limit);
    if (!mySlug || mySlug === "unknown" || typeof this.fetchImpl !== "function") {
      return local;
    }

    try {
      const qs = `deck=${encodeURIComponent(mySlug)}&opp=${encodeURIComponent(oppSlug)}&limit=${limit}`;
      const headers = this.token ? { "X-Blunder-Token": this.token } : {};
      const res = await this._fetchWithTimeout(`${this.endpoint}?${qs}`, { method: "GET", headers });
      if (!res || !res.ok) return local;
      const json = await res.json();
      const remote = Array.isArray(json)
        ? json
        : json && Array.isArray(json.blunders)
          ? json.blunders
          : [];
      return mergeBlundersByDedupe(remote, local, limit);
    } catch {
      return local;
    }
  }
}

module.exports = {
  MAX_LOCAL_BLUNDERS,
  MAX_QUEUE_SIZE,
  BlunderSyncClient,
};
