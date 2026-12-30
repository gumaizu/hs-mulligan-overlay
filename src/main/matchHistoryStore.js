"use strict";

/**
 * 圣光罗盘持久化历史复盘存储（纯 Node，零 Electron 依赖）。
 * JSONL 落盘到 userData/match-history.jsonl：倒序读取、默认保留最近 200 局、
 * 支持按 id 查询与删除；坏行静默跳过。
 * 写入语义：先原子落盘再提交内存。落盘失败时内存与磁盘都保持原样，
 * add/upsert 返回 null、delete 返回 false，并把错误记到 lastWriteError，调用方可安全重试。
 */

const fs = require("fs");
const { normalizeCardList } = require("../core/mulliganStats");
const { writeFileAtomic } = require("../core/atomicFileWrite");

const DEFAULT_MAX_ENTRIES = 200;
const RESULTS = new Set(["win", "loss", "tie"]);

function normalizeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || "").trim();
  if (!id) return null;
  let endedAt = raw.endedAt;
  if (typeof endedAt === "number" && Number.isFinite(endedAt)) endedAt = new Date(endedAt).toISOString();
  endedAt = typeof endedAt === "string" && endedAt.trim() ? endedAt.trim() : new Date(0).toISOString();
  const r = String(raw.result || "unknown").toLowerCase();
  const entry = {
    id,
    ...(raw.mode === "arena" ? { mode: "arena" } : {}),
    endedAt,
    result: RESULTS.has(r) ? r : "unknown",
    turns: Math.max(0, Number(raw.turns) || 0),
    mySlug: String(raw.mySlug || "unknown"),
    myName: String(raw.myName || ""),
    oppSlug: String(raw.oppSlug || "unknown"),
    oppName: String(raw.oppName || ""),
    status: String(raw.status || ""),
    reviewReason: String(raw.reviewReason || ""),
    review: raw.review && typeof raw.review === "object" ? raw.review : null,
  };
  for (const k of ["openingKept", "openingMulliganed", "drawnCards"]) {
    const cleaned = normalizeCardList(raw[k]);
    if (Array.isArray(cleaned)) entry[k] = cleaned;
  }
  return entry;
}

function summarizeEntry(raw) {
  const e = normalizeEntry(raw);
  if (!e) return null;
  const rev = e.review;
  return {
    id: e.id,
    ...(e.mode ? { mode: e.mode } : {}),
    endedAt: e.endedAt,
    result: e.result,
    turns: e.turns,
    mySlug: e.mySlug,
    myName: e.myName,
    oppSlug: e.oppSlug,
    oppName: e.oppName,
    status: e.status,
    reviewReason: e.reviewReason,
    hasReview: Boolean(rev && typeof rev === "object"),
    source: rev && typeof rev.source === "string" ? rev.source : "",
  };
}

class MatchHistoryStore {
  constructor(filePath, { maxEntries = DEFAULT_MAX_ENTRIES, fsImpl = fs } = {}) {
    this.filePath = filePath;
    this.maxEntries = Math.max(1, Number(maxEntries) || DEFAULT_MAX_ENTRIES);
    this.fs = fsImpl || fs;
    this.entries = [];
    /** 最近一次落盘失败的错误对象；成功或从未写入时为 null。 */
    this.lastWriteError = null;
    this.load();
  }

  load() {
    this.entries = [];
    try {
      if (!this.filePath || !this.fs.existsSync(this.filePath)) return this.entries;
      const text = this.fs.readFileSync(this.filePath, "utf8");
      const seen = new Set();
      const list = [];
      for (const line of String(text || "").split(/\r?\n/)) {
        const s = line.trim();
        if (!s) continue;
        let raw = null;
        try {
          raw = JSON.parse(s);
        } catch {
          continue;
        }
        const entry = normalizeEntry(raw);
        if (!entry || seen.has(entry.id)) continue;
        seen.add(entry.id);
        list.push(entry);
      }
      list.sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt)));
      this.entries = list.slice(0, this.maxEntries);
    } catch {
      this.entries = [];
    }
    return this.entries;
  }

  /**
   * 把给定列表原子落盘（临时文件 + rename，不就地截断原文件）。
   * 成功返回 true；失败返回 false 并记录 lastWriteError，不改动 this.entries。
   * 未配置 filePath 时为纯内存模式，视为成功。
   */
  _persist(entries) {
    this.lastWriteError = null;
    if (!this.filePath) return true;
    try {
      const body = entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : "");
      writeFileAtomic(this.filePath, body, { fsImpl: this.fs });
      return true;
    } catch (err) {
      this.lastWriteError = err;
      return false;
    }
  }

  /** 完整记录列表（倒序，最新在前）。 */
  list() {
    return this.entries.map((e) => normalizeEntry(e)).filter(Boolean);
  }

  /** 列表轻量投影（不带完整 review 对象）。 */
  summaries() {
    return this.entries.map((e) => summarizeEntry(e)).filter(Boolean);
  }

  get(id) {
    const key = String(id == null ? "" : id);
    if (!key) return null;
    const hit = this.entries.find((e) => e.id === key);
    return hit ? normalizeEntry(hit) : null;
  }

  /** 新增记录。落盘失败返回 null（内存不变，可重试）。 */
  add(raw) {
    const entry = normalizeEntry(raw);
    if (!entry) return null;
    const next = [entry, ...this.entries.filter((e) => e.id !== entry.id)];
    next.sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt)));
    const trimmed = next.slice(0, this.maxEntries);
    if (!this._persist(trimmed)) return null;
    this.entries = trimmed;
    return entry;
  }

  /**
   * 按 id 原位 upsert：同 id 合并字段并保持原位置；新 id 按时间倒序插入。
   * 落盘失败返回 null（内存不变，可重试）。
   */
  upsert(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || "").trim();
    if (!id) return null;
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return this.add(raw);
    const prev = this.entries[idx];
    const merged = { ...prev };
    for (const k of Object.keys(raw)) {
      const v = raw[k];
      if (v === undefined || v === null) continue;
      if (typeof v === "string" && v === "" && typeof prev[k] === "string" && prev[k]) continue;
      merged[k] = v;
    }
    merged.id = id;
    const entry = normalizeEntry(merged);
    if (!entry) return null;
    const next = this.entries.slice();
    next[idx] = entry;
    if (!this._persist(next)) return null;
    this.entries = next;
    return entry;
  }

  /** 按 id 删除。删除并落盘成功返回 true；不存在或落盘失败返回 false（失败见 lastWriteError）。 */
  delete(id) {
    const key = String(id == null ? "" : id);
    if (!key) return false;
    const before = this.entries.length;
    const next = this.entries.filter((e) => e.id !== key);
    if (next.length === before) return false;
    if (!this._persist(next)) return false;
    this.entries = next;
    return true;
  }
}

module.exports = {
  DEFAULT_MAX_ENTRIES,
  normalizeEntry,
  summarizeEntry,
  MatchHistoryStore,
};
