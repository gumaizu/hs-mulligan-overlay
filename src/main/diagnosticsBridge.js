"use strict";

const fs = require("fs");
const path = require("path");
const { evaluateMemoryHealth, buildDiagnosticsSnapshot } = require("../core/diagnosticsReport");

const MB = 1048576;
const DIAGNOSTICS_FILENAME = "diagnostics-latest.json";

function defaultWriteJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function safeCall(fn, fallback = null) {
  try {
    return typeof fn === "function" ? fn() : fallback;
  } catch {
    return fallback;
  }
}

function pickMemField(obj, key) {
  const b = Number.isFinite(obj[key]) && obj[key] >= 0 ? obj[key] : Number.isFinite(obj[`${key}Bytes`]) && obj[`${key}Bytes`] >= 0 ? obj[`${key}Bytes`] : null;
  if (b != null) return b;
  const m = obj[`${key}MB`];
  return Number.isFinite(m) && m >= 0 ? m * MB : null;
}

function normalizeMemBytes(raw) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return { rss: raw, heapUsed: null };
  if (!raw || typeof raw !== "object") return null;
  const rss = pickMemField(raw, "rss");
  return rss == null ? null : { rss, heapUsed: pickMemField(raw, "heapUsed") };
}

function buildSnapshotInput(st, mem, appVersion) {
  const s = st && typeof st === "object" ? st : {};
  const game = (s.parser && safeCall(() => s.parser.getState())) || s.game || {};
  const aiCoach = (s.coachController && safeCall(() => s.coachController.getState())) || s.aiCoach || {};
  const watcher = s.watcherStatus || (s.watcher && !s.watcher.on ? s.watcher : {});
  const app = Object.assign({}, appVersion ? { version: appVersion } : {}, s.app && typeof s.app === "object" ? s.app : {});
  const extra = Object.assign({}, s.gameSeq != null ? { gameSeq: s.gameSeq } : {}, s.decksWatcherStatus ? { decksWatcherStatus: s.decksWatcherStatus } : {}, s.extra && typeof s.extra === "object" ? s.extra : {});
  return { app, logConfig: s.logConfigStatus || s.logConfig || {}, watcher, aiCoach, game, memory: mem, errors: Array.isArray(s.errors) ? s.errors : [], extra };
}

function createDiagnosticsBridge({
  getState = () => null,
  writeJsonFile = defaultWriteJsonFile,
  getMemoryUsage = () => process.memoryUsage(),
  appVersion = "",
  now = null,
} = {}) {
  let baselineRssBytes = null, peakRssBytes = null, sampleCount = 0, lastHealth = null, lastMem = null;

  function trackMem() {
    const norm = safeCall(() => normalizeMemBytes(getMemoryUsage()), null);
    if (!norm) return null;
    if (baselineRssBytes == null) baselineRssBytes = norm.rss;
    peakRssBytes = peakRssBytes == null ? norm.rss : Math.max(peakRssBytes, norm.rss);
    lastMem = { rss: norm.rss, heapUsed: norm.heapUsed, baselineRss: baselineRssBytes, peakRss: peakRssBytes };
    return lastMem;
  }

  trackMem();

  function sampleMemory(opts = {}) {
    try {
      const mem = trackMem();
      sampleCount += 1;
      lastHealth = evaluateMemoryHealth(mem, opts);
      return lastHealth;
    } catch {
      return evaluateMemoryHealth(null, opts);
    }
  }

  function exportDiagnostics(outPath, opts = {}) {
    const targetPath = typeof outPath === "string" ? outPath.trim() : "";
    let snapshot;
    try {
      sampleMemory(opts && opts.memoryOpts);
      const input = buildSnapshotInput(safeCall(() => getState(), null), lastMem, appVersion);
      const nowOpt = typeof now === "function" ? { now: now() } : now ? { now } : {};
      snapshot = buildDiagnosticsSnapshot(input, Object.assign({}, nowOpt, opts));
    } catch {
      snapshot = buildDiagnosticsSnapshot({}, {});
    }
    if (!targetPath) return { ok: false, path: "", snapshot, error: "invalid_out_path" };
    try {
      writeJsonFile(targetPath, snapshot);
      return { ok: true, path: targetPath, snapshot };
    } catch (err) {
      return { ok: false, path: targetPath, snapshot, error: err && err.message ? String(err.message) : String(err || "write_failed") };
    }
  }

  return { sampleMemory, exportDiagnostics, getStats: () => ({ baselineRssBytes, peakRssBytes, sampleCount, lastHealth }) };
}

function wireDiagnostics({ app = null, state = null, userDataDir = "", writeJsonFile, getMemoryUsage } = {}) {
  const appVersion = app && typeof app.getVersion === "function" ? safeCall(() => app.getVersion(), "") : "";
  const bridge = createDiagnosticsBridge({ getState: () => state, writeJsonFile, getMemoryUsage, appVersion });
  if (state && typeof state === "object") {
    state.diagnosticsBridge = bridge;
    const outPath = path.join(userDataDir || ".", DIAGNOSTICS_FILENAME);
    if (typeof state._legacyTrayItems === "function" && !state._legacyTrayItems.__diagWrapped) {
      const orig = state._legacyTrayItems;
      const wrapped = () => {
        const items = Array.isArray(orig()) ? [...orig()] : [];
        const entry = { label: "导出自诊报告", click: () => bridge.exportDiagnostics(outPath) };
        const idx = items.findIndex((it) => it && it.label === "退出悬浮窗");
        if (idx >= 0) items.splice(idx, 0, entry); else items.push(entry);
        return items;
      };
      wrapped.__diagWrapped = true;
      state._legacyTrayItems = wrapped;
      if (typeof state._refreshTrayMenu === "function") safeCall(() => state._refreshTrayMenu());
    }
  }
  return bridge;
}

module.exports = { DIAGNOSTICS_FILENAME, createDiagnosticsBridge, wireDiagnostics };
