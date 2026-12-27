"use strict";

/**
 * 186. src/main/ 进程、扫描竞态、多屏 DPI 与窗口边界稳定性回归：
 *   1) 子进程/定时器退出清理、前台最小化判定与管道断流防护；
 *   2) 竞技场扫描世代令牌防串场、取消后解锁重扫与多屏混搭 DPI 换算；
 *   3) 副屏拔插/缩放热改重夹取、NaN 越界拦截与窗口已销毁 IPC/setBounds 防崩。
 */

const { EventEmitter } = require("events");
const { assert, fs, path } = require("../helpers");
const {
  buildForegroundScript,
  createHearthstoneForegroundProbe,
} = require("../../../src/main/overlayVisibilityGuard");
const {
  clampTrackerBounds,
  sanitizeSlotBounds,
} = require("../../../src/main/windowBounds");
const { clampFrameToBounds } = require("../../../src/core/choiceSlots");
const {
  toggleArenaDraftScan,
  runDraftScanOnce,
  clearArenaDraftState,
} = require("../../../src/main/arenaDraftOcr");
const {
  buildPowerShellOcrScript,
  computeScaledBounds,
} = require("../../../src/main/arenaDraftCapture");

const ROOT = path.join(__dirname, "../../..");
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function testProbePipeAndMinimizeGuard() {
  const script = buildForegroundScript(999, 250);
  assert(script.includes("IsIconic"), "前台探测脚本应检查最小化窗口 IsIconic");

  const stdout = new EventEmitter();
  stdout.setEncoding = () => {};
  let destroyed = false;
  stdout.destroy = () => {
    destroyed = true;
  };
  const proc = new EventEmitter();
  proc.stdout = stdout;
  proc.killed = false;
  proc.unref = () => {};
  proc.kill = () => {
    proc.killed = true;
  };

  const probe = createHearthstoneForegroundProbe({
    spawn: () => proc,
    parentPid: 1234,
    pollMs: 200,
  });
  probe.start();
  assert.doesNotThrow(() => stdout.emit("error", new Error("EPIPE")));
  stdout.emit("data", "1\n");
  assert.strictEqual(probe.current(), true);

  probe.stop();
  assert.strictEqual(destroyed, true, "stop 应主动销毁 stdout 管道");
  assert.strictEqual(proc.killed, true, "stop 应终止探测子进程");
  stdout.emit("data", "1\n");
  assert.strictEqual(probe.current(), false, "stop 后迟到管道数据不得翻转 current");

  const mainSrc = fs.readFileSync(path.join(ROOT, "src/main/main.js"), "utf8");
  assert(mainSrc.includes("windowManager.dispose()"), "will-quit 必须释放 windowManager 子进程与定时器");
  assert(mainSrc.includes("clearArenaDraftState(state)"), "will-quit 必须停掉竞技场轮询定时器");
  assert(mainSrc.includes("schedulePanelState.cancel()"), "pushPanelState / will-quit 必须取消排队节流帧");
}

async function testArenaScanRaceAndDpi() {
  // 1) 手动 F8 异步扫描中途开局 → 晚到结果必须作废，不得抢占局内贴牌条或启轮询
  {
    let releaseOcr = null;
    const st = { arenaDraftStrip: null, windowManager: { _overlayInMatch: false } };
    let syncCalls = 0;
    const scanPromise = toggleArenaDraftScan({
      state: st,
      syncSlotStrip: () => {
        syncCalls += 1;
      },
      readMemory: async () => ({ ok: false, reason: "no_mem" }),
      runOcr: () =>
        new Promise((resolve) => {
          releaseOcr = resolve;
        }),
      pollMs: 50,
      logCheckMs: 25,
    });
    await wait(15);
    assert.strictEqual(st._arenaDraftScanning, true, "扫描进行中应持锁");

    clearArenaDraftState(st);
    st.windowManager._overlayInMatch = true;
    assert.strictEqual(st._arenaDraftScanning, false, "取消后应立即释放扫描锁");

    releaseOcr(["列车机务工", "统一着装", "力敌万世"]);
    const res = await scanPromise;
    assert.strictEqual(res, null, "开局后晚到的扫描结果必须作废");
    assert.strictEqual(st.arenaDraftStrip, null, "不得在对局内写回旧 arenaDraftStrip");
    assert.strictEqual(st._arenaDraftWatchTimer || null, null, "作废扫描不得启动后台轮询定时器");
    assert.strictEqual(syncCalls, 0);
  }

  // 2) 旧扫描取消后立即重按 F8：旧扫描收尾不得误清新扫描的锁
  {
    let finishFirst = null;
    let finishSecond = null;
    const st = { arenaDraftStrip: null };
    const p1 = runDraftScanOnce({
      state: st,
      readMemory: () =>
        new Promise((r) => {
          finishFirst = r;
        }),
    });
    await wait(10);
    clearArenaDraftState(st);

    const p2 = runDraftScanOnce({
      state: st,
      readMemory: () =>
        new Promise((r) => {
          finishSecond = r;
        }),
    });
    await wait(10);
    assert.strictEqual(st._arenaDraftScanning, true, "第二次扫描应重新持锁");

    finishFirst({ ok: true, choices: ["WW_826", "TIME_890", "VAC_324"], deckCardIds: [], redraftCardIds: [] });
    await p1;
    assert.strictEqual(st._arenaDraftScanning, true, "旧扫描收尾不得误清在途新扫描锁");
    assert.strictEqual(st.arenaDraftStrip, null, "旧扫描不得写状态");

    finishSecond({ ok: true, choices: ["WW_826", "TIME_890", "VAC_324"], deckCardIds: [], redraftCardIds: [] });
    const r2 = await p2;
    assert(r2 && r2.kind === "arenaDraft", "新扫描应正常产出选牌条");
    assert.strictEqual(st._arenaDraftScanning, false, "新扫描完成后正常解锁");
  }

  // 3) runOcr 抛异常不卡死锁 + 多屏混搭 DPI 换算
  {
    const st = { arenaDraftStrip: null };
    const r = await runDraftScanOnce({
      state: st,
      readMemory: async () => ({ ok: false }),
      runOcr: async () => {
        throw new Error("powershell failed");
      },
      runDeckOcr: async () => "",
    });
    assert.strictEqual(r, null);
    assert.strictEqual(st._arenaDraftScanning, false, "OCR 异常后必须释放 _arenaDraftScanning");

    const ps = buildPowerShellOcrScript({ x: -1920, y: 0, width: -10, height: 0 });
    assert(
      ps.includes("SetProcessDpiAwarenessContext") && ps.includes("SetProcessDPIAware"),
      "PowerShell 截屏前必须声明 DPI 感知，防止高缩放虚化偏移"
    );
    const mixedScreen = {
      getPrimaryDisplay: () => ({
        bounds: { x: 1280, y: 0, width: 1920, height: 1080 },
        scaleFactor: 1.0,
      }),
      dipToScreenRect: (_win, rect) => ({
        x: 1920,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      }),
    };
    const b = computeScaledBounds(mixedScreen);
    assert.strictEqual(b.x, 1920, "混搭 DPI 应优先走 dipToScreenRect 物理坐标");
    assert(b.width >= 64 && b.height >= 64);
  }
}

async function testMultiMonitorReclampAndDestroyedGuards() {
  const brokenScreen = { getPrimaryDisplay: () => null, getAllDisplays: () => [] };
  const c1 = clampTrackerBounds(brokenScreen, "player", 100, 200, 256, NaN);
  assert(Number.isFinite(c1.x) && Number.isFinite(c1.y) && Number.isFinite(c1.height), "NaN 高度不得污染夹取结果");

  const tinyScreen = {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 220, height: 260 } }),
    getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 220, height: 260 } }],
  };
  const c2 = clampTrackerBounds(tinyScreen, "player", null, null, 256, 420);
  assert.strictEqual(c2.x, 0, "窄工作区默认 X 不得变负数越左界");
  assert.strictEqual(c2.y + c2.height <= 260, true, "矮工作区默认 Y+H 不得越下界");
  assert.strictEqual(sanitizeSlotBounds({ x: 10, bottom: NaN, width: 100, maxHeight: 50 }), null);

  const narrow = clampFrameToBounds(
    { x: -50, bottom: 900, width: 1200, maxHeight: 800, slots: [] },
    { x: 0, y: 0, width: 800, height: 600 }
  );
  assert.strictEqual(narrow.width, 800);
  assert.strictEqual(narrow.maxHeight, 600);

  const electronPath = require.resolve("electron");
  const prevElectron = require.cache[electronPath];
  const wmPath = require.resolve("../../../src/main/windowManager");
  const prevWm = require.cache[wmPath];

  const screenEmitter = new EventEmitter();
  let displays = [
    { workArea: { x: 0, y: 0, width: 1920, height: 1080 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { workArea: { x: 1920, y: 0, width: 1920, height: 1080 }, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
  ];
  screenEmitter.getAllDisplays = () => displays;
  screenEmitter.getPrimaryDisplay = () => displays[0];

  class FakeWin extends EventEmitter {
    constructor(opts) {
      super();
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.destroyed = false;
      this.visible = false;
      this.loading = true;
      this.sent = [];
      this.wcEmitter = new EventEmitter();
      this.webContents = {
        on: (ev, fn) => this.wcEmitter.on(ev, fn),
        isLoading: () => this.loading,
        isDestroyed: () => this.destroyed,
        send: (ch, p) => {
          if (this.destroyed || this.throwOnSend) throw new Error("Object has been destroyed");
          this.sent.push([ch, p]);
        },
      };
    }
    loadFile() {}
    setTitle() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    show() { this.visible = true; }
    showInactive() { this.visible = true; }
    focus() {}
    hide() { this.visible = false; }
    isVisible() { return this.visible; }
    isDestroyed() { return this.destroyed; }
    getBounds() {
      if (this.destroyed) throw new Error("Object has been destroyed");
      return { ...this.bounds };
    }
    setBounds(b) {
      if (this.destroyed) throw new Error("Object has been destroyed");
      for (const k of ["x", "y", "width", "height"]) {
        if (!Number.isFinite(b[k])) throw new TypeError(`Invalid ${k}: ${b[k]}`);
      }
      this.bounds = { ...b };
    }
  }

  require.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: { BrowserWindow: FakeWin, screen: screenEmitter },
  };
  delete require.cache[wmPath];

  let wm = null;
  try {
    const { WindowManager } = require(wmPath);
    let displayChanges = 0;
    const cfg = {
      trackerLocked: false,
      showPlayerTracker: true,
      showOpponentTracker: true,
      playerTrackerBounds: { x: 2400, y: 120 },
      opponentTrackerBounds: { x: 20, y: 120 },
    };
    wm = new WindowManager({
      configStore: { getAll: () => ({ ...cfg }), set: (p) => Object.assign(cfg, p) },
      preloadPath: "preload.js",
      slotStripHtmlPath: "slotStrip.html",
      smokeTest: false,
      isHearthstoneForeground: () => true,
      foregroundPollMs: 60000,
      onDisplayChange: () => {
        displayChanges += 1;
      },
    });
    wm.createTrackers("tracker.html");
    const pWin = wm.trackerWins.player;
    assert.strictEqual(pWin.bounds.x, 2400, "副屏在线时应保留副屏坐标");

    wm.openPlayerPanel("setup");
    assert.strictEqual(pWin.sent.length, 0, "加载中不应丢弃直发");
    pWin.loading = false;
    pWin.wcEmitter.emit("did-finish-load");
    assert.strictEqual(pWin.sent.length, 1, "加载完成后应补发 panel:view");
    assert.strictEqual(pWin.sent[0][0], "panel:view");

    displays = [displays[0]];
    screenEmitter.emit("display-removed");
    assert(pWin.bounds.x <= 1920 - 256, `拔掉副屏后记牌窗应夹回主屏，实际 x=${pWin.bounds.x}`);
    assert.strictEqual(displayChanges, 1);

    wm.setMatchActive(true);
    await wm._visibilityGuard.refresh();
    assert.doesNotThrow(() => wm.showSlotStrip({ x: NaN, bottom: 100, width: 200, maxHeight: 50 }, { kind: "counter" }));
    pWin.throwOnSend = true;
    assert.doesNotThrow(() => wm.sendTracker("tracker:state", { active: true }));
    pWin.destroyed = true;
    assert.doesNotThrow(() => wm.setTrackerContentHeight("player", 500));

    wm.dispose();
    assert.strictEqual(screenEmitter.listenerCount("display-removed"), 0, "dispose 应解绑 screen 显示器监听");
    assert.strictEqual(wm._visibilityGuard.isStarted(), false, "dispose 应停止前台轮询守卫");
  } finally {
    if (wm) wm.dispose();
    delete require.cache[wmPath];
    if (prevWm) require.cache[wmPath] = prevWm;
    if (prevElectron) require.cache[electronPath] = prevElectron;
    else delete require.cache[electronPath];
  }
}

module.exports = async function testMainProcessStabilityAudit() {
  console.log("\n=== 186. 主进程子进程/切窗/竞态/多屏DPI稳定性深审回归 ===");
  testProbePipeAndMinimizeGuard();
  await testArenaScanRaceAndDpi();
  await testMultiMonitorReclampAndDestroyedGuards();
  console.log("  [PASS] 退出清子进程与管道防护 + 选牌扫描令牌防串场 + 多屏DPI与拔屏重夹取");
};
