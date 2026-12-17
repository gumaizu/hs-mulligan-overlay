"use strict";

/**
 * D95：打包态路径与单实例收口（纯 Node，零 Electron 顶层依赖，依赖全部注入）。
 *
 *   · `.env.local` 三级优先级：userData > exe 同目录（仅打包）> 仓库根（仅开发）；
 *   · 事实表 / 图标只读回退到 process.resourcesPath 与 app.asar，绝不写 asar；
 *   · smoke 不申请单实例锁，second-instance 回调聚焦已运行的主窗口。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadEnvFile } = require("../core/envLocal");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const ASAR_DIR = path.join(__dirname, "..", "..");

const packed = (app, flag) => (typeof flag === "boolean" ? flag : Boolean(app && app.isPackaged));

function userDataDirOf(app, opts = {}) {
  try {
    const p = app && typeof app.getPath === "function" ? app.getPath("userData") : "";
    if (p) return p;
  } catch {
    // ignore
  }
  return opts.userDataDir || path.join(os.tmpdir(), "hs-lightcompass-env");
}

function resourcesOf(app, opts = {}) {
  return opts.resourcesPath || (typeof process !== "undefined" && process.resourcesPath) || path.join(userDataDirOf(app, opts), "resources");
}

function resolveEnvCandidates({ app = null, isPackaged, execDir = "", userDataDir = "", repoRoot = REPO_ROOT } = {}) {
  const data = userDataDir || userDataDirOf(app, {});
  const exe = execDir || process.env.PORTABLE_EXECUTABLE_DIR || (typeof process !== "undefined" && process.execPath ? path.dirname(process.execPath) : "");
  const out = [];
  const add = (p) => {
    if (!p) return;
    const n = path.resolve(p);
    if (!out.includes(n)) out.push(n);
  };
  add(path.join(data, ".env.local"));
  if (packed(app, isPackaged)) add(path.join(exe, ".env.local"));
  else add(path.join(repoRoot, ".env.local"));
  return out;
}

/** 按优先级读入 env；先写的键赢（loadEnvFile 不覆盖非空 process.env）。 */
function loadPackagedEnv(opts = {}) {
  const env = opts.env || process.env;
  const fsImpl = opts.fsImpl || fs;
  const paths = resolveEnvCandidates({ ...opts, fsImpl });
  const result = { paths, loaded: false, applied: [], kept: [], errors: [] };
  for (const p of paths) {
    const r = loadEnvFile(p, { env, fsImpl });
    if (r.loaded) result.loaded = true;
    result.applied.push(...r.applied);
    result.kept.push(...r.kept);
    if (r.error) result.errors.push(r.error);
  }
  return result;
}

function resolveFactsPath({ app = null, isPackaged, resourcesPath = "", repoRoot = REPO_ROOT, fsImpl = fs } = {}) {
  if (packed(app, isPackaged)) return path.join(resourcesPath || resourcesOf(app), "facts");
  const sibling = path.join(repoRoot, "..", "HearthPilot", "fasterstone", "facts");
  return fsImpl.existsSync(sibling) ? sibling : path.join(repoRoot, "data", "facts");
}

/** 只读资源：优先 app.asar 内文件，再退回 resources/ 与仓库根。 */
function resolveAssetPath(rel, { app = null, isPackaged, resourcesPath = "", fsImpl = fs } = {}) {
  const name = String(rel || "").replace(/^[/\\]+/, "");
  const res = resourcesPath || resourcesOf(app);
  const candidates = [path.join(ASAR_DIR, name)];
  if (packed(app, isPackaged)) candidates.push(path.join(res, "app.asar", name), path.join(res, name));
  candidates.push(path.join(REPO_ROOT, name));
  for (const p of candidates) {
    try {
      if (fsImpl.existsSync(p) && fsImpl.statSync(p).isFile()) return p;
    } catch {
      // 继续回退
    }
  }
  return candidates[0];
}

function setupSingleInstance({ app = null, smokeTest = false, onSecondInstance = null } = {}) {
  if (smokeTest || !app || typeof app.requestSingleInstanceLock !== "function") return { enabled: false, locked: false };
  const locked = app.requestSingleInstanceLock();
  if (!locked) {
    if (typeof app.quit === "function") app.quit();
    return { enabled: true, locked: false };
  }
  if (typeof app.on === "function") {
    app.on("second-instance", () => {
      if (typeof onSecondInstance === "function") onSecondInstance();
    });
  }
  return { enabled: true, locked: true };
}

function userDataFile(app, ...parts) {
  return path.join(userDataDirOf(app), ...parts.map((p) => String(p)));
}

const LEGACY_DATA_FILES = [
  "config.json", "match-history.json", "match-history.jsonl", "match-history.backfill.json",
  "coach-telemetry.jsonl", "deviation-log.jsonl", "habit-memory.json", ".env.local",
  "meta-feed-cache.json", "opponent-radar-cache.json",
];
/** 启动最早期调用：固定 userData 为历史目录名，并把旧文件迁过去（只补空缺，不覆盖）。 */
function prepareUserData({ app = null, appDataDir = "", fsImpl = fs } = {}) {
  if (!app || typeof app.getPath !== "function" || typeof app.setPath !== "function") return { migrated: [], skipped: true };
  let from = "";
  try { from = app.getPath("userData"); } catch { /* ignore */ }
  let root = appDataDir;
  if (!root) { try { root = app.getPath("appData"); } catch { /* ignore */ } }
  const to = root ? path.join(root, "hs-mulligan-overlay") : from;
  if (!to) return { migrated: [], skipped: true };
  if (path.resolve(from || to) === path.resolve(to)) {
    app.setPath("userData", to);
    return { from, to, migrated: [], skipped: true };
  }
  try { fsImpl.mkdirSync(to, { recursive: true }); } catch { /* ignore */ }
  const migrated = [];
  for (const name of LEGACY_DATA_FILES) {
    try {
      const a = path.join(from, name), b = path.join(to, name);
      if (fsImpl.existsSync(a) && !fsImpl.existsSync(b)) { fsImpl.copyFileSync(a, b); migrated.push(name); }
    } catch { /* ignore */ }
  }
  app.setPath("userData", to);
  return { from, to, migrated, skipped: false };
}

module.exports = {
  REPO_ROOT,
  resolveEnvCandidates,
  loadPackagedEnv,
  resolveFactsPath,
  resolveAssetPath,
  setupSingleInstance,
  prepareUserData,
  userDataDirOf,
  userDataFile,
};
