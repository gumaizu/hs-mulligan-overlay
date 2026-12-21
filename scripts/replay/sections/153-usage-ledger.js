"use strict";

// 153. 云端 Token / 成本账本：usageLedger 聚合 + buildCloudStatus.usage + Hub 设置页今日/7日用量渲染。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { summarizeUsageLines } = require("../../../src/core/usageLedger");
const { buildCloudStatus } = require("../../../src/main/hubCloudStatus");
const CV = require("../../../src/hub/hubCloudView.js");
const hub = require("../../../src/hub/hub.js");
const H = require("../helpers/lightcompassHub");

const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const ZERO = { calls: 0, inTok: 0, outTok: 0 };
const ZEROS = { today: ZERO, week: ZERO, total: ZERO };

function line(obj) {
  return JSON.stringify(obj);
}

function testSummarizeUsageLines() {
  const now = new Date(2026, 11, 22, 12, 0, 0).getTime();
  const todayStart = new Date(2026, 11, 22, 0, 0, 0).getTime();
  const yesterday = new Date(2026, 11, 21, 23, 59, 59).getTime();
  const weekEdge = now - 7 * 86400000;
  const tooOld = weekEdge - 1;
  const future = now + 60000;

  const raw = [
    "",
    "{not json",
    line({ ts: new Date(todayStart).toISOString(), type: "mulligan", inTok: 8400, outTok: 300 }),
    line({ ts: new Date(yesterday).toISOString(), type: "lookahead", inTok: 100, outTok: 50 }),
    line({ ts: new Date(weekEdge).toISOString(), type: "lookahead", outTok: 10 }),
    line({ ts: new Date(tooOld).toISOString(), type: "mulligan", inTok: 999 }),
    line({ ts: new Date(future).toISOString(), type: "mulligan", inTok: 1 }),
    line({ ts: new Date(todayStart).toISOString(), type: "blunder_end", reason: "no tokens" }),
    line({ type: "mulligan", inTok: 777 }),
    line({ ts: "bad-ts", inTok: 555 }),
    "   ",
  ].join("\n");

  const u = summarizeUsageLines(raw, { nowMs: now });
  deepEq(u.today, { calls: 2, inTok: 8401, outTok: 300 });
  deepEq(u.week, { calls: 4, inTok: 8501, outTok: 360 });
  deepEq(u.total, { calls: 5, inTok: 9500, outTok: 360 });

  // 空串 / 异常输入一律全 0，不抛错
  for (const bad of ["", null, undefined, 123, {}, [], "\n\n"]) {
    deepEq(summarizeUsageLines(bad, { nowMs: now }), ZEROS);
  }
  deepEq(summarizeUsageLines(raw, null), summarizeUsageLines(raw));
  assert(summarizeUsageLines(raw).total.calls === 5, "default nowMs aggregates total");
}

async function testBuildCloudStatusUsage() {
  deepEq(buildCloudStatus({}).usage, ZEROS);
  deepEq(buildCloudStatus({ telemetryFilePath: path.join(os.tmpdir(), "no-such-telemetry-file.jsonl") }).usage, ZEROS);
  deepEq(buildCloudStatus(null).usage, ZEROS);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-usage-"));
  const file = path.join(tmp, "coach-telemetry.jsonl");
  const now = Date.now();
  try {
    fs.writeFileSync(
      file,
      [
        line({ ts: new Date(now).toISOString(), type: "mulligan", inTok: 2000, outTok: 500 }),
        line({ ts: new Date(now - 3 * 86400000).toISOString(), type: "lookahead", inTok: 1000, outTok: 250 }),
        line({ ts: new Date(now - 10 * 86400000).toISOString(), type: "mulligan", inTok: 500, outTok: 100 }),
        line({ ts: new Date(now).toISOString(), type: "blunder_end", ok: true }),
      ].join("\n"),
      "utf8"
    );
    const state = { coachController: { telemetry: { filePath: file } } };
    const snap = buildCloudStatus(state);
    deepEq(snap.usage.today, { calls: 1, inTok: 2000, outTok: 500 });
    deepEq(snap.usage.week, { calls: 2, inTok: 3000, outTok: 750 });
    deepEq(snap.usage.total, { calls: 3, inTok: 3500, outTok: 850 });

    // 回退路径 coachTelemetry.filePath / telemetryFilePath
    eq(buildCloudStatus({ coachTelemetry: { filePath: file } }).usage.total.calls, 3);
    eq(buildCloudStatus({ telemetryFilePath: file }).usage.total.calls, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testHubUsageRendering() {
  const { m, doc } = H.D();
  assert(m.cloudUsageToday, "cloudUsageToday must exist in hub.html");
  assert(m.cloudUsageWeek, "cloudUsageWeek must exist in hub.html");

  // 直接渲染：k 缩写 + 0 次
  CV.applyCloudStatus(
    m,
    {
      cloud: {
        usage: {
          today: { calls: 2, inTok: 8400, outTok: 300 },
          week: { calls: 0, inTok: 0, outTok: 0 },
        },
      },
    },
    { api: true, formatTime: () => "", num: Number }
  );
  eq(m.cloudUsageToday.textContent, "2次 · 8.4k/300");
  eq(m.cloudUsageWeek.textContent, "0次");
  eq(CV.formatUsage({ calls: 0, inTok: 100, outTok: 100 }), "0次");
  eq(CV.formatUsage(null), "0次");
  eq(CV.formatUsage({ calls: 1, inTok: 999, outTok: 1000 }), "1次 · 999/1k");

  // 走 createHubApp 端到端：hub.js E 数组接线 + getStatus 下发 usage
  const payload = {
    logs: { listening: true },
    api: { configured: true, model: "gemini-x" },
    cloud: {
      metaFeed: { source: "remote", updatedAt: "2026-12-22T00:00:00Z", lastError: null },
      opponentRadar: { source: "remote", updatedAt: "2026-12-22T00:00:00Z", lastError: null },
      blunderSync: { pendingCount: 0, tokenConfigured: true },
      gemini: { configured: true, model: "gemini-x", lastStatus: "ready", lastError: null },
      usage: {
        today: { calls: 3, inTok: 12000, outTok: 800 },
        week: { calls: 12, inTok: 12345, outTok: 678 },
        total: { calls: 20, inTok: 50000, outTok: 2000 },
      },
      refreshing: false,
      lastRefreshAt: "2026-12-22T00:00:00Z",
    },
  };
  const bridge = {
    getStatus: async () => payload,
    listHistory: async () => ({ ok: true, entries: [] }),
  };
  const { m: m2, doc: doc2 } = H.D();
  hub.createHubApp({ doc: doc2, bridge });
  await wait(20);
  eq(m2.cloudUsageToday.textContent, "3次 · 12k/800");
  eq(m2.cloudUsageWeek.textContent, "12次 · 12.3k/678");
}

module.exports = async function section153() {
  console.log("\n=== 153. 云端 Token 用量账本回归 ===");
  testSummarizeUsageLines();
  await testBuildCloudStatusUsage();
  await testHubUsageRendering();
  console.log("  [PASS] usageLedger 边界聚合 / buildCloudStatus.usage / Hub 今日与7日用量渲染 全部通过");
};
