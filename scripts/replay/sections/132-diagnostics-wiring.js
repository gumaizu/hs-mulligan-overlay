"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const D = require("../../../src/main/diagnosticsBridge");
const { setupTray } = require("../../../src/main/tray");
const { buildHubTrayTemplate } = require("../../../src/main/hubWindow");
const R = path.join(__dirname, "../../.."), MB = 1048576;

function tLim() {
  const bp = path.join(R, "src/main/diagnosticsBridge.js"), mp = path.join(R, "src/main/main.js"), m = fs.readFileSync(mp, "utf8");
  assert(fs.statSync(bp).size <= 5500 && fs.statSync(__filename).size <= 4500 && fs.statSync(mp).size <= 19800, "size");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(bp, "utf8")), "no electron");
  assert(m.includes("diagnosticsBridge") && m.includes("wireDiagnostics("), "main.js");
}

function tMem() {
  const seq = [180 * MB, 420 * MB, 680 * MB, 220 * MB];
  let i = 0;
  const b = D.createDiagnosticsBridge({ getMemoryUsage: () => ({ rss: seq[Math.min(i++, 3)], heapUsed: 80 * MB }) });
  const s1 = b.sampleMemory(), s2 = b.sampleMemory(), s3 = b.sampleMemory();
  assert(s1.valid && s1.baselineRssMB === 180 && s1.peakRssMB === 420 && s1.level === "warn", "warn");
  assert(s2.peakRssMB === 680 && s2.level === "critical" && s2.deltaMB === 500, "critical");
  assert(s3.rssMB === 220 && s3.peakRssMB === 680 && s3.level === "warn", "peak");
  const bad = D.createDiagnosticsBridge({ getMemoryUsage: () => { throw new Error("m"); } }).sampleMemory();
  assert(!bad.valid && bad.level === "ok" && bad.summary === "无采样", "fallback");
}

function tExp() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-d1-"));
  try {
    const out = path.join(tmp, "sub", D.DIAGNOSTICS_FILENAME);
    const st = {
      logConfigStatus: { exists: true, configured: true, fileSizeLimitUnlimited: true },
      watcherStatus: { logsDir: "C:\\Users\\BobUser\\Logs", powerLogPath: "C:\\Users\\BobUser\\Logs\\Power.log" },
      aiCoach: { apiKey: "sk-proj-abcdef123456", lastError: "Bearer eyJhbGciOiJIUzI1NiJ9.xx" },
      game: { battleTag: "Hero#9988" },
      errors: [new Error("C:\\Users\\BobUser\\log.config Hero#9988")],
    };
    const b = D.createDiagnosticsBridge({ getState: () => st, getMemoryUsage: () => ({ rss: 150 * MB, heapUsed: 60 * MB }), appVersion: "1.2.3", now: "2026-12-18T05:00:00.000Z" });
    const res = b.exportDiagnostics(out);
    assert(res.ok && res.path === out && fs.existsSync(out), "exported");
    const raw = fs.readFileSync(out, "utf8"), p = JSON.parse(raw);
    assert(p.schemaVersion === 1 && p.app.version === "1.2.3" && p.generatedAt === "2026-12-18T05:00:00.000Z", "shape");
    assert(!raw.includes("BobUser") && !raw.includes("Hero#9988") && !raw.includes("sk-proj-abcdef123456") && !raw.includes("eyJhbGciOi"), "redacted");
    assert(!b.exportDiagnostics("").ok, "empty");
    const blk = path.join(tmp, "nd");
    fs.writeFileSync(blk, "x", "utf8");
    const fail = b.exportDiagnostics(path.join(blk, "d.json"));
    assert(!fail.ok && typeof fail.error === "string" && fail.snapshot, "fail safe");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function tTray() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-d2-"));
  try {
    let ref = 0;
    const state = { configStore: { getAll: () => ({}) }, hub: { window: { tray: {}, refreshTrayMenu: () => { ref += 1; } } } };
    setupTray(state, { app: { quit() {} }, flushTrackerPush() {}, loadOnlineData() {} });
    const b = D.wireDiagnostics({ app: { getVersion: () => "0.9.0" }, state, userDataDir: tmp, getMemoryUsage: () => ({ rss: 140 * MB, heapUsed: 50 * MB }) });
    assert(state.diagnosticsBridge === b && ref >= 2, "wired");
    const item = buildHubTrayTemplate(state, { onOpen() {}, onQuit() {} }).find((it) => it && it.label === "导出自诊报告");
    assert(item && typeof item.click === "function", "tray");
    item.click();
    const exp = path.join(tmp, D.DIAGNOSTICS_FILENAME);
    assert(fs.existsSync(exp) && JSON.parse(fs.readFileSync(exp, "utf8")).schemaVersion === 1, "writes");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

module.exports = async function testDiagnosticsWiring() {
  console.log("\n=== 132. 自诊桥接快照导出与内存水位观测 ===");
  tLim(); tMem(); tExp(); tTray();
  console.log("  [PASS] 基线/峰值采样 + 脱敏落盘 + 异常兜底 + 托盘接线");
};
