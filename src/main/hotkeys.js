"use strict";

/**
 * 全局热键装配（D49，D73 收窄）。
 *
 * 两只热键（记牌器显隐 / AI 教练手动触发）各自独立注册：任一只被别的软件占用
 * 都不能影响另一只——所以**逐个 try/catch**，失败只把对应 `*Registered` 置 false。
 *
 * D73 下线主悬浮窗后，「主窗显隐 Alt+M」这只热键一并删除：它唯一的作用就是切主窗，
 * 主窗不存在了留着只会注册一个什么都不做的空加速键（还会白占一个系统级组合）。
 *
 * `globalShortcut` 由外层注入（本文件不 require electron），可在纯 Node 下用桩测。
 */

const DEFAULT_HOTKEYS = {
  trackerHotkey: "Alt+D",
  aiCoachHotkey: "Alt+A",
};

/**
 * 单只注册。返回布尔值而非原始返回值——`register()` 在部分环境下返回 undefined，
 * 直接赋给状态位会让 `state.*Registered` 变成 undefined（冒烟里 `? :` 虽然同结果，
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
 * @param {object} ctx.state            主进程共享状态（读 configStore / windowManager / coachController，写状态位）
 * @param {object} ctx.globalShortcut   Electron `globalShortcut`（或同形桩）
 * @param {Function} ctx.flushTrackerPush 记牌器显隐后要立刻补一帧
 * @returns {{ trackerHotkey: boolean, aiCoachHotkey: boolean }}
 */
function registerHotkeys(ctx) {
  const { state, globalShortcut, flushTrackerPush, onArenaDraftHotkey = null } = ctx;
  const cfg = state.configStore;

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

  const res = {
    trackerHotkey: state.trackerHotkeyRegistered,
    aiCoachHotkey: state.aiCoachHotkeyRegistered,
  };
  if (typeof onArenaDraftHotkey === "function") {
    const custom = cfg && typeof cfg.get === "function" && cfg.get("arenaDraftHotkey");
    const candidates = custom ? [custom] : ["F8", "Alt+E", "Alt+Q"];
    const trigger = () => {
      Promise.resolve(onArenaDraftHotkey()).catch(() => {});
    };
    const registered = [];
    for (const key of candidates) {
      if (registerOne(globalShortcut, key, trigger)) {
        registered.push(key);
        if (custom) break;
      }
    }
    state.arenaDraftHotkeyRegistered = registered.length > 0;
    state.arenaDraftHotkey = registered[0] || candidates[0];
    state.arenaDraftHotkeys = registered;
    res.arenaDraftHotkey = state.arenaDraftHotkeyRegistered;
  }
  return res;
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
