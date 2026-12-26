import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** 唯一硬阻断线；16 KB 只是提前预警，不改变退出码。 */
export const MAX_BYTES = 20000;
export const WARN_BYTES = 16000;

const EXACT_SKIP = new Set([
  "package-lock.json",
  "src/core/aoeSpec.js",
  "src/core/secretSpec.js", // 生成物，随卡池增长，不按手写文件算
  "data/cards-open.json", // 开放卡牌数据生成物（CC0），不计入手写代码体积
  "data/arena-pool-catalog.json", // 地下竞技场活卡池与衍生卡底座生成物，不计入手写代码体积
  "data/arena-tier-scores.json", // 地下竞技场选牌评分表生成物，不计入手写代码体积
  "data/arena-combos.json", // 地下竞技场11职业两卡配合表生成物，不计入手写代码体积
  "assets/v3_gbdt_model.json", // 训练导出的 V3 GBDT 模型权重数据，不按手写源码计
  "assets/sim_prior_gbdt_model.json", // 训练导出的 17 维模拟先验 GBDT 权重数据
  "assets/resmlp_ensemble_model.json", // 训练导出的 5 种子 ResMLP 权重数据
  "assets/hgb_65_model.json", // 训练导出的 65 维 HGB 权重数据
  "assets/lgb_65_model.json", // 训练导出的 65 维 LGB 权重数据
  "assets/lgb_75_model.json", // 训练导出的 75 维 LGB 权重数据
  "assets/cat_75_model.json", // 训练导出的 75 维 CatBoost 权重数据
  "assets/xgb_85_model.json", // 训练导出的 85 维 XGBoost 权重数据
  "assets/lgb_85_model.json", // 训练导出的 85 维 LGB 权重数据
  "assets/tcn_85_64_ensemble.json", // 训练导出的 85 维 5-Fold Causal-TCN-64 权重数据
  "tools/hs-memory-reader/hs-mem-reader.exe", // build.ps1 本机编译产物，不计入手写源码体积
]);
const PREFIX_SKIP = [
  "node_modules/",
  "data-cache/", // .gitignore 内的本机训练缓存（jsonl 数据集等）
  "dist/",
  "release/",
  "out/",
  ".git/",
  "scripts/fixtures/",
  ".workbuddy-ai/", // 本机 agent 工作日志，与代码体积无关
];
// 历史体积债已清零：名单为空，此后任何超线文件都直接拦。
const LEGACY_OVERSIZE = new Set();

export function sizeClass(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n)) return "ok";
  if (n > MAX_BYTES) return "block";
  if (n > WARN_BYTES) return "warn";
  return "ok";
}

export function isSkipped(relPath) {
  const norm = String(relPath || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (EXACT_SKIP.has(norm)) return true;
  return PREFIX_SKIP.some((p) => norm.startsWith(p));
}

function stagedFiles() {
  const buf = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"], { encoding: "buffer" });
  return buf ? buf.toString("utf8").split("\0").map((s) => s.trim()).filter(Boolean) : [];
}

function walk(dir, root) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    if (ent.isDirectory()) {
      if (!isSkipped(`${rel}/`)) out.push(...walk(abs, root));
    } else if (!isSkipped(rel)) {
      out.push(rel);
    }
  }
  return out;
}

function describe(f) {
  return `  - ${f.path}: ${(f.bytes / 1024).toFixed(1)} KB (~${f.tokens} tokens)`;
}

/** @returns {number} 进程退出码：有阻断文件为 1，否则 0（预警不影响）。 */
export function run(argv = process.argv.slice(2)) {
  const all = argv.includes("--all");
  const root = process.cwd();
  const candidates = all ? walk(root, root) : stagedFiles();
  const legacy = [], warn = [], block = [];
  for (const rel of candidates) {
    const norm = String(rel).replace(/\\/g, "/");
    if (isSkipped(norm)) continue;
    const abs = path.resolve(root, norm);
    if (!fs.existsSync(abs)) continue;
    const st = fs.statSync(abs);
    if (!st.isFile()) continue;
    const file = { path: norm, bytes: st.size, tokens: Math.round(st.size / 4) };
    const level = sizeClass(st.size);
    if (level === "block") (LEGACY_OVERSIZE.has(norm) ? legacy : block).push(file);
    else if (level === "warn") warn.push(file);
  }
  const sort = (a, b) => b.bytes - a.bytes;
  legacy.sort(sort); warn.sort(sort); block.sort(sort);

  if (legacy.length) {
    console.warn(`[check-size] 警告：${legacy.length} 个历史超标文件（豁免中）：`);
    for (const f of legacy) console.warn(describe(f));
  }
  if (warn.length) {
    console.warn(`[check-size] 预警：${warn.length} 个文件处于 ${WARN_BYTES + 1}~${MAX_BYTES} B，建议尽快拆分：`);
    for (const f of warn) console.warn(describe(f));
  }
  if (block.length) {
    console.error(`[check-size] 拒绝提交：${block.length} 个文件超过 ${MAX_BYTES} B，请按功能拆分：`);
    for (const f of block) console.error(describe(f));
    return 1;
  }
  console.log(`[check-file-size] PASS: checked ${candidates.length} file(s), all <= ${MAX_BYTES} bytes.`);
  return 0;
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) process.exitCode = run();