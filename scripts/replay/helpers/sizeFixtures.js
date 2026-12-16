"use strict";

// 79 节夹具：源码预算门禁断言辅助（字节上限 + 零 electron 依赖）。

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const hasElectron = (src) => /require\(\s*["']electron["']\s*\)/.test(src);

/** 校验 [dir, file, maxBytes] 列表：源码不超预算且不依赖 electron。 */
function assertModuleBudgets(entries) {
  for (const [dir, file, max] of entries) {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    const bytes = Buffer.byteLength(src);
    assert(bytes <= max, `${file} ${bytes}>${max}`);
    assert(!hasElectron(src), `${file} 依赖 electron`);
  }
}

/** 校验目录下若干文件零 electron 依赖。 */
function assertNoElectron(dir, files) {
  for (const file of files) {
    assert(!hasElectron(fs.readFileSync(path.join(dir, file), "utf8")), `${file} 依赖 electron`);
  }
}

module.exports = { hasElectron, assertModuleBudgets, assertNoElectron };
