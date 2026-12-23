"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_CONFIG = {
  x: null,
  y: null,
  selectedDeckCode: "",
  customLogsDir: "",
  // Optional explicit path to the sibling scraper repo's `deploy/output`.
  // Empty means "auto-probe the default sibling layout".
  localDataDir: "",
  hotkey: "Alt+M",
  autoExpand: true,
  pinned: false,
  trackerEnabled: true,
  showPlayerTracker: true,
  showOpponentTracker: true,
  trackerLocked: false,
  trackerHotkey: "Alt+D",
  playerTrackerBounds: { x: null, y: null },
  opponentTrackerBounds: { x: null, y: null },
  // 我方牌库要额外高亮的牌名（中文）。空数组时只用现成的 AOE 规格表 + 解牌名单。
  focusCards: [],
  // 起手/发现的贴牌条（D24）。关掉就完全退回面板里的展示方式。
  slotStripEnabled: true,
  // 极简置顶计数器（复用 slotStrip 窗口，仅在无起手/发现条时显示）。
  counterStripEnabled: true,
  // 贴牌条校准偏移（DIP）：炉石不是无边框全屏时，卡片实际位置会和屏幕比例有偏差，
  // 用这两个值微调，改完下一局生效。
  slotStripOffset: { dx: 0, dy: 0 },
  // 本地 AI 教练 (Ollama) 配置
  aiCoachEnabled: true,
  aiCoachAutoTrigger: true,
  aiCoachUrl: "http://127.0.0.1:11434",
  aiCoachModel: "qwen2.5:7b",
  aiCoachHotkey: "Alt+A",
};

// 2026-12-11：默认模型 3b → 7b。已落盘的旧默认值只迁移一次，
// 迁移后用户在设置抽屉手改回 3b 不会被下次启动覆盖。
const MODEL_UPGRADE_FLAG = "aiCoachModelUpgraded7b";
const LEGACY_DEFAULT_MODEL = "qwen2.5:3b";
// 2026-12-23：双侧记牌窗改为默认隐藏（只留贴牌条 + 计数器）。旧落盘配置只迁一次，
// 之后用户在托盘/设置里手动打开不会被下次启动覆盖。
const TRACKERS_HIDDEN_FLAG = "trackersHiddenByDefault";
// 2026-12-23 晚：产品定调改回双侧记牌窗默认显示（仍由 overlayVisibilityGuard 只在局内+前台放行）。
// 被上一版 TRACKERS_HIDDEN_FLAG 置 false 的旧配置一次性恢复为 true，之后用户手动关不再覆盖。
const TRACKERS_RESTORE_FLAG = "trackersVisibleRestored";

class ConfigStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = { ...DEFAULT_CONFIG };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
        if (parsed && typeof parsed === "object") {
          this.data = { ...DEFAULT_CONFIG, ...parsed };
        }
      }
    } catch {
      this.data = { ...DEFAULT_CONFIG };
    }
    this.migrateModelDefault();
    return this.migrateTrackersRestored();
  }

  /**
   * 双侧记牌窗默认显示只恢复一次：仅当旧配置走过上一版「默认隐藏」迁移
   * （trackersHiddenByDefault 为真）才把两个开关恢复为 true；标记落盘后
   * 用户手动关闭不再被下次启动覆盖。
   */
  migrateTrackersRestored() {
    if (this.data[TRACKERS_RESTORE_FLAG]) return this.data;
    if (this.data[TRACKERS_HIDDEN_FLAG]) {
      this.data.showPlayerTracker = true;
      this.data.showOpponentTracker = true;
    }
    this.data[TRACKERS_RESTORE_FLAG] = true;
    this.save();
    return this.data;
  }

  /**
   * 旧默认值（3b）只顶一次：用户手改过的值原样保留，迁移标记保证不会反复覆盖。
   */
  migrateModelDefault() {
    if (this.data[MODEL_UPGRADE_FLAG]) return this.data;
    if (this.data.aiCoachModel === LEGACY_DEFAULT_MODEL) {
      this.data.aiCoachModel = DEFAULT_CONFIG.aiCoachModel;
    }
    this.data[MODEL_UPGRADE_FLAG] = true;
    this.save();
    return this.data;
  }

  getAll() {
    return { ...this.data };
  }

  get(key) {
    return this.data[key];
  }

  set(patch) {
    if (!patch || typeof patch !== "object") return this.getAll();
    this.data = { ...this.data, ...patch };
    this.save();
    return this.getAll();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), "utf8");
    } catch {
      // Ignore config write failure
    }
  }
}

module.exports = {
  ConfigStore,
};
