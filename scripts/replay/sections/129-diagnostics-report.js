"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const D = require("../../../src/core/diagnosticsReport");
const eq = assert.strictEqual;
const ok = assert.ok;

const MB = 1024 * 1024;

function checkModuleShapeAndSize() {
  const filePath = path.join(__dirname, "../../../src/core/diagnosticsReport.js");
  const stat = fs.statSync(filePath);
  ok(stat.size <= 5500, `diagnosticsReport.js 应 <= 5500 B，实际 ${stat.size} B`);
  const src = fs.readFileSync(filePath, "utf8");
  ok(!src.includes("electron"), "src/core/diagnosticsReport.js 不得包含 Electron 依赖");
  eq(typeof D.evaluateMemoryHealth, "function");
  eq(typeof D.buildDiagnosticsSnapshot, "function");
}

function testMemoryTiers() {
  const healthy = D.evaluateMemoryHealth({ rssMB: 180, peakRssMB: 220, baselineRssMB: 150, heapUsedMB: 90 });
  eq(healthy.valid, true);
  eq(healthy.level, "ok");
  eq(healthy.deltaMB, 30);
  eq(healthy.baselineRatio, 1.2);

  const rssWarn = D.evaluateMemoryHealth({ rssMB: 380, baselineRssMB: 250 });
  eq(rssWarn.level, "warn");

  const peakWarn = D.evaluateMemoryHealth({ rssMB: 200, peakRssMB: 520, baselineRssMB: 150 });
  eq(peakWarn.level, "warn");
  ok(peakWarn.reasons.some((r) => r.includes("峰值")));

  const driftWarn = D.evaluateMemoryHealth({ rssMB: 310, baselineRssMB: 120 });
  eq(driftWarn.level, "warn");
  eq(driftWarn.deltaMB, 190);
  eq(driftWarn.baselineRatio, 2.58);

  const rssCrit = D.evaluateMemoryHealth({ rssMB: 650, baselineRssMB: 300 });
  eq(rssCrit.level, "critical");

  const peakCrit = D.evaluateMemoryHealth({ rssMB: 220, peakRssMB: 850, baselineRssMB: 150 });
  eq(peakCrit.level, "critical");

  const driftCrit = D.evaluateMemoryHealth({ rssMB: 520, baselineRssMB: 150 });
  eq(driftCrit.level, "critical");

  // 支持 process.memoryUsage() 字节入参与纯数字入参 + 自定义阈值
  const fromBytes = D.evaluateMemoryHealth({ rss: 400 * MB, heapUsed: 120 * MB });
  eq(fromBytes.valid, true);
  eq(fromBytes.rssMB, 400);
  eq(fromBytes.heapUsedMB, 120);
  eq(fromBytes.level, "warn");

  const numCrit = D.evaluateMemoryHealth(700 * MB, { warnRssMB: 200, criticalRssMB: 680 });
  eq(numCrit.level, "critical");
}

function testMalformedMemory() {
  for (const bad of [null, undefined, "x", -10, NaN, {}, { rssMB: -5 }]) {
    let res;
    assert.doesNotThrow(() => { res = D.evaluateMemoryHealth(bad); });
    eq(res.valid, false);
    eq(res.level, "ok");
  }
  const boom = {};
  Object.defineProperty(boom, "rssMB", { get() { throw new Error("boom"); } });
  let r;
  assert.doesNotThrow(() => { r = D.evaluateMemoryHealth(boom); });
  eq(r.valid, false);
}

function testSnapshotSanitizationAndNextSteps() {
  const circular = { label: "node", token: "secret-tok-999" };
  circular.self = circular;
  const throwing = {};
  Object.defineProperty(throwing, "badField", {
    enumerable: true,
    get() { throw new Error("getter-fail"); },
  });

  const snap = D.buildDiagnosticsSnapshot(
    {
      app: {
        version: "0.1.0",
        installDir: "C:\\Users\\SecretAlice\\AppData\\Local\\Programs\\hs",
        macPath: "/Users/bob/Library/Logs/Power.log",
      },
      logConfig: { exists: true, configured: true, fullyConfigured: false, missingKeys: ["[Power].FileSizeLimit"], fileSizeLimitUnlimited: false },
      watcher: { logsDir: "D:\\Battle.net\\Hearthstone\\Logs", powerLogPath: "C:\\Users\\SecretAlice\\Logs\\Power.log" },
      memory: { rssMB: 640, baselineRssMB: 160 },
      aiCoach: {
        enabled: true,
        url: "http://127.0.0.1:11434?api_key=mysecret123",
        apiKey: "sk-proj-1234567890abcdef",
        headers: { Authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig" },
        lastError: "timeout with Bearer abcdefgh12345",
      },
      game: { battleTag: "LightHero#12345", parserErrors: 2 },
      errors: [
        new Error("failed reading C:\\Users\\SecretAlice\\log.config for LightHero#12345"),
        { message: "token=abc987654", big: 123n, circular, throwing },
      ],
    },
    { now: "2026-12-18T00:00:00.000Z" }
  );

  eq(snap.schemaVersion, 1);
  eq(snap.generatedAt, "2026-12-18T00:00:00.000Z");
  eq(snap.status, "critical");

  const json = JSON.stringify(snap);
  ok(!json.includes("SecretAlice"), "Windows 用户名必须脱敏");
  ok(!json.includes("/Users/bob"), "POSIX 用户名必须脱敏");
  ok(!json.includes("sk-proj-1234567890abcdef"), "API Key 必须脱敏");
  ok(!json.includes("eyJhbGciOi"), "Bearer Token 必须脱敏");
  ok(!json.includes("mysecret123"), "URL 参数密钥必须脱敏");
  ok(!json.includes("secret-tok-999"), "嵌套 token 字段必须脱敏");
  ok(!json.includes("LightHero#12345"), "战网 Tag 必须脱敏");
  ok(json.includes("<USER>") && json.includes("<BATTLETAG>") && json.includes("[REDACTED]"));

  ok(snap.nextSteps.some((s) => s.includes("FileSizeLimit=0")));
  ok(snap.nextSteps.some((s) => s.includes("严重阈值")));
  ok(snap.nextSteps.some((s) => s.includes("127.0.0.1")));
  ok(snap.nextSteps.some((s) => s.includes("Power.log")));

  // 健康态与缺配置态 nextSteps 分支覆盖
  const okSnap = D.buildDiagnosticsSnapshot({
    logConfig: { exists: true, configured: true, fullyConfigured: true, fileSizeLimitUnlimited: true },
    watcher: { logsDir: "D:\\HS\\Logs", powerLogPath: "D:\\HS\\Logs\\Power.log" },
    memory: { rssMB: 140, baselineRssMB: 130 },
  });
  eq(okSnap.status, "ok");
  eq(okSnap.nextSteps.length, 1);
  ok(okSnap.nextSteps[0].includes("正常"));

  const missingDirSnap = D.buildDiagnosticsSnapshot({
    logConfig: { exists: false, configured: false },
    watcher: { logsDir: "" },
    memory: { rssMB: 150 },
  });
  eq(missingDirSnap.status, "critical");
  ok(missingDirSnap.nextSteps.some((s) => s.includes("一键写入配置")));
  ok(missingDirSnap.nextSteps.some((s) => s.includes("Logs 文件夹")));
}

module.exports = async function section129() {
  console.log("\n=== 129. 脱敏自诊报告与 RSS 内存预警 ===");
  checkModuleShapeAndSize();
  testMemoryTiers();
  testMalformedMemory();
  testSnapshotSanitizationAndNextSteps();
  console.log("  [129] diagnostics-report OK");
};
