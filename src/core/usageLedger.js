"use strict";

/**
 * 云端 Token 用量账本（纯 Node，零 Electron / IO 依赖）。
 * 直接聚合 coach-telemetry.jsonl 中带 inTok / outTok 的模型调用记录。
 */

const DAY_MS = 86400 * 1000;
const WEEK_MS = 7 * DAY_MS;
const FUTURE_SKEW_MS = 60 * 1000;

function zeroBucket() {
  return { calls: 0, inTok: 0, outTok: 0 };
}

function emptyUsage() {
  return { today: zeroBucket(), week: zeroBucket(), total: zeroBucket() };
}

function tokValue(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseTsMs(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : NaN;
  }
  return NaN;
}

function sameLocalDay(aMs, bMs) {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function addToBucket(bucket, inTok, outTok) {
  bucket.calls += 1;
  bucket.inTok += inTok;
  bucket.outTok += outTok;
}

function summarizeUsageLines(rawText, opts) {
  const out = emptyUsage();
  try {
    if (typeof rawText !== "string" || !rawText) return out;
    const rawNow = opts && opts.nowMs != null ? opts.nowMs : Date.now();
    const nowMs = Number.isFinite(Number(rawNow)) ? Number(rawNow) : Date.now();
    const weekStart = nowMs - WEEK_MS;
    const weekEnd = nowMs + FUTURE_SKEW_MS;

    for (const line of rawText.split(/\r?\n/)) {
      const text = line.trim();
      if (!text) continue;
      let rec;
      try {
        rec = JSON.parse(text);
      } catch {
        continue;
      }
      if (!rec || typeof rec !== "object" || Array.isArray(rec)) continue;
      const hasIn = Object.prototype.hasOwnProperty.call(rec, "inTok");
      const hasOut = Object.prototype.hasOwnProperty.call(rec, "outTok");
      if (!hasIn && !hasOut) continue;
      const tsMs = parseTsMs(rec.ts);
      if (!Number.isFinite(tsMs)) continue;

      const inTok = hasIn ? tokValue(rec.inTok) : 0;
      const outTok = hasOut ? tokValue(rec.outTok) : 0;
      addToBucket(out.total, inTok, outTok);
      if (sameLocalDay(tsMs, nowMs)) addToBucket(out.today, inTok, outTok);
      if (tsMs >= weekStart && tsMs <= weekEnd) addToBucket(out.week, inTok, outTok);
    }
    return out;
  } catch {
    return emptyUsage();
  }
}

module.exports = { summarizeUsageLines };
