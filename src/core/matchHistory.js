"use strict";

const fs = require("fs");
const { aggregateMulliganStats, normalizeCardList } = require("./mulliganStats");
const { writeFileAtomic } = require("./atomicFileWrite");

function formatLocalDateKey(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return formatLocalDateKey(now);
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function computeWinrate(wins, losses) {
  const decided = Number(wins || 0) + Number(losses || 0);
  if (decided <= 0) return null;
  return Number(((Number(wins || 0) / decided) * 100).toFixed(1));
}

function createEmptyBucket() {
  return { wins: 0, losses: 0, ties: 0, total: 0, winrate: null };
}

function addToBucket(bucket, result) {
  if (result === "win") bucket.wins += 1;
  else if (result === "loss") bucket.losses += 1;
  else if (result === "tie") bucket.ties += 1;
  bucket.total += 1;
  bucket.winrate = computeWinrate(bucket.wins, bucket.losses);
}

class MatchHistoryStore {
  constructor(filePath, { fsImpl = fs } = {}) {
    this.filePath = filePath;
    this.fs = fsImpl || fs;
    this.matches = [];
    this._fingerprints = new Set();
    /** 最近一次落盘失败的错误对象；成功或从未写入时为 null。 */
    this.lastWriteError = null;
    this._load();
  }

  _rebuildFingerprints() {
    this._fingerprints = new Set();
    for (const m of this.matches) {
      if (m && m.fingerprint) {
        this._fingerprints.add(String(m.fingerprint));
      }
    }
  }

  _load() {
    if (!this.filePath) {
      this.matches = [];
      this._fingerprints = new Set();
      return;
    }
    try {
      if (!this.fs.existsSync(this.filePath)) {
        this.matches = [];
        this._fingerprints = new Set();
        return;
      }
      const raw = this.fs.readFileSync(this.filePath, "utf8");
      if (!raw || !raw.trim()) {
        this.matches = [];
        this._fingerprints = new Set();
        return;
      }
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.matches)
          ? parsed.matches
          : null;
      if (!list) {
        throw new Error("Invalid match-history schema");
      }
      this.matches = list.filter(
        (m) => m && typeof m === "object" && (m.result === "win" || m.result === "loss" || m.result === "tie")
      );
      this._rebuildFingerprints();
    } catch {
      try {
        if (this.fs.existsSync(this.filePath)) {
          this.fs.renameSync(this.filePath, `${this.filePath}.corrupt.${Date.now()}`);
        }
      } catch {
        // Ignore corrupt backup failure
      }
      this.matches = [];
      this._fingerprints = new Set();
    }
  }

  /**
   * 把给定列表原子落盘（临时文件 + rename，不就地截断原文件）。
   * 成功返回 true；失败返回 false 并记录 lastWriteError，不改动 this.matches。
   * 未配置 filePath 时为纯内存模式，视为成功。
   */
  _save(nextMatches = this.matches) {
    this.lastWriteError = null;
    if (!this.filePath) return true;
    try {
      const payload = JSON.stringify({ version: 1, matches: nextMatches }, null, 2);
      writeFileAtomic(this.filePath, payload, { fsImpl: this.fs });
      return true;
    } catch (err) {
      this.lastWriteError = err;
      return false;
    }
  }

  recordMatch(entry = {}) {
    const result = entry.result;
    if (result !== "win" && result !== "loss" && result !== "tie") {
      return { added: false, reason: "invalid_result" };
    }

    const fingerprint = entry.fingerprint ? String(entry.fingerprint).trim() : "";
    if (fingerprint && this._fingerprints.has(fingerprint)) {
      return { added: false, duplicate: true };
    }

    const ts =
      Number.isFinite(Number(entry.timestamp)) && Number(entry.timestamp) > 0
        ? Math.round(Number(entry.timestamp))
        : Date.now();
    const dateKey = entry.dateKey
      ? String(entry.dateKey)
      : formatLocalDateKey(new Date(ts));
    const id = entry.id
      ? String(entry.id)
      : `m_${ts}_${Math.random().toString(36).slice(2, 8)}`;

    const match = {
      id,
      fingerprint,
      timestamp: ts,
      dateKey,
      ...(entry.mode === "arena" ? { mode: "arena" } : {}),
      deckName: String(entry.deckName || "未知卡组"),
      playerClassZh: String(entry.playerClassZh || ""),
      oppClassZh: String(entry.oppClassZh || ""),
      oppArchetype: String(entry.oppArchetype || ""),
      isCoin: entry.isCoin === true ? true : entry.isCoin === false ? false : null,
      result,
      turns: Math.max(0, Math.round(Number(entry.turns || 0)) || 0),
      durationSec: Math.max(0, Math.round(Number(entry.durationSec || 0)) || 0),
    };
    for (const k of ["openingKept", "openingMulliganed", "drawnCards"]) {
      const cleaned = normalizeCardList(entry[k]);
      if (Array.isArray(cleaned)) match[k] = cleaned;
    }

    const next = [...this.matches, match];
    if (!this._save(next)) {
      // 落盘失败：内存与指纹都不提交，同一 fingerprint 可重试
      return { added: false, reason: "write_failed" };
    }
    this.matches = next;
    if (fingerprint) {
      this._fingerprints.add(fingerprint);
    }
    return { added: true, match };
  }

  /** 删除指定 id。落盘失败返回 { deleted: false, reason: "write_failed" }，内存保持原样。 */
  deleteMatch(id) {
    const targetId = String(id || "");
    if (!targetId) return { deleted: false };
    const before = this.matches.length;
    const next = this.matches.filter((m) => m.id !== targetId);
    if (next.length === before) return { deleted: false };
    if (!this._save(next)) return { deleted: false, reason: "write_failed" };
    this.matches = next;
    this._rebuildFingerprints();
    return { deleted: true };
  }

  /** 清除今日战绩。落盘失败返回 { removedCount: 0, reason: "write_failed" }，内存保持原样。 */
  clearToday(nowDate = new Date()) {
    const todayKey = formatLocalDateKey(nowDate);
    const before = this.matches.length;
    const next = this.matches.filter((m) => m.dateKey !== todayKey);
    const removedCount = before - next.length;
    if (removedCount > 0) {
      if (!this._save(next)) return { removedCount: 0, reason: "write_failed" };
      this.matches = next;
      this._rebuildFingerprints();
    }
    return { removedCount };
  }

  /** 清空全部战绩。落盘失败返回 { removedCount: 0, reason: "write_failed" }，内存保持原样。 */
  clearAll() {
    const removedCount = this.matches.length;
    if (removedCount > 0) {
      if (!this._save([])) return { removedCount: 0, reason: "write_failed" };
      this.matches = [];
      this._rebuildFingerprints();
    }
    return { removedCount };
  }

  getStats(nowDate = new Date()) {
    const todayKey = formatLocalDateKey(nowDate);
    const today = createEmptyBucket();
    const overall = createEmptyBucket();
    const first = createEmptyBucket();
    const coin = createEmptyBucket();

    const deckMap = new Map();
    const oppMap = new Map();

    for (const m of this.matches) {
      if (!m) continue;
      addToBucket(overall, m.result);
      if (m.dateKey === todayKey) {
        addToBucket(today, m.result);
      }
      if (m.isCoin === false) {
        addToBucket(first, m.result);
      } else if (m.isCoin === true) {
        addToBucket(coin, m.result);
      }

      const dKey = m.deckName || "未知卡组";
      let dBucket = deckMap.get(dKey);
      if (!dBucket) {
        dBucket = {
          deckName: dKey,
          playerClassZh: m.playerClassZh || "",
          ...createEmptyBucket(),
        };
        deckMap.set(dKey, dBucket);
      } else if (!dBucket.playerClassZh && m.playerClassZh) {
        dBucket.playerClassZh = m.playerClassZh;
      }
      addToBucket(dBucket, m.result);

      const oKey = m.oppClassZh || "未知";
      let oBucket = oppMap.get(oKey);
      if (!oBucket) {
        oBucket = {
          oppClassZh: oKey,
          ...createEmptyBucket(),
        };
        oppMap.set(oKey, oBucket);
      }
      addToBucket(oBucket, m.result);
    }

    const byDeck = Array.from(deckMap.values()).sort(
      (a, b) => b.total - a.total || b.wins - a.wins
    );
    const byOpponentClass = Array.from(oppMap.values()).sort(
      (a, b) => b.total - a.total || b.wins - a.wins
    );
    const recent = [...this.matches]
      .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
      .slice(0, 20)
      .map((m) => ({ ...m }));

    return {
      todayKey,
      today,
      overall,
      bySide: { first, coin },
      byDeck,
      byOpponentClass,
      mulligan: aggregateMulliganStats(this.matches),
      recent,
    };
  }
}

module.exports = {
  MatchHistoryStore,
  formatLocalDateKey,
};
