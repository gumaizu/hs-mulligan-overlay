"use strict";

/**
 * 187. IPC 目录同步、退局清残留、并发测速与渲染层/Hub 防残留回归：
 *   1) panel:choose-logs-dir 父窗口已销毁防崩 + 三路 Watcher / sceneSync / logsDir 同步切换；
 *   2) game:end / game:over 取消 280ms coachUpdateGate + 清 mulliganAi + 退局阻断旧局 overlayIntel；
 *   3) 后台云端刷新在途时点「测速」补跑 probe，不误报失败；
 *   4) intelStrip / slotStrip / tracker / hub 收到空载荷、退局或异步 reject 时无残留、不锁死。
 */

const vm = require("vm");
const { assert, fs, path, mkEmitter, mkSpy } = require("../helpers");
const { registerIpcHandlers } = require("../../../src/main/ipcHandlers");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const { attachLiveIntelToTracker } = require("../../../src/main/mainHelpers");
const { refreshCloudClients } = require("../../../src/main/hubCloudStatus");
const hub = require("../../../src/hub/hub.js");
const H = require("../helpers/lightcompassHub");

const ROOT = path.join(__dirname, "../../..");
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function testIpcExitCleanupAndCloudProbeRace() {
  // 1) choose-logs-dir：player 窗口已销毁不传坏句柄；三路 watcher + sceneSync + logsDir 同步切换
  {
    const handlers = {};
    const spy = mkSpy();
    let dialogFirstArg = "unset";
    const state = {
      windowManager: {
        trackerWins: {
          player: { isDestroyed: () => true },
        },
      },
      configStore: { get: () => null, set: spy.fn("cfgSet") },
      watcher: { setLogsDir: spy.fn("powerDir") },
      decksWatcher: { setLogsDir: spy.fn("decksDir") },
      loadingWatcher: { setLogsDir: spy.fn("loadingDir") },
      sceneSync: { reset: spy.fn("sceneReset") },
      bootLogs: { found: false, logsDir: null },
      logsLocator: { found: false, logsDir: null },
    };
    registerIpcHandlers({
      ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
      dialog: {
        showOpenDialog: (a) => {
          dialogFirstArg = a;
          return Promise.resolve({ canceled: false, filePaths: ["E:/Hearthstone/Logs"] });
        },
      },
      state,
      buildPanelState: () => ({}),
      buildTrackerState: () => ({}),
      selectDeckByCode: () => {},
      loadOnlineData: async () => {},
      inspectLogConfig: () => ({}),
      ensurePowerLogConfig: () => ({ status: {} }),
      locateLogsDir: (p) => ({ logsDir: p }),
      pushPanelState: spy.fn("pushPanel"),
      flushTrackerPush: () => {},
    });
    const res = await handlers["panel:choose-logs-dir"]();
    assert.strictEqual(res.logsDir, "E:/Hearthstone/Logs");
    assert(dialogFirstArg && dialogFirstArg.properties, "父窗口已销毁时不得把坏 BrowserWindow 传给 showOpenDialog");
    assert.strictEqual(spy.count("powerDir"), 1);
    assert.strictEqual(spy.count("decksDir"), 1);
    assert.strictEqual(spy.count("loadingDir"), 1, "LoadingScreen.log watcher 也必须同步切换目录");
    assert.strictEqual(spy.count("sceneReset"), 1, "切换目录应重置旧场景状态");
    assert.strictEqual(state.logsDir, "E:/Hearthstone/Logs");
    assert.strictEqual(state.bootLogs.logsDir, "E:/Hearthstone/Logs");
  }

  // 2) game:end / game:over 取消 280ms coachUpdateGate + 清 mulliganAi + 退局不推旧局 overlayIntel
  {
    const spy = mkSpy();
    const state = {
      parser: mkEmitter(),
      decksParser: mkEmitter(),
      trackerEngine: {
        setInitialDeckFromCode: () => {},
        buildSnapshot: () => ({ active: false, phase: "IDLE", player: { cards: [] }, opponent: {} }),
      },
      configStore: { get: () => true, getAll: () => ({}) },
      windowManager: {
        setMatchActive: spy.fn("setMatchActive"),
        showTrackers: () => {},
        hideTrackers: spy.fn("hideTrackers"),
        hideSlotStrip: spy.fn("hideSlotStrip"),
        sendTracker: spy.fn("sendTracker"),
        sendTrackerSide: () => {},
      },
      coachController: { reset: spy.fn("coachReset"), getState: () => ({ status: "idle" }) },
      coachUpdateGate: { cancel: spy.fn("gateCancel"), push: () => {} },
      mulliganAi: { keep: [true] },
      arenaDraftStrip: { kind: "arenaDraft", slots: [] },
      gameSeq: 1,
    };
    state.parser.getBoardState = () => ({ active: false });
    state.parser.getTrackerInput = () => ({ phase: "IDLE" });

    attachLiveIntelToTracker(state.windowManager, {
      getSnapshot: () => ({ oppSecrets: [{ id: 1 }], oppHand: { handCount: 4, slots: [] } }),
    });
    const push = createTrackerPush({
      state,
      CLASS_COLORS: {},
      buildTacticalState: () => ({ active: false }),
      withPosture: (t) => t,
      resolvePlaybookHint: () => "",
      intel: () => ({ oppSecrets: [{ id: 1 }], oppHand: { handCount: 4, slots: [] } }),
    });
    setupParserEvents({
      state,
      applyDecksLogMatch: async () => {},
      flushTrackerPush: push.flushTrackerPush,
      scheduleTrackerPush: push.scheduleTrackerPush,
      recomputeMulliganAdvice: () => {},
      syncSlotStrip: () => {},
      pushPanelState: () => {},
      maybeApplyPowerFallback: async () => {},
      buildTrackerState: push.buildTrackerState,
      buildTacticalState: () => ({ active: false }),
    });

    state.parser.emit("game:end", { result: "win", turns: 7 });
    assert.strictEqual(spy.count("gateCancel") >= 1, true, "game:end 必须取消排队的 280ms 教练尾门控");
    assert.strictEqual(state.mulliganAi, null, "game:end 必须清空上一局留牌 AI 结论");
    assert.strictEqual(state.arenaDraftStrip, null);
    const lastPushed = spy.calls.sendTracker[spy.calls.sendTracker.length - 1][1];
    assert.strictEqual(lastPushed.overlayIntel, null, "退局后 active=false 不得继续推送上一局对手情报");

    state.mulliganAi = { keep: [false] };
    state.parser.emit("game:over");
    assert.strictEqual(state.mulliganAi, null, "game:over 也应清空残留 mulliganAi");
    assert.strictEqual(spy.count("hideSlotStrip"), 1, "game:over 应收起残留贴牌条");
  }

  // 3) 云端并发刷新 + 测速：后台非测速刷新在途时点「测速」，仍须补跑 probe
  {
    let releaseFeed = null;
    let probeCount = 0;
    const state = {
      metaFeedClient: {
        load: () =>
          new Promise((r) => {
            releaseFeed = r;
          }),
      },
      cloudClient: {
        configured: true,
        model: "gemini-test",
        probe: async () => {
          probeCount += 1;
          return { ok: true, status: "ready", latencyMs: 33, model: "gemini-test" };
        },
        getStatus: () => ({ configured: true, model: "gemini-test", lastStatus: null }),
      },
    };
    const bgTask = refreshCloudClients(state, { force: false, probeCloud: false });
    await wait(10);
    const probeTask = refreshCloudClients(state, { force: false, probeCloud: true });
    releaseFeed({ ok: true });
    const [, probeRes] = await Promise.all([bgTask, probeTask]);
    assert.strictEqual(probeCount, 1, "并发测速请求不得被在途普通刷新吞掉");
    assert.strictEqual(probeRes.results.geminiProbe && probeRes.results.geminiProbe.ok, true);
    assert.strictEqual(state._hubCloudRefreshing, false, "刷新标志必须在 finally 归位");
  }
}

async function testRendererAndHubResilience() {
  // 1) intelStrip.js：收到 active:false 或空载荷必须立即隐藏旧情报 DOM
  {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/intelStrip.js"), "utf8");
    const el = { hidden: true, innerHTML: "" };
    const listeners = [];
    const sandbox = {
      module: { exports: {} },
      exports: {},
      document: { getElementById: (id) => (id === "oppIntelStrip" ? el : null) },
      URLSearchParams,
      location: { search: "?side=opponent" },
      hsOverlay: { onTrackerState: (fn) => listeners.push(fn) },
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(src, sandbox, { filename: "intelStrip.js" });
    listeners[0]({
      active: true,
      overlayIntel: {
        oppSecrets: [],
        oppHand: {
          handCount: 1,
          slots: [{ entityId: 1, zonePosition: 1, badge: "[留]", origin: "MULLIGAN_KEPT" }],
        },
      },
    });
    assert.strictEqual(el.hidden, false);
    listeners[0]({
      active: false,
      overlayIntel: {
        oppSecrets: [],
        oppHand: {
          handCount: 1,
          slots: [{ entityId: 1, zonePosition: 1, badge: "[留]", origin: "MULLIGAN_KEPT" }],
        },
      },
    });
    assert.strictEqual(el.hidden, true, "对局结束 active=false 时必须隐藏旧对手情报条");
    assert.strictEqual(el.innerHTML, "");
  }

  // 2) slotStrip.js：收到空 cuts / 空 steps / 空 items 时必须清掉残留模式 class
  {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/slotStrip.js"), "utf8");
    const classes = new Set();
    const stripEl = {
      innerHTML: "",
      classList: {
        toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    };
    let onData = null;
    const sandbox = {
      document: { getElementById: (id) => (id === "strip" ? stripEl : null) },
      hsOverlay: { onSlotStrip: (fn) => { onData = fn; } },
      addEventListener: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(src, sandbox, { filename: "slotStrip.js" });
    onData({
      kind: "arenaCut",
      source: "memory",
      totalCards: 35,
      cuts: [{ rank: 1, name: "测试牌", tier: "D", score: 40 }],
    });
    assert.strictEqual(classes.has("cut-mode"), true);
    onData({ kind: "arenaCut", cuts: [] });
    assert.strictEqual(classes.has("cut-mode"), false, "空 cuts 载荷必须清掉 cut-mode 类名防空框残留");
    assert.strictEqual(stripEl.innerHTML, "");
  }

  // 3) tracker.js：图片 error 监听去重标记 + 退局清空对手各栏 DOM
  {
    const trackerSrc = fs.readFileSync(path.join(ROOT, "src/renderer/tracker.js"), "utf8");
    assert(trackerSrc.includes("img.dataset.errBound"), "tracker.js 必须对 img.row-art 监听去重");
    assert(trackerSrc.includes('els.oppThreatsBody.innerHTML = ""'), "退局/无威胁时必须清空 oppThreatsBody 旧 DOM");
  }

  // 4) hub.js：IPC Promise 异步 reject 时按钮不锁死在 disabled=true
  {
    const { m, doc } = H.D();
    hub.createHubApp({
      doc,
      bridge: {
        getStatus: async () => ({ logs: { listening: true }, api: { configured: true, model: "g" } }),
        listHistory: async () => ({ ok: true, entries: [] }),
        refreshCloud: () => Promise.reject(new Error("ipc disconnected")),
      },
    });
    await wait(15);
    m.cloudProbeBtn.click();
    m.cloudRefreshBtn.click();
    await wait(20);
    assert.strictEqual(m.cloudProbeBtn.disabled, false, "测速 IPC reject 后按钮必须恢复可点");
    assert.strictEqual(m.cloudRefreshBtn.disabled, false, "刷新云端 IPC reject 后按钮必须恢复可点");
  }
}

module.exports = async function testIpcAndRendererStabilityAudit() {
  console.log("\n=== 187. IPC 目录同步/退局清残留/并发测速与渲染层防残留回归 ===");
  await testIpcExitCleanupAndCloudProbeRace();
  await testRendererAndHubResilience();
  console.log("  [PASS] 切目录三路同步 + 退局清残留 + 并发测速补跑 + 渲染层与Hub防残留不锁死");
};
