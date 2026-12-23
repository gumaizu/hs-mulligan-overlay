"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { locateLogsDir } = require("../../../src/core/logLocator");
const {
  CARD_TEXT_CACHE_FILE,
  loadCardTextIndexAsync,
} = require("../../../src/core/cardTextIndex");
const { shouldWarmupOllama } = require("../../../src/main/coachClients");
const { createTrackerPush } = require("../../../src/main/trackerPush");

/** 55. 启动卡顿优化：locateLogsDir 分层短路 / 卡表签名缓存命中与失效 / 跳过冗余 7B 预热 / 消除双算。 */

module.exports = async function testStartupPerf() {
  console.log("\n=== 55. 启动卡顿优化断言 ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-startup-perf-"));

  try {
    // 1) locateLogsDir：customDir / 常见路径命中立刻短路，零外部进程调用；全部 miss 才兜底 reg/ps
    {
      const customLogs = path.join(tmpDir, "CustomHS", "Logs");
      fs.mkdirSync(customLogs, { recursive: true });
      let execCalls = 0;
      const hitCustom = locateLogsDir(path.join(tmpDir, "CustomHS"), {
        execFileSyncImpl: () => {
          execCalls += 1;
          return "";
        },
      });
      assert(hitCustom.found && hitCustom.source === "custom", "customLogsDir 应命中");
      assert(execCalls === 0, `customDir 命中后不得调 reg/powershell，实际调用 ${execCalls} 次`);

      let battleCalls = 0;
      const battleTarget = path.resolve("D:\\Battle.net\\Hearthstone\\Logs").toLowerCase();
      const hitFast = locateLogsDir("", {
        isDirImpl: (p) => path.resolve(p).toLowerCase() === battleTarget,
        execFileSyncImpl: () => {
          battleCalls += 1;
          return "";
        },
      });
      assert(hitFast.found && hitFast.source === "battle-net", "Battle.net 盘符应命中");
      assert(battleCalls === 0, "常见/Battle.net 路径命中不得启动外部进程");

      const regDir = path.join(tmpDir, "RegHS");
      fs.mkdirSync(path.join(regDir, "Logs"), { recursive: true });
      const invokedBins = [];
      const hitReg = locateLogsDir("", {
        isDirImpl: (p) => path.resolve(p).toLowerCase() === path.join(regDir, "Logs").toLowerCase(),
        execFileSyncImpl: (bin) => {
          invokedBins.push(bin);
          if (bin === "reg") return `    InstallLocation    REG_SZ    ${regDir}\r\n`;
          return "";
        },
      });
      assert(hitReg.found && hitReg.source === "registry", "快速路径全失手时应回退注册表");
      assert(invokedBins.some((b) => b === "reg") && !invokedBins.includes("powershell"), "注册表命中后不得再拉起 PowerShell");
      console.log("  [PASS] locateLogsDir 分层短路（零 reg/powershell 阻塞）");
    }

    // 2) 卡表异步加载 + mtime:size 签名缓存命中与失效
    {
      const dataDir = path.join(tmpDir, "cards");
      const cacheDir = path.join(tmpDir, "cache");
      fs.mkdirSync(dataDir, { recursive: true });
      const allJsonPath = path.join(dataDir, "cards.all.json");
      fs.writeFileSync(
        allJsonPath,
        JSON.stringify([
          { id: "CS2_029", name: "火球术", cost: 4, attack: null, health: null, text: "造成6点伤害。", collectible: true },
          { id: "CS2_023", name: "奥术智慧", cost: 2, text: "抽两张牌。", collectible: true },
        ]),
        "utf8"
      );

      const first = await loadCardTextIndexAsync({ dirs: [dataDir], cacheDir });
      assert(first.fromCache === false && first.size === 2, `首次应全量解析 2 条，实际 ${first.size}`);
      assert(fs.existsSync(path.join(cacheDir, CARD_TEXT_CACHE_FILE)), "首次构建后应写入精简缓存");

      const second = await loadCardTextIndexAsync({ dirs: [dataDir], cacheDir });
      assert(second.fromCache === true && second.size === 2, "同签名二次加载应直接命中磁盘缓存");
      assert(second.map.get("CS2_029") === "造成6点伤害。", "缓存还原效果文本应一致");
      assert(second.baseStats.get("CS2_029").cost === 4, "缓存还原基础属性应一致");

      // 修改源文件触发 mtime:size 变化 → 缓存失效重建
      fs.writeFileSync(
        allJsonPath,
        JSON.stringify([
          { id: "CS2_029", name: "火球术", cost: 4, text: "造成6点伤害。", collectible: true },
          { id: "CS2_023", name: "奥术智慧", cost: 2, text: "抽两张牌。", collectible: true },
          { id: "EX1_001", name: "圣光护卫者", cost: 1, attack: 1, health: 2, text: "每当一个角色获得治疗，获得+2攻击力。", collectible: true },
        ]),
        "utf8"
      );
      const third = await loadCardTextIndexAsync({ dirs: [dataDir], cacheDir });
      assert(third.fromCache === false && third.size === 3, "源文件变更后签名应失效并重新构建");
      console.log("  [PASS] loadCardTextIndexAsync 签名缓存命中与失效重建");
    }

    // 3) 已停用本地 Ollama 预热：任何模式下 shouldWarmupOllama 均返回 false
    {
      assert(
        shouldWarmupOllama({ ollamaClient: { warmup() {} }, cloudClient: { configured: true } }) === false,
        "云端已配置时必须跳过 Ollama 预热"
      );
      assert(
        shouldWarmupOllama({ ollamaClient: { warmup() {} }, cloudClient: { configured: false } }) === false,
        "未配置云端时也应跳过 Ollama 预热"
      );
      assert(
        shouldWarmupOllama({ ollamaClient: null, cloudClient: null }) === false,
        "无 Ollama 客户端时返回 false"
      );
      console.log("  [PASS] shouldWarmupOllama 已停用本地 7B 预热");
    }

    // 4) flushTrackerPush 单次计算 buildTacticalState（消除双算）
    {
      let tacticalCalls = 0;
      const push = createTrackerPush({
        state: {
          parser: { getTrackerInput: () => ({ phase: "IN_GAME" }), getBoardState: () => ({ turn: 3 }) },
          trackerEngine: { buildSnapshot: () => ({ active: true, opponent: {}, boardSnapshot: { turn: 3 } }) },
          configStore: { getAll: () => ({}) },
          selectedDeckFull: null,
          autoMatch: null,
          cardTextIndex: new Map(),
          lastOppArchetype: null,
          _trackerPushTimer: null,
          coachController: null,
          windowManager: { sendTracker() {}, sendTrackerSide() {} },
        },
        CLASS_COLORS: {},
        buildTacticalState: () => {
          tacticalCalls += 1;
          return { active: true, isMyTurn: true };
        },
        withPosture: (t) => t,
      });
      push.flushTrackerPush();
      assert(tacticalCalls === 1, `flushTrackerPush 应只计算 1 次战术态，实际 ${tacticalCalls} 次`);
      console.log("  [PASS] flushTrackerPush 消除 buildTacticalState 双算");
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};
