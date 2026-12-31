"use strict";

/**
 * IPC 路由装配（D50，D73 收窄）。
 *
 * 渲染层 → 主进程的全部通道都在这一张表里。D73 下线主悬浮窗后，
 * `overlay:*` 那批「主窗窗口控制」通道（set-mode / toggle-pin / set-height / hide /
 * open-external）全部删除，剩下的通道统一以 `panel:` 开头，服务我方记牌窗的面板。
 *
 * 依赖全部由外层注入（`ipcMain` / `dialog` 都是参数），本文件不 require electron，
 * 也不 require 任何 core 模块，因此可以用一个假的 `ipcMain` 把每个通道单独打一遍。
 */

/**
 * @param {object} ctx
 * @param {object} ctx.ipcMain                  Electron `ipcMain`（或同形桩：只需 `handle`）
 * @param {object} ctx.dialog                   Electron `dialog`（选择目录）
 * @param {object} ctx.state                    主进程共享状态
 * @param {Function} ctx.buildPanelState        面板状态投影（战绩 / 设置 / 卡组）
 * @param {Function} ctx.buildTrackerState      记牌器状态投影
 * @param {Function} ctx.selectDeckByCode       手动切卡组
 * @param {Function} ctx.loadOnlineData         重新拉数据
 * @param {Function} ctx.inspectLogConfig       读 log.config 现状
 * @param {Function} ctx.ensurePowerLogConfig   修 log.config
 * @param {Function} ctx.locateLogsDir          定位 Logs 目录
 * @param {Function} ctx.pushPanelState         面板状态推送
 * @param {Function} ctx.flushTrackerPush       立刻推一帧记牌器
 * @param {Function} ctx.auditReplay            离线复盘最近对局（D74，纯 Node 扫日志，零网络）
 */
function registerIpcHandlers(ctx) {
  const {
    ipcMain,
    dialog,
    state,
    buildPanelState,
    buildTrackerState,
    selectDeckByCode,
    loadOnlineData,
    inspectLogConfig,
    ensurePowerLogConfig,
    locateLogsDir,
    pushPanelState,
    flushTrackerPush,
    auditReplay,
  } = ctx;

  ipcMain.handle("panel:get-state", () => buildPanelState());

  ipcMain.handle("panel:select-deck", async (_ev, deckCode) => {
    await selectDeckByCode(deckCode, { isManual: true });
    return buildPanelState();
  });

  ipcMain.handle("panel:refresh-data", async () => {
    await Promise.all([
      loadOnlineData({ force: true }),
      state.metaFeedClient && typeof state.metaFeedClient.load === "function"
        ? state.metaFeedClient.load().catch(() => {})
        : Promise.resolve(),
    ]);
    return buildPanelState();
  });

  ipcMain.handle("panel:inspect-log-config", () => {
    state.logConfigStatus = inspectLogConfig(state.logConfigPath);
    pushPanelState();
    return state.logConfigStatus;
  });

  ipcMain.handle("panel:fix-log-config", () => {
    const res = ensurePowerLogConfig(state.logConfigPath);
    state.logConfigStatus = res.status;
    pushPanelState();
    return res;
  });

  ipcMain.handle("panel:choose-logs-dir", async () => {
    // D73：选目录的父窗口改成我方记牌窗（主窗已不存在），已销毁时回退无父窗口防抛错。
    const rawWin =
      state.windowManager && state.windowManager.trackerWins
        ? state.windowManager.trackerWins.player
        : null;
    const win =
      rawWin && (typeof rawWin.isDestroyed !== "function" || !rawWin.isDestroyed())
        ? rawWin
        : null;
    const dialogOpts = {
      title: "选择炉石传说安装目录或 Logs 目录",
      properties: ["openDirectory"],
    };
    const picked = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { canceled: true };
    }
    const chosen = picked.filePaths[0];
    const located = locateLogsDir(chosen);
    const targetLogsDir = located.logsDir || chosen;
    state.configStore.set({ customLogsDir: targetLogsDir });
    state.logsDir = targetLogsDir;
    if (state.logsLocator && typeof state.logsLocator === "object") {
      state.logsLocator = { ...state.logsLocator, found: true, logsDir: targetLogsDir };
    }
    if (state.bootLogs && typeof state.bootLogs === "object") {
      state.bootLogs = { ...state.bootLogs, found: true, logsDir: targetLogsDir };
    }
    if (state.sceneSync && typeof state.sceneSync.reset === "function") {
      state.sceneSync.reset();
    }
    if (state.matchIdentity && typeof state.matchIdentity.resetAll === "function") {
      state.matchIdentity.resetAll();
    }
    // 三只 watcher 同步换目录：Power.log / Decks.log / LoadingScreen.log 全部切新路径。
    if (state.watcher) {
      state.watcher.setLogsDir(targetLogsDir);
    }
    if (state.decksWatcher) {
      state.decksWatcher.setLogsDir(targetLogsDir);
    }
    if (state.loadingWatcher) {
      state.loadingWatcher.setLogsDir(targetLogsDir);
    }
    pushPanelState();
    return { canceled: false, logsDir: targetLogsDir };
  });

  ipcMain.handle("stats:get", () =>
    state.matchHistory ? state.matchHistory.getStats() : null
  );

  // D74：离线复盘。核心是纯 Node（`replayAuditScan`），这里只负责「别抛、别卡」：
  // 找不到目录 / 没有可复盘回合都走结构化提示，异常也收成同一形状回给渲染层。
  ipcMain.handle("panel:audit-replay", async () => {
    if (typeof auditReplay !== "function") {
      return {
        ok: false,
        reason: "unavailable",
        message: "离线复盘不可用：主进程未装配复盘模块。",
        summary: { gameCount: 0, turnCount: 0, fileCount: 0, missedLethal: 0, orderIssue: 0, lineDivergence: 0 },
        issues: [],
        files: [],
      };
    }
    try {
      return await auditReplay();
    } catch (err) {
      return {
        ok: false,
        reason: "error",
        message: `复盘失败：${err && err.message ? err.message : String(err)}`,
        summary: { gameCount: 0, turnCount: 0, fileCount: 0, missedLethal: 0, orderIssue: 0, lineDivergence: 0 },
        issues: [],
        files: [],
      };
    }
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
    pushPanelState();
    if (state.windowManager && coachState) {
      state.windowManager.sendTrackerSide("player", "coach:state", coachState);
    }
    return coachState;
  });

  // 悬浮窗一键抓包：落盘到 bad-cases/，异常统一收成结构化结果。
  ipcMain.handle("bad-case:capture", (_ev, payload) => {
    const { saveBadCase } = require("../core/badCaseCapture");
    return saveBadCase(payload || {});
  });

  ipcMain.handle("ai-coach:check", async () => {
    if (state.cloudClient && state.cloudClient.configured) {
      return state.cloudClient.checkHealth();
    }
    return state.ollamaClient ? state.ollamaClient.checkHealth() : { ok: false, status: "offline" };
  });

  ipcMain.handle("stats:delete", (_ev, id) => {
    if (!state.matchHistory) return null;
    state.matchHistory.deleteMatch(id);
    pushPanelState();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("stats:clear-today", () => {
    if (!state.matchHistory) return null;
    state.matchHistory.clearToday();
    pushPanelState();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("stats:clear-all", () => {
    if (!state.matchHistory) return null;
    state.matchHistory.clearAll();
    pushPanelState();
    return state.matchHistory.getStats();
  });

  // 我方牌库：最近一次手动粘贴的卡组代码存于共享 state，跨局保留，解码交给 core 引擎。
  ipcMain.handle("tracker:set-my-deck-code", (_ev, code) => {
    state.myDeckCode = String(code == null ? "" : code).trim().slice(0, 500);
    flushTrackerPush();
    return { code: state.myDeckCode, ok: Boolean(state.myDeckCode) };
  });

  ipcMain.handle("tracker:clear-my-deck-code", () => {
    state.myDeckCode = "";
    flushTrackerPush();
    return { ok: true };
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
