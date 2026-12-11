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
 * 非白名单配置键）。
 *
 * D73：主悬浮窗下线后 `overlay:*` 整批通道删除，面板通道统一改 `panel:*`。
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
    { trackerLocked: false, showPlayerTracker: true, showOpponentTracker: true },
    over.cfg || {}
  );
  const state = {
    windowManager: {
      trackerWins: { player: {} },
      setTrackerContentHeight: spy.fn("setTrackerContentHeight"),
      setTrackerLocked: spy.fn("setTrackerLocked"),
      setTrackerSideVisible: spy.fn("setTrackerSideVisible"),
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
    state,
    buildPanelState: () => ({ selectedDeckCode: "AAE" }),
    buildTrackerState: () => ({ active: true }),
    selectDeckByCode: spy.fn("selectDeckByCode"),
    loadOnlineData: () => {
      spy.fn("loadOnlineData")();
      return Promise.resolve();
    },
    inspectLogConfig: () => ({ exists: true }),
    ensurePowerLogConfig: () => ({ status: { exists: true } }),
    locateLogsDir: () => ({ logsDir: "D:/Logs" }),
    pushPanelState: spy.fn("pushPanelState"),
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
      "panel:get-state",
      "panel:select-deck",
      "panel:refresh-data",
      "panel:inspect-log-config",
      "panel:fix-log-config",
      "panel:choose-logs-dir",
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
    // 主窗窗口控制整批消失
    for (const gone of ["overlay:set-mode", "overlay:toggle-pin", "overlay:set-height", "overlay:hide", "overlay:open-external"]) {
      assert(!handlers[gone], `主窗通道 ${gone} 应已删除`);
    }
  }

  // 2) 状态投影通道
  {
    const { handlers } = mkIpc();
    assert(handlers["panel:get-state"]().selectedDeckCode === "AAE", "get-state 应返回面板投影");
    assert(handlers["tracker:get-state"]().active === true, "tracker:get-state 应返回记牌器投影");
  }

  // 3) 选卡组 / 拉数据：带 isManual / force，并把最新状态回给渲染层
  {
    const { handlers, spy } = mkIpc();
    const got = await handlers["panel:select-deck"](null, "AAE");
    assert(spy.count("selectDeckByCode") === 1, "应切卡组");
    assert(spy.calls.selectDeckByCode[0][1].isManual === true, "手动切卡组要标 isManual");
    assert(got.selectedDeckCode === "AAE", "应返回最新面板状态");
    await handlers["panel:refresh-data"]();
    assert(spy.count("loadOnlineData") === 1, "应重新拉数据");
  }

  // 4) 教练配置：只认白名单字段（渲染层可能被注入多余键）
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
    assert(spy.count("sendTrackerSide") === 1, "教练态只发我方记牌窗");
    assert(spy.calls.sendTrackerSide[0][1] === "coach:state", "教练态通道应为 coach:state");
  }

  // 5) 记牌窗：锁 / 隐藏侧 / 高度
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

  // 6) 胜负统计（D69 起不再有偏差通道）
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
    assert(spy.count("pushPanelState") === 3, "清理后都要刷面板");
  }

  // 7) 选目录：取消不落配置；确认时两只 watcher 都要换目录
  {
    const canceled = mkIpc();
    const r1 = await canceled.handlers["panel:choose-logs-dir"]();
    assert(r1.canceled === true, "取消应回 canceled");
    assert(canceled.spy.count("configSet") === 0, "取消不该写配置");

    const ok = mkIpc({ dialogResult: { canceled: false, filePaths: ["D:/Games/HS"] } });
    const r2 = await ok.handlers["panel:choose-logs-dir"]();
    assert(r2.canceled === false && r2.logsDir === "D:/Logs", "应回定位到的 Logs 目录");
    assert(ok.spy.count("powerSetDir") === 1, "Power.log watcher 要换目录");
    assert(ok.spy.count("decksSetDir") === 1, "Decks.log watcher 也要换（漏了会认不出卡组）");
  }

  // 8) 日志配置：读取与修复都要回写 state 并刷面板
  {
    const { handlers, spy, state } = mkIpc();
    assert(handlers["panel:inspect-log-config"]().exists === true, "应回 log.config 现状");
    assert(state.logConfigStatus.exists === true, "应写回 state");
    handlers["panel:fix-log-config"]();
    assert(spy.count("pushPanelState") === 2, "读取与修复都要刷面板");
  }

  // 9) 托盘菜单（D72 精简 / D73 换「打开设置」）：只读源码文本，tray.js 要 Electron 才能跑。
  {
    const tray = fs.readFileSync(path.join(MAIN_DIR, "tray.js"), "utf8");
    for (const gone of ["openExternal", "SITE_ORIGIN", "展开选牌面板", "收起为迷你条", "打开 hs-mulligan", "显示 / 隐藏悬浮窗"]) {
      assert(!tray.includes(gone), `托盘不该再有「${gone}」`);
    }
    for (const keep of ["打开设置", "切换记牌器显隐", "锁定记牌器位置", "刷新线上留牌数据", "退出悬浮窗"]) {
      assert(tray.includes(keep), `托盘核心项「${keep}」不许丢`);
    }
    const main = fs.readFileSync(path.join(MAIN_DIR, "main.js"), "utf8");
    const call = main.slice(main.indexOf("setupTray(state, {"));
    const args = call.slice(0, call.indexOf("});"));
    assert(!/\bshell,/.test(args) && !/\bSITE_ORIGIN,/.test(args), "托盘不该再收到 shell / SITE_ORIGIN");
  }

  // 10) D73 主窗下线：preload 不再暴露窗口控制，main.js 不再建主窗
  {
    const preload = fs.readFileSync(path.join(MAIN_DIR, "preload.js"), "utf8");
    for (const gone of ["setMode", "togglePin", "setContentHeight", "hideWindow", "openExternal", "onState"]) {
      assert(!preload.includes(gone), `preload 不该再暴露 ${gone}`);
    }
    for (const keep of ["getPanelState", "onPanel", "onView", "onTactical", "onAiCoach"]) {
      assert(preload.includes(keep), `preload 必须保留 ${keep}`);
    }
    const main = fs.readFileSync(path.join(MAIN_DIR, "main.js"), "utf8");
    assert(!main.includes("windowManager.create()"), "main.js 不该再建主悬浮窗");
    assert(!main.includes("htmlPath"), "WindowManager 不再需要 htmlPath");
    assert(!main.includes("setModeChangeListener"), "主窗尺寸回调已随主窗删除");
    assert(!main.includes("overlay:"), "main.js 不该再出现 overlay:* 通道");
    assert(!main.includes("hotkeyRegistered"), "主窗热键状态位已删除");
  }

  console.log("  [PASS] 零 Electron 依赖 + 17 条通道清单一致 + 配置白名单/目录切换校验 + 托盘精简 + 主窗下线");
};
