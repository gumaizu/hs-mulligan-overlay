"use strict";

// 143. Hub 云端状态聚合、Gemini 分级状态透传、低频定时静默刷新与手动一键刷新回归。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { GeminiClient } = require("../../../src/main/geminiClient");
const {
  buildCloudStatus,
  refreshCloudClients,
  createCloudRefresher,
} = require("../../../src/main/hubCloudStatus");
const { registerHubIpc } = require("../../../src/main/hubIpc");
const { setupHub, disposeHub } = require("../../../src/main/hubBootstrap");
const hub = require("../../../src/hub/hub.js");
const H = require("../helpers/lightcompassHub");

const eq = assert.strictEqual;
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function testGeminiLastStatusTracking() {
  const mkClient = (fn) =>
    new GeminiClient({
      apiKey: "AIzaFakeKey1234567890",
      model: "gemini-test",
      fetchImpl: fn,
    });

  // 401 -> auth_error
  const cAuth = mkClient(async () => ({ ok: false, status: 401 }));
  await cAuth.generateFreePlan("test", { timeoutMs: 2000 });
  eq(cAuth.getStatus().lastStatus.status, "auth_error");
  eq(cAuth.getStatus().lastStatus.error, "HTTP 401");

  // 429 -> rate_limited
  const cRate = mkClient(async () => ({ ok: false, status: 429 }));
  await cRate.generateFreePlan("test", { timeoutMs: 2000 });
  eq(cRate.getStatus().lastStatus.status, "rate_limited");

  // 503 -> server_error
  const cSrv = mkClient(async () => ({ ok: false, status: 503 }));
  await cSrv.generateFreePlan("test", { timeoutMs: 2000 });
  eq(cSrv.getStatus().lastStatus.status, "server_error");

  // cancelled must NOT overwrite prior real status
  const prevAt = cSrv.getStatus().lastStatus.at;
  const cAbort = new Error("aborted");
  cAbort.name = "AbortError";
  cSrv._fetch = async () => {
    throw cAbort;
  };
  const aborted = await cSrv.generateFreePlan("test", { timeoutMs: 2000 });
  eq(aborted.status, "cancelled");
  eq(cSrv.getStatus().lastStatus.status, "server_error", "cancelled must not erase lastStatus");
  eq(cSrv.getStatus().lastStatus.at, prevAt);

  // network error -> offline, secret redacted
  const cOff = mkClient(async () => {
    throw new Error("boom AIzaFakeKey1234567890");
  });
  await cOff.generateFreePlan("test", { timeoutMs: 2000 });
  eq(cOff.getStatus().lastStatus.status, "offline");
  assert(!cOff.getStatus().lastStatus.error.includes("AIzaFakeKey1234567890"), "key must be redacted");
}

async function testBuildAndRefreshCloudStatus() {
  const calls = { meta: [], radar: [], flush: 0 };
  const state = {
    metaFeedClient: {
      getStatus: () => ({ source: "remote", deckCount: 12, updatedAt: "2026-12-21T08:00:00Z", lastError: null }),
      load: async (opts) => {
        calls.meta.push(opts);
        await wait(15);
        return { ok: true, notModified: true, source: "cache" };
      },
    },
    opponentRadarClient: {
      getStatus: () => ({ source: "cache", deckCount: 8, updatedAt: "2026-12-20T22:00:00Z", lastError: "HTTP 503" }),
      load: async (opts) => {
        calls.radar.push(opts);
        await wait(15);
        return { ok: false, error: "HTTP 503" };
      },
    },
    blunderLoop: {
      syncClient: {
        token: "tok",
        pending: [{ dedupeKey: "a" }, { dedupeKey: "b" }],
        flushQueue: async () => {
          calls.flush += 1;
          return { ok: true, sent: 1, remaining: 1 };
        },
      },
    },
    cloudClient: {
      configured: true,
      model: "gemini-test",
      getStatus: () => ({
        configured: true,
        model: "gemini-test",
        lastStatus: { ok: false, status: "rate_limited", error: "HTTP 429", latencyMs: 120, at: "2026-12-21T09:00:00Z" },
      }),
    },
  };

  const snap = buildCloudStatus(state);
  eq(snap.metaFeed.source, "remote");
  eq(snap.opponentRadar.source, "cache");
  eq(snap.opponentRadar.lastError, "HTTP 503");
  eq(snap.blunderSync.pendingCount, 2);
  eq(snap.gemini.lastStatus, "rate_limited");
  eq(snap.gemini.lastError, "HTTP 429");

  // Deduplicated concurrent refresh
  const [r1, r2] = await Promise.all([
    refreshCloudClients(state, { force: false, flushBlunders: true }),
    refreshCloudClients(state, { force: false, flushBlunders: true }),
  ]);
  eq(r1.ok, true);
  eq(r2.ok, true);
  eq(calls.meta.length, 1, "concurrent refresh should deduplicate");
  eq(calls.meta[0].force, false, "default refresh reuses ETag/304");
  eq(calls.radar.length, 1);
  eq(calls.flush, 1);
  assert(Boolean(r1.cloud.lastRefreshAt));
}

async function testRefresherAndBootstrap() {
  let ticks = 0;
  const state = {
    metaFeedClient: {
      getStatus: () => ({ source: "seed", deckCount: 1, updatedAt: null, lastError: null }),
      load: async () => {
        ticks += 1;
        return { ok: true, source: "remote" };
      },
    },
  };
  const smokeRef = createCloudRefresher({ state, intervalMs: 25, smokeTest: true });
  eq(smokeRef.start(), false, "smokeTest must not start interval");
  smokeRef.stop();

  let updates = 0;
  const ref = createCloudRefresher({
    state,
    intervalMs: 25,
    smokeTest: false,
    onUpdated: () => {
      updates += 1;
    },
  });
  eq(ref.start(), true);
  await wait(80);
  ref.stop();
  eq(ref.isRunning(), false);
  assert(ticks >= 1 && updates >= 1, "periodic silent refresh should trigger and notify");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-cloud-"));
  try {
    const h = {};
    const st = {
      cloudClient: { configured: true, model: "m", apiKey: "AIzaSyABCDEFGH12345678", lastStatus: { status: "auth_error", error: "HTTP 401" } },
      metaFeedClient: {
        getStatus: () => ({ source: "remote", deckCount: 5, updatedAt: "2026-12-21T08:00:00Z", lastError: null }),
        load: async () => ({ ok: true, notModified: true }),
      },
      blunderLoop: { syncClient: { pending: [{ dedupeKey: "k1" }], token: "", flushQueue: async () => ({ ok: true }) } },
    };
    const hb = setupHub({ app: null, ipcMain: { handle: (ch, fn) => { h[ch] = fn; } }, state: st, userDataDir: tmp, smokeTest: true });
    assert(typeof h["hub:refresh-cloud"] === "function", "hub:refresh-cloud channel registered");
    const status = h["hub:status"]();
    eq(status.cloud.metaFeed.source, "remote");
    eq(status.cloud.blunderSync.pendingCount, 1);
    eq(status.cloud.gemini.lastStatus, "auth_error");
    const refreshed = await h["hub:refresh-cloud"](null, { force: false });
    eq(refreshed.ok, true);
    eq(refreshed.status.cloud.metaFeed.source, "remote");
    assert(hb.cloudRefresher && !hb.cloudRefresher.isRunning());
    disposeHub(st);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testHubViewCloudRendering() {
  const { m, doc } = H.D();
  let refreshCalls = 0;
  const payload = {
    logs: { listening: true },
    api: { configured: true, masked: "AIza...1234", model: "gemini-test" },
    cloud: {
      metaFeed: { source: "remote", updatedAt: "2026-12-21T08:00:00Z", lastError: null },
      opponentRadar: { source: "cache", updatedAt: "2026-12-20T12:00:00Z", lastError: "HTTP 503" },
      blunderSync: { pendingCount: 3, tokenConfigured: true },
      gemini: { configured: true, model: "gemini-test", lastStatus: "rate_limited", lastError: "HTTP 429" },
      refreshing: false,
      lastRefreshAt: "2026-12-21T09:15:00Z",
    },
  };
  const bridge = {
    getStatus: async () => payload,
    listHistory: async () => ({ ok: true, entries: [] }),
    refreshCloud: async () => {
      refreshCalls += 1;
      return {
        ok: true,
        status: {
          ...payload,
          cloud: {
            ...payload.cloud,
            opponentRadar: { source: "remote", updatedAt: "2026-12-21T09:20:00Z", lastError: null },
            blunderSync: { pendingCount: 0, tokenConfigured: true },
            gemini: { configured: true, model: "gemini-test", lastStatus: "ready", lastError: null },
          },
        },
      };
    },
  };
  hub.createHubApp({ doc, bridge });
  await wait(20);
  assert(m.cloudMetaStatus.textContent.includes("远端"), "meta source rendered");
  assert(m.cloudRadarStatus.textContent.includes("缓存") && m.cloudRadarStatus.textContent.includes("HTTP 503"), "radar cache & error rendered");
  eq(m.cloudBlunderStatus.textContent, "待传 3 条");
  assert(m.cloudGeminiStatus.textContent.includes("限流") && m.cloudGeminiStatus.textContent.includes("HTTP 429"), "gemini rate_limited rendered");
  assert(m.statusApiDot.classList.contains("warn"), "topbar dot warns on rate_limited");

  m.cloudRefreshBtn.click();
  await wait(20);
  eq(refreshCalls, 1, "manual refresh button triggers refreshCloud IPC");
  assert(m.cloudRadarStatus.textContent.includes("远端"), "radar updated after refresh");
  eq(m.cloudBlunderStatus.textContent, "待传 0 条");
  assert(m.cloudGeminiStatus.textContent.includes("正常"));
  assert(m.statusApiDot.classList.contains("on") && !m.statusApiDot.classList.contains("warn"));
}

module.exports = async function section143() {
  console.log("\n=== 143. Hub 云端状态与定时静默刷新回归 ===");
  await testGeminiLastStatusTracking();
  await testBuildAndRefreshCloudStatus();
  await testRefresherAndBootstrap();
  await testHubViewCloudRendering();
  console.log("  [PASS] Gemini 分级记录 / 云端状态聚合 / 定时静默刷新 / 手动刷新 / Hub 渲染 全部通过");
};
