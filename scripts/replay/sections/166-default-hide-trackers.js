"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const { ConfigStore } = require("../../../src/main/configStore");

/**
 * 166. 双侧记牌窗默认显示（恢复）+ 一次性恢复迁移：
 * - 全新配置默认开启双侧记牌窗；
 * - 走过上一版「默认隐藏」迁移（trackersHiddenByDefault）的旧配置一次性恢复为 true，
 *   之后用户手动关闭不再被覆盖；
 * - 没有该标记的旧配置尊重原有开关值，不再被强改。
 */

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
    assert(store.get("showPlayerTracker") === true, "全新配置默认显示我方记牌窗");
    assert(store.get("showOpponentTracker") === true, "全新配置默认显示对手记牌窗");
    assert(store.get("slotStripEnabled") === true, "贴牌条仍默认开启");
    assert(store.get("counterStripEnabled") === true, "计数器仍默认开启");
    assert(store.get("trackersVisibleRestored") === true, "全新配置应落盘恢复迁移标记");
  });
}

function testRestoreFromHiddenMigrationOnce() {
  withTempDir((dir) => {
    const file = path.join(dir, "config.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        showPlayerTracker: false,
        showOpponentTracker: false,
        slotStripEnabled: true,
        hotkey: "Alt+M",
        aiCoachModelUpgraded7b: true,
        trackersHiddenByDefault: true,
      }),
      "utf8"
    );
    const first = new ConfigStore(file);
    assert(first.get("showPlayerTracker") === true, "走过默认隐藏迁移的旧配置我方记牌窗应恢复显示");
    assert(first.get("showOpponentTracker") === true, "走过默认隐藏迁移的旧配置对手记牌窗应恢复显示");
    assert(first.get("hotkey") === "Alt+M", "恢复迁移不得改动其他配置");
    assert(first.get("slotStripEnabled") === true, "恢复迁移不得关掉贴牌条");

    first.set({ showPlayerTracker: false, showOpponentTracker: false });
    const second = new ConfigStore(file);
    assert(second.get("showPlayerTracker") === false, "用户手动关闭我方记牌窗后不得被再次恢复");
    assert(second.get("showOpponentTracker") === false, "用户手动关闭对手记牌窗后不得被再次恢复");
  });
}

function testLegacyManualOffRespected() {
  withTempDir((dir) => {
    const file = path.join(dir, "config.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        showPlayerTracker: false,
        showOpponentTracker: true,
        aiCoachModelUpgraded7b: true,
      }),
      "utf8"
    );
    const store = new ConfigStore(file);
    assert(store.get("showPlayerTracker") === false, "未走过默认隐藏迁移的旧配置保留用户原开关");
    assert(store.get("showOpponentTracker") === true, "未走过默认隐藏迁移的旧配置保留用户原开关");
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
    assert(store.get("showPlayerTracker") === true, "缺模型迁移标记的旧配置保持记牌窗开启");
    assert(store.get("aiCoachModel") === "qwen2.5:7b", "模型迁移仍应生效");
  });
}

module.exports = async function section166() {
  console.log("\n=== 166. 双侧记牌窗默认显示与一次性恢复迁移 ===");
  testFreshDefaults();
  testRestoreFromHiddenMigrationOnce();
  testLegacyManualOffRespected();
  testLegacyWithoutModelFlag();
  console.log("  [PASS] 默认显示、隐藏迁移只恢复一次、手动关闭不被覆盖");
};
