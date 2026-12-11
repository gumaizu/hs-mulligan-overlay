"use strict";

/**
 * IPC 路由装配（D50）。
 *
 * 渲染层 → 主进程的全部通道都在这一张表里：面板状态、卡组选择、日志目录、窗口控制、
 * 统计与偏差、AI 教练、双记牌窗。原来长在 `main.js` 里 180 行，与启动流程混在一起，
 * 想知道「某个按钮点了走哪条路」必须翻主进程。
 *
 * 依赖全部由外层注入（`ipcMain` / `dialog` / `shell` 都是参数），本文件不 require electron，
 * 也不 require 任何 core 模块，因此可以用一个假的 `ipcMain` 把每个通道单独打一遍。
 */

/**
 * @param {object} ctx
 * @param {object} ctx.ipcMain                  Electron `ipcMain`（或同形桩：只需 `handle`）
 * @param {object} ctx.dialog                   Electron `dialog`（选择目录）
 * @param {object} ctx.shell                    Electron `shell`（打开外链）
 * @param {object} ctx.state                    主进程共享状态
 * @param {Function} ctx.buildRendererState     主面板状态投影
 * @param {Function} ctx.buildTrackerState      记牌器状态投影
 * @param {Function} ctx.selectDeckByCode       手动切卡组
 * @param {Function} ctx.loadOnlineData         重新拉数据
 * @param {Function} ctx.inspectLogConfig       读 log.config 现状
 * @param {Function} ctx.ensurePowerLogConfig   修 log.config
 * @param {Function} ctx.locateLogsDir          定位 Logs 目录
 * @param {Function} ctx.pushStateToRenderer    主面板状态推送
 * @param {Function} ctx.flushTrackerPush       立刻推一帧记牌器
 */
function registerIpcHandlers(ctx) {
  const {
    ipcMain,
    dialog,
    shell,
    state,
    buildRendererState,
    buildTrackerState,
    selectDeckByCode,
    loadOnlineData,
    inspectLogConfig,
    ensurePowerLogConfig,
    locateLogsDir,
    pushStateToRenderer,
    flushTrackerPush,
  } = ctx;

  ipcMain.handle("overlay:get-state", () => buildRendererState());

  ipcMain.handle("overlay:select-deck", async (_ev, deckCode) => {
    await selectDeckByCode(deckCode, { isManual: true });
    return buildRendererState();
  });

  ipcMain.handle("overlay:refresh-data", async () => {
    await loadOnlineData({ force: true });
    return buildRendererState();
  });

  ipcMain.handle("overlay:inspect-log-config", () => {
    state.logConfigStatus = inspectLogConfig(state.logConfigPath);
    pushStateToRenderer();
    return state.logConfigStatus;
  });

  ipcMain.handle("overlay:fix-log-config", () => {
    const res = ensurePowerLogConfig(state.logConfigPath);
    state.logConfigStatus = res.status;
    pushStateToRenderer();
    return res;
  });

  ipcMain.handle("overlay:choose-logs-dir", async () => {
    const win = state.windowManager ? state.windowManager.win : null;
    const picked = await dialog.showOpenDialog(win, {
      title: "选择炉石传说安装目录或 Logs 目录",
      properties: ["openDirectory"],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { canceled: true };
    }
    const chosen = picked.filePaths[0];
    const located = locateLogsDir(chosen);
    const targetLogsDir = located.logsDir || chosen;
    state.configStore.set({ customLogsDir: targetLogsDir });
    // 两只 watcher 都要换目录：只换 Power.log 会让 Decks.log 继续读旧路径，
    // 表现为「认得出对局但永远认不出卡组」。
    if (state.watcher) {
      state.watcher.setLogsDir(targetLogsDir);
    }
    if (state.decksWatcher) {
      state.decksWatcher.setLogsDir(targetLogsDir);
    }
    pushStateToRenderer();
    return { canceled: false, logsDir: targetLogsDir };
  });

  ipcMain.handle("overlay:set-mode", (_ev, mode) => {
    if (state.windowManager) {
      state.windowManager.setMode(mode, { inactive: false });
    }
    pushStateToRenderer();
    return state.windowManager ? state.windowManager.getMode() : "mini";
  });

  ipcMain.handle("overlay:toggle-pin", () => {
    const next = !state.configStore.get("pinned");
    state.configStore.set({ pinned: next });
    pushStateToRenderer();
    return next;
  });

  ipcMain.handle("overlay:set-height", (_ev, height) => {
    if (state.windowManager) {
      state.windowManager.setExpandedHeight(height);
    }
  });

  ipcMain.handle("overlay:hide", () => {
    if (state.windowManager) state.windowManager.hide();
  });

  ipcMain.handle("overlay:open-external", (_ev, url) => {
    // 只放行 http/https：渲染层来的字符串一律当不可信输入，别让它把 shell 当任意命令用。
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
  });

  ipcMain.handle("stats:get", () =>
    state.matchHistory ? state.matchHistory.getStats() : null
  );

  ipcMain.handle("deviation:get", () =>
    state.deviationTracker ? state.deviationTracker.getReport() : null
  );

  ipcMain.handle("deviation:clear", () => {
    if (!state.deviationTracker) return null;
    state.deviationTracker.clear();
    pushStateToRenderer();
    return state.deviationTracker.getReport();
  });

  ipcMain.handle("ai-coach:request", async () =>
    state.coachController ? state.coachController.requestManual() : null
  );

  ipcMain.handle("ai-coach:update-config", (_ev, patch) => {
    if (!state.configStore) return null;
    // 逐字段白名单：渲染层多传的键一律丢弃，避免把任意配置写进 config.json。
    const clean = {};
    if (patch && typeof patch === "object") {
      if (typeof patch.enabled === "boolean") clean.aiCoachEnabled = patch.enabled;
      if (typeof patch.autoTrigger === "boolean") clean.aiCoachAutoTrigger = patch.autoTrigger;
      if (typeof patch.url === "string") clean.aiCoachUrl = patch.url.trim();
      if (typeof patch.model === "string") clean.aiCoachModel = patch.model.trim();
    }
    state.configStore.set(clean);
    const coachState = state.coachController ? state.coachController.syncConfig() : null;
    pushStateToRenderer();
    if (state.windowManager && coachState) {
      state.windowManager.send("overlay:ai-coach", coachState);
      state.windowManager.sendTrackerSide("player", "overlay:ai-coach", coachState);
    }
    return coachState;
  });

  ipcMain.handle("ai-coach:check", async () =>
    state.ollamaClient ? state.ollamaClient.checkHealth() : { ok: false, status: "offline" }
  );

  // 局后复盘卡片的「收起」：清状态 + 缩回迷你条（置顶时保持展开）
  ipcMain.handle("postgame:dismiss", () => {
    const next = state.coachController ? state.coachController.clearPostgame() : null;
    if (!state.configStore.get("pinned") && state.windowManager) {
      state.windowManager.setMode("mini", { inactive: true });
    }
    return next;
  });

  ipcMain.handle("stats:delete", (_ev, id) => {
    if (!state.matchHistory) return null;
    state.matchHistory.deleteMatch(id);
    pushStateToRenderer();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("stats:clear-today", () => {
    if (!state.matchHistory) return null;
    state.matchHistory.clearToday();
    pushStateToRenderer();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("stats:clear-all", () => {
    if (!state.matchHistory) return null;
    state.matchHistory.clearAll();
    pushStateToRenderer();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("tracker:get-state", () => buildTrackerState());

  ipcMain.handle("tracker:set-height", (_ev, payload) => {
    if (state.windowManager && payload && payload.side) {
      state.windowManager.setTrackerContentHeight(payload.side, payload.height);
    }
  });

  ipcMain.handle("tracker:toggle-lock", () => {
    const next = !state.configStore.get("trackerLocked");
    state.configStore.set({ trackerLocked: next });
    if (state.windowManager) {
      state.windowManager.setTrackerLocked(next);
    }
    flushTrackerPush();
    if (state._refreshTrayMenu) state._refreshTrayMenu();
    return next;
  });

  ipcMain.handle("tracker:hide-side", (_ev, side) => {
    if (side === "player") {
      state.configStore.set({ showPlayerTracker: false });
      if (state.windowManager) state.windowManager.setTrackerSideVisible("player", false);
    } else if (side === "opponent") {
      state.configStore.set({ showOpponentTracker: false });
      if (state.windowManager) state.windowManager.setTrackerSideVisible("opponent", false);
    }
    flushTrackerPush();
    if (state._refreshTrayMenu) state._refreshTrayMenu();
  });
}

module.exports = { registerIpcHandlers };
