"use strict";

/**
 * 托盘图标与右键菜单（D48 从 src/main/main.js 拆出）。
 *
 * 全部交互都落到 `state.windowManager` / `state.configStore`，本模块不持有任何状态；
 * 菜单项改动后统一走 `state._refreshTrayMenu()` 重建，勾选态才不会和配置脱节。
 *
 * D72 精简：只留高频核心项——主窗显隐 / 记牌器显隐（含左右两侧开关）/ 锁定 / 刷新 / 退出。
 *   - 「打开站点」已删：纯本地离线运行，不往外部浏览器跳。
 *   - 两条显式尺寸项已删：主窗自己就有「展开」（`#miniExpandBtn`）与「收起」（`#collapseBtn`），
 *     Alt+M 走的是 `toggleVisibilityOrMode()` 三态一把梭，托盘再放显式尺寸项只是第三个入口。
 */

function setupTray(state, deps) {
  const { app, Menu, Tray, nativeImage, ICON_PATH, flushTrackerPush, loadOnlineData } = deps;
  const icon = nativeImage.createFromPath(ICON_PATH);
  if (icon.isEmpty()) throw new Error(`Tray icon is empty: ${ICON_PATH}`);
  state.tray = new Tray(icon);
  state.tray.setToolTip("炉石留牌悬浮窗 (hs-mulligan-overlay)");

  const buildMenu = () => {
    const cfg = state.configStore.getAll();
    return Menu.buildFromTemplate([
      {
        // 与 Alt+M 同一个动作：不可见→展开、可见且展开→迷你、可见且迷你→展开。
        // 尺寸切换不另设菜单项，避免和主窗里的「展开 / 收起」按钮三处重叠。
        label: `显示 / 隐藏悬浮窗 (${cfg.hotkey || "Alt+M"})`,
        click: () => state.windowManager && state.windowManager.toggleVisibilityOrMode(),
      },
      { type: "separator" },
      {
        label: `切换记牌器显隐 (${cfg.trackerHotkey || "Alt+D"})`,
        click: () => {
          if (state.windowManager) {
            state.windowManager.toggleTrackersVisible();
            flushTrackerPush();
          }
        },
      },
      // 两侧单独开关必须留着：在记牌窗里点「×」隐藏之后，只有这里能把那一侧再叫回来。
      {
        label: "显示我方牌库",
        type: "checkbox",
        checked: Boolean(cfg.showPlayerTracker),
        click: (menuItem) => {
          state.configStore.set({ showPlayerTracker: menuItem.checked });
          if (state.windowManager) {
            state.windowManager.setTrackerSideVisible("player", menuItem.checked);
          }
          flushTrackerPush();
          if (state._refreshTrayMenu) state._refreshTrayMenu();
        },
      },
      {
        label: "显示对手记录",
        type: "checkbox",
        checked: Boolean(cfg.showOpponentTracker),
        click: (menuItem) => {
          state.configStore.set({ showOpponentTracker: menuItem.checked });
          if (state.windowManager) {
            state.windowManager.setTrackerSideVisible("opponent", menuItem.checked);
          }
          flushTrackerPush();
          if (state._refreshTrayMenu) state._refreshTrayMenu();
        },
      },
      {
        label: "锁定记牌器位置（鼠标穿透）",
        type: "checkbox",
        checked: Boolean(cfg.trackerLocked),
        click: (menuItem) => {
          state.configStore.set({ trackerLocked: menuItem.checked });
          if (state.windowManager) {
            state.windowManager.setTrackerLocked(menuItem.checked);
          }
          flushTrackerPush();
          if (state._refreshTrayMenu) state._refreshTrayMenu();
        },
      },
      { type: "separator" },
      {
        label: "刷新线上留牌数据",
        click: () => loadOnlineData({ force: true }),
      },
      { type: "separator" },
      {
        label: "退出悬浮窗",
        click: () => app.quit(),
      },
    ]);
  };

  state._refreshTrayMenu = () => {
    if (state.tray) state.tray.setContextMenu(buildMenu());
  };
  state._refreshTrayMenu();
  state.tray.on("click", () => {
    if (state.windowManager) state.windowManager.toggleVisibilityOrMode();
  });
}

module.exports = setupTray;
