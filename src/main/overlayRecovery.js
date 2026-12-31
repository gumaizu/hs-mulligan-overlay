"use strict";

// 每个窗口独立计数。加载成功后还须稳定运行一分钟，避免刚加载完就崩溃的循环。
const DELAYS = [300, 1200, 4800];
const STABLE_MS = 60000;

class OverlayRecovery {
  constructor() {
    this.slots = new Map();
    this.disposed = false;
  }

  canCreate(key) {
    const slot = this.slots.get(key);
    return !this.disposed && !slot?.timer && !slot?.blocked;
  }

  watch(key, win, { current, closed, recreate, load }) {
    const slot = this.slots.get(key) || { attempts: 0 };
    this.slots.set(key, slot);
    const owner = slot.owner = Symbol(key);
    const wc = win.webContents;
    let closeRequest = null;
    const owns = () => !this.disposed && slot.owner === owner;
    const live = () => owns() && current() === win && !win.isDestroyed();
    const closing = () => closeRequest && !closeRequest.defaultPrevented;

    const cancel = () => {
      clearTimeout(slot.timer);
      slot.timer = null;
    };
    const schedule = () => {
      if (!owns() || closing() || slot.timer || slot.blocked) return;
      if (slot.readyAt != null && Date.now() - slot.readyAt >= STABLE_MS) slot.attempts = 0;
      slot.readyAt = null;
      if (slot.attempts >= DELAYS.length) {
        slot.blocked = true;
        return;
      }
      slot.timer = setTimeout(() => {
        if (!owns() || closing()) return cancel();
        slot.attempts++;
        try {
          // 空壳的同步 closed 和本次恢复共用一次计数，不再另排定时器。
          if (live() && wc.isDestroyed()) win.destroy();
          slot.timer = null;
          if (!owns() || closing()) return;
          if (!current()) recreate();
          else if (live() && !wc.isDestroyed()) loadPage();
        } catch {
          slot.timer = null;
          schedule();
        }
      }, DELAYS[slot.attempts]);
      slot.timer.unref?.();
    };
    const loadPage = () => {
      // 渲染进程可能在首次导航完成前退出，重用本地路径和 side 查询参数。
      load()?.catch(() => {
        if (live()) schedule();
      });
    };

    win.on("close", (event) => {
      if (live()) closeRequest = event || {};
    });
    win.on("closed", () => {
      if (!owns() || current() !== win) return;
      closed();
      if (closing()) cancel();
      else schedule();
    });
    wc.on("render-process-gone", (_event, details) => {
      if (live() && details?.reason !== "clean-exit") schedule();
    });
    wc.on("destroyed", () => {
      if (live()) schedule();
    });
    wc.on("did-finish-load", () => {
      if (!live()) return;
      cancel();
      slot.readyAt = Date.now();
    });
    loadPage();
  }

  dispose() {
    this.disposed = true;
    for (const slot of this.slots.values()) clearTimeout(slot.timer);
    this.slots.clear();
  }
}

module.exports = { OverlayRecovery };
