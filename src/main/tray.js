"use strict";

/**
 * 托盘图标与右键菜单（D48 从 src/main/main.js 拆出）。
 *
 * 全部交互都落到 `state.windowManager` / `state.configStore`，本模块不持有任何状态；
 * 菜单项改动后统一走 `state._refreshTrayMenu()` 重建，勾选态才不会和配置脱节。
 *
 * D72 精简：只留高频核心项——记牌器显隐（含左右两侧开关）/ 锁定 / 刷新 / 退出。
 *   - 「打开站点」已删：纯本地离线运行，不往外部浏览器跳。
 *   - 两条显式尺寸项已删：主窗的展开/收起入口与 Alt+M 三态切换随主窗一起下线（D73），
 *     托盘再放尺寸项只会留下死入口。
 *
 * D73：主悬浮窗下线，原来那条切主窗显隐的项随之删除，改为「打开设置」——
 * 直接把唯一控制面板（我方记牌窗）叫出来并切到设置页。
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
        // D73：唯一控制面板是我方记牌窗，这里直接打开它的设置页。
        label: "打开设置",
        click: () => {
          if (state.windowManager) state.windowManager.openPlayerPanel("setup");
          flushTrackerPush();
          if (state._refreshTrayMenu) state._refreshTrayMenu();
        },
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
  // 左键点图标：主窗已不存在，直接把我方记牌窗叫到前台（等同「打开设置」的轻量版）。
  state.tray.on("click", () => {
    if (state.windowManager) state.windowManager.openPlayerPanel("setup");
  });
}

module.exports = setupTray;
