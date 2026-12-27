"use strict";

const { spawn: defaultSpawn } = require("child_process");

/**
 * 悬浮窗显隐双条件守卫（纯 Node，零 electron 依赖）。
 *
 * 只有「正在对局 && 前台窗口是 Hearthstone.exe」同时成立才允许显示双侧记牌窗 + 贴牌条。
 * 另外留一个面板临时放行标志：托盘打开设置面板时不受双条件限制，面板失焦/关闭即恢复守卫。
 *
 * 前台窗口探测默认走常驻 PowerShell（user32!GetForegroundWindow + 进程名比对），
 * 只在 inMatch 为真时启动，父进程退出或 stop() 时自动结束；单测可直接注入
 * isHearthstoneForeground / isInMatch，不碰真实进程与计时器。
 */

const FOREGROUND_POLL_MS = 300;

function buildForegroundScript(parentPid, sleepMs) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'Add-Type -TypeDefinition @"',
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class HsOverlayFg {",
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
    "}",
    '"@',
    `$parentId = ${Number(parentPid) || 0}`,
    `$sleepMs = ${Math.max(80, Math.round(Number(sleepMs) || FOREGROUND_POLL_MS))}`,
    "while ($true) {",
    "  if ($parentId -gt 0 -and -not (Get-Process -Id $parentId -ErrorAction SilentlyContinue)) { break }",
    "  $h = [HsOverlayFg]::GetForegroundWindow()",
    "  if ($h -eq [IntPtr]::Zero -or [HsOverlayFg]::IsIconic($h)) { [Console]::Out.WriteLine('0'); Start-Sleep -Milliseconds $sleepMs; continue }",
    "  $procId = 0",
    "  [void][HsOverlayFg]::GetWindowThreadProcessId($h, [ref]$procId)",
    "  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue",
    "  if ($p -and $p.ProcessName -ieq 'Hearthstone') { [Console]::Out.WriteLine('1') } else { [Console]::Out.WriteLine('0') }",
    "  Start-Sleep -Milliseconds $sleepMs",
    "}",
  ].join("\n");
}

function createHearthstoneForegroundProbe({
  spawn = defaultSpawn,
  parentPid = process.pid,
  pollMs = FOREGROUND_POLL_MS,
} = {}) {
  const script = buildForegroundScript(parentPid, pollMs);
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  let child = null;
  let current = false;
  let buffer = "";

  function start() {
    if (child) return;
    current = false;
    buffer = "";
    let proc = null;
    try {
      proc = spawn(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
      );
    } catch {
      child = null;
      return;
    }
    if (!proc) return;
    child = proc;
    if (typeof proc.unref === "function") proc.unref();
    if (proc.stdout) {
      if (typeof proc.stdout.setEncoding === "function") proc.stdout.setEncoding("utf8");
      if (typeof proc.stdout.on === "function") {
        proc.stdout.on("error", () => {});
        proc.stdout.on("data", (chunk) => {
          if (child !== proc) return;
          buffer += String(chunk || "");
          let idx = buffer.indexOf("\n");
          while (idx >= 0) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line === "1") current = true;
            else if (line === "0") current = false;
            idx = buffer.indexOf("\n");
          }
        });
      }
    }
    const clear = () => {
      if (child === proc) {
        child = null;
        current = false;
        buffer = "";
      }
    };
    proc.on("exit", clear);
    proc.on("error", clear);
  }

  function stop() {
    const proc = child;
    child = null;
    current = false;
    buffer = "";
    if (!proc) return;
    try {
      if (proc.stdout && typeof proc.stdout.destroy === "function") proc.stdout.destroy();
    } catch {
      // ignore
    }
    try {
      proc.kill();
    } catch {
      // 进程已退出
    }
  }

  return {
    start,
    stop,
    current: () => current,
    isRunning: () => Boolean(child),
  };
}

function createOverlayVisibilityGuard({
  isHearthstoneForeground = null,
  isInMatch = () => false,
  onVisibilityChange = () => {},
  pollIntervalMs = FOREGROUND_POLL_MS,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  probe = null,
} = {}) {
  const foregroundProbe = isHearthstoneForeground ? null : probe || createHearthstoneForegroundProbe({ pollMs: pollIntervalMs });
  const readForeground = isHearthstoneForeground || (() => Boolean(foregroundProbe && foregroundProbe.current()));

  let panelOverride = false;
  let started = false;
  let timer = null;
  let running = false;
  let dirty = false;
  let currentRun = Promise.resolve();
  let last = {
    inMatch: false,
    foreground: false,
    panelOverride: false,
    overlayAllowed: false,
    visible: false,
  };

  function sameState(a, b) {
    return (
      a.inMatch === b.inMatch &&
      a.foreground === b.foreground &&
      a.panelOverride === b.panelOverride &&
      a.overlayAllowed === b.overlayAllowed &&
      a.visible === b.visible
    );
  }

  async function evaluateOnce() {
    let inMatch = false;
    try {
      inMatch = Boolean(isInMatch());
    } catch {
      inMatch = false;
    }

    if (foregroundProbe) {
      if (inMatch) foregroundProbe.start();
      else foregroundProbe.stop();
    }

    let foreground = false;
    if (inMatch && !panelOverride) {
      try {
        foreground = Boolean(await readForeground());
      } catch {
        foreground = false;
      }
    }

    const overlayAllowed = inMatch && foreground;
    const next = {
      inMatch,
      foreground,
      panelOverride,
      overlayAllowed,
      visible: panelOverride || overlayAllowed,
    };
    if (!sameState(last, next)) {
      last = next;
      try {
        onVisibilityChange({ ...next });
      } catch {
        // 回调异常不能拖垮轮询
      }
    }
    return next;
  }

  /** 合并并发刷新：检查期间又有新请求只置脏位，跑完再补一轮。 */
  function refresh() {
    if (running) {
      dirty = true;
      return currentRun;
    }
    running = true;
    currentRun = (async () => {
      try {
        do {
          dirty = false;
          await evaluateOnce();
        } while (dirty);
      } catch {
        // 守卫绝不向调用方抛错
      } finally {
        running = false;
      }
      return { ...last };
    })();
    return currentRun;
  }

  function start() {
    if (started) return;
    started = true;
    timer = setIntervalFn(() => {
      refresh();
    }, Math.max(50, Number(pollIntervalMs) || FOREGROUND_POLL_MS));
    if (timer && typeof timer.unref === "function") timer.unref();
    refresh();
  }

  function stop() {
    if (timer) {
      clearIntervalFn(timer);
      timer = null;
    }
    started = false;
    if (foregroundProbe) foregroundProbe.stop();
  }

  function setPanelOverride(flag) {
    panelOverride = Boolean(flag);
    return refresh();
  }

  return {
    start,
    stop,
    refresh,
    setPanelOverride,
    isPanelOverride: () => panelOverride,
    isStarted: () => started,
    isVisible: () => last.visible,
    isOverlayAllowed: () => last.overlayAllowed,
    getState: () => ({ ...last }),
  };
}

module.exports = {
  FOREGROUND_POLL_MS,
  buildForegroundScript,
  createHearthstoneForegroundProbe,
  createOverlayVisibilityGuard,
};
