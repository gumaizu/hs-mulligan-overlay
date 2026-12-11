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
const fs = require("fs");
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
          { name: "3/3", atk: 3, hp: 3, type: "M" },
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

module.exports = async function testReplayAuditor() {
  console.log("\n=== 39. D66 Power.log 离线复盘（三类错题 / 不误报 / 回退 / CLI）断言 ===");
  testMissedLethal();
  testOrderIssue();
  testLineDivergence();
  testCleanTurnNoFalsePositive();
  testSafeFallback();
  testFixtureExtraction();
  testCliArgs();
  console.log("  [PASS] 漏斩杀 + 顺序 + 分歧 + 完美不误报 + 异常回退 + fixture 提取 + CLI 解析");
};
