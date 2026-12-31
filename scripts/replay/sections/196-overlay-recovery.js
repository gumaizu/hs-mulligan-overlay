"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { registerIpcHandlers } = require("../../../src/main/ipcHandlers");

module.exports = async function testOverlayRecovery() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-a03-"));
  const electron = require.resolve("electron");
  const manager = require.resolve("../../../src/main/windowManager");
  const original = [require.cache[electron], require.cache[manager]];
  const saved = [global.setTimeout, global.clearTimeout, Date.now];
  const timers = new Set();
  let now = 1000;
  function tick(ms) {
    const end = now + ms;
    for (let n = 0; ; n++) {
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      assert(n < 50, "恢复定时器不得循环");
      timers.delete(next);
      now = next.at;
      next.fn();
    }
    now = end;
  }
  const screen = new EventEmitter();
  screen.getPrimaryDisplay = () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } });
  screen.getAllDisplays = () => [screen.getPrimaryDisplay()];
  const events = ["display-metrics-changed", "display-added", "display-removed"];
  const windows = [];
  const handlers = new Map();
  const ipcMain = {
    handle(name, fn) {
      assert(!handlers.has(name), "重复 IPC " + name);
      handlers.set(name, fn);
    },
  };
  class Win extends EventEmitter {
    constructor(opts) {
      super();
      windows.push(this);
      this.opts = opts;
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.visible = this.dead = false;
      this.loads = 0;
      this.sent = [];
      const wc = this.webContents = new EventEmitter();
      wc.isDestroyed = () => this.dead || wc.dead;
      wc.isLoading = () => this.loading;
      wc.send = (...args) => this.sent.push(args);
    }
    loadFile(file, opts) {
      this.loads++;
      this.file = file;
      this.side = opts?.query.side;
      this.loading = true;
    }
    finish() {
      // 模拟 tracker.js 的首次拉取，使用生产 IPC 注册函数和当前投影。
      if (this.side) this.state = handlers.get("tracker:get-state")();
      if (this.side === "player") this.panel = handlers.get("panel:get-state")();
      this.loading = false;
      this.webContents.emit("did-finish-load");
    }
    crash(reason = "crashed") { this.webContents.emit("render-process-gone", {}, { reason }); }
    close() {
      this.emit("close", {});
      this.webContents.dead = true;
      this.webContents.emit("destroyed");
      this.destroy();
    }
    destroy() {
      this.dead = true;
      this.visible = false;
      this.emit("closed");
      if (!this.webContents.dead) this.webContents.emit("destroyed");
    }
    setTitle() {}
    setAlwaysOnTop(...args) { this.top = args; }
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(...args) { this.mouse = args; }
    setBounds(bounds) { this.bounds = bounds; }
    getBounds() { return { ...this.bounds }; }
    isDestroyed() { return this.dead; }
    isVisible() { return this.visible; }
    showInactive() { this.visible = true; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
  }

  let wm, foreground = true, turn = 1, pushes = 0;
  const cfg = { trackerLocked: true, showPlayerTracker: true, showOpponentTracker: true };
  const configStore = { getAll: () => ({ ...cfg }), set: patch => Object.assign(cfg, patch) };
  const tracker = path.join(dir, "tracker.html");
  const frame = { x: 20, bottom: 180, width: 450, maxHeight: 68 };
  try {
    global.setTimeout = (fn, ms) => {
      const timer = { fn, at: now + ms };
      timers.add(timer);
      return timer;
    };
    global.clearTimeout = timer => timers.delete(timer);
    Date.now = () => now;
    require.cache[electron] = { loaded: true, exports: { BrowserWindow: Win, screen, ipcMain } };
    delete require.cache[manager];
    const { WindowManager } = require(manager);
    wm = new WindowManager({
      configStore, preloadPath: path.join(dir, "preload.js"),
      slotStripHtmlPath: path.join(dir, "strip.html"),
      isHearthstoneForeground: () => foreground, foregroundPollMs: 60000,
    });
    registerIpcHandlers({
      ipcMain, state: { configStore, windowManager: wm },
      buildTrackerState: () => ({ turn, active: true, locked: cfg.trackerLocked }),
      buildPanelState: () => ({ turn }), flushTrackerPush: () => pushes++,
    });
    const count = handlers.size;
    const refresh = () => wm._visibilityGuard.refresh();
    const visible = () => [wm.trackerWins.player?.visible, wm.trackerWins.opponent?.visible, wm.slotStripWin?.visible];
    wm.createTrackers(tracker);
    const { player, opponent } = wm.trackerWins;
    player.finish();
    opponent.finish();
    wm.setMatchActive(true);
    await refresh();
    wm.showSlotStrip(frame, { kind: "discover" });
    const strip = wm.slotStripWin;
    strip.finish();
    assert.deepEqual(visible(), [true, true, true]);

    wm.setTrackerContentHeight("opponent", 503);
    opponent.bounds.x = 71;
    opponent.emit("moved");
    for (const old of [opponent, player]) {
      const side = old.side;
      const before = windows.length;
      old.destroy();
      for (let i = 0; i < 20; i++) wm.showTrackers();
      tick(299);
      assert.equal(windows.length, before);
      tick(1);
      const next = wm.trackerWins[side];
      assert.notEqual(next, old);
      assert.equal(next.side, side);
      assert.equal(next.file, tracker);
      assert.equal(next.opts.transparent, true);
      assert.deepEqual(next.top, [true, "screen-saver"]);
      assert.deepEqual(next.mouse, [true, { forward: true }]);
      assert.deepEqual(next.bounds, old.bounds);
      turn++;
      next.finish();
      assert.deepEqual(next.state, { turn, active: true, locked: true });
      if (side === "player") assert.deepEqual(next.panel, { turn });
      old.emit("closed");
      old.emit("moved");
      old.crash();
      old.webContents.emit("did-finish-load");
      for (let i = 0; i < 20; i++) wm.showTrackers();
      tick(7000);
      assert.equal(wm.trackerWins[side], next);
      assert.equal(windows.length, before + 1);
      assert.deepEqual(visible(), [true, true, true]);
    }

    const p = wm.trackerWins.player;
    const o = wm.trackerWins.opponent;
    o.crash("clean-exit");
    tick(60000);
    assert.equal(o.loads, 1);
    o.crash();
    o.crash("oom");
    tick(300);
    assert.equal(o.loads, 2);
    assert.equal(wm.trackerWins.opponent, o);
    turn++;
    o.finish();
    assert.equal(o.state.turn, turn);
    assert.equal(pushes, 0);
    assert.equal(handlers.size, count);
    for (const event of events) assert.equal(screen.listenerCount(event), 1);

    // 按需创建也必须受限。关闭后更新内容，加载结束仅补最新帧。
    strip.destroy();
    const newest = { kind: "discover", turn };
    wm.showSlotStrip(frame, newest);
    assert.equal(wm.slotStripWin, null);
    tick(300);
    const s = wm.slotStripWin;
    s.finish();
    assert.deepEqual(s.sent.at(-1), ["slotstrip:data", newest]);
    const n = s.sent.length;
    strip.emit("closed");
    strip.webContents.emit("did-finish-load");
    assert.equal(s.sent.length, n);
    assert.equal(wm.slotStripWin, s);
    s.crash("killed");
    tick(1200);
    assert.equal(s.loads, 2);
    wm.hideSlotStrip();
    s.finish();
    assert.equal(s.visible, false);
    assert.deepEqual(s.sent.at(-1), ["slotstrip:data", null]);

    p.destroy();
    wm.hideTrackers();
    tick(300);
    const hidden = wm.trackerWins.player;
    hidden.finish();
    assert.deepEqual(visible(), [false, false, false]);
    wm.showTrackers();
    handlers.get("tracker:hide-side")({}, "player");
    hidden.crash();
    tick(1200);
    hidden.finish();
    assert.equal(pushes, 1, "仅用户操作引起业务推送");
    assert.equal(cfg.showPlayerTracker, false);
    assert.deepEqual(visible(), [false, true, false]);

    wm.setMatchActive(false);
    await refresh();
    wm.showSlotStrip(frame, { kind: "arenaDraft" });
    await refresh();
    assert.deepEqual(visible(), [false, false, true]);
    tick(60000);
    s.destroy();
    tick(300);
    wm.slotStripWin.finish();
    assert.deepEqual(visible(), [false, false, true]);
    foreground = false;
    await refresh();
    wm.slotStripWin.destroy();
    tick(1200);
    assert.equal(wm.slotStripWin, null);
    foreground = true;
    await refresh();
    assert.deepEqual(visible(), [false, false, true]);
    wm.showSlotStrip(frame, { kind: "arenaCut" });
    wm.slotStripWin.finish();
    assert.deepEqual(wm.slotStripWin.sent.at(-1), ["slotstrip:data", { kind: "arenaCut" }]);
    wm.hideSlotStrip();
    await refresh();
    assert.deepEqual(visible(), [false, false, false]);

    // 主动关闭即使撞上待执行的恢复，也不得复活。旧窗口不能夺取新面板的请求。
    wm.openPlayerPanel("setup");
    await refresh();
    player.emit("blur");
    assert.equal(wm._visibilityGuard.isPanelOverride(), true);
    hidden.crash();
    hidden.close();
    wm.setMatchActive(true);
    await refresh();
    tick(60000);
    wm.showTrackers();
    assert.equal(wm.trackerWins.player, null);
    assert.equal(wm._visibilityGuard.isPanelOverride(), false);

    // 即使每次都 did-finish-load，连续异常也不能清零计数。
    const start = windows.length;
    for (const delay of [300, 1200, 4800]) {
      wm.trackerWins.opponent.destroy();
      tick(delay - 1);
      assert.equal(wm.trackerWins.opponent, null);
      tick(1);
      wm.trackerWins.opponent.finish();
    }
    wm.trackerWins.opponent.destroy();
    for (let i = 0; i < 20; i++) wm.showTrackers();
    tick(120000);
    assert.equal(windows.length, start + 3);
    assert.equal(wm.trackerWins.opponent, null);
    const last = wm.slotStripWin;
    const loads = last.loads;
    for (let i = 0; i < 8; i++) {
      last.crash();
      tick(5000);
      if (last.loading) last.finish();
    }
    assert.equal(last.loads, loads + 3);
    last.destroy();
    for (let i = 0; i < 20; i++) wm.showSlotStrip(frame, newest);
    tick(120000);
    assert.equal(wm.slotStripWin, null);

    wm.dispose();
    for (const event of events) assert.equal(screen.listenerCount(event), 0);
    wm = new WindowManager({
      configStore, preloadPath: path.join(dir, "preload.js"),
      slotStripHtmlPath: path.join(dir, "strip.html"), isHearthstoneForeground: () => true,
    });
    wm.createTrackers(tracker);
    wm.setMatchActive(true);
    await refresh();
    const shell = wm.trackerWins.opponent;
    shell.webContents.dead = true;
    shell.webContents.emit("destroyed");
    tick(300);
    assert.equal(shell.dead, true);
    assert.equal(wm.trackerWins.opponent.visible, true);
    assert.equal(timers.size, 0, "空壳销毁和重建只占一次恢复");
    const quitting = wm.trackerWins.player;
    quitting.crash();
    wm.trackerWins.opponent.destroy();
    const total = windows.length;
    const main = fs.readFileSync(path.resolve(__dirname, "../../../src/main/main.js"), "utf8");
    assert.match(main, /app\.on\("before-quit", [^\n]*windowManager\?\.dispose\(\)/);
    wm.dispose();
    wm.createTrackers(tracker);
    wm.showSlotStrip(frame, newest);
    wm.showTrackers();
    tick(120000);
    assert.equal(quitting.loads, 1);
    assert.equal(windows.length, total);
    assert.equal(timers.size, 0);
    for (const event of events) assert.equal(screen.listenerCount(event), 0);
    assert.equal(handlers.size, count);
    console.log("  [PASS] A03 双侧记牌窗和贴牌条恢复、最新状态、显隐、限次、旧回调与退出");
  } finally {
    wm?.dispose();
    [global.setTimeout, global.clearTimeout, Date.now] = saved;
    [electron, manager].forEach((id, i) => {
      if (original[i]) require.cache[id] = original[i];
      else delete require.cache[id];
    });
    fs.rmdirSync(dir);
  }
};
