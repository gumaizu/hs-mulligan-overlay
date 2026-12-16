"use strict";

/**
 * 圣光罗盘装配（从 main.js 仅以极简委托接入，零 Electron 顶层依赖）。
 *
 *   · 创建/加载 userData/match-history.jsonl 持久化历史存储；
 *   · 装配主窗口 + 系统托盘（smoke 模式不创建任何窗口/托盘，保证进程干净退出）；
 *   · 注册 hub:* IPC，并把「新复盘落盘」通知主客户端刷新列表并选中最新一局。
 */

const path = require("path");
const { MatchHistoryStore } = require("./matchHistoryStore");
const { registerHubIpc } = require("./hubIpc");
const { loadEnvFile } = require("../core/envLocal");

function setupHub({
  app = null,
  ipcMain = null,
  state = null,
  userDataDir = "",
  smokeTest = false,
  flushTrackerPush = null,
  loadOnlineData = null,
  selectDeckByCode = null,
  windowFactory = null,
  fsImpl = null,
} = {}) {
  const dir = userDataDir || ".";
  const historyFile = path.join(dir, "match-history.jsonl");
  const envFilePath = path.join(dir, ".env.local");
  const store = new MatchHistoryStore(historyFile);
  if (state) state.reviewHistory = store;

  // 读取 userData/.env.local（不覆盖已有环境变量）；有新增键时同步云端客户端配置。
  let envApplied = [];
  try {
    const res = loadEnvFile(envFilePath);
    envApplied = Array.isArray(res.applied) ? res.applied : [];
    if (envApplied.length && state && state.coachController && typeof state.coachController.syncConfig === "function") {
      state.coachController.syncConfig();
    }
  } catch {
    envApplied = [];
  }

  let hubWindow = null;
  if (!smokeTest) {
    const opts = {
      state,
      iconIcoPath: path.join(__dirname, "../../assets/lightcompass.ico"),
      iconPngPath: path.join(__dirname, "../../assets/lightcompass.png"),
      preloadPath: path.join(__dirname, "../hub/hubPreload.js"),
      htmlPath: path.join(__dirname, "../hub/hub.html"),
      smokeTest: false,
      onToggleOverlay: () => {
        try {
          if (state && state.windowManager && typeof state.windowManager.toggleTrackersVisible === "function") {
            state.windowManager.toggleTrackersVisible();
          }
          if (typeof flushTrackerPush === "function") flushTrackerPush();
          if (state && typeof state._refreshTrayMenu === "function") state._refreshTrayMenu();
        } catch {
          // 悬浮窗显隐失败不影响主客户端
        }
      },
      onQuit: () => {
        if (app && typeof app.quit === "function") app.quit();
      },
    };
    try {
      if (typeof windowFactory === "function") {
        hubWindow = windowFactory(opts);
      } else {
        const { HubWindow } = require("./hubWindow");
        hubWindow = new HubWindow(opts);
      }
      if (hubWindow && typeof hubWindow.createWindow === "function") hubWindow.createWindow();
      if (hubWindow && typeof hubWindow.createTray === "function") hubWindow.createTray();
    } catch {
      hubWindow = null;
    }
  }

  const hub = {
    store,
    window: hubWindow,
    envApplied,
    notifyHistory(entry) {
      if (!hubWindow || typeof hubWindow.notifyHistory !== "function") return false;
      try {
        return Boolean(hubWindow.notifyHistory(entry));
      } catch {
        return false;
      }
    },
    onReviewSaved(entry) {
      return hub.notifyHistory(entry);
    },
    show() {
      if (hubWindow && typeof hubWindow.show === "function") hubWindow.show();
    },
    dispose() {
      try {
        if (hubWindow && typeof hubWindow.destroy === "function") hubWindow.destroy();
      } catch {
        // ignore
      }
      hubWindow = null;
      hub.window = null;
    },
  };

  const ipc = ipcMain || {
    handle: (channel, fn) => {
      if (state) {
        if (!state._hubIpc) state._hubIpc = {};
        state._hubIpc[channel] = fn;
      }
    },
  };
  registerHubIpc({
    ipcMain: ipc,
    state,
    hubWindow,
    store,
    envFilePath,
    fsImpl: fsImpl || undefined,
    selectDeckByCode,
    flushTrackerPush,
  });

  // 暴露给外部（main.js 仅需 setupHub / disposeHub 两处委托）。
  if (state) state.hub = hub;
  return hub;
}

function disposeHub(state) {
  if (state && state.hub && typeof state.hub.dispose === "function") {
    try {
      state.hub.dispose();
    } catch {
      // ignore
    }
  }
}

module.exports = { setupHub, disposeHub };
