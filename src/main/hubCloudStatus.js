"use strict";

/**
 * Hub 云端状态聚合、低频静默刷新（复用 ETag/304）与手动触发辅助模块（零 Electron 依赖）。
 */

const fs = require("fs");
const { summarizeUsageLines } = require("../core/usageLedger");

const DEFAULT_CLOUD_REFRESH_INTERVAL_MS = 15 * 60 * 1000;

const GEMINI_STATUS_LABELS = {
  ready: "正常",
  auth_error: "鉴权失败",
  rate_limited: "限流",
  server_error: "服务端错误",
  timeout: "超时",
  invalid_format: "格式异常",
  offline: "离线",
  not_configured: "未配置",
  error: "异常",
};

function readFeedStatus(client) {
  if (!client) {
    return { source: null, deckCount: 0, updatedAt: null, lastError: null };
  }
  if (typeof client.getStatus === "function") {
    const st = client.getStatus() || {};
    return {
      source: st.source || null,
      deckCount: Number(st.deckCount) || 0,
      updatedAt: st.updatedAt || null,
      lastError: st.lastError ? String(st.lastError) : null,
    };
  }
  return {
    source: client.source || null,
    deckCount: 0,
    updatedAt: null,
    lastError: client.lastError ? String(client.lastError) : null,
  };
}

function getBlunderSyncClient(state) {
  if (!state) return null;
  if (state.blunderLoop && state.blunderLoop.syncClient) return state.blunderLoop.syncClient;
  if (state.blunderSyncClient) return state.blunderSyncClient;
  return null;
}

function readBlunderStatus(state) {
  const sync = getBlunderSyncClient(state);
  if (!sync) return { pendingCount: 0, tokenConfigured: false };
  const pendingCount = Array.isArray(sync.pending) ? sync.pending.length : 0;
  return { pendingCount, tokenConfigured: Boolean(sync.token) };
}

function readGeminiStatus(state) {
  const cloud = state && state.cloudClient ? state.cloudClient : null;
  if (!cloud) {
    return {
      configured: false,
      model: "",
      lastStatus: null,
      lastError: null,
      lastAt: null,
      latencyMs: null,
    };
  }
  const st = typeof cloud.getStatus === "function" ? cloud.getStatus() : null;
  const last = (st && st.lastStatus) || cloud.lastStatus || null;
  return {
    configured: Boolean(st ? st.configured : cloud.configured),
    model: String((st && st.model) || cloud.model || ""),
    lastStatus: last && last.status ? String(last.status) : null,
    lastError: last && last.error ? String(last.error) : null,
    lastAt: last && last.at ? String(last.at) : null,
    latencyMs: last && Number.isFinite(Number(last.latencyMs)) ? Number(last.latencyMs) : null,
  };
}

function readUsageStatus(state) {
  try {
    const s = state || {};
    const filePath =
      (s.coachController && s.coachController.telemetry && s.coachController.telemetry.filePath) ||
      (s.coachTelemetry && s.coachTelemetry.filePath) ||
      s.telemetryFilePath;
    if (!filePath || typeof filePath !== "string") return summarizeUsageLines("");
    if (!fs.existsSync(filePath)) return summarizeUsageLines("");
    return summarizeUsageLines(fs.readFileSync(filePath, "utf8"));
  } catch {
    return summarizeUsageLines("");
  }
}

function buildCloudStatus(state) {
  const s = state || {};
  return {
    metaFeed: readFeedStatus(s.metaFeedClient),
    opponentRadar: readFeedStatus(s.opponentRadarClient),
    blunderSync: readBlunderStatus(s),
    gemini: readGeminiStatus(s),
    usage: readUsageStatus(s),
    refreshing: Boolean(s._hubCloudRefreshing),
    lastRefreshAt: s._hubCloudLastRefreshAt || null,
  };
}

async function safeRun(fn) {
  try {
    return await fn();
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
}

async function refreshCloudClients(state, { force = false, flushBlunders = true, probeCloud = false } = {}) {
  const s = state || {};
  if (s._hubCloudRefreshPromise) {
    const shared = await s._hubCloudRefreshPromise;
    if (
      probeCloud &&
      (!shared || !shared.results || shared.results.geminiProbe == null) &&
      s.cloudClient &&
      typeof s.cloudClient.probe === "function"
    ) {
      const geminiProbe = (await safeRun(() => s.cloudClient.probe())) || null;
      return {
        ok: true,
        results: { ...(shared && shared.results ? shared.results : {}), geminiProbe },
        cloud: buildCloudStatus(s),
      };
    }
    return shared;
  }
  const task = (async () => {
    s._hubCloudRefreshing = true;
    try {
      const results = { metaFeed: null, opponentRadar: null, blunderSync: null, geminiProbe: null };
      const jobs = [];

      if (s.metaFeedClient && typeof s.metaFeedClient.load === "function") {
        jobs.push(
          safeRun(() => s.metaFeedClient.load({ force })).then((r) => {
            results.metaFeed = r || null;
          })
        );
      }
      if (s.opponentRadarClient && typeof s.opponentRadarClient.load === "function") {
        jobs.push(
          safeRun(() => s.opponentRadarClient.load({ force })).then((r) => {
            results.opponentRadar = r || null;
          })
        );
      }
      const sync = getBlunderSyncClient(s);
      if (
        flushBlunders &&
        sync &&
        typeof sync.flushQueue === "function" &&
        Array.isArray(sync.pending) &&
        sync.pending.length > 0 &&
        sync.token
      ) {
        jobs.push(
          safeRun(() => sync.flushQueue()).then((r) => {
            results.blunderSync = r || null;
          })
        );
      }

      if (probeCloud && s.cloudClient && typeof s.cloudClient.probe === "function") {
        jobs.push(
          safeRun(() => s.cloudClient.probe()).then((r) => {
            results.geminiProbe = r || null;
          })
        );
      }

      await Promise.all(jobs);
      s._hubCloudLastRefreshAt = new Date().toISOString();
      return { ok: true, results, cloud: buildCloudStatus(s) };
    } finally {
      s._hubCloudRefreshing = false;
    }
  })();

  s._hubCloudRefreshPromise = task;
  try {
    return await task;
  } finally {
    if (s._hubCloudRefreshPromise === task) s._hubCloudRefreshPromise = null;
  }
}

function createCloudRefresher({
  state,
  onUpdated = null,
  intervalMs = DEFAULT_CLOUD_REFRESH_INTERVAL_MS,
  smokeTest = false,
} = {}) {
  let timer = null;
  const trigger = async (opts = {}) => {
    const res = await refreshCloudClients(state, opts);
    if (typeof onUpdated === "function") {
      try {
        onUpdated(res.cloud);
      } catch {
        // ignore
      }
    }
    return res;
  };
  const start = () => {
    if (smokeTest || timer) return false;
    const ms = Number(intervalMs);
    if (!Number.isFinite(ms) || ms <= 0) return false;
    timer = setInterval(() => {
      trigger({ force: false, flushBlunders: true }).catch(() => {});
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
    return true;
  };
  const stop = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  };
  return { start, stop, trigger, isRunning: () => Boolean(timer) };
}

module.exports = {
  DEFAULT_CLOUD_REFRESH_INTERVAL_MS,
  GEMINI_STATUS_LABELS,
  buildCloudStatus,
  readUsageStatus,
  refreshCloudClients,
  createCloudRefresher,
};
