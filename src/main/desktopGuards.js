"use strict";

/**
 * 桌面稳定性守卫（纯依赖注入，零运行时框架硬依赖）：
 *   1. 启动前为本地回环地址配置代理绕过，避免系统代理拦截本地教练/服务请求；
 *   2. 对局进行中点击关闭主窗口时仅隐藏到系统托盘，防止误杀；空闲/大厅或主动退出则正常关闭。
 */

const LOOPBACK_PROXY_BYPASS = "<-loopback>;localhost;127.0.0.1;[::1]";

const ACTIVE_GAME_PHASES = new Set([
  "GAME_CREATED",
  "MULLIGAN",
  "IN_GAME",
  "INGAME",
  "DISCOVER",
  "PLAYING",
  "GAMEPLAY",
  "ACTIVE",
  "IN_MATCH",
]);

const appliedApps = new WeakSet();

/**
 * 启动前注入本地回环代理绕过开关（同一 app 实例幂等，缺参或异常安全兜底）。
 */
function applyLoopbackProxyBypass(app) {
  try {
    if (!app || typeof app !== "object") return false;
    if (appliedApps.has(app)) return true;
    const cmdLine = app.commandLine;
    if (!cmdLine || typeof cmdLine.appendSwitch !== "function") return false;
    cmdLine.appendSwitch("proxy-bypass-list", LOOPBACK_PROXY_BYPASS);
    appliedApps.add(app);
    return true;
  } catch {
    return false;
  }
}

/**
 * 判断窗口 close 事件是否应改为隐藏到系统托盘。
 * 非主动退出、非 smoke 模式且处于对局中（换牌/对局进行态）返回 true，空闲/大厅态返回 false。
 */
function shouldHideWindowOnClose(input = {}) {
  try {
    const opts = input && typeof input === "object" ? input : {};
    if (Boolean(opts.isQuitting) || Boolean(opts.isSmoke)) return false;
    if (opts.inGame === true) return true;
    const raw = String(opts.gamePhase || "").trim();
    if (!raw) return false;
    const upper = raw.toUpperCase();
    if (ACTIVE_GAME_PHASES.has(upper)) return true;
    return /换牌|对局中|进行中/.test(raw);
  } catch {
    return false;
  }
}

/**
 * 从主进程共享 state 安全提取当前对局阶段与进行态标志。
 */
function resolveGameCloseContext(state) {
  try {
    const parser = state && state.parser;
    const game = parser && typeof parser.getState === "function" ? parser.getState() : null;
    const gamePhase = (game && game.phase) || (parser && parser.phase) || "";
    const inGame = Boolean(
      (game && (game.inGame === true || game.active === true)) ||
        (state && state.inGame === true)
    );
    return { gamePhase, inGame };
  } catch {
    return { gamePhase: "", inGame: false };
  }
}

/**
 * 接管主窗口 close 事件与 app before-quit 退出标志，并兼容后续从托盘重建窗口。
 */
function bindCloseGuard({ app = null, state = null, isSmoke = false, getWindow = null } = {}) {
  let isQuitting = false;
  try {
    if (app && typeof app.on === "function") {
      app.on("before-quit", () => {
        isQuitting = true;
      });
    }
  } catch {
    // ignore
  }

  const attachWindow = (win, hubWin = null) => {
    try {
      if (!win || typeof win.on !== "function") return false;
      if (win.__desktopCloseGuardAttached) return true;
      win.__desktopCloseGuardAttached = true;
      if (typeof win.removeAllListeners === "function") {
        win.removeAllListeners("close");
      }
      win.on("close", (event) => {
        const ctx = resolveGameCloseContext(state);
        const quitting = isQuitting || Boolean(hubWin && hubWin.quitting);
        if (shouldHideWindowOnClose({ isQuitting: quitting, isSmoke: Boolean(isSmoke), ...ctx })) {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          if (typeof win.hide === "function") win.hide();
        }
      });
      return true;
    } catch {
      return false;
    }
  };

  try {
    if (typeof getWindow === "function") {
      attachWindow(getWindow(), null);
    }
    const hubWin = state && state.hub && state.hub.window;
    if (hubWin) {
      if (hubWin.win) attachWindow(hubWin.win, hubWin);
      if (typeof hubWin.createWindow === "function" && !hubWin.__desktopCloseGuardWrapped) {
        const origCreate = hubWin.createWindow.bind(hubWin);
        hubWin.__desktopCloseGuardWrapped = true;
        hubWin.createWindow = (...args) => {
          const w = origCreate(...args);
          attachWindow(w, hubWin);
          return w;
        };
      }
    }
  } catch {
    // ignore
  }

  return {
    attachWindow,
    isQuitting: () => isQuitting,
  };
}

module.exports = {
  LOOPBACK_PROXY_BYPASS,
  ACTIVE_GAME_PHASES,
  applyLoopbackProxyBypass,
  shouldHideWindowOnClose,
  resolveGameCloseContext,
  bindCloseGuard,
};
