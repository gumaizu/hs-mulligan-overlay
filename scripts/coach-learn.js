#!/usr/bin/env node
"use strict";

/**
 * D80：权重学习 CLI（纯 Node，零第三方依赖）。
 *
 *   npm run coach:learn              训练 + 过闸门才落盘
 *   npm run coach:learn -- --dry-run 只打印一致率变化，不写文件
 *   npm run coach:learn -- --rollback 回滚到上一版（coach-weights.json.bak）
 *
 * 默认读写 Electron userData 下的 `coach-weights.json` / `coach-preferences.jsonl`，
 * 可用 `--dir <目录>` 覆盖（测试 / 迁移用）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const weightStore = require("../src/core/weightStore");
const { learnAndSave } = require("../src/core/weightLearner");

function defaultDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "hs-mulligan-overlay");
}

function parseArgs(argv) {
  const out = { dryRun: false, rollback: false, dir: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--rollback") out.rollback = true;
    else if (arg === "--dir") out.dir = argv[i + 1] || "";
  }
  return out;
}

function readSamples(filePath) {
  try {
    return fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.dir || defaultDir();
  const weightsPath = path.join(dir, "coach-weights.json");
  const samplesPath = path.join(dir, "coach-preferences.jsonl");

  if (args.rollback) {
    weightStore.configure({ filePath: weightsPath });
    const res = weightStore.rollbackWeights();
    console.log(`[coach:learn] rollback -> ${res.ok ? "ok" : res.reason}`);
    process.exit(res.ok ? 0 : 1);
  }

  const samples = readSamples(samplesPath);
  console.log(`[coach:learn] 样本 ${samples.length} 条（${samplesPath}）`);
  if (!samples.length) {
    console.log("[coach:learn] 还没有偏好样本，先打几局再来。");
    process.exit(0);
  }

  weightStore.configure({ filePath: weightsPath });
  const result = args.dryRun
    ? require("../src/core/weightLearner").learn({ samples })
    : learnAndSave({ samples, filePath: weightsPath });

  for (const [bucket, rate] of Object.entries(result.rates || {})) {
    console.log(
      `[coach:learn] ${bucket}: n=${rate.samples} 旧一致率 ${rate.oldRate} -> 新 ${rate.newRate}`
    );
  }
  if (!result.accepted) {
    console.log(`[coach:learn] 拒绝覆盖：${result.reason}`);
    process.exit(0);
  }
  console.log(
    args.dryRun
      ? "[coach:learn] dry-run：闸门通过，但未写文件。"
      : `[coach:learn] 已落盘（备份 .bak）：${weightsPath}`
  );
}

main();
