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
  // 贴牌条校准偏移（DIP）：炉石不是无边框全屏时，卡片实际位置会和屏幕比例有偏差，
  // 用这两个值微调，改完下一局生效。
  slotStripOffset: { dx: 0, dy: 0 },
  // 本地 AI 教练 (Ollama) 配置
  aiCoachEnabled: true,
  aiCoachAutoTrigger: true,
  aiCoachUrl: "http://127.0.0.1:11434",
  aiCoachModel: "qwen2.5:7b",
  aiCoachHotkey: "Alt+A",
  // 16:9 透明视觉指引模式（默认关闭，含可选微调校准偏移）
  visualGuideEnabled: false,
  layoutCalibration: { dx: 0, dy: 0, scaleX: 1, scaleY: 1 },
};

// 2026-12-11：默认模型 3b → 7b。已落盘的旧默认值只迁移一次，
// 迁移后用户在设置抽屉手改回 3b 不会被下次启动覆盖。
const MODEL_UPGRADE_FLAG = "aiCoachModelUpgraded7b";
const LEGACY_DEFAULT_MODEL = "qwen2.5:3b";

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
    return this.migrateModelDefault();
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
