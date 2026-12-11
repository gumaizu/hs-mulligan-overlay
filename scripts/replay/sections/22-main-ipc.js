"use strict";

const fs = require("fs");
const path = require("path");
const { assert, mkSpy } = require("../helpers");
const { registerIpcHandlers } = require("../../../src/main/ipcHandlers");

/**
 * 22. D50 IPC 路由模块：渲染层 → 主进程的全部通道。
 *
 * 这块原来长在 `main.js` 里 180 行，与启动流程混在一起。拆出来后可以用一个假的
 * `ipcMain` 把每条通道单独打一遍——包括那些平时点不到的错误分支（取消选目录、
 * 非法外链、非白名单配置键）。
 */

const MAIN_DIR = path.join(__dirname, "../../../src/main");

function testElectronFree() {
  const src = fs.readFileSync(path.join(MAIN_DIR, "ipcHandlers.js"), "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(src), "ipcHandlers.js 不应 require electron");
  assert(!/\bnew\s+BrowserWindow\b/.test(src), "ipcHandlers.js 不应直接构造 BrowserWindow");
  assert(!/\bfrom\s+["']electron["']/.test(src), "ipcHandlers.js 不应 import electron");
}

function mkIpc(over = {}) {
  const spy = mkSpy();
  const handlers = {};
  const ipcMain = {
    handle(channel, fn) {
      assert(!handlers[channel], `通道重复注册：${channel}`);
      handlers[channel] = fn;
    },
  };
  const cfg = Object.assign(
    { pinned: false, trackerLocked: false, showPlayerTracker: true, showOpponentTracker: true },
    over.cfg || {}
  );
  const state = {
    windowManager: {
      win: {},
      setMode: spy.fn("setMode"),
      getMode: () => "mini",
      setExpandedHeight: spy.fn("setExpandedHeight"),
      hide: spy.fn("hide"),
      setTrackerContentHeight: spy.fn("setTrackerContentHeight"),
      setTrackerLocked: spy.fn("setTrackerLocked"),
      setTrackerSideVisible: spy.fn("setTrackerSideVisible"),
      send: spy.fn("send"),
      sendTrackerSide: spy.fn("sendTrackerSide"),
    },
    configStore: { get: (k) => cfg[k], set: spy.fn("configSet") },
    matchHistory: {
      getStats: () => ({ games: 1 }),
      deleteMatch: spy.fn("deleteMatch"),
      clearToday: spy.fn("clearToday"),
      clearAll: spy.fn("clearAll"),
    },
    coachController: {
      requestManual: () => Promise.resolve({ ok: true }),
      syncConfig: () => ({ enabled: true }),
      getState: () => ({ status: "idle" }),
    },
    ollamaClient: { checkHealth: () => Promise.resolve({ ok: true }) },
    watcher: { setLogsDir: spy.fn("powerSetDir") },
    decksWatcher: { setLogsDir: spy.fn("decksSetDir") },
    logConfigPath: undefined,
    logConfigStatus: null,
    _refreshTrayMenu: spy.fn("refreshTrayMenu"),
  };
  const ctx = {
    ipcMain,
    dialog: {
      showOpenDialog: () => Promise.resolve(over.dialogResult || { canceled: true, filePaths: [] }),
    },
    shell: { openExternal: spy.fn("openExternal") },
    state,
    buildRendererState: () => ({ mode: "mini" }),
    buildTrackerState: () => ({ active: true }),
    selectDeckByCode: spy.fn("selectDeckByCode"),
    loadOnlineData: () => {
      spy.fn("loadOnlineData")();
      return Promise.resolve();
    },
    inspectLogConfig: () => ({ exists: true }),
    ensurePowerLogConfig: () => ({ status: { exists: true } }),
    locateLogsDir: () => ({ logsDir: "D:/Logs" }),
    pushStateToRenderer: spy.fn("pushStateToRenderer"),
    flushTrackerPush: spy.fn("flushTrackerPush"),
  };
  registerIpcHandlers(ctx);
  return { handlers, spy, state };
}

module.exports = async function testMainIpc() {
  console.log("\n=== 22. D50 IPC 路由（通道清单与输入校验）断言 ===");
  testElectronFree();

  // 1) 通道清单：preload 暴露的每个 API 都要有主进程实现，且不多不少
  {
    const { handlers } = mkIpc();
    const expect = [
      "overlay:get-state",
      "overlay:select-deck",
      "overlay:refresh-data",
      "overlay:inspect-log-config",
      "overlay:fix-log-config",
      "overlay:choose-logs-dir",
      "overlay:set-mode",
      "overlay:toggle-pin",
      "overlay:set-height",
      "overlay:hide",
      "overlay:open-external",
      "stats:get",
      "ai-coach:request",
      "ai-coach:update-config",
      "ai-coach:check",
      "stats:delete",
      "stats:clear-today",
      "stats:clear-all",
      "tracker:get-state",
      "tracker:set-height",
      "tracker:toggle-lock",
      "tracker:hide-side",
    ];
    for (const ch of expect) assert(typeof handlers[ch] === "function", `缺少通道 ${ch}`);
    assert(Object.keys(handlers).length === expect.length, "通道数量应与清单一致（无多余注册）");
  }

  // 2) 状态投影通道 + 无返回值通道不抛
  {
    const { handlers } = mkIpc();
    assert(handlers["overlay:get-state"]().mode === "mini", "get-state 应返回投影结果");
    assert(handlers["tracker:get-state"]().active === true, "tracker:get-state 应返回记牌器投影");
    handlers["overlay:set-height"](null, 420);
    handlers["overlay:hide"]();
  }

  // 3) 外链只放行 http/https（渲染层输入一律不可信）
  {
    const { handlers, spy } = mkIpc();
    handlers["overlay:open-external"](null, "https://example.com/a");
    handlers["overlay:open-external"](null, "http://example.com");
    assert(spy.count("openExternal") === 2, "http/https 应放行");
    handlers["overlay:open-external"](null, "file:///C:/Windows/System32/cmd.exe");
    handlers["overlay:open-external"](null, "javascript:alert(1)");
    handlers["overlay:open-external"](null, 123);
    assert(spy.count("openExternal") === 2, "file/javascript/非字符串必须拦下");
  }

  // 4) 选卡组 / 拉数据：带 isManual / force，并把最新状态回给渲染层
  {
    const { handlers, spy } = mkIpc();
    const got = await handlers["overlay:select-deck"](null, "AAE");
    assert(spy.count("selectDeckByCode") === 1, "应切卡组");
    assert(spy.calls.selectDeckByCode[0][1].isManual === true, "手动切卡组要标 isManual");
    assert(got.mode === "mini", "应返回最新状态");
    await handlers["overlay:refresh-data"]();
    assert(spy.count("loadOnlineData") === 1, "应重新拉数据");
  }

  // 5) 窗口控制
  {
    const { handlers, spy, state } = mkIpc();
    assert(handlers["overlay:set-mode"](null, "expanded") === "mini", "set-mode 应回传当前模式");
    assert(spy.calls.setMode[0][1].inactive === false, "手动切模式不能标 inactive");
    assert(handlers["overlay:toggle-pin"]() === true, "toggle-pin 应翻转并返回新值");
    assert(spy.calls.configSet[0][0].pinned === true, "应写入配置");
    state.configStore.get = () => true;
    assert(handlers["overlay:toggle-pin"]() === false, "再点一次应翻回去");
  }

  // 6) 教练配置：只认白名单字段（渲染层可能被注入多余键）
  {
    const { handlers, spy } = mkIpc();
    const res = handlers["ai-coach:update-config"](null, {
      enabled: true,
      autoTrigger: false,
      url: "  http://127.0.0.1:11434  ",
      model: " qwen2.5:7b ",
      evilKey: "x",
      aiCoachEnabled: "not-bool",
    });
    const clean = spy.calls.configSet[0][0];
    assert(clean.aiCoachEnabled === true, "布尔字段要收");
    assert(clean.aiCoachUrl === "http://127.0.0.1:11434", "url 要 trim");
    assert(clean.aiCoachModel === "qwen2.5:7b", "model 要 trim");
    assert(!("evilKey" in clean), "白名单外的键必须丢弃");
    assert(res && res.enabled === true, "应回传教练状态");
  }

  // 7) 记牌窗：锁 / 隐藏侧 / 高度
  {
    const { handlers, spy } = mkIpc();
    assert(handlers["tracker:toggle-lock"]() === true, "toggle-lock 应翻转");
    assert(spy.count("setTrackerLocked") === 1, "应下发锁状态");
    assert(spy.count("refreshTrayMenu") === 1, "托盘菜单要刷新");
    handlers["tracker:hide-side"](null, "opponent");
    assert(spy.calls.configSet.some(([v]) => v.showOpponentTracker === false), "应关掉对手侧");
    assert(spy.count("setTrackerSideVisible") === 1, "应通知窗口管理器");
    handlers["tracker:set-height"](null, { side: "player", height: 300 });
    assert(spy.count("setTrackerContentHeight") === 1, "应下发内容高度");
    handlers["tracker:set-height"](null, null);
    assert(spy.count("setTrackerContentHeight") === 1, "非法载荷要静默忽略");
  }

  // 8) 胜负统计（D69 起不再有偏差通道）
  {
    const { handlers, spy } = mkIpc();
    assert(handlers["stats:get"]().games === 1, "stats:get 应返回统计");
    handlers["stats:delete"](null, "id-1");
    handlers["stats:clear-today"]();
    handlers["stats:clear-all"]();
    assert(
      spy.count("deleteMatch") === 1 && spy.count("clearToday") === 1 && spy.count("clearAll") === 1,
      "三种清理都要走"
    );
    assert(spy.count("pushStateToRenderer") === 3, "清理后都要刷 UI");
  }

  // 9) 选目录：取消不落配置；确认时两只 watcher 都要换目录
  {
    const canceled = mkIpc();
    const r1 = await canceled.handlers["overlay:choose-logs-dir"]();
    assert(r1.canceled === true, "取消应回 canceled");
    assert(canceled.spy.count("configSet") === 0, "取消不该写配置");

    const ok = mkIpc({ dialogResult: { canceled: false, filePaths: ["D:/Games/HS"] } });
    const r2 = await ok.handlers["overlay:choose-logs-dir"]();
    assert(r2.canceled === false && r2.logsDir === "D:/Logs", "应回定位到的 Logs 目录");
    assert(ok.spy.count("powerSetDir") === 1, "Power.log watcher 要换目录");
    assert(ok.spy.count("decksSetDir") === 1, "Decks.log watcher 也要换（漏了会认不出卡组）");
  }

  // 11) 日志配置：读取与修复都要回写 state 并刷 UI
  {
    const { handlers, spy, state } = mkIpc();
    assert(handlers["overlay:inspect-log-config"]().exists === true, "应回 log.config 现状");
    assert(state.logConfigStatus.exists === true, "应写回 state");
    handlers["overlay:fix-log-config"]();
    assert(spy.count("pushStateToRenderer") === 2, "读取与修复都要刷 UI");
  }

  // 12) 托盘菜单（D72 精简）：只读源码文本，tray.js 要 Electron 才能跑。
  // 守两件事：删掉的项不许回来，五个核心项不许丢。
  {
    const tray = fs.readFileSync(path.join(MAIN_DIR, "tray.js"), "utf8");
    for (const gone of ["openExternal", "SITE_ORIGIN", "展开选牌面板", "收起为迷你条", "打开 hs-mulligan"]) {
      assert(!tray.includes(gone), `托盘不该再有「${gone}」`);
    }
    for (const keep of ["显示 / 隐藏悬浮窗", "切换记牌器显隐", "锁定记牌器位置", "刷新线上留牌数据", "退出悬浮窗"]) {
      assert(tray.includes(keep), `托盘核心项「${keep}」不许丢`);
    }
    const main = fs.readFileSync(path.join(MAIN_DIR, "main.js"), "utf8");
    const call = main.slice(main.indexOf("setupTray(state, {"));
    const args = call.slice(0, call.indexOf("});"));
    assert(!/\bshell,/.test(args) && !/\bSITE_ORIGIN,/.test(args), "托盘不该再收到 shell / SITE_ORIGIN");
  }

  console.log("  [PASS] 零 Electron 依赖 + 22 条通道清单一致 + 外链/配置白名单/目录切换校验 + 托盘精简");
};
