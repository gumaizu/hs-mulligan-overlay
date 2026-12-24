"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const { HubWindow, buildHubTrayTemplate, statusTextOf } = require("../../../src/main/hubWindow");
const { registerHubIpc } = require("../../../src/main/hubIpc");
const { setupTray } = require("../../../src/main/tray");
const R = path.join(__dirname, "../../..");
const rd = (p) => fs.readFileSync(path.join(R, p), "utf8");
const ok = (c, m) => assert(c, m);
const CTL = require.resolve("../../../src/hub/hubWindowControls");
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function fakeWin() {
  return {
    min: 0, maxed: false, fs: false, hidden: false, isDestroyed: () => false,
    minimize() { this.min += 1; }, isMaximized() { return this.maxed; },
    maximize() { this.maxed = true; }, unmaximize() { this.maxed = false; },
    isFullScreen() { return this.fs; }, setFullScreen(v) { this.fs = Boolean(v); },
    hide() { this.hidden = true; }, webContents: { send() {}, isDestroyed: () => false },
  };
}

function testFrameless() {
  const src = rd("src/main/hubWindow.js"), ipc = rd("src/main/hubIpc.js"), pre = rd("src/hub/hubPreload.js");
  for (const s of ["frame: false", "resizable: true", "maximizable: true", "fullscreenable: true", "backgroundColor: BG"]) ok(src.includes(s), s);
  for (const e of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) ok(src.includes(`"${e}"`), e);
  for (const s of ["minimizeHub()", "toggleMaximizeHub()", "toggleFullscreenHub()", "closeHubToTray()", "getHubWindowState()", `send("hub:window-state"`, `on("did-finish-load"`, "this.tray.destroy()"]) ok(src.includes(s), s);
  for (const ch of ["hub:win-minimize", "hub:win-toggle-maximize", "hub:win-toggle-fullscreen", "hub:win-close", "hub:win-state"]) ok(ipc.includes(`"${ch}"`), ch);
  for (const s of ["minimizeHub", "toggleMaximizeHub", "toggleFullscreenHub", "closeHubToTray", "getWindowState", "onWindowState"]) ok(pre.includes(s), s);
  const w = Object.create(HubWindow.prototype), win = fakeWin(), sent = [];
  w.win = win; w.tray = null; w.state = null; w.send = (ch, p) => { sent.push([ch, p]); return true; };
  ok(w.getHubWindowState().maximized === false && w.minimizeHub() && win.min === 1, "minimize/state");
  let st = w.toggleMaximizeHub();
  ok(win.maxed === true && st.maximized === true && sent.some((s) => s[0] === "hub:window-state"), "maximize pushes state");
  st = w.toggleMaximizeHub();
  ok(win.maxed === false && st.maximized === false, "restore");
  st = w.toggleFullscreenHub();
  ok(win.fs === true && st.fullScreen === true, "fullscreen on");
  st = w.toggleFullscreenHub();
  ok(win.fs === false && st.fullScreen === false, "fullscreen off");
  ok(w.closeHubToTray() === true && win.hidden === true && win.isDestroyed() === false, "close hides only");
}

function testWinIpc() {
  const h = {}, calls = [];
  const win = {
    minimizeHub() { calls.push("min"); return true; },
    toggleMaximizeHub() { calls.push("max"); return { maximized: true, fullScreen: false }; },
    toggleFullscreenHub() { calls.push("full"); return { maximized: false, fullScreen: true }; },
    closeHubToTray() { calls.push("close"); return true; },
    getHubWindowState() { return { maximized: true, fullScreen: false }; },
  };
  registerHubIpc({ ipcMain: { handle: (ch, fn) => { h[ch] = fn; } }, state: {}, hubWindow: win });
  ok(h["hub:win-minimize"]().ok && h["hub:win-toggle-maximize"]().maximized === true, "min/max handlers");
  ok(h["hub:win-toggle-fullscreen"]().fullScreen === true && h["hub:win-close"]().ok, "full/close handlers");
  ok(h["hub:win-state"]().maximized === true && calls.join(",") === "min,max,full,close", "state handler");
  const empty = {};
  registerHubIpc({ ipcMain: { handle: (ch, fn) => { empty[ch] = fn; } }, state: {}, hubWindow: null });
  ok(empty["hub:win-minimize"]().ok === false && empty["hub:win-state"]().maximized === false, "no window safe");
}

function countTray(dir) {
  let n = 0;
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) n += countTray(p);
    else if (f.name.endsWith(".js")) n += (fs.readFileSync(p, "utf8").match(/new Tray\(/g) || []).length;
  }
  return n;
}

function testTrayMerge() {
  const src = rd("src/main/hubWindow.js"), traySrc = rd("src/main/tray.js");
  ok(countTray(path.join(R, "src")) === 1, "single new Tray in runtime src");
  ok((src.match(/new Tray\(/g) || []).length === 1 && !/new Tray\(/.test(traySrc), "tray only in hubWindow");
  ok(src.includes("lightcompass.ico") && traySrc.includes("legacyTrayItems"), "icon + legacy menu reused");
  ok(!/setToolTip\("炉石留牌/.test(traySrc) && traySrc.includes("state._refreshTrayMenu"), "tooltip routed");
  const cfg = { trackerHotkey: "Alt+D", showPlayerTracker: true, showOpponentTracker: false, trackerLocked: false, set(o) { Object.assign(cfg, o); } };
  const side = [], wm = {
    openPlayerPanel(m) { side.push("panel:" + m); }, toggleTrackersVisible() { side.push("toggle"); },
    setTrackerSideVisible(k, v) { side.push(k + ":" + v); }, setTrackerLocked(v) { side.push("lock:" + v); },
  };
  const state = { configStore: { getAll: () => cfg, set: (o) => cfg.set(o) }, windowManager: wm, _hubStatus: { logWatching: true, apiReady: true } };
  let refreshed = 0;
  state._refreshTrayMenu = () => { refreshed += 1; };
  const tpl = buildHubTrayTemplate(state, { onOpen() { side.push("open"); }, onQuit() { side.push("quit"); } });
  const labels = tpl.map((i) => (i && i.label) || "");
  ok(labels.some((l) => l.includes("日志监听：已连接") && l.includes("云端模型：已就绪")), "readonly status item");
  for (const l of ["打开圣光罗盘", "打开设置", "切换记牌器显隐", "显示我方牌库", "显示对手记录", "锁定记牌器位置（鼠标穿透）", "刷新线上留牌数据", "彻底退出"]) ok(labels.some((x) => x.startsWith(l)), l);
  ok(!labels.includes("退出悬浮窗"), "single exit item");
  ok(statusTextOf({ _hubStatus: { logWatching: false, apiReady: false } }).logs === "未连接", "offline status");
  ok(statusTextOf({ _hubStatus: { logWatching: false, apiReady: false } }).api === "纯本地", "no-key status quiet local");
  const basicTpl = buildHubTrayTemplate({ _hubStatus: { logWatching: true, edition: "basic", apiReady: false } }, { onOpen() {}, onQuit() {} });
  const basicLabels = basicTpl.map((i) => (i && i.label) || "");
  ok(basicLabels.some((l) => l.includes("日志监听：已连接") && l.includes("基础版 · 纯本地免费")), "basic tray quiet label");
  ok(!basicLabels.some((l) => /未配置|未启用|缺密钥|失败/.test(l)), "basic tray no alarming prompt");
  const click = (prefix) => {
    const it = tpl.find((i) => i && typeof i.label === "string" && i.label.startsWith(prefix));
    ok(it && typeof it.click === "function", prefix + " clickable");
    it.click({ checked: !cfg.showPlayerTracker });
  };
  click("打开圣光罗盘"); click("彻底退出"); click("切换记牌器显隐"); click("显示我方牌库");
  click("显示对手记录"); click("锁定记牌器位置"); click("刷新线上留牌数据"); click("打开设置");
  ok(side.includes("open") && side.includes("quit") && side.includes("toggle") && side.some((s) => s.startsWith("player:")) && side.some((s) => s.startsWith("opponent:")) && side.some((s) => s.startsWith("lock:")) && refreshed > 0, "legacy callbacks alive");
  const alias = { configStore: state.configStore, windowManager: wm, hub: { window: { tray: { setToolTip() {} }, refreshTrayMenu() { side.push("refresh"); } } } };
  setupTray(alias, { app: { quit() {} }, flushTrackerPush() {}, loadOnlineData() {} });
  ok(alias.tray === alias.hub.window.tray && side.includes("refresh"), "old tray calls routed to single tray");
  const main = rd("src/main/main.js");
  ok(!/new Tray\(/.test(main) && main.includes("setupTray(state, { app, flushTrackerPush, loadOnlineData })"), "main no longer creates tray");
}

async function testControls() {
  const src = rd("src/hub/hubWindowControls.js"), html = rd("src/hub/hub.html"), css = rd("src/hub/hub.css");
  ok(src.length <= 4000 && html.length <= 14500 && css.length <= 14500, "front sizes");
  ok(html.includes('src="./hubWindowControls.js"'), "script included");
  const ids = ["winFullscreenBtn", "winMinimizeBtn", "winMaximizeBtn", "winCloseBtn"];
  for (const id of ids) ok(html.includes(`id="${id}"`), id);
  ok((html.match(/stroke-width="1"/g) || []).length >= 4 && !/[⚡✨🔥🎯🏆]/u.test(src + html), "1px svg / no emoji");
  ok(css.includes("-webkit-app-region: drag") && css.includes("-webkit-app-region: no-drag"), "drag regions");
  ok(css.includes(".app.win-bordered") && css.includes("1px solid rgba(255, 255, 255, 0.08)") && css.includes(".window-btn.win-close:hover") && css.includes("#b06a6a"), "border + close hover");
  const cls = () => { const s = new Set(); return { toggle(c, o) { o ? s.add(c) : s.delete(c); }, contains: (c) => s.has(c) }; };
  const els = {}, calls = [], L = {};
  for (const id of ids) els[id] = { classList: cls(), addEventListener(e, f) { (this._L = this._L || {})[e] = f; } };
  const app = { classList: cls() }, bar = { addEventListener(e, f) { L[e] = f; } };
  const doc = { querySelector: (s) => (s === ".app" ? app : s === ".topbar" ? bar : null), getElementById: (id) => els[id] || null, addEventListener: (e, f) => { L[e] = f; } };
  const bridge = {
    minimizeHub() { calls.push("min"); }, toggleMaximizeHub() { calls.push("max"); },
    toggleFullscreenHub() { calls.push("full"); }, closeHubToTray() { calls.push("close"); },
    getWindowState: async () => ({ ok: true, maximized: false, fullScreen: false }),
    onWindowState: (cb) => { L.state = cb; },
  };
  const prevDoc = global.document, prevWin = global.window;
  global.document = doc; global.window = { lightCompass: bridge };
  try {
    delete require.cache[CTL]; require(CTL);
    for (const [id, name] of [[ids[0], "full"], [ids[1], "min"], [ids[2], "max"], [ids[3], "close"]]) els[id]._L.click();
    L.dblclick({ target: { closest: () => null } });
    L.keydown({ key: "F11", preventDefault() {} });
    await wait();
    ok(calls.join(",") === "full,min,max,close,max,full", "button/dblclick/F11 handlers");
    ok(app.classList.contains("win-bordered"), "initial thin border");
    L.state({ maximized: true, fullScreen: false });
    ok(els.winMaximizeBtn.classList.contains("is-maximized") && !app.classList.contains("win-bordered"), "max hides border");
    L.state({ maximized: false, fullScreen: true });
    ok(els.winFullscreenBtn.classList.contains("is-maximized"), "fullscreen icon state");
  } finally {
    global.document = prevDoc; global.window = prevWin; delete require.cache[CTL];
  }
}

module.exports = async function testFramelessAndSingleTray() {
  console.log("\n=== 93. 无边框顶栏 / F11 / 单一系统托盘断言 ===");
  testFrameless();
  testWinIpc();
  testTrayMerge();
  await testControls();
  console.log("  [PASS] frame:false + 5 控制 IPC + 顶栏按钮/F11 + 单一托盘合并菜单");
};
