"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const { ConfigStore } = require("../../../src/main/configStore");

/** 166. 双侧记牌窗默认隐藏：全新配置默认关闭，旧落盘配置一次性迁移，手动打开后不再被覆盖。 */

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-mulligan-trackers-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testFreshDefaults() {
  withTempDir((dir) => {
    const store = new ConfigStore(path.join(dir, "fresh.json"));
    assert(store.get("showPlayerTracker") === false, "全新配置默认隐藏我方记牌窗");
    assert(store.get("showOpponentTracker") === false, "全新配置默认隐藏对手记牌窗");
    assert(store.get("slotStripEnabled") === true, "贴牌条仍默认开启");
    assert(store.get("counterStripEnabled") === true, "计数器仍默认开启");
  });
}

function testLegacyMigrationOnce() {
  withTempDir((dir) => {
    const file = path.join(dir, "config.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        showPlayerTracker: true,
        showOpponentTracker: true,
        slotStripEnabled: true,
        hotkey: "Alt+M",
        aiCoachModelUpgraded7b: true,
      }),
      "utf8"
    );
    const first = new ConfigStore(file);
    assert(first.get("showPlayerTracker") === false, "旧配置我方记牌窗应迁为隐藏");
    assert(first.get("showOpponentTracker") === false, "旧配置对手记牌窗应迁为隐藏");
    assert(first.get("hotkey") === "Alt+M", "迁移不得改动其他配置");
    assert(first.get("slotStripEnabled") === true, "迁移不得关掉贴牌条");

    first.set({ showPlayerTracker: true, showOpponentTracker: true });
    const second = new ConfigStore(file);
    assert(second.get("showPlayerTracker") === true, "用户手动打开我方记牌窗后不得被再次迁移");
    assert(second.get("showOpponentTracker") === true, "用户手动打开对手记牌窗后不得被再次迁移");
  });
}

function testLegacyWithoutModelFlag() {
  withTempDir((dir) => {
    const file = path.join(dir, "config.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ showPlayerTracker: true, aiCoachModel: "qwen2.5:3b" }),
      "utf8"
    );
    const store = new ConfigStore(file);
    assert(store.get("showPlayerTracker") === false, "缺模型迁移标记的旧配置也要迁记牌窗");
    assert(store.get("aiCoachModel") === "qwen2.5:7b", "模型迁移仍应生效");
  });
}

module.exports = async function section166() {
  console.log("\n=== 166. 双侧记牌窗默认隐藏与一次性迁移 ===");
  testFreshDefaults();
  testLegacyMigrationOnce();
  testLegacyWithoutModelFlag();
  console.log("  [PASS] 默认隐藏、旧配置只迁一次、手动打开不被覆盖");
};
