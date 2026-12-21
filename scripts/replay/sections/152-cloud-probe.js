"use strict";

// 152. Hub 云端一键测速 / 连通性自检：GeminiClient.probe + refreshCloudClients(probeCloud) + hub:refresh-cloud({probe}) + 按钮交互。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { GeminiClient } = require("../../../src/main/geminiClient");
const { refreshCloudClients } = require("../../../src/main/hubCloudStatus");
const { setupHub, disposeHub } = require("../../../src/main/hubBootstrap");
const hub = require("../../../src/hub/hub.js");
const H = require("../helpers/lightcompassHub");

const eq = assert.strictEqual;
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const KEY = "sk-PROBEKEY0123456789abcdef";
const okRes = () => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
});
const abortErr = () => {
  const e = new Error("aborted");
  e.name = "AbortError";
  return e;
};

async function testProbeClient() {
  // 未配置：直接返回 not_configured，不记录 lastStatus
  const c0 = new GeminiClient({ apiKey: "", model: "gemini-x" });
  const r0 = await c0.probe();
  assert.deepStrictEqual(r0, {
    ok: false,
    status: "not_configured",
    error: "missing_key",
    latencyMs: 0,
    model: "gemini-x",
    engine: "gemini",
  });
  eq(c0.lastStatus, null);

  // 自定义 OpenAI 兼容 URL 成功：返回 ok/latencyMs 并更新 lastStatus
  const seen = [];
  const c1 = new GeminiClient({
    apiKey: KEY,
    model: "deepseek-chat",
    url: "https://api.deepseek.com/v1",
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return okRes();
    },
  });
  const r1 = await c1.probe();
  eq(r1.ok, true);
  eq(r1.status, "ready");
  assert(Number.isFinite(r1.latencyMs) && r1.latencyMs >= 0, "latencyMs must be a number");
  eq(r1.model, "deepseek-chat");
  eq(r1.engine, "gemini");
  eq(seen[0].url, "https://api.deepseek.com/v1/chat/completions");
  eq(seen[0].init.headers.Authorization, `Bearer ${KEY}`);
  eq(JSON.parse(seen[0].init.body).messages[0].content, '仅输出JSON：{"ok":true}');
  eq(c1.getStatus().lastStatus.ok, true);
  eq(c1.getStatus().lastStatus.status, "ready");
  eq(c1.getStatus().lastStatus.model, "deepseek-chat");
  assert(c1.getStatus().lastStatus.latencyMs >= 0 && Boolean(c1.getStatus().lastStatus.at), "lastStatus latency/at");

  // HTTP 401 -> auth_error，且结果/状态中不泄露密钥
  const c2 = new GeminiClient({ apiKey: KEY, fetchImpl: async () => ({ ok: false, status: 401 }) });
  const r2 = await c2.probe();
  eq(r2.ok, false);
  eq(r2.status, "auth_error");
  eq(r2.error, "HTTP 401");
  const dump = JSON.stringify(r2) + JSON.stringify(c2.getStatus());
  assert(!dump.includes(KEY), "API key must be redacted in 401 result/status");
  eq(c2.getStatus().lastStatus.status, "auth_error");

  // 网络错误信息带密钥 -> offline 且脱敏
  const c2b = new GeminiClient({
    apiKey: KEY,
    fetchImpl: async () => {
      throw new Error(`boom ${KEY}`);
    },
  });
  const r2b = await c2b.probe();
  eq(r2b.ok, false);
  eq(r2b.status, "offline");
  assert(!String(r2b.error).includes(KEY) && String(r2b.error).includes("***"), "network error must be redacted");
  assert(!JSON.stringify(c2b.getStatus()).includes(KEY), "lastStatus must be redacted");

  // 超时 -> timeout，错误含超时阈值
  const c3 = new GeminiClient({
    apiKey: KEY,
    fetchImpl: async (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(abortErr()));
      }),
  });
  const r3 = await c3.probe({ timeoutMs: 30 });
  eq(r3.ok, false);
  eq(r3.status, "timeout");
  assert(String(r3.error).includes("30ms"), "timeout error mentions limit");
  eq(c3.getStatus().lastStatus.status, "timeout");
}

async function testProbeDetached() {
  const calls = [];
  const c = new GeminiClient({
    apiKey: KEY,
    model: "gemini-x",
    fetchImpl: (_url, init) => {
      calls.push(init);
      const idx = calls.length;
      return new Promise((resolve, reject) => {
        setTimeout(() => resolve(okRes()), idx === 1 ? 60 : 5);
        init.signal.addEventListener("abort", () => reject(abortErr()));
      });
    },
  });
  const adviceP = c.generateCoachAdvice("x", null, { parseFn: () => ({ advice: "keep" }) });
  await wait(5);
  eq(calls.length, 1, "coach advice request should be in flight");
  const probeRes = await c.probe();
  eq(probeRes.ok, true);
  eq(probeRes.status, "ready");
  eq(calls.length, 2, "probe issued its own request");
  eq(calls[0].signal.aborted, false, "probe must not abort in-flight generateCoachAdvice");
  assert(calls[1].signal !== calls[0].signal, "probe uses a detached controller");
  const adv = await adviceP;
  eq(adv.ok, true, "in-flight coach advice must still succeed");
  eq(adv.status, "ready");
  assert(adv.advice && adv.advice.advice === "keep", "advice payload intact");
  eq(c._activeController, null, "detached probe leaves _activeController untouched");
}

async function testRefreshProbe() {
  let probeCalls = 0;
  const state = {
    cloudClient: {
      configured: true,
      model: "gemini-x",
      probe: async () => {
        probeCalls += 1;
        return { ok: true, status: "ready", latencyMs: 42, model: "gemini-x", engine: "gemini" };
      },
      getStatus: () => ({ configured: true, model: "gemini-x", lastStatus: null }),
    },
  };
  const d = await refreshCloudClients(state, { force: false, flushBlunders: true });
  eq(probeCalls, 0, "default refresh must not call probe");
  eq(d.results.geminiProbe, null);
  assert(Object.prototype.hasOwnProperty.call(d.results, "geminiProbe"), "results.geminiProbe key present");

  const r = await refreshCloudClients(state, { force: false, flushBlunders: true, probeCloud: true });
  eq(probeCalls, 1, "probeCloud triggers probe once");
  eq(r.ok, true);
  eq(r.results.geminiProbe.ok, true);
  eq(r.results.geminiProbe.status, "ready");
  eq(r.results.geminiProbe.latencyMs, 42);
  eq(r.results.geminiProbe.model, "gemini-x");
}

async function testIpcProbe() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-probe-"));
  try {
    const h = {};
    let probes = 0;
    const state = {
      cloudClient: {
        configured: true,
        model: "gemini-x",
        apiKey: KEY,
        probe: async () => {
          probes += 1;
          return { ok: true, status: "ready", latencyMs: 18, model: "gemini-x", engine: "gemini" };
        },
        getStatus: () => ({ configured: true, model: "gemini-x", lastStatus: null }),
      },
    };
    const hb = setupHub({
      app: null,
      ipcMain: { handle: (ch, fn) => { h[ch] = fn; } },
      state,
      userDataDir: tmp,
      smokeTest: true,
    });
    eq(Object.keys(h).length, 15, "IPC channel count must stay 15");
    eq(typeof h["hub:refresh-cloud"], "function");

    const plain = await h["hub:refresh-cloud"](null, { force: false });
    eq(plain.ok, true);
    eq(plain.results.geminiProbe, null);
    eq(probes, 0, "no probe flag keeps legacy behavior");

    const noArg = await h["hub:refresh-cloud"]();
    eq(noArg.ok, true);
    eq(probes, 0, "no args keeps legacy behavior");

    const forced = await h["hub:refresh-cloud"](null, { force: true });
    eq(forced.ok, true);
    eq(probes, 0, "force-only keeps legacy behavior");

    const r = await h["hub:refresh-cloud"](null, { probe: true });
    eq(r.ok, true);
    eq(probes, 1, "probe:true triggers cloudClient.probe");
    eq(r.results.geminiProbe.ok, true);
    eq(r.results.geminiProbe.latencyMs, 18);
    eq(r.status.cloud.gemini.configured, true);
    assert(hb && typeof hb.dispose === "function");
    disposeHub(state);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testHubButton() {
  const { m, doc } = H.D();
  const calls = [];
  const baseStatus = { logs: { listening: true }, api: { configured: true, model: "gemini-x" } };
  let probeResp = {
    ok: true,
    status: baseStatus,
    results: { geminiProbe: { ok: true, latencyMs: 66, model: "gemini-x" } },
  };
  const bridge = {
    getStatus: async () => baseStatus,
    listHistory: async () => ({ ok: true, entries: [] }),
    refreshCloud: async (opts) => {
      calls.push(opts);
      await wait(5);
      return probeResp;
    },
  };
  hub.createHubApp({ doc, bridge });
  await wait(10);
  assert(m.cloudProbeBtn, "cloudProbeBtn must exist in hub.html");
  m.cloudProbeBtn.click();
  eq(m.cloudProbeBtn.disabled, true, "button disabled while probing");
  eq(m.apiStatus.textContent, "正在测速…");
  await wait(20);
  eq(m.cloudProbeBtn.disabled, false, "button restored after probe");
  eq(calls.length, 1);
  eq(calls[0].force, false);
  eq(calls[0].probe, true);
  eq(m.apiStatus.textContent, "连通正常 · 66ms · gemini-x");

  probeResp = {
    ok: true,
    status: baseStatus,
    results: { geminiProbe: { ok: false, status: "auth_error", error: "HTTP 401" } },
  };
  m.cloudProbeBtn.click();
  await wait(20);
  eq(m.cloudProbeBtn.disabled, false);
  eq(m.apiStatus.textContent, "测速失败：auth_error (HTTP 401)");
}

module.exports = async function section152() {
  console.log("\n=== 152. Hub 云端一键测速 / 连通性自检回归 ===");
  await testProbeClient();
  await testProbeDetached();
  await testRefreshProbe();
  await testIpcProbe();
  await testHubButton();
  console.log("  [PASS] probe 未配置/自定义端点/401脱敏/超时 + detached 不掐断对局请求 + probeCloud/IPC/按钮 全部通过");
};
