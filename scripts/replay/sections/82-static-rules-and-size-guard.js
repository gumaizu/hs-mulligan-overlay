"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawnSync } = require("child_process");
const { pathToFileURL } = require("node:url");
const {
  buildRetentionRules, buildOrderContext, orderPlays, retentionPenalty,
  heroOnlyPenalty, zeeDoubleBattlecryPenalty, isZeroCostEnabler, isInfoPlay,
  isOppDrawBattlecry, isPureSelfBattlecry, isSymmetricAoePlay,
  HAND_ROOM, DANGER_HP, CORE_MIN_COST, PENALTY_CORE, PENALTY_COMBO,
  MAX_PENALTY, HERO_ONLY_PENALTY, ZEE_WASTE_PENALTY, ZEE_OPP_DRAW_PENALTY,
  ZEE_CHEAP_COST, OPP_DRAW_MILL_HAND,
} = require("../../../src/core/turnOrderRules");
const { analyzeTurn, formatReport, ISSUE_TYPES, MAX_ISSUES } = require("../../../src/core/replayAuditor");
const ROOT = path.join(__dirname, "../../..");
const CORE = path.join(ROOT, "src/core");

// 82. 阶段三：LF 行尾锁定 + 16 KB 软预警 + 静态规则表抽离后的接口无损。

function testLineEndings() {
  const attrs = fs.readFileSync(path.join(ROOT, ".gitattributes"), "utf8");
  assert(/^\*\s+text=auto\s+eol=lf$/m.test(attrs), "缺 * text=auto eol=lf");
  assert(/^\*\.bat\s+text\s+eol=crlf$/m.test(attrs), "缺 *.bat 的 CRLF 例外");
  const wrapper = fs.readFileSync(path.join(ROOT, "scripts/check-file-size.mjs"), "utf8");
  assert(wrapper.includes('from "./check-size.mjs"'), "旧入口应转交 check-size.mjs");
  console.log("  [PASS] .gitattributes 锁定 LF 且 .bat 例外 / 旧入口单点转交");
}

async function testSizeGuard() {
  const mod = await import(pathToFileURL(path.join(ROOT, "scripts/check-size.mjs")).href);
  assert.strictEqual(mod.MAX_BYTES, 20000);
  assert.strictEqual(mod.WARN_BYTES, 16000);
  assert.strictEqual(mod.sizeClass(16000), "ok");
  assert.strictEqual(mod.sizeClass(16001), "warn");
  assert.strictEqual(mod.sizeClass(20000), "warn");
  assert.strictEqual(mod.sizeClass(20001), "block");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-size-guard-"));
  const script = path.join(ROOT, "scripts/check-size.mjs");
  const invoke = (files) => {
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    for (const [name, size] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), "x".repeat(size));
    const r = spawnSync(process.execPath, [script, "--all"], { cwd: dir, encoding: "utf8" });
    return { code: r.status, text: `${r.stdout || ""}${r.stderr || ""}` };
  };
  const ok = invoke({ "ok.txt": 16000 });
  assert.strictEqual(ok.code, 0, "16000 B 应通过");
  assert(!ok.text.includes("预警") && ok.text.includes("PASS"), `误报：${ok.text}`);
  const warn = invoke({ "warn.txt": 16001, "edge.txt": 20000 });
  assert.strictEqual(warn.code, 0, "16 KB 预警不得改变退出码");
  assert(warn.text.includes("预警：2 个文件"), `预警计数错误：${warn.text}`);
  const block = invoke({ "warn.txt": 16001, "block.txt": 20001 });
  assert.strictEqual(block.code, 1, ">20000 B 必须阻断");
  assert(block.text.includes("拒绝提交") && block.text.includes("block.txt"), `阻断信息缺失：${block.text}`);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("  [PASS] 体积门禁三档：16000 通过 / 16001~20000 预警通过 / 20001 阻断");
}

function testStaticDataSizes() {
  const size = (f) => fs.statSync(path.join(CORE, f)).size;
  assert(size("turnOrderRules.js") <= 15500, "turnOrderRules.js 应 <= 15500 B");
  assert(size("turnOrderRuleData.js") <= 8000, "turnOrderRuleData.js 应 <= 8000 B");
  assert(size("replayAuditor.js") <= 14500, "replayAuditor.js 应 <= 14500 B");
  assert(size("replayAuditRules.js") <= 7500, "replayAuditRules.js 应 <= 7500 B");
  for (const f of ["turnOrderRules.js", "turnOrderRuleData.js", "replayAuditor.js", "replayAuditRules.js"]) {
    assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(path.join(CORE, f), "utf8")), `${f} 依赖 electron`);
  }
  console.log("  [PASS] 四个目标文件体积预算与零 Electron");
}

function testTurnOrderInterface() {
  const expected = [
    "HAND_ROOM", "DANGER_HP", "CORE_MIN_COST", "PENALTY_CORE", "PENALTY_COMBO",
    "MAX_PENALTY", "HERO_ONLY_PENALTY", "ZEE_WASTE_PENALTY", "ZEE_OPP_DRAW_PENALTY",
    "ZEE_CHEAP_COST", "OPP_DRAW_MILL_HAND", "zeeDoubleBattlecryPenalty", "heroOnlyPenalty",
    "buildRetentionRules", "buildOrderContext", "orderPlays", "retentionPenalty",
    "isZeroCostEnabler", "isInfoPlay", "isOppDrawBattlecry", "isPureSelfBattlecry",
    "isSymmetricAoePlay",
  ];
  const mod = require("../../../src/core/turnOrderRules");
  assert.deepStrictEqual(Object.keys(mod).sort(), [...expected].sort(), "导出接口变化");
  assert.deepStrictEqual(
    { HAND_ROOM, DANGER_HP, CORE_MIN_COST, PENALTY_CORE, PENALTY_COMBO, MAX_PENALTY,
      HERO_ONLY_PENALTY, ZEE_WASTE_PENALTY, ZEE_OPP_DRAW_PENALTY, ZEE_CHEAP_COST, OPP_DRAW_MILL_HAND },
    { HAND_ROOM: 9, DANGER_HP: 12, CORE_MIN_COST: 6, PENALTY_CORE: 18, PENALTY_COMBO: 12,
      MAX_PENALTY: 24, HERO_ONLY_PENALTY: 12, ZEE_WASTE_PENALTY: 24,
      ZEE_OPP_DRAW_PENALTY: 32, ZEE_CHEAP_COST: 2, OPP_DRAW_MILL_HAND: 8 }
  );
  const arity = {
    zeeDoubleBattlecryPenalty: 2, heroOnlyPenalty: 2, buildRetentionRules: 1,
    buildOrderContext: 1, orderPlays: 1, retentionPenalty: 1, isZeroCostEnabler: 2,
    isInfoPlay: 2, isOppDrawBattlecry: 1, isPureSelfBattlecry: 1, isSymmetricAoePlay: 1,
  };
  for (const [fn, n] of Object.entries(arity)) {
    assert.strictEqual(mod[fn].length, n, `${fn} 参数签名变化`);
  }

  assert.strictEqual(isZeroCostEnabler({ name: "幸运币", cost: 0 }, {}), true);
  assert.strictEqual(isZeroCostEnabler({ name: "幸运币", cost: 1 }, {}), false);
  assert.strictEqual(isInfoPlay({ text: "抽一张牌", type: "S" }, {}), true);
  assert.strictEqual(isOppDrawBattlecry({ name: "奖品商贩", type: "M" }), true);
  assert.strictEqual(isPureSelfBattlecry({ name: "神圣布蛋者", type: "M" }), true);
  assert.strictEqual(isSymmetricAoePlay({ name: "烈焰风暴", type: "S", text: "对所有随从造成4点伤害" }), true);

  const rules = buildRetentionRules({
    topCards: [{ cardId: "CORE_BIG_1", name: "大怪", cost: 7 }],
    comboLocks: [{ cards: ["AAA_1", "BBB_1"] }],
  });
  assert(rules.core.has("BIG_1") && rules.core.has("大怪") && rules.locks.length === 1);
  assert.strictEqual(buildRetentionRules({ topCards: [{ cardId: "X", cost: 3 }] }).core.size, 0);
  const snap = {
    active: true, me: { hp: 6, armor: 0, hand: [], heroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 5 } },
    opp: { minions: [], handCount: 4 },
  };
  const ctx = buildOrderContext(snap, { deckProfile: null });
  assert.strictEqual(ctx.urgent, true);
  assert.strictEqual(ctx.zeeReady, true);
  const ordered = orderPlays(
    [{ name: "火球术", cost: 4, type: "S" }, { name: "幸运币", cost: 0, type: "S" }, { name: "小兵", cost: 1, type: "M" }],
    { handSize: 3 }
  );
  assert.strictEqual(ordered[0].name, "幸运币", "0 费牌必须最前");
  assert.strictEqual(retentionPenalty([{ name: "大怪", cardId: "CORE_BIG_1" }], { rules }, {}), PENALTY_CORE);
  assert.strictEqual(retentionPenalty([{ name: "大怪", cardId: "CORE_BIG_1" }], { rules }, { lethal: true }), 0);
  const hpSnap = { me: { hp: 30, hand: [{ name: "小兵", cost: 1 }] }, mana: { avail: 2 } };
  assert.strictEqual(heroOnlyPenalty([{ type: "HP" }], hpSnap), HERO_ONLY_PENALTY);
  const zeeSnap = { me: { hp: 30, armor: 0, heroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 5 } }, opp: { handCount: 4 } };
  assert.strictEqual(zeeDoubleBattlecryPenalty([{ name: "小兵", type: "M", cost: 1 }], zeeSnap), ZEE_WASTE_PENALTY);
  assert.strictEqual(zeeDoubleBattlecryPenalty([{ name: "奖品商贩", type: "M", cost: 2 }], zeeSnap), ZEE_OPP_DRAW_PENALTY);
  assert.strictEqual(zeeDoubleBattlecryPenalty([{ name: "奖品商贩", type: "M", cost: 2 }], { ...zeeSnap, opp: { handCount: 8 } }), 0);
  console.log("  [PASS] turnOrderRules 导出与判定结果完整无损");
}

function testReplayAuditorInterface() {
  const mod = require("../../../src/core/replayAuditor");
  assert.deepStrictEqual(Object.keys(mod).sort(), ["ISSUE_TYPES", "MAX_ISSUES", "analyzeTurn", "auditPowerLog", "extractTurns", "formatReport"]);
  assert.deepStrictEqual(ISSUE_TYPES, ["missed_lethal", "order_issue", "line_divergence"]);
  assert.strictEqual(MAX_ISSUES, 20);
  for (const fn of ["auditPowerLog", "analyzeTurn", "extractTurns", "formatReport"]) {
    assert.strictEqual(typeof mod[fn], "function");
  }
  const raw = {
    active: true, isMyTurn: true, turn: 5, availableMana: 6,
    friendlyHand: [], friendlyMinions: [], friendlyHero: { health: 30, damage: 0 },
    opponentHero: { health: 20, damage: 0 }, opponentMinions: [],
  };
  const tac = { hasLethal: true, maxTotalDamage: 9, oppEffectiveHp: 7, lethalSteps: ["场攻+火球斩杀"] };
  const missed = analyzeTurn(
    { turn: 5, rawBoard: raw, plays: [{ name: "火球术", cardId: "CS2_029", cost: 4 }], oppEffHpAtEnd: 7 },
    { tactical: tac }
  );
  assert(missed.some((i) => i.type === "missed_lethal") && missed[0].detail.includes("7 血"));
  const killed = analyzeTurn(
    { turn: 5, rawBoard: raw, plays: [{ name: "火球术", cardId: "CS2_029", cost: 4 }], oppEffHpAtEnd: 0 },
    { tactical: tac }
  );
  assert(!killed.some((i) => i.type === "missed_lethal"));
  const order = analyzeTurn(
    { turn: 5, rawBoard: raw, plays: [{ name: "寒冰箭", cardId: "CS2_024", cost: 2 }, { name: "狗头人地卜师", cardId: "CS2_142", cost: 1 }], oppEffHpAtEnd: 20 },
    { tactical: { hasLethal: false } }
  );
  const issue = order.find((i) => i.type === "order_issue");
  assert(issue && issue.detail === "先打伤害法术（寒冰箭）再拍法强（狗头人地卜师），伤害少算了", `逆序详情变化：${issue && issue.detail}`);
  const report = formatReport({
    gameCount: 1, turnCount: 2,
    issueCounts: { missed_lethal: 1, order_issue: 0, line_divergence: 0 },
    issues: [{ type: "missed_lethal", turn: 5, detail: "本回合可斩，但回合末对手仍有 7 血" }],
  });
  assert(report.includes("复盘：1 局 / 2 个我方回合"));
  assert(report.includes("漏斩杀 1 · 顺序可优化 0 · 路线分歧 0"));
  assert(report.includes(" 1. [T5·漏斩杀] 本回合可斩"));
  assert.strictEqual(formatReport(null), "没有可分析的回合（日志为空或格式无法识别）。");
  console.log("  [PASS] replayAuditor 导出与三类判定/报告文案完整无损");
}

module.exports = async function testStaticRulesAndSizeGuard() {
  console.log("\n=== 82. LF 行尾 / 16 KB 预警 / 静态规则表抽离（阶段三）断言 ===");
  testLineEndings();
  await testSizeGuard();
  testStaticDataSizes();
  testTurnOrderInterface();
  testReplayAuditorInterface();
  console.log("  [PASS] 行尾锁定 / 体积门禁 / 规则接口 全部通过");
};
