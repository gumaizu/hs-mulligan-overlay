"use strict";

/**
 * 日志监听装配（D49）。
 *
 * 职责只有一件事：把 `Power.log` / `Decks.log` 的**定位 → 轮转/截断判定 → 增量行分发**
 * 串起来。定位策略（显式 `--watch-file` / 自定义目录 / 盘符枚举）与轮询节奏都留在这一处，
 * `main.js` 不再关心哪个文件用 250ms、哪个用 300ms。
 *
 * 监听器与业务回调由外层注入（本文件不 require electron，也不 require 任何 core 模块），
 * 因此可以在纯 Node 环境下直接引用与桩测。
 */

const {
  createSceneSync,
  createAnimationTailGate,
  DEFAULT_TAIL_WINDOW_MS,
} = require("./logSyncGate");

const active = new WeakSet();

/**
 * @param {object} ctx
 * @param {object} ctx.state                 主进程共享状态（写入 `watcher` / `decksWatcher` / `*Status`）
 * @param {Function} ctx.inspectLogConfig    核心：读 log.config 现状
 * @param {Function} ctx.locateLogsDir       核心：按盘符/自定义目录定位 Logs
 * @param {Function} ctx.PowerLogWatcher     核心：增量监听器构造器
 * @param {string|null} ctx.watchFile        `--watch-file` 显式路径（非空则不定位目录、不监听 Decks.log）
 * @param {string|undefined} ctx.customLogsDir 用户配置的 Logs 目录
 * @param {Function} ctx.onStateChange       状态变了要刷 UI（由外层决定刷哪些）
 * @param {Function} ctx.onRotate            文件轮转/截断后的补偿（重置解析器之外的重算）
 * @returns {{ watcher: object, decksWatcher: object|null }}
 */
function setupLogWatchers(ctx) {
  const {
    state,
    inspectLogConfig,
    locateLogsDir,
    PowerLogWatcher,
    watchFile,
    customLogsDir,
    onStateChange,
    onRotate,
  } = ctx;

  const result = () => ({ watcher: state.watcher, decksWatcher: state.decksWatcher || null });
  if (active.has(state)) return result();
  state.logConfigStatus = inspectLogConfig(state.logConfigPath);

  function bindStatus(watcher, key, name, onReset) {
    let last = "";
    const update = (st) => {
      if (!active.has(state) || state[key] !== watcher) return;
      const signature = [st.status, st.filePath, st.code].join("|");
      if (signature === last) return;
      last = signature;
      state[key + "Status"] = st;
      if (st.status === "error") {
        const diag = ctx.diag || require("./mainHelpers").writeDataDiag;
        diag("log-watcher", name + " " + st.code);
      }
      onStateChange();
    };
    watcher.on("error", (err) => update({
      status: "error", code: err?.code || "UNKNOWN",
      logsDir: watcher.logsDir || null, filePath: watcher.currentFile || watcher.explicitFile || null,
    }));
    watcher.on("status", update);
    watcher.on("file-change", ({ filePath, reason }) => {
      if (!active.has(state) || state[key] !== watcher) return;
      if (onReset && (reason === "rotated" || reason === "truncated")) onReset();
      last = "";
      state[key + "Status"] = { status: "watching", logsDir: watcher.logsDir || null, filePath };
      onStateChange();
    });
  }

  if (watchFile) {
    state.decksWatcher = null;
    state.loadingWatcher = null;
    // 显式文件模式：从文件头读（要复现整局），轮询更密，不做目录重扫。
    state.watcher = new PowerLogWatcher({
      explicitFile: watchFile,
      startFromTail: false,
      pollIntervalMs: 150,
      rescanIntervalMs: 2000,
    });
  } else {
    state.logsLocator = locateLogsDir(customLogsDir);
    state.watcher = new PowerLogWatcher({
      logsDir: state.logsLocator.logsDir,
      fileName: "Power.log",
      startFromTail: true,
      pollIntervalMs: 250,
      rescanIntervalMs: 3000,
    });

    state.decksWatcher = new PowerLogWatcher({
      logsDir: state.logsLocator.logsDir,
      fileName: "Decks.log",
      // 只从最后一条「选卡组」锚点开始读，历史对局不用重放。
      tailAnchorRegex:
        /(?:Finding Game With Deck|Starting Game With Deck|Playing With Deck|Selected Deck)\s*:/i,
      startFromTail: true,
      pollIntervalMs: 300,
      rescanIntervalMs: 3000,
    });
    state.decksWatcher.on("line", (line) => {
      state.decksParser.feedLine(line);
    });
    bindStatus(state.decksWatcher, "decksWatcher", "Decks.log", () => state.decksParser.reset());

    // D98：预热与增量共享文件和游标，恢复时回放历史场景也不触发切局。
    state.sceneSync = createSceneSync({
      onEnterGameplay: (info) => {
        if (typeof state.onSceneEnterGameplay === "function") {
          state.onSceneEnterGameplay({
            ...info,
            isCatchup: Boolean(state.loadingWatcher && state.loadingWatcher.isCatchup),
          });
        }
      },
      onLeaveGameplay: (info) => {
        if (!state.loadingWatcher.isCatchup && typeof state.onSceneLeaveGameplay === "function") {
          state.onSceneLeaveGameplay(info);
        }
      },
    });
    state.loadingWatcher = new PowerLogWatcher({
      logsDir: state.logsLocator.logsDir,
      fileName: "LoadingScreen.log",
      startFromTail: true,
      pollIntervalMs: 300,
      rescanIntervalMs: 3000,
      tailAnchorRegex: null,
      seedTailBytes: 16384,
    });
    state.loadingWatcher.on("line", (line) => {
      state.sceneSync.feedLine(line);
    });
    bindStatus(state.loadingWatcher, "loadingWatcher", "LoadingScreen.log");

    // D98：动画尾门控——PowerTaskList 连锁期间合并高频盘面，安静 280ms 后只推最终态给教练。
    state.coachUpdateGate = createAnimationTailGate({
      windowMs: DEFAULT_TAIL_WINDOW_MS,
      onFlush: (payload) => {
        if (state.coachController && typeof state.coachController.onBoardUpdate === "function") {
          state.coachController.onBoardUpdate(payload);
        }
      },
    });
  }

  state.watcher.on("line", (line) => {
    state.parser.feedLine(line);
  });

  bindStatus(state.watcher, "watcher", "Power.log", () => {
    if (state.coachUpdateGate && typeof state.coachUpdateGate.cancel === "function") {
      state.coachUpdateGate.cancel();
    }
    state.parser.reset();
    onRotate();
  });

  // 热启动直接交给 PowerLogWatcher：原生查找子目录最新 Power.log，并按尾部 CREATE_GAME 锚点回溯一次；
  // 不预填 currentFile/offset，避免废掉原生 _attachFromRecentGame 或全量同步读大日志。
  active.add(state);
  for (const watcher of [state.decksWatcher, state.loadingWatcher, state.watcher]) {
    if (watcher && active.has(state)) watcher.start();
  }
  return result();
}

/**
 * 退出时停表。`main.js` 的 `will-quit` 只留一句调用。
 */
function stopLogWatchers(state) {
  active.delete(state);
  if (state.watcher) state.watcher.stop();
  if (state.decksWatcher) state.decksWatcher.stop();
  if (state.loadingWatcher) state.loadingWatcher.stop();
  if (state.coachUpdateGate && typeof state.coachUpdateGate.cancel === "function") {
    state.coachUpdateGate.cancel();
  }
}

module.exports = { setupLogWatchers, stopLogWatchers };
