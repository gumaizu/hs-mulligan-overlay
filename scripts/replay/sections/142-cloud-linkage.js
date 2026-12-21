"use strict";

// 142. 云端联动优化回归：model 透传、HTTP 错误分级、ETag/304 + 重试、blunder 队列防卡死。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { DEFAULT_OLLAMA_URL } = require("../../../src/core/aiCoach");
const { buildCoachStateSnapshot } = require("../../../src/main/coachControllerHelpers");
const { GeminiClient } = require("../../../src/main/geminiClient");
const { MetaFeedClient } = require("../../../src/core/metaFeedClient");
const { OpponentRadarClient } = require("../../../src/core/opponentRadarClient");
const { BlunderSyncClient } = require("../../../src/core/blunderSyncClient");

const eq = assert.strictEqual;

function testModelSnapshotFix() {
  const cfg = {
    enabled: true,
    autoTrigger: true,
    url: DEFAULT_OLLAMA_URL,
    model: "qwen2.5:7b",
    hotkey: "Alt+A",
    provider: { provider: "gemini", configured: true, model: "gemini-4-hydrogen", reason: "" },
  };
  const snapReady = buildCoachStateSnapshot(
    { status: "ready", engine: "gemini", model: "gemini-4-hydrogen", steps: [] },
    cfg,
    "gemini",
    null
  );
  eq(snapReady.model, "gemini-4-hydrogen", "ready gemini state must keep cloud model");

  const snapLoading = buildCoachStateSnapshot(
    { status: "loading", engine: "gemini", model: "qwen2.5:7b" },
    cfg,
    "gemini",
    null
  );
  eq(snapLoading.model, "gemini-4-hydrogen", "loading gemini state must not display qwen2.5:7b");

  const snapLocal = buildCoachStateSnapshot(
    { status: "ready", engine: "ollama", model: "qwen2.5:7b", steps: [] },
    { ...cfg, provider: { provider: "ollama", configured: false, model: "gemini-4-hydrogen", reason: "provider_local" } },
    "ollama",
    null
  );
  eq(snapLocal.model, "qwen2.5:7b", "local ollama state keeps local model");
}

async function testGeminiHttpClassification() {
  const cases = [
    [401, "auth_error"],
    [403, "auth_error"],
    [429, "rate_limited"],
    [500, "server_error"],
    [503, "server_error"],
    [400, "error"],
  ];
  for (const [httpStatus, expected] of cases) {
    const client = new GeminiClient({
      apiKey: "AIzaFakeTestKeyForUnitTest0123456789",
      model: "gemini-4-hydrogen",
      fetchImpl: async () => ({ ok: false, status: httpStatus }),
    });
    const res = await client.generateFreePlan("test", { timeoutMs: 2000 });
    eq(res.ok, false);
    eq(res.status, expected, `HTTP ${httpStatus} should map to ${expected}`);
    eq(res.error, `HTTP ${httpStatus}`);
  }
}

async function testMetaAndRadarEtagRetry() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-cloud-etag-"));
  try {
    // MetaFeedClient: 503 -> retry -> 200 with ETag -> next load sends If-None-Match -> 304
    const metaCache = path.join(tmpDir, "meta-feed.json");
    const metaPayload = JSON.stringify({
      updatedAt: "2026-12-21T00:00:00Z",
      decks: [{ slug: "zoo", name: "动物园", hero: "术士", winRate: 55.2, games: 1000 }],
    });
    const metaHeaders = [];
    let metaCalls = 0;
    const metaClient = new MetaFeedClient({
      cacheFile: metaCache,
      fetchImpl: async (_url, init) => {
        metaCalls += 1;
        metaHeaders.push(init && init.headers ? { ...init.headers } : {});
        if (metaCalls === 1) return { ok: false, status: 503 };
        if (metaCalls === 2) {
          return {
            ok: true,
            status: 200,
            headers: { get: (k) => (String(k).toLowerCase() === "etag" ? '"meta-v1"' : null) },
            text: async () => metaPayload,
          };
        }
        return { ok: false, status: 304 };
      },
    });
    const m1 = await metaClient.load();
    eq(m1.ok, true);
    eq(m1.source, "remote");
    eq(metaCalls, 2, "MetaFeedClient should retry once on 503");

    const metaClient2 = new MetaFeedClient({
      cacheFile: metaCache,
      fetchImpl: async (_url, init) => {
        metaHeaders.push(init && init.headers ? { ...init.headers } : {});
        return { ok: false, status: 304 };
      },
    });
    const m2 = await metaClient2.load();
    eq(m2.ok, true);
    eq(m2.notModified, true);
    eq(m2.source, "cache");
    eq(metaHeaders[2]["If-None-Match"], '"meta-v1"');

    // OpponentRadarClient: 200 with ETag -> next load sends If-None-Match -> 304
    const radarCache = path.join(tmpDir, "radar.json");
    const radarPayload = JSON.stringify({
      updatedAt: "2026-12-21T00:00:00Z",
      decks: [{ slug: "mage-a", name: "奥秘法", cls: "法师", share: 10, sig: [["法术反制", 2]] }],
    });
    let sentEtag = "";
    const r1Client = new OpponentRadarClient({
      cacheFile: radarCache,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (k) => (String(k).toLowerCase() === "etag" ? '"radar-v1"' : null) },
        text: async () => radarPayload,
      }),
    });
    const r1 = await r1Client.load();
    eq(r1.ok, true);
    eq(r1.deckCount, 1);

    const r2Client = new OpponentRadarClient({
      cacheFile: radarCache,
      fetchImpl: async (_url, init) => {
        sentEtag = (init && init.headers && init.headers["If-None-Match"]) || "";
        return { ok: false, status: 304 };
      },
    });
    const r2 = await r2Client.load();
    eq(r2.ok, true);
    eq(r2.notModified, true);
    eq(sentEtag, '"radar-v1"');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testBlunderQueueDropsPoison() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-blunder-queue-"));
  try {
    const responses = new Map([
      ["k-ok", 200],
      ["k-bad", 400],
      ["k-429", 429],
      ["k-500", 500],
    ]);
    const sync = new BlunderSyncClient({
      storageDir: tmpDir,
      token: "test-token",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        const status = responses.get(body.dedupeKey) || 500;
        return { ok: status >= 200 && status < 300, status };
      },
    });
    sync.enqueue({ dedupeKey: "k-ok" });
    sync.enqueue({ dedupeKey: "k-bad" });
    sync.enqueue({ dedupeKey: "k-429" });
    sync.enqueue({ dedupeKey: "k-500" });

    const res = await sync.flushQueue();
    eq(res.sent, 1);
    eq(res.dropped, 1);
    eq(res.remaining, 2);
    assert(sync.pending.some((x) => x.dedupeKey === "k-429"));
    assert(sync.pending.some((x) => x.dedupeKey === "k-500"));
    assert(!sync.pending.some((x) => x.dedupeKey === "k-bad"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = async function section142() {
  console.log("\n=== 142. 云端联动优化回归 ===");
  testModelSnapshotFix();
  await testGeminiHttpClassification();
  await testMetaAndRadarEtagRetry();
  await testBlunderQueueDropsPoison();
  console.log("  [PASS] model 透传 / HTTP 分级 / ETag+重试 / blunder 队列防卡死 全部通过");
};
