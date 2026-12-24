"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const P = require("../../../src/main/packagedEnv");
const L = require("../../../src/main/logsBootstrap");
const { createDataSync } = require("../../../src/main/dataSync");
const { setupHub } = require("../../../src/main/hubBootstrap");
const tray = require("../../../src/main/tray");
const R = path.join(__dirname, "../../..");
const rd = (p) => fs.readFileSync(path.join(R, p), "utf8");
const ok = (c, m) => assert(c, m);
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function testUserData() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc95-ud-"));
  try {
    const from = path.join(tmp, "圣光罗盘"), root = path.join(tmp, "AppData"), to = path.join(root, "hs-mulligan-overlay");
    const cache = path.join(from, "data-cache");
    fs.mkdirSync(cache, { recursive: true });
    for (const name of ["config.json", "match-history.jsonl", "coach-telemetry.jsonl", ".env.local"]) fs.writeFileSync(path.join(from, name), name, "utf8");
    fs.writeFileSync(path.join(cache, "dbf_map.cache"), "dbf", "utf8");
    let current = from, setTo = null;
    const app = { getPath: (k) => (k === "userData" ? current : root), setPath: (_k, v) => { setTo = v; current = v; } };
    const r1 = P.prepareUserData({ app, appDataDir: root, fsImpl: fs });
    ok(r1.skipped === false && setTo === to && r1.migrated.includes(".env.local") && r1.migrated.includes("match-history.jsonl") && r1.migrated.includes("config.json"), "migrate legacy userData");
    ok(fs.readFileSync(path.join(to, ".env.local"), "utf8") === ".env.local", "key file content kept");
    fs.writeFileSync(path.join(to, "config.json"), "new", "utf8");
    const r2 = P.prepareUserData({ app, appDataDir: root, fsImpl: fs });
    ok(r2.skipped === true && fs.readFileSync(path.join(to, "config.json"), "utf8") === "new", "idempotent, never overwrites");
    const old = process.env.PORTABLE_EXECUTABLE_DIR;
    try {
      process.env.PORTABLE_EXECUTABLE_DIR = path.join(tmp, "portable");
      const paths = P.resolveEnvCandidates({ userDataDir: to, isPackaged: true, repoRoot: path.join(tmp, "repo") });
      ok(paths[1] === path.join(path.join(tmp, "portable"), ".env.local"), "PORTABLE_EXECUTABLE_DIR env path");
    } finally {
      if (old === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
      else process.env.PORTABLE_EXECUTABLE_DIR = old;
    }
    const main = rd("src/main/main.js");
    ok(main.includes("prepareUserData({ app })") && main.includes('const { setupTray } = require("./tray")') && typeof tray.setupTray === "function", "main early prepare + tray export fixed");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function testLogs() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc95-lg-"));
  try {
    const saved = path.join(tmp, "Saved", "Logs"), reg = path.join(tmp, "Game"), proc = path.join(tmp, "Running");
    for (const d of [saved, path.join(reg, "Logs"), path.join(proc, "Logs")]) fs.mkdirSync(d, { recursive: true });
    const fakeFs = { statSync: (p) => ({ isDirectory: () => [saved, path.join(reg, "Logs"), path.join(proc, "Logs")].includes(p) }), readFileSync: fs.readFileSync };
    const calls = [];
    const exec = (cmd, args) => {
      calls.push(cmd);
      if (cmd === "reg") return "InstallLocation    REG_SZ    " + reg + "\n";
      if (cmd === "tasklist") return "Hearthstone.exe\n";
      if (cmd === "powershell") return proc + "\\Hearthstone.exe\n";
      throw new Error("unexpected");
    };
    const miss = () => ({ found: false, logsDir: null, candidates: [] });
    const r = L.resolveBootLogsDir({ customDir: "", fsImpl: fakeFs, execFileSyncImpl: exec, platform: "win32", locator: miss });
    ok(r.found && r.logsDir === path.join(reg, "Logs") && r.source === "registry" && calls.includes("reg"), "registry probe");
    const r2 = L.resolveBootLogsDir({ customDir: path.join(tmp, "Saved"), fsImpl: fakeFs, execFileSyncImpl: () => { throw new Error("no commands"); }, platform: "win32", locator: miss });
    ok(r2.found && r2.logsDir === saved && r2.source === "custom-saved", "saved path wins");
    const logText = [
      "I 00:00:00 CREATE_GAME", "D 00:00:01 ENTITY card=1", "D 00:00:02 ZONE hand",
      "I 00:01:00 GAME_END", "I 00:02:00 CREATE_GAME", "D 00:02:01 ENTITY card=2", "D 00:02:02 MULLIGAN",
    ].join("\n");
    const logFile = path.join(tmp, "Power.log");
    fs.writeFileSync(logFile, logText, "utf8");
    const fed = [];
    const s1 = L.scanActiveGame({ logsDir: tmp, fsImpl: fs, feedLine: (line) => fed.push(line) });
    ok(s1.scanned === true && s1.fromLine === 5 && fed.length === 3 && fed[0] === "I 00:02:00 CREATE_GAME" && fed[2] === "D 00:02:02 MULLIGAN", "hot-start replays active game");
    const ended = path.join(tmp, "ended");
    fs.mkdirSync(ended, { recursive: true });
    fs.writeFileSync(path.join(ended, "Power.log"), "CREATE_GAME\nGAME_END\n", "utf8");
    const fed2 = [];
    ok(L.scanActiveGame({ logsDir: ended, fsImpl: fs, feedLine: (line) => fed2.push(line) }).scanned === false && fed2.length === 0, "ended game not replayed");
    ok(L.scanActiveGame({ logsDir: path.join(tmp, "missing"), fsImpl: fs, feedLine: () => {} }).reason === "no_file", "missing log safe");
    const state = { configStore: { get: () => saved }, parser: { feedLine: () => {} } }, handles = {}, sends = [];
    const fakeWin = { createWindow() {}, createTray() {}, send(c, p) { sends.push([c, p]); return true; }, notifyHistory() { return true; }, refreshTrayMenu() {}, focusMatch() {}, show() {}, destroy() {} };
    setupHub({ app: null, ipcMain: { handle: (c, f) => { handles[c] = f; } }, state, userDataDir: path.join(tmp, "userData"), smokeTest: false, windowFactory: () => fakeWin, fsImpl: { ...fs, existsSync: (p) => fs.existsSync(p) && !String(p).includes("coach-telemetry") } });
    ok(state.bootLogs && state.bootLogs.logsDir === saved && state._scanActiveGame === undefined, "hubBootstrap skips root full-read scan");
    const src = rd("src/main/logWatchers.js"), main = rd("src/main/main.js");
    ok(!src.includes("_scanActiveGame") && main.includes("state.bootLogs && state.bootLogs.logsDir"), "watcher native tail catchup wiring");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function testLoadingFallback() {
  const state = {
    dataStatus: { loading: true, error: null }, dataClient: { decks: [{ "卡组代码": "AAEC" }], cardIdIndex: new Map(), loadIndex: async () => { throw new Error("offline"); }, loadDbfMap: async () => { throw new Error("offline"); } },
  };
  let pushes = 0, flushes = 0;
  const ds = createDataSync({ state, diag: () => {}, pushPanelState: () => { pushes += 1; }, flushTrackerPush: () => { flushes += 1; }, evaluateMulligan: () => null, getDeckOverviewTips: () => "", buildDeckProfile: () => ({}), findPlaybook: () => null });
  await ds.loadOnlineData({ silent: true });
  ok(state.dataStatus.loading === false && state.dataStatus.error === null && pushes > 0 && flushes > 0, "silent failure clears loading");
  const src = rd("src/main/dataSync.js");
  ok(src.includes("withDeadline(") && src.includes("6000") && src.includes("data sync deadline"), "6s deadline fallback");
}

function testSizes() {
  const limits = [
    ["src/main/main.js", 19500], ["src/main/packagedEnv.js", 6500], ["src/main/logsBootstrap.js", 15500],
    ["src/main/hubBootstrap.js", 15500], ["src/main/logWatchers.js", 15500], ["src/main/dataSync.js", 15500],
    ["scripts/replay/sections/95-packaged-watcher-boot.js", 12000],
  ];
  for (const [f, max] of limits) { const n = fs.statSync(path.join(R, f)).size; ok(n <= max, `${f} ${n}>${max}`); }
  ok(!/writeFileSync|appendFileSync/.test(rd("src/main/logsBootstrap.js")), "log bootstrap read-only");
}

module.exports = async function testPackagedWatcherBoot() {
  console.log("\n=== 95. 打包态配置继承 / 日志热启动 / 卡组加载回退断言 ===");
  testUserData();
  testLogs();
  await testLoadingFallback();
  testSizes();
  console.log("  [PASS] userData 迁移 + PORTABLE_EXECUTABLE_DIR + Logs 增强探测 + CREATE_GAME 热启动 + loading 快速回退");
};
