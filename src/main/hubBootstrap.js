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
const { registerHubIpc, buildHubStatus } = require("./hubIpc");
const { backfillHistory } = require("./historyBackfill");
const { loadEnvFile } = require("../core/envLocal");
const { resolveEnvCandidates, resolveAssetPath } = require("./packagedEnv");
const { resolveBootLogsDir } = require("./logsBootstrap");
const { createCloudRefresher } = require("./hubCloudStatus");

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
  const envPaths = resolveEnvCandidates({ app, userDataDir: dir, fsImpl: fsImpl || undefined });
  if (state) state._hubEnvPaths = envPaths;
  const store = new MatchHistoryStore(historyFile);
  if (state) {
    state.reviewHistory = store;
    const savedLogs = state.configStore && typeof state.configStore.get === "function" ? state.configStore.get("customLogsDir") : "";
    state.bootLogs = resolveBootLogsDir({ customDir: savedLogs, fsImpl: fsImpl || undefined });
    if (!smokeTest) console.log(`[logs-boot] found=${state.bootLogs.found} dir=${state.bootLogs.logsDir || "-"} source=${state.bootLogs.source || "-"}`);
  }
  let backfill = { scanned: 0, imported: 0, skipped: true, reason: "no_telemetry" };
  try {
    backfill = backfillHistory({ store, userDataDir: dir, fsImpl: fsImpl || undefined });
  } catch {
    // 回填失败不影响启动
  }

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
  const statusOpts = { envFilePath };
  let lastTrayStatusKey = "";
  const pushStatus = (payload) => {
    if (!hubWindow || typeof hubWindow.send !== "function") return false;
    try {
      const st = payload && payload.logs ? payload : buildHubStatus(state, statusOpts);
      if (state) state._hubStatus = st;
      const sent = hubWindow.send("hub:status-updated", st);
      // 仅托盘状态字变化时重设菜单，避免 3s 重扫把展开的右键菜单关掉。
      const l = st.logs || {}, a = st.api || {};
      const trayKey = `${st.logWatching === true || l.watching || l.listening ? "已连接" : "未连接"}|${st.edition === "basic" ? "基础版" : st.apiReady === true || a.configured ? "已就绪" : "纯本地"}`;
      if (trayKey !== lastTrayStatusKey && typeof hubWindow.refreshTrayMenu === "function") {
        lastTrayStatusKey = trayKey;
        hubWindow.refreshTrayMenu();
      }
      return Boolean(sent);
    } catch {
      return false;
    }
  };
  const bindWatcher = (w) => {
    if (!w || w.__hubStatusBound) return;
    try {
      w.__hubStatusBound = true;
      // 状态推送统一走 state.watcherStatus 钩子（已去重），不再叠加 watcher 事件双监听。
      if (typeof w.stop === "function" && !w.__hubStopBound) {
        const origStop = w.stop;
        w.__hubStopBound = true;
        w.stop = function (...args) {
          const r = origStop.apply(this, args);
          pushStatus();
          return r;
        };
      }
    } catch {
      // ignore
    }
  };
  let lastWatcherStatusKey = "";
  const hookProp = (obj, key) => {
    if (!obj || typeof obj !== "object") return;
    try {
      const d = Object.getOwnPropertyDescriptor(obj, key);
      if (d && d.get && d.get.__hubHook) return;
      let val = obj[key];
      if (key === "watcherStatus" && val) {
        lastWatcherStatusKey = `${val.status || ""}|${val.filePath || ""}`;
      }
      const get = () => val;
      get.__hubHook = true;
      Object.defineProperty(obj, key, {
        configurable: true,
        enumerable: true,
        get,
        set(next) {
          if (key === "watcherStatus") {
            const nextKey = `${(next && next.status) || ""}|${(next && next.filePath) || ""}`;
            if (nextKey === lastWatcherStatusKey) {
              val = next;
              return;
            }
            lastWatcherStatusKey = nextKey;
          }
          val = next;
          if (key === "watcher") bindWatcher(next);
          pushStatus();
        },
      });
      if (key === "watcher") bindWatcher(val);
    } catch {
      // ignore
    }
  };
  if (state) {
    hookProp(state, "watcher");
    hookProp(state, "watcherStatus");
  }
  if (!smokeTest) {
    const opts = {
      state,
      iconIcoPath: resolveAssetPath("assets/lightcompass.ico", { app, fsImpl: fsImpl || undefined }),
      iconPngPath: resolveAssetPath("assets/lightcompass.png", { app, fsImpl: fsImpl || undefined }),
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
      flushTrackerPush,
      loadOnlineData,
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

  const cloudRefresher = createCloudRefresher({ state, smokeTest, onUpdated: () => pushStatus() });
  cloudRefresher.start();

  const hub = {
    store,
    window: hubWindow,
    envApplied,
    backfill,
    cloudRefresher,
    pushStatus,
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
      cloudRefresher.stop();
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
    notifyStatus: pushStatus,
  });

  if (hubWindow) pushStatus();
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
