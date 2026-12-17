"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const P = require("../../../src/main/packagedEnv");
const R = path.join(__dirname, "../../..");
const rd = (p) => fs.readFileSync(path.join(R, p), "utf8");
const ok = (c, m) => assert(c, m);

function testEnvPriority() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc94-env-"));
  try {
    const user = path.join(tmp, "userData"), exe = path.join(tmp, "exe"), repo = path.join(tmp, "repo");
    for (const d of [user, exe, repo]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(user, ".env.local"), "GEMINI_API_KEY=AIzaSyUserKey0000000000000000000\nUSER_ONLY=u1\n", "utf8");
    fs.writeFileSync(path.join(exe, ".env.local"), "GEMINI_API_KEY=AIzaSyExeKey00000000000000000000\nEXE_ONLY=e1\n", "utf8");
    fs.writeFileSync(path.join(repo, ".env.local"), "GEMINI_API_KEY=AIzaSyRepoKey00000000000000000000\nREPO_ONLY=r1\n", "utf8");
    const dev = P.resolveEnvCandidates({ userDataDir: user, execDir: exe, repoRoot: repo, isPackaged: false });
    const prod = P.resolveEnvCandidates({ userDataDir: user, execDir: exe, repoRoot: repo, isPackaged: true });
    ok(dev.length === 2 && dev[0] === path.join(user, ".env.local") && dev[1] === path.join(repo, ".env.local"), "dev order user>repo");
    ok(prod.length === 2 && prod[0] === path.join(user, ".env.local") && prod[1] === path.join(exe, ".env.local"), "packed order user>exe");
    const d = P.loadPackagedEnv({ userDataDir: user, execDir: exe, repoRoot: repo, isPackaged: false, env: {}, fsImpl: fs });
    ok(d.paths.length === 2 && d.loaded && d.applied.includes("USER_ONLY") && d.applied.includes("REPO_ONLY"), "dev files loaded");
    const envD = { GEMINI_API_KEY: "AIzaSyEnvOverride0000000000000000000" };
    const d2 = P.loadPackagedEnv({ userDataDir: user, execDir: exe, repoRoot: repo, isPackaged: false, env: envD, fsImpl: fs });
    ok(d2.kept.includes("GEMINI_API_KEY") && envD.GEMINI_API_KEY.startsWith("AIzaSyEnvOverride"), "process.env wins");
    const envP = {};
    P.loadPackagedEnv({ userDataDir: user, execDir: exe, repoRoot: repo, isPackaged: true, env: envP, fsImpl: fs });
    ok(envP.GEMINI_API_KEY === "AIzaSyUserKey0000000000000000000" && envP.EXE_ONLY === "e1" && envP.REPO_ONLY === undefined, "user key beats exe; repo skipped");
    ok(P.userDataFile({ getPath: () => user }, "match-history.jsonl") === path.join(user, "match-history.jsonl"), "writes under userData");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function testResourceFallback() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc94-res-"));
  try {
    const repo = path.join(tmp, "repo"), res = path.join(tmp, "resources");
    for (const d of [repo, res, path.join(res, "app.asar"), path.join(res, "app.asar", "assets"), path.join(res, "facts")]) fs.mkdirSync(d, { recursive: true });
    const ico = path.join(res, "app.asar", "assets", "lightcompass.ico");
    fs.writeFileSync(ico, "ico", "utf8");
    const fakeFs = { existsSync: (p) => p === ico, statSync: () => ({ isFile: () => true }) };
    const a = P.resolveAssetPath("assets/lightcompass.ico", { isPackaged: true, resourcesPath: res, fsImpl: fakeFs });
    ok(a === ico, "asar read-only asset");
    ok(P.resolveFactsPath({ isPackaged: true, resourcesPath: res, repoRoot: repo, fsImpl: fs }) === path.join(res, "facts"), "resources/facts fallback");
    const sibling = path.resolve(repo, "..", "HearthPilot", "fasterstone", "facts");
    ok(P.resolveFactsPath({ isPackaged: false, repoRoot: repo, fsImpl: fs }) === (fs.existsSync(sibling) ? sibling : path.join(repo, "data", "facts")), "dev facts path");
    const penv = rd("src/main/packagedEnv.js");
    ok(!/writeFileSync|appendFileSync|mkdirSync/.test(penv.slice(0, penv.indexOf("function prepareUserData"))), "path helper is read-only");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function testSingleInstance() {
  const mk = (locked) => {
    const spy = { locks: 0, quits: 0, events: {}, on(e, f) { this.events[e] = f; }, requestSingleInstanceLock() { this.locks += 1; return locked; }, quit() { this.quits += 1; } };
    return spy;
  };
  let fired = 0;
  const cb = () => { fired += 1; };
  const smokeApp = mk(true);
  ok(P.setupSingleInstance({ app: smokeApp, smokeTest: true, onSecondInstance: cb }).enabled === false && smokeApp.locks === 0 && fired === 0, "smoke skips lock");
  const a = mk(true);
  const r = P.setupSingleInstance({ app: a, smokeTest: false, onSecondInstance: cb });
  ok(r.enabled === true && r.locked === true && a.locks === 1 && typeof a.events["second-instance"] === "function", "lock acquired");
  a.events["second-instance"]();
  ok(fired === 1, "second-instance focuses hub");
  const b = mk(false);
  const r2 = P.setupSingleInstance({ app: b, smokeTest: false, onSecondInstance: cb });
  ok(r2.enabled === true && r2.locked === false && b.quits === 1 && !b.events["second-instance"] && fired === 1, "duplicate quits quietly");
}

function testBuilderConfig() {
  const yml = rd("electron-builder.yml"), pkg = JSON.parse(rd("package.json")), gi = rd(".gitignore"), sz = rd("scripts/check-size.mjs");
  for (const s of ["appId: com.lightcompass.hs", "productName: 圣光罗盘", "output: dist", "icon: assets/lightcompass.ico", "target: portable", "artifactName: 圣光罗盘.exe", "src/**/*", "assets/**/*", "data/**/*", "scripts/smoke/**/*", '!**/.env.local', '!**/*.env*', '!scripts/replay/**', '!docs/**', '!*.bat', 'facts/violet-hold-2026-09.json', 'facts/violet-hold-2026-09.zhCN.json']) ok(yml.includes(s), s);
  ok(!/AIza[0-9A-Za-z_-]{20,}|GEMINI_API_KEY\s*=/.test(yml), "no key in builder config");
  ok(pkg.scripts["build:exe"] === "electron-builder --win portable", "build:exe script");
  ok(pkg.devDependencies["electron-builder"], "builder devDependency");
  for (const d of ["dist/", "release/", "out/"]) ok(gi.includes(d) && sz.includes(`"${d}"`), d + " ignored");
  const main = rd("src/main/main.js"), boot = rd("src/main/hubBootstrap.js"), ipc = rd("src/main/hubIpc.js");
  ok(main.includes("setupSingleInstance(") && main.includes("loadPackagedEnv(") && main.includes("resolveFactsPath("), "main delegates");
  ok(Buffer.byteLength(main, "utf8") <= 19500 && boot.includes("resolveEnvCandidates(") && boot.includes("resolveAssetPath(") && ipc.includes("_hubEnvPaths"), "wiring + main size");
  ok(!/writeFileSync|appendFileSync/.test(rd("src/main/packagedEnv.js")), "no asar writes");
}

function testArtifact() {
  const exe = path.join(R, "dist", "圣光罗盘.exe");
  ok(fs.existsSync(exe), "dist/圣光罗盘.exe exists");
  const size = fs.statSync(exe).size;
  ok(size > 40 * 1024 * 1024, "portable artifact size " + size);
  const fd = fs.openSync(exe, "r"), chunk = Buffer.allocUnsafe(1024 * 1024);
  let keyFound = false, envAssignment = false, tail = "";
  try {
    let pos = 0;
    while ((pos = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      const text = tail + chunk.slice(0, pos).toString("latin1");
      tail = text.slice(-64);
      if (/AIza[0-9A-Za-z_-]{35}/.test(text) || text.includes("GEMINI_API_KEY=")) { keyFound = true; envAssignment = true; break; }
    }
  } finally { fs.closeSync(fd); }
  ok(!keyFound && !envAssignment, "no plain API key in portable exe");
  const yml = rd("electron-builder.yml");
  ok(yml.includes("extraResources") && yml.includes("../HearthPilot/fasterstone/facts/"), "facts copied read-only");
}

module.exports = async function testPackagedPathsAndLock() {
  console.log("\n=== 94. 打包态路径 / 单实例 / 便携版产物断言 ===");
  testEnvPriority();
  testResourceFallback();
  testSingleInstance();
  testBuilderConfig();
  testArtifact();
  console.log("  [PASS] env 三级优先级 + 只读资源回退 + smoke 跳过锁/second-instance 聚焦 + builder 排除密钥 + exe 无明文 Key");
};
