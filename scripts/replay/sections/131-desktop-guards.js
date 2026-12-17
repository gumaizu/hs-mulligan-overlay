"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const D = require("../../../src/main/desktopGuards");

const ROOT = path.join(__dirname, "../../..");

function testConstraints() {
  const gp = path.join(ROOT, "src/main/desktopGuards.js");
  assert(fs.statSync(gp).size <= 5000 && fs.statSync(__filename).size <= 4000, "size limits");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(gp, "utf8")), "no electron");
  const mp = path.join(ROOT, "src/main/main.js");
  assert(fs.statSync(mp).size <= 19800, "main.js <= 19800 B");
  const m = fs.readFileSync(mp, "utf8");
  const i = m.indexOf("applyLoopbackProxyBypass(app)");
  assert(i > 0 && i < m.indexOf("app.whenReady()") && m.includes("bindCloseGuard("), "main.js wired");
}

function testLoopbackBypass() {
  const calls = [];
  const app = { commandLine: { appendSwitch: (k, v) => calls.push([k, v]) } };
  assert(D.applyLoopbackProxyBypass(app) && D.applyLoopbackProxyBypass(app), "idempotent");
  assert(calls.length === 1 && calls[0][0] === "proxy-bypass-list" && calls[0][1] === D.LOOPBACK_PROXY_BYPASS, "switch");
  assert(D.LOOPBACK_PROXY_BYPASS.includes("<-loopback>") && D.LOOPBACK_PROXY_BYPASS.includes("127.0.0.1"), "list");
  assert(!D.applyLoopbackProxyBypass(null) && !D.applyLoopbackProxyBypass({}), "missing app");
  assert(!D.applyLoopbackProxyBypass({ commandLine: { appendSwitch() { throw new Error("fail"); } } }), "throw");
  const bad = {};
  Object.defineProperty(bad, "commandLine", { get() { throw new Error("boom"); } });
  assert(!D.applyLoopbackProxyBypass(bad), "getter throw");
}

function testCloseDecision() {
  for (const c of [{ inGame: true }, { gamePhase: "MULLIGAN" }, { gamePhase: "IN_GAME" }, { gamePhase: "GAME_CREATED" }, { gamePhase: "换牌" }]) {
    assert(D.shouldHideWindowOnClose(c) === true, JSON.stringify(c));
  }
  for (const c of [{}, { gamePhase: "" }, { gamePhase: "IDLE" }, { gamePhase: "LOBBY" }, { gamePhase: "GAME_OVER" }, { isQuitting: true, inGame: true, gamePhase: "IN_GAME" }, { isSmoke: true, inGame: true, gamePhase: "IN_GAME" }]) {
    assert(D.shouldHideWindowOnClose(c) === false, JSON.stringify(c));
  }
}

function testBindCloseGuard() {
  const mkWin = () => {
    const ls = {};
    return {
      hidden: 0,
      hide() { this.hidden += 1; },
      on(e, fn) { (ls[e] = ls[e] || []).push(fn); },
      removeAllListeners(e) { delete ls[e]; },
      emitClose() {
        let prev = false;
        for (const fn of ls.close || []) fn({ preventDefault: () => { prev = true; } });
        return prev;
      },
    };
  };
  let phase = "MULLIGAN";
  const appLs = {}, win = mkWin();
  win.on("close", (e) => { e.preventDefault(); win.hide(); });
  D.bindCloseGuard({
    app: { on: (e, fn) => (appLs[e] = appLs[e] || []).push(fn) },
    state: { parser: { getState: () => ({ phase }) }, hub: { window: { win, quitting: false } } },
    isSmoke: false,
  });
  assert(win.emitClose() && win.hidden === 1, "mulligan hide");
  phase = "IDLE";
  assert(!win.emitClose() && win.hidden === 1, "idle close");
  phase = "IN_GAME";
  for (const fn of appLs["before-quit"] || []) fn();
  assert(!win.emitClose() && win.hidden === 1, "before-quit close");

  const sw = mkWin();
  D.bindCloseGuard({ app: null, state: { parser: { getState: () => ({ phase: "IN_GAME" }) }, hub: { window: { win: sw } } }, isSmoke: true });
  assert(!sw.emitClose() && sw.hidden === 0, "smoke close");
}

module.exports = async function testDesktopGuards() {
  console.log("\n=== 131. 本地回环代理绕过与对局关窗防误杀守卫 ===");
  testConstraints();
  testLoopbackBypass();
  testCloseDecision();
  testBindCloseGuard();
  console.log("  [PASS] 回环代理开关幂等/兜底 + 对局隐托盘/空闲退出放行 + main.js 体积守卫");
};
