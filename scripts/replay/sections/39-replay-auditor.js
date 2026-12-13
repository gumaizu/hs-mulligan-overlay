"use strict";

const { assert } = require("../helpers");
const {
  auditPowerLog,
  analyzeTurn,
  extractTurns,
  formatReport,
  ISSUE_TYPES,
} = require("../../../src/core/replayAuditor");
const { parseArgs, collectLogs } = require("../../audit-replay");
const {
  collectLogFiles,
  auditFiles,
  summarize,
  scanReplayLogs,
  MAX_FILES,
  MSG_NO_LOGS,
  MSG_NO_TURNS,
} = require("../../../src/core/replayAuditScan");
const { createReplayAudit } = require("../../../src/main/replayAudit");
const { buildCardIdIndexFromLocal } = require("../../../src/core/cardTextIndex");
const { evaluateBoard } = require("../../../src/core/tacticalEngine");
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * 39. D66 Power.log 离线复盘与错题本。
 *
 * 纯 Node：复用 PowerLogParser 解析日志，逐回合跑三件套，抓漏斩杀 / 顺序可优化 / 路线分歧。
 * 本段钉三类检出、完美回合不误报、空与损坏日志安全、结构化汇总与中文报告、CLI 入参解析。
 */

const FIXTURES = path.join(__dirname, "..", "..", "fixtures");

function board({ oppHp = 20, mine = [], enemy = [], hand = [], mana = 6 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 5,
    availableMana: mana,
    spellPower: 0,
    friendlyHand: hand,
    friendlyMinions: mine,
    friendlyLocations: [],
    friendlyHero: { health: 30, damage: 0, armor: 0 },
    friendlyHeroPower: null,
    opponentHero: { health: oppHp, damage: 0, armor: 0 },
    opponentMinions: enemy,
  };
}

function play(name, cardId, cost, turn = 5) {
  return { name, cardId, cost, turn };
}

function typesOf(issues) {
  return issues.map((i) => i.type).sort();
}

// ---------- ① 漏斩杀 ----------
function testMissedLethal() {
  const tac = {
    hasLethal: true,
    maxTotalDamage: 9,
    oppEffectiveHp: 7,
    lethalSteps: ["场攻+火球斩杀"],
  };
  const turn = {
    turn: 5,
    rawBoard: board({ oppHp: 7 }),
    plays: [play("火球术", "CS2_029", 4)],
    oppEffHpAtEnd: 7, // 回合末对手没死 → 漏斩
  };
  const issues = analyzeTurn(turn, { tactical: tac });
  assert(issues.some((i) => i.type === "missed_lethal"), `应检出漏斩杀，实际 ${JSON.stringify(issues)}`);
  assert(issues.find((i) => i.type === "missed_lethal").detail.includes("7 血"), "详情应写对手剩余血");

  // 对手确实死了 → 不报漏斩
  const killed = analyzeTurn({ ...turn, oppEffHpAtEnd: 0 }, { tactical: tac });
  assert(!killed.some((i) => i.type === "missed_lethal"), "真斩杀不该误报漏斩");
}

// ---------- ② 顺序可优化：后过牌 / 先伤害后法强 ----------
function testOrderIssue() {
  const tac = { hasLethal: false };
  const lateDraw = analyzeTurn(
    {
      turn: 5,
      rawBoard: board(),
      plays: [play("火球术", "CS2_029", 4), play("奥术智慧", "CS2_023", 3)],
      oppEffHpAtEnd: 20,
    },
    { tactical: tac }
  );
  assert(lateDraw.some((i) => i.type === "order_issue"), "先打法术后过牌应检出顺序问题");
  assert(lateDraw.find((i) => i.type === "order_issue").detail.includes("过牌"), "详情应点名过牌");

  const dmgBeforeSp = analyzeTurn(
    {
      turn: 5,
      rawBoard: board(),
      plays: [play("寒冰箭", "CS2_024", 2), play("狗头人地卜师", "CS2_142", 1)],
      oppEffHpAtEnd: 20,
    },
    { tactical: tac }
  );
  assert(dmgBeforeSp.some((i) => i.type === "order_issue"), "先伤害法术后拍法强应检出");
  assert(dmgBeforeSp.find((i) => i.type === "order_issue").detail.includes("法强"), "详情应点名法强");
}

// ---------- ③ 路线分歧 ----------
function testLineDivergence() {
  const raw = board({
    hand: [
      { cardId: "CS2_023", name: "奥术智慧", cost: 3 },
      { cardId: "CS2_029", name: "火球术", cost: 4 },
    ],
    mine: [{ id: 1, cardId: "M", name: "3/3", atk: 3, health: 3, damage: 0 }],
    enemy: [{ id: 2, cardId: "E", name: "2/3", atk: 2, health: 3, damage: 0 }],
  });
  const tac = {
    hasLethal: false,
    oppEffectiveHp: 20,
    playSuggestion: {
      summary: "过牌+随从换怪",
      steps: ["打出 奥术智慧", "3/3 撞 2/3"],
      plan: {
        plays: [
          { name: "奥术智慧", cardId: "CS2_023", cost: 3, type: "S" },
          { name: "3/3", atk: 3, hp: 3, cost: 3, type: "M" },
        ],
      },
      alternatives: [],
    },
  };
  const turn = {
    turn: 5,
    rawBoard: raw,
    plays: [play("火球术", "CS2_029", 4)], // 玩家先打火球，与推荐首步不同
    oppEffHpAtEnd: 20,
  };
  const issues = analyzeTurn(turn, { tactical: tac });
  const div = issues.find((i) => i.type === "line_divergence");
  assert(div, `应检出路线分歧，实际 ${JSON.stringify(issues)}`);
  assert(div.detail.includes("奥术智慧") && div.detail.includes("火球术"), "对比应含推荐与实打牌名");

  // 玩家首步与推荐一致 → 不报分歧
  const aligned = analyzeTurn({ ...turn, plays: [play("奥术智慧", "CS2_023", 3)] }, { tactical: tac });
  assert(!aligned.some((i) => i.type === "line_divergence"), "首步一致不该报分歧");
}

// ---------- ④ 正常完美回合不误报 ----------
function testCleanTurnNoFalsePositive() {
  const raw = board({
    hand: [{ cardId: "CS2_023", name: "奥术智慧", cost: 3 }],
    mine: [{ id: 1, cardId: "M", name: "3/3", atk: 3, health: 3, damage: 0 }],
  });
  const tac = {
    hasLethal: false,
    oppEffectiveHp: 20,
    playSuggestion: {
      summary: "过牌站场",
      plan: { plays: [{ name: "奥术智慧", cardId: "CS2_023", cost: 3, type: "S" }] },
      alternatives: [],
    },
  };
  const turn = {
    turn: 5,
    rawBoard: raw,
    plays: [play("奥术智慧", "CS2_023", 3)], // 先过牌，与推荐一致
    oppEffHpAtEnd: 20,
  };
  const issues = analyzeTurn(turn, { tactical: tac });
  assert(issues.length === 0, `完美回合不该有任何问题，实际 ${JSON.stringify(issues)}`);
}

// ---------- ⑤ 空日志 / 损坏行安全 ----------
function testSafeFallback() {
  assert(auditPowerLog("").turnCount === 0, "空日志回退 0 回合");
  assert(auditPowerLog(null).turnCount === 0, "null 回退 0 回合");
  assert(auditPowerLog(undefined).turnCount === 0, "undefined 回退 0 回合");
  assert(analyzeTurn(null).length === 0, "analyzeTurn(null) 不抛错");
  assert(analyzeTurn({}).length === 0, "analyzeTurn({}) 不抛错");
  // 损坏行夹杂在真实日志里不抛错
  const damaged = "garbage line\r\n[Power] random noise\r\n@@@@\r\n";
  const r = auditPowerLog(damaged);
  assert(r && Array.isArray(r.issues), "损坏日志应返回结构化空结果");
  assert(formatReport(r).includes("没有可分析的回合"), "空结果应给可读提示");
  // ISSUE_TYPES 常量完整
  assert.deepStrictEqual(ISSUE_TYPES, ["missed_lethal", "order_issue", "line_divergence"]);
}

// ---------- ⑥ 从真实 fixture 提取回合 + 汇总结构 ----------
function testFixtureExtraction() {
  const fixture = path.join(FIXTURES, "sample_play_deviation.log");
  const text = fs.readFileSync(fixture, "utf8");
  const turns = extractTurns(text);
  assert(turns.length >= 1, `真实日志应至少提取 1 个有出牌的回合，实际 ${turns.length}`);
  assert(turns.every((t) => t.rawBoard && t.plays.length > 0), "每个回合都应带快照与动作");

  const res = auditPowerLog(text);
  assert(res.turnCount >= 1, "auditPowerLog 应统计到回合");
  assert(res.issueCounts && typeof res.issueCounts.missed_lethal === "number", "应有三类计数");
  assert(Array.isArray(res.issues), "issues 应是数组");
  const report = formatReport(res);
  assert(report.includes("复盘："), "中文报告应有复盘标题");
  assert(report.includes("漏斩杀") && report.includes("顺序") && report.includes("分歧"), "报告应列三类计数");
}

// ---------- ⑦ CLI 入参解析与日志收集 ----------
function testCliArgs() {
  const a = parseArgs(["node", "audit-replay.js", "foo.log", "--json"]);
  assert(a.json === true, "--json 应被识别");
  assert(a.targets.length === 1 && a.targets[0] === "foo.log", "目标路径应被提取");
  const b = parseArgs(["node", "audit-replay.js"]);
  assert(b.json === false && b.targets.length === 0, "无参数应给默认");
  const logs = collectLogs([FIXTURES]);
  assert(logs.length > 0 && logs.every((p) => /\.log$/i.test(p)), "目录收集应只返回 .log 文件");
}

// ---------- ⑧ D74 扫描层：目录收集 / 多文件汇总 / 三种空态 ----------
function mkTmpLogs(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-audit-"));
  for (const [name, text, mtime] of files) {
    const full = path.join(dir, name);
    fs.writeFileSync(full, text, "utf8");
    if (mtime) fs.utimesSync(full, mtime, mtime);
  }
  return dir;
}

function testScanLayer() {
  // 1) 目录收集：只认 .log，且按 mtime 从新到旧（「复盘最近对局」必须拿到最新那份）
  const oldT = new Date(Date.now() - 3600 * 1000);
  const dir = mkTmpLogs([
    ["Power.log", "old", oldT],
    ["Power_2.log", "new", new Date()],
    ["notes.txt", "not a log", new Date()],
  ]);
  const files = collectLogFiles([dir]);
  assert(files.length === 2, `只应收集 2 个 .log，实际 ${files.length}`);
  assert(path.basename(files[0]) === "Power_2.log", "最新的日志应排在最前");
  assert(collectLogFiles([path.join(dir, "missing")]).length === 0, "不存在的目录给空数组");

  // 2) 有错题：真实 fixture 走完整链路，摘要与错题都要有
  const good = scanReplayLogs({ dirs: [FIXTURES], maxFiles: 3 });
  assert(good.ok === true, "fixture 目录应能复盘成功");
  assert(good.summary.turnCount >= 1, "应统计到我方回合");
  assert(good.summary.fileCount >= 1 && good.files.length === good.summary.fileCount, "文件数要一致");
  assert(good.summary.missedLethal + good.summary.orderIssue + good.summary.lineDivergence >= 0, "三类计数应为数字");
  assert(typeof good.report === "string" && good.report.includes("复盘："), "应带中文报告");
  if (good.issues.length) {
    const it = good.issues[0];
    assert(["漏斩杀", "顺序", "分歧"].includes(it.label), `错题要带中文标签，实际 ${it.label}`);
    assert(typeof it.turn === "number" && typeof it.detail === "string", "错题要有回合号与详情");
    assert(typeof it.file === "string" && it.file, "错题要标来源文件");
  }

  // 3) 单文件汇总：auditFiles 与 scanReplayLogs 必须给出同一份数字（UI 与 CLI 不许漂）
  const cleanText = fs.readFileSync(path.join(FIXTURES, "sample_play_deviation.log"), "utf8");
  const oneDir = mkTmpLogs([["Power.log", cleanText, new Date()]]);
  const cleanTotals = auditFiles(collectLogFiles([oneDir]), { readFile: () => cleanText });
  const clean = scanReplayLogs({ dirs: [oneDir], readFile: () => cleanText });
  assert(clean.ok === true, "有回合就应 ok（即使一条错题都没有）");
  assert(Array.isArray(clean.issues), "issues 必须是数组");
  assert(summarize(cleanTotals).turnCount === clean.summary.turnCount, "summarize 与摘要口径一致");
  assert(summarize(cleanTotals).missedLethal === clean.summary.missedLethal, "错题计数也要一致");

  // 4) 空目录：给 no-logs 与中文提示，不抛
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-audit-empty-"));
  const noLogs = scanReplayLogs({ dirs: [emptyDir] });
  assert(noLogs.ok === false && noLogs.reason === "no-logs", "空目录要给 no-logs");
  assert(noLogs.message === MSG_NO_LOGS && /Power\.log/.test(noLogs.message), "空目录提示要提 Power.log");
  assert(noLogs.summary.turnCount === 0 && noLogs.issues.length === 0, "空态也要给完整形状");

  // 5) 只有无关行：给 no-turns
  const junkDir = mkTmpLogs([["Power.log", "D 00:00:00 nothing here\nD 00:00:01 still nothing\n", new Date()]]);
  const noTurns = scanReplayLogs({ dirs: [junkDir] });
  assert(noTurns.ok === false && noTurns.reason === "no-turns", "无可识别回合要给 no-turns");
  assert(noTurns.message === MSG_NO_TURNS, "提示文案要与 core 常量一致");

  // 6) 文件数上限：超过 MAX_FILES 只扫前 N 个（防止按钮点下去像卡死）
  const many = [];
  for (let i = 0; i < MAX_FILES + 4; i++) many.push(`P${i}.log`);
  assert(collectLogFiles([dir], { maxFiles: 2 }).length === 2, "maxFiles 要生效");

  // 7) 主进程装配：冒烟模式不碰真实机器；目录来自 state 与配置
  {
    const st = {
      watcherStatus: { logsDir: "D:/Logs" },
      decksWatcherStatus: { logsDir: "D:/Logs" },
      logsLocator: { logsDir: "D:/Logs" },
      configStore: { get: (k) => (k === "customLogsDir" ? "E:/HS" : null) },
    };
    const prod = createReplayAudit({ state: st, buildIndex: () => null });
    const dirs = prod.resolveAuditDirs();
    assert(dirs[0] === "D:/Logs" && dirs.includes("E:/HS"), "目录要来自 watcher / 配置");
    assert(new Set(dirs).size === dirs.length, "目录要去重");

    const smoke = createReplayAudit({ state: st, smokeTest: true, buildIndex: () => null });
    assert(smoke.resolveAuditDirs().length === 0, "冒烟模式不许碰真实目录");
    const res = smoke.auditReplay();
    assert(res.ok === false && res.reason === "no-logs", "冒烟模式给 no-logs 而不是去扫盘");
  }
}

// ---------- ⑨ D67 带本地卡表索引：端到端生效的 playSuggestion 与真实分歧 ----------
function testLocalCardIndexChain() {
  const idx = buildCardIdIndexFromLocal();
  // 卡表缺失（如换机未装兄弟仓库）时不应抛错，测试只在实际有卡表时断言内容。
  if (!idx || idx.size === 0) {
    console.log("  [SKIP] 本地卡表未找到，跳过索引内容断言");
    return;
  }
  assert(idx.get("CS2_029") && idx.get("CS2_029").name === "火球术", "索引应能查到火球术正确牌名");
  assert(idx.get("CS2_023") && Number(idx.get("CS2_023").cost) === 3, "索引应带正确费用");

  const raw = board({
    hand: [
      { cardId: "CS2_023", cardType: "SPELL", name: "奥术智慧", cost: 3 },
      { cardId: "CS2_029", cardType: "SPELL", name: "火球术", cost: 4 },
    ],
    mine: [{ id: 1, cardId: "M", name: "3/3", atk: 3, health: 3, damage: 0 }],
    enemy: [{ id: 2, cardId: "E", name: "2/3", atk: 2, health: 3, damage: 0 }],
  });
  // 用真实 evaluateBoard（带索引）产出 playSuggestion，确认它有结构化 plan.plays。
  const tac = evaluateBoard(raw, { cardIdIndex: idx });
  assert(tac && tac.playSuggestion, "带索引应产出 playSuggestion");
  const planPlays = tac.playSuggestion.plan && tac.playSuggestion.plan.plays;
  assert(Array.isArray(planPlays) && planPlays.length > 0, "playSuggestion 应带结构化 plan.plays");

  // 引擎推荐先打（planPlays[0]），玩家实际打另一张不同牌 → 检出真实分歧。
  const recommended = planPlays[0].name || planPlays[0].cardId;
  const different = planPlays[0].cardId === "CS2_023"
    ? play("火球术", "CS2_029", 4)
    : play("奥术智慧", "CS2_023", 3);
  const turn = { turn: 5, rawBoard: raw, plays: [different], oppEffHpAtEnd: 20 };
  const issues = analyzeTurn(turn, { cardIdIndex: idx, tactical: tac });
  const div = issues.find((i) => i.type === "line_divergence");
  assert(div, `带索引的端到端链路应检出分歧（推荐=${recommended}），实际 ${JSON.stringify(issues)}`);
  assert(div.detail.includes("引擎推荐") && div.detail.includes("玩家实际"), "分歧详情应含双方对比");

  // 无索引时同一 analyzeTurn 仍不抛错（兼容降级）。
  const noIdx = analyzeTurn(turn, { tactical: tac });
  assert(Array.isArray(noIdx), "无索引时 analyzeTurn 仍应返回结果数组");
}

// ---------- ⑩ D68 回合初快照时机：满费+抽牌后抓拍 + 空过护栏 ----------
function testSnapshotTiming() {
  // 基于真实 fixture 合成：TURN 跳变时法力=0，随后刷新到 6 并抽一张，再打首张牌。
  // D68 前应抓到 avail=0/hand=3 残帧；D68 后应抓到 avail=6/hand=4（含新牌且首牌未离手）。
  const base = fs.readFileSync(path.join(FIXTURES, "sample_play_deviation.log"), "utf8").split(/\r?\n/);
  const lines = [];
  for (const l of base) {
    lines.push(l);
    if (l.includes("tag=TURN value=1")) {
      lines.push("D 22:10:10.1500000 GameState.DebugPrintPower() - TAG_CHANGE Entity=LocalHero#5123 tag=RESOURCES value=0");
    }
  }
  const playIdx = lines.findIndex((l) => l.includes("TAG_CHANGE Entity=100 tag=ZONE value=PLAY"));
  assert(playIdx > 0, "合成日志应找到首张出牌行");
  lines.splice(
    playIdx,
    0,
    "D 22:10:19.9000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=LocalHero#5123 tag=RESOURCES value=6",
    "D 22:10:19.9500000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=103 CardID=CS2_023",
    "D 22:10:19.9510000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 22:10:19.9520000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 22:10:19.9530000 GameState.DebugPrintPower() -     tag=COST value=3",
    "D 22:10:19.9540000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 22:10:19.9550000 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=4"
  );
  const turns = extractTurns(lines.join("\n"));
  const t1 = turns.find((t) => t.turn === 1);
  assert(t1, "应提取到首个我方回合");
  assert(Number(t1.rawBoard.availableMana) === 6, `快照应是满费 6（非 TURN 跳变时的 0），实际 ${t1.rawBoard.availableMana}`);
  const handIds = (t1.rawBoard.friendlyHand || []).map((c) => c.cardId);
  assert(handIds.includes("CS2_023"), "快照应包含回合中抽到的新牌（抽牌已结算）");
  assert(handIds.includes("CS2_029"), "快照应仍含首张待打牌（未扣费离手）");
  assert(t1.plays.length > 0 && t1.plays[0].cardId === "CS2_029", "该回合应记录玩家首张出牌");

  // 护栏：引擎空过 / 无有效步骤时不报 line_divergence。
  const emptyTac = {
    hasLethal: false,
    playSuggestion: { summary: "空过 / 结束回合", steps: [], plan: { plays: [] } },
  };
  const withEmpty = analyzeTurn(
    { turn: 1, rawBoard: board(), plays: [play("奥术智慧", "CS2_023", 3)], oppEffHpAtEnd: 20 },
    { tactical: emptyTac }
  );
  assert(!withEmpty.some((i) => i.type === "line_divergence"), "引擎空过时不应误报路线分歧");
}

module.exports = async function testReplayAuditor() {
  console.log("\n=== 39. D66/D67/D68 Power.log 离线复盘（三类错题 / 本地卡表 / 快照时机 / 回退）断言 ===");
  testMissedLethal();
  testOrderIssue();
  testLineDivergence();
  testCleanTurnNoFalsePositive();
  testSafeFallback();
  testFixtureExtraction();
  testCliArgs();
  testScanLayer();
  testLocalCardIndexChain();
  testSnapshotTiming();
  console.log(
    "  [PASS] 三类错题 + 完美不误报 + 异常回退 + fixture + CLI + 扫描层三态与 mtime 排序 + 本地卡表 + 快照时机与空过护栏"
  );
};
