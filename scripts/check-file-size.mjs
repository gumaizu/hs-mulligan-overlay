import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const MAX_BYTES = 20000; // ~5,000 tokens (bytes / 4)

const EXACT_SKIP = new Set([
  "package-lock.json",
  "src/core/aoeSpec.js",
  // 生成物（scripts/gen-secret-spec.js），体积随卡池增长，不按手写文件算。
  "src/core/secretSpec.js",
]);
const PREFIX_SKIP = [
  "node_modules/",
  ".git/",
  "scripts/fixtures/",
  // 本机 agent 工作日志（.gitignore 已排除、不进版本库）。`--all` 模式下若扫到它，
  // 日志一长就会把钩子顶红，而它与「代码文件体积」这条规矩无关。
  ".workbuddy-ai/",
];

// Files that were already oversized when the hook was introduced (2026-12-08 baseline).
// They are reported as warnings instead of blocking; split them when touched and remove
// them from this list. Do NOT add new files here.
// 2026-12-11 (D51): src/main/main.js 已从本名单摘除（99,384 → 17,565 字节），
// 此后它与其他模块一样受 20,000 字节硬约束，再加功能就必须先拆。
// 2026-12-11 (D52): src/core/deviationTracker.js 摘除（22,092 → 17,375 字节，报表聚合迁到 deviationReport.js）。
// 2026-12-11 (D53): src/renderer/app.js 摘除（46,707 → 15,901 字节，渲染按视图拆成 6 个模块）。
// 2026-12-11 (D54): src/renderer/styles.css 摘除（22,494 → 13,758 字节，面板样式迁到 styles-panels.css）。
// 至此历史体积债清零：名单为空，此后任何文件超线都直接拦。
const LEGACY_OVERSIZE = new Set();

function isSkipped(relPath) {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (EXACT_SKIP.has(norm)) return true;
  return PREFIX_SKIP.some((p) => norm.startsWith(p));
}

function getStagedFiles() {
  const buf = execFileSync(
    "git",
    ["diff", "--cached", "--name-only", "--diff-filter=ACM", "-z"],
    { encoding: "buffer" }
  );
  if (!buf || buf.length === 0) return [];
  return buf
    .toString("utf8")
    .split("\0")
    .map((s) => s.trim())
    .filter(Boolean);
}

function walkWorkspace(dir, root) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    if (ent.isDirectory()) {
      if (isSkipped(`${rel}/`)) continue;
      out.push(...walkWorkspace(abs, root));
    } else if (!isSkipped(rel)) {
      out.push(rel);
    }
  }
  return out;
}

const checkAll = process.argv.includes("--all");
const root = process.cwd();
const candidates = checkAll ? walkWorkspace(root, root) : getStagedFiles();

const offenders = [];
const legacy = [];
for (const rel of candidates) {
  const norm = rel.replace(/\\/g, "/");
  if (isSkipped(norm)) continue;
  const abs = path.resolve(root, norm);
  if (!fs.existsSync(abs)) continue;
  const st = fs.statSync(abs);
  if (!st.isFile()) continue;
  if (st.size > MAX_BYTES) {
    (LEGACY_OVERSIZE.has(norm) ? legacy : offenders).push({
      path: norm,
      bytes: st.size,
      tokens: Math.round(st.size / 4),
    });
  }
}

if (legacy.length > 0) {
  legacy.sort((a, b) => b.bytes - a.bytes);
  console.warn(`[check-file-size] 警告：${legacy.length} 个历史超标文件（豁免中，改动时请顺手拆分）：`);
  for (const f of legacy) {
    console.warn(`  - ${f.path}: ${(f.bytes / 1024).toFixed(1)} KB (~${f.tokens} tokens)`);
  }
}

if (offenders.length > 0) {
  offenders.sort((a, b) => b.bytes - a.bytes);
  console.error(
    `[check-file-size] 拒绝提交：以下 ${offenders.length} 个文件超过 5,000 token（约 ${MAX_BYTES} 字节），请按功能拆分成更小模块后再提交：`
  );
  for (const f of offenders) {
    console.error(`  - ${f.path}: ${(f.bytes / 1024).toFixed(1)} KB (~${f.tokens} tokens)`);
  }
  process.exit(1);
}

console.log(`[check-file-size] PASS: checked ${candidates.length} file(s), all <= ${MAX_BYTES} bytes.`);
