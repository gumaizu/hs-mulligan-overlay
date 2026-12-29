"use strict";

const fs = require("fs");
const path = require("path");
const { aggregateMulliganStats, normalizeCardList } = require("./mulliganStats");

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
  constructor(filePath) {
    this.filePath = filePath;
    this.matches = [];
    this._fingerprints = new Set();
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
      if (!fs.existsSync(this.filePath)) {
        this.matches = [];
        this._fingerprints = new Set();
        return;
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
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
        if (fs.existsSync(this.filePath)) {
          fs.renameSync(this.filePath, `${this.filePath}.corrupt.${Date.now()}`);
        }
      } catch {
        // Ignore corrupt backup failure
      }
      this.matches = [];
      this._fingerprints = new Set();
    }
  }

  _save() {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload = JSON.stringify({ version: 1, matches: this.matches }, null, 2);
    const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs.writeFileSync(tmpPath, payload, "utf8");
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      try {
        fs.writeFileSync(this.filePath, payload, "utf8");
      } finally {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup error
        }
      }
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

    this.matches.push(match);
    if (fingerprint) {
      this._fingerprints.add(fingerprint);
    }
    this._save();
    return { added: true, match };
  }

  deleteMatch(id) {
    const targetId = String(id || "");
    if (!targetId) return { deleted: false };
    const before = this.matches.length;
    this.matches = this.matches.filter((m) => m.id !== targetId);
    const deleted = this.matches.length < before;
    if (deleted) {
      this._rebuildFingerprints();
      this._save();
    }
    return { deleted };
  }

  clearToday(nowDate = new Date()) {
    const todayKey = formatLocalDateKey(nowDate);
    const before = this.matches.length;
    this.matches = this.matches.filter((m) => m.dateKey !== todayKey);
    const removedCount = before - this.matches.length;
    if (removedCount > 0) {
      this._rebuildFingerprints();
      this._save();
    }
    return { removedCount };
  }

  clearAll() {
    const removedCount = this.matches.length;
    if (removedCount > 0) {
      this.matches = [];
      this._fingerprints.clear();
      this._save();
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
