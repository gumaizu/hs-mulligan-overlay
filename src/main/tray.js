"use strict";

/**
 * 旧悬浮窗托盘菜单项（D48 从 main.js 拆出）；D94 起不再创建托盘实例。
 *
 * 全进程唯一托盘由 src/main/hubWindow.js 用 lightcompass.ico 创建，本模块只提供
 * 原悬浮窗菜单模板，供合并后的右键菜单直接复用。旧代码里 state._refreshTrayMenu()
 * 与 state.tray 的写入全部路由到该唯一托盘，不再 new Tray。
 */

function legacyTrayItems(state, deps = {}) {
  const st = state || {};
  const cfg = st.configStore && typeof st.configStore.getAll === "function" ? st.configStore.getAll() : {};
  const wm = st.windowManager || {};
  const flush = () => {
    if (typeof deps.flushTrackerPush === "function") deps.flushTrackerPush();
  };
  const refresh = () => {
    if (typeof st._refreshTrayMenu === "function") st._refreshTrayMenu();
  };
  const side = (key, field) => (item) => {
    if (st.configStore && typeof st.configStore.set === "function") st.configStore.set({ [field]: item.checked });
    if (wm && typeof wm.setTrackerSideVisible === "function") wm.setTrackerSideVisible(key, item.checked);
    flush();
    refresh();
  };
  return [
    {
      label: "打开设置",
      click: () => {
        if (wm && typeof wm.openPlayerPanel === "function") wm.openPlayerPanel("setup");
        flush();
        refresh();
      },
    },
    { type: "separator" },
    {
      label: `切换记牌器显隐 (${cfg.trackerHotkey || "Alt+D"})`,
      click: () => {
        if (wm && typeof wm.toggleTrackersVisible === "function") wm.toggleTrackersVisible();
        flush();
      },
    },
    {
      label: "显示我方牌库",
      type: "checkbox",
      checked: Boolean(cfg.showPlayerTracker),
      click: side("player", "showPlayerTracker"),
    },
    {
      label: "显示对手记录",
      type: "checkbox",
      checked: Boolean(cfg.showOpponentTracker),
      click: side("opponent", "showOpponentTracker"),
    },
    {
      label: "锁定记牌器位置（鼠标穿透）",
      type: "checkbox",
      checked: Boolean(cfg.trackerLocked),
      click: (item) => {
        if (st.configStore && typeof st.configStore.set === "function") st.configStore.set({ trackerLocked: item.checked });
        if (wm && typeof wm.setTrackerLocked === "function") wm.setTrackerLocked(item.checked);
        flush();
        refresh();
      },
    },
    { type: "separator" },
    {
      label: "刷新线上留牌数据",
      click: () => {
        if (typeof deps.loadOnlineData === "function") deps.loadOnlineData({ force: true });
      },
    },
    {
      label: "退出悬浮窗",
      click: () => {
        if (deps.app && typeof deps.app.quit === "function") deps.app.quit();
      },
    },
  ];
}

/** 兼容旧调用点：只登记菜单项与托盘别名，不创建第二个托盘。 */
function setupTray(state, deps = {}) {
  const st = state || {};
  st._legacyTrayItems = () => legacyTrayItems(st, deps);
  const window = st.hub && st.hub.window;
  st.tray = window && window.tray ? window.tray : null;
  st._refreshTrayMenu = () => {
    if (window && typeof window.refreshTrayMenu === "function") window.refreshTrayMenu();
  };
  if (typeof st._refreshTrayMenu === "function") st._refreshTrayMenu();
  return st._legacyTrayItems;
}

module.exports = { setupTray, legacyTrayItems };
