"use strict";

// 分节回归入口：自动发现 sections/*.js，按文件名数字前缀升序执行（01 → 79 → 80+）。
// 无参 = 全量（与原手工注册等价）；`node index.js 79` / `--filter=secret` = 只跑匹配节。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { FIXTURES_DIR } = require("./helpers");

const SECTION_DIR = path.join(__dirname, "sections");
// 18b/c/d、50b、53c 是父节拆出的子模块，必须由父节带夹具调用，不是独立测试节。
const HELPER_FILES = new Set([
  "18b-ai-coach-hand.js",
  "18c-ai-coach-state.js",
  "18d-ai-coach-assembled.js",
  "50b-gemini-provider-extra.js",
  "53c-free-plan-rules.js",
]);
const numOf = (file) => {
  const m = /^(\d+)/.exec(String(file || ""));
  return m ? Number(m[1]) : Infinity;
};
const byOrder = (a, b) => numOf(a) - numOf(b) || String(a).localeCompare(String(b));

function listSections() {
  return fs
    .readdirSync(SECTION_DIR)
    .filter((f) => f.endsWith(".js") && !HELPER_FILES.has(f) && numOf(f) !== Infinity)
    .sort(byOrder);
}

/** 纯数字按节号匹配，其它按文件名关键词（大小写不敏感）；多条件取并集。 */
function selectSections(files, args = []) {
  const filters = args
    .map((a) => (a.startsWith("--filter=") ? a.slice(9) : a))
    .filter((a) => a && !a.startsWith("--") && a !== "first" && a !== "coin");
  if (!filters.length) return files;
  return files.filter((f) =>
    filters.some((q) =>
      /^\d+$/.test(q) ? numOf(f) === Number(q) : f.toLowerCase().includes(q.toLowerCase())
    )
  );
}

async function runTests(args = []) {
  const ctx = {};
  const files = selectSections(listSections(), args);
  if (!files.length) throw new Error(`[REPLAY] 没有匹配的测试节：${args.join(" ")}`);
  for (const file of files) {
    const section = require(path.join(SECTION_DIR, file));
    if (typeof section !== "function") throw new Error(`[REPLAY] ${file} 未导出测试函数`);
    await section(ctx);
  }
  console.log(`\n=== ALL REPLAY TESTS PASSED (${files.length} sections) ===`);
}

async function runStream(variant = "coin") {
  const filename = variant === "first" ? "sample_first_mulligan.log" : "sample_coin_mulligan.log";
  const srcPath = path.join(FIXTURES_DIR, filename);
  const lines = fs.readFileSync(srcPath, "utf8").split(/\r?\n/).filter(Boolean);
  const tmpPath = path.join(os.tmpdir(), "hs-mulligan-replay-Power.log");
  fs.writeFileSync(tmpPath, "", "utf8");
  console.log(`[REPLAY STREAM] 目标模拟日志: ${tmpPath}`);
  console.log(`[REPLAY STREAM] 请在另一个终端运行以下命令连接实时悬浮窗：`);
  console.log(`  npx electron . --watch-file "${tmpPath}"\n`);
  console.log("3 秒后开始逐行写入（创建对局 -> 弹出选牌 -> 停留 6 秒 -> 确认换牌自动收起）...");
  await new Promise((r) => setTimeout(r, 3000));
  for (const line of lines) {
    if (line.includes("SendChoices")) {
      console.log("  -> 选牌卡片已展示，6 秒后模拟点击「确认换牌」...");
      await new Promise((r) => setTimeout(r, 6000));
    }
    fs.appendFileSync(tmpPath, line + "\r\n", "utf8");
    if (line.includes("CREATE_GAME") || line.includes("ChoiceType=MULLIGAN") || line.includes("SendChoices")) {
      console.log(`  [WRITE] ${line.slice(0, 96)}`);
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  console.log("[REPLAY STREAM] 回放写入完成。");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--stream")) {
    await runStream(args.includes("first") ? "first" : "coin");
    return;
  }
  await runTests(args);
}

// 先导出再启动：section 可在自身执行时 require 本模块读取发现结果（避免循环依赖拿到空对象）。
module.exports = { listSections, selectSections, runTests, numOf, byOrder };

if (require.main === module) {
  main().catch((err) => {
    console.error("[REPLAY FAIL]", err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
