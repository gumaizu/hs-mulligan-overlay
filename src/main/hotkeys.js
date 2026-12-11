"use strict";

/**
 * 全局热键装配（D49）。
 *
 * 三只热键（主窗显隐 / 记牌器显隐 / AI 教练手动触发）各自独立注册：任一只被别的软件占用
 * 都不能影响其余两只——所以**逐个 try/catch**，失败只把对应 `*Registered` 置 false。
 *
 * `globalShortcut` 由外层注入（本文件不 require electron），可在纯 Node 下用桩测。
 */

const DEFAULT_HOTKEYS = {
  hotkey: "Alt+M",
  trackerHotkey: "Alt+D",
  aiCoachHotkey: "Alt+A",
};

/**
 * 单只注册。返回布尔值而非原始返回值——`register()` 在部分环境下返回 undefined，
 * 直接赋给状态位会让 `state.hotkeyRegistered` 变成 undefined（冒烟里 `? :` 虽然同结果，
 * 但状态位应当是明确的 true/false）。
 */
function registerOne(globalShortcut, accelerator, handler) {
  try {
    return Boolean(globalShortcut.register(accelerator, handler));
  } catch {
    return false;
  }
}

/**
 * @param {object} ctx
 * @param {object} ctx.state            主进程共享状态（读 configStore / windowManager / coachController，写三个状态位）
 * @param {object} ctx.globalShortcut   Electron `globalShortcut`（或同形桩）
 * @param {Function} ctx.flushTrackerPush 记牌器显隐后要立刻补一帧
 * @returns {{ hotkey: boolean, trackerHotkey: boolean, aiCoachHotkey: boolean }}
 */
function registerHotkeys(ctx) {
  const { state, globalShortcut, flushTrackerPush } = ctx;
  const cfg = state.configStore;

  state.hotkeyRegistered = registerOne(
    globalShortcut,
    cfg.get("hotkey") || DEFAULT_HOTKEYS.hotkey,
    () => {
      if (state.windowManager) {
        state.windowManager.toggleVisibilityOrMode();
      }
    }
  );

  state.trackerHotkeyRegistered = registerOne(
    globalShortcut,
    cfg.get("trackerHotkey") || DEFAULT_HOTKEYS.trackerHotkey,
    () => {
      if (state.windowManager) {
        state.windowManager.toggleTrackersVisible();
        // 记牌窗刚显隐，等下一次 100ms 节流会慢半拍，这里立刻推一帧。
        if (flushTrackerPush) flushTrackerPush();
      }
    }
  );

  state.aiCoachHotkeyRegistered = registerOne(
    globalShortcut,
    cfg.get("aiCoachHotkey") || DEFAULT_HOTKEYS.aiCoachHotkey,
    () => {
      if (state.coachController) {
        state.coachController.requestManual().catch(() => {});
      }
    }
  );

  return {
    hotkey: state.hotkeyRegistered,
    trackerHotkey: state.trackerHotkeyRegistered,
    aiCoachHotkey: state.aiCoachHotkeyRegistered,
  };
}

/**
 * 退出时统一注销。传空也不抛——`will-quit` 里不该再制造异常。
 */
function unregisterHotkeys(globalShortcut) {
  if (!globalShortcut) return;
  try {
    globalShortcut.unregisterAll();
  } catch {
    // 退出路径上的失败无需处理
  }
}

module.exports = { registerHotkeys, unregisterHotkeys, DEFAULT_HOTKEYS };
