"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const { auditCoachPlan } = require("../../../src/core/coachPlanGuard");
const { saveBadCase, resolveDefaultDir } = require("../../../src/core/badCaseCapture");
const ROOT = path.join(__dirname, "../../..");
const FILES = {
  guard: path.join(ROOT, "src/core/coachPlanGuard.js"),
  capture: path.join(ROOT, "src/core/badCaseCapture.js"),
  bar: path.join(ROOT, "src/renderer/coachGuardBar.js"),
  main: path.join(ROOT, "src/main/main.js"),
};
const eq = assert.strictEqual, ok = assert.ok, deep = assert.deepStrictEqual;

function testBasics() {
  for (const [f, max] of [
    [FILES.guard, 6000],
    [FILES.capture, 4500],
    [FILES.bar, 4500],
    [__filename, 8500],
  ]) {
    const n = fs.statSync(f).size;
    ok(n <= max, `${path.basename(f)} > ${max}: ${n}`);
  }
  ok(fs.statSync(FILES.main).size <= 20000, "main.js > 20000");
  for (const f of [FILES.guard, FILES.capture]) {
    assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(f, "utf8")), "core 禁 electron");
  }
  const bar = require(FILES.bar);
  eq(typeof bar.decorate, "function");
}

function stateOf({ turn = 2, hp = 25, hand = [], minions = [] } = {}) {
  return {
    displayTurn: turn,
    turn,
    me: { hp, hand },
    opp: { hp: 30, minions },
  };
}
const FIRE = { id: 1, cardId: "CS2_029", name: "火球术", type: "S" };
const PROPHET = { id: 2, cardId: "END_022", name: "时光扭曲先知", type: "M" };

function testDuplicateAndMissing() {
  // 1 张手牌推荐打出 2 次 -> 同名重复拦截
  let r = auditCoachPlan({ steps: ["打出 火球术", "打出 火球术"] }, stateOf({ hand: [FIRE] }));
  ok(r.flags.includes("DUPLICATE_PLAY"), "应标记 DUPLICATE_PLAY");
  eq(r.severity, "high");
  ok(r.warnings.some((w) => w.includes("火球术")), "提示含牌名");
  // 2 张同名手牌打出 2 次 -> 不误报
  const two = [FIRE, { ...FIRE, id: 3 }];
  r = auditCoachPlan({ steps: ["打出 火球术", "打出 火球术"] }, stateOf({ hand: two }));
  ok(!r.flags.includes("DUPLICATE_PLAY"), "2 张打 2 次不应报重复");
  eq(r.severity, "none");
  // 不在手牌 -> MISSING_CARD
  r = auditCoachPlan({ steps: ["打出 寒冰箭"] }, stateOf({ hand: [FIRE] }));
  ok(r.flags.includes("MISSING_CARD"), "应标记 MISSING_CARD");
  eq(r.severity, "high");
  // 结构化动作形态同样生效
  r = auditCoachPlan({ actions: [{ kind: "play", ref: "CS2_029" }] }, stateOf({ hand: [] }));
  ok(r.flags.includes("MISSING_CARD"), "结构化动作应识别缺失");
}

function testEarlyNakedSynergy() {
  for (const turn of [1, 2, 3]) {
    const r = auditCoachPlan({ steps: ["打出 时光扭曲先知"] }, stateOf({ turn, hp: 20, hand: [PROPHET] }));
    ok(r.flags.includes("EARLY_NAKED_SYNERGY"), `T${turn} 空场应触发告警`);
    eq(r.severity, "warn");
    ok(r.warnings.some((w) => w.includes("时光扭曲先知") && w.includes("慎裸卖")), "中文风险提示");
  }
  // 敌方总攻 <=2 仍属空场/低攻
  let r = auditCoachPlan(
    { steps: ["打出 时光扭曲先知"] },
    stateOf({ turn: 2, hand: [PROPHET], minions: [{ atk: 2 }] })
  );
  ok(r.flags.includes("EARLY_NAKED_SYNERGY"), "敌方总攻 2 应仍触发");
  // 敌方有场攻 >2 不误报
  r = auditCoachPlan(
    { steps: ["打出 时光扭曲先知"] },
    stateOf({ turn: 2, hand: [PROPHET], minions: [{ atk: 3 }] })
  );
  ok(!r.flags.includes("EARLY_NAKED_SYNERGY"), "敌方场攻 3 不应告警");
  // 我方低血量不误报
  r = auditCoachPlan({ steps: ["打出 时光扭曲先知"] }, stateOf({ turn: 2, hp: 19, hand: [PROPHET] }));
  ok(!r.flags.includes("EARLY_NAKED_SYNERGY"), "我方 19 血不应告警");
  // 4 费后不误报
  r = auditCoachPlan({ steps: ["打出 时光扭曲先知"] }, stateOf({ turn: 4, hp: 25, hand: [PROPHET] }));
  ok(!r.flags.includes("EARLY_NAKED_SYNERGY"), "T4 不应告警");
  // 非法术/受伤组件随从（白板）不误报
  const plain = { id: 9, cardId: "CS2_182", name: "冰风雪人", type: "M" };
  r = auditCoachPlan({ steps: ["打出 冰风雪人"] }, stateOf({ turn: 2, hand: [plain] }));
  ok(!r.flags.includes("EARLY_NAKED_SYNERGY"), "白板随从不应告警");
}

function testMalformed() {
  const empty = { severity: "none", warnings: [], flags: [] };
  for (const [p, s, o] of [
    [null, null],
    [{}, undefined],
    [{ steps: [null, 123, {}, "", "攻击 脸"] }, { me: null, opp: null }],
    ["打出 火球术", "bad"],
    [{ steps: ["打出 火球术"] }, { me: { hand: [FIRE] } }, { db: { getCardMeta() { throw new Error("boom"); } } }],
  ]) {
    const r = auditCoachPlan(p, s, o);
    ok(r && Array.isArray(r.warnings) && Array.isArray(r.flags), "形状稳定");
    if (p !== "打出 火球术") deep(r, empty);
  }
  deep(auditCoachPlan(null, null), empty);
}

function testSaveBadCase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-badcase-"));
  try {
    const payload = {
      stateSnapshot: { turn: 2, hp: 25 },
      coachPlan: { steps: ["打出 火球术"] },
      guardAudit: { severity: "warn", warnings: ["w"], flags: ["EARLY_NAKED_SYNERGY"] },
      note: "测试错题",
    };
    const res = saveBadCase(payload, { dir });
    eq(res.ok, true);
    ok(res.filePath && fs.existsSync(res.filePath), "文件应写入");
    ok(/^\d{8}-\d{6}\.json$/.test(path.basename(res.filePath)), "文件名格式 YYYYMMDD-HHmmss.json");
    const saved = JSON.parse(fs.readFileSync(res.filePath, "utf8"));
    deep(Object.keys(saved).sort(), ["coachPlan", "guardAudit", "note", "stateSnapshot", "timestamp"].sort());
    deep(saved.stateSnapshot, payload.stateSnapshot);
    deep(saved.coachPlan, payload.coachPlan);
    deep(saved.guardAudit, payload.guardAudit);
    eq(saved.note, "测试错题");
    ok(!Number.isNaN(Date.parse(saved.timestamp)), "timestamp 可解析");
    // 目录不存在自动创建
    const nested = path.join(dir, "a", "b");
    const res2 = saveBadCase({ note: "nested" }, { dir: nested });
    eq(res2.ok, true);
    ok(fs.existsSync(res2.filePath));
    // 畸形 payload 安全兜底
    const res3 = saveBadCase(null, { dir });
    eq(res3.ok, true);
    // .gitignore 含 bad-cases/
    const gi = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
    ok(/^\s*bad-cases\/?\s*$/m.test(gi), ".gitignore 应包含 bad-cases/");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    ok(!fs.existsSync(dir), "临时目录应已清理");
  }
}

function testPortableDirPriority() {
  const prev = process.env.PORTABLE_EXECUTABLE_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-portable-"));
  try {
    process.env.PORTABLE_EXECUTABLE_DIR = dir;
    const resolved = resolveDefaultDir();
    eq(path.resolve(resolved), path.resolve(path.join(dir, "bad-cases")));
    const res = saveBadCase({ note: "portable" });
    eq(res.ok, true);
    eq(path.dirname(path.resolve(res.filePath)), path.resolve(path.join(dir, "bad-cases")));
    ok(fs.existsSync(res.filePath), "便携目录应落盘");
    // 清空环境变量后回退到 cwd/bad-cases（非打包环境）
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    eq(path.resolve(resolveDefaultDir()), path.resolve(path.join(process.cwd(), "bad-cases")));
    // 写入失败返回 { ok:false, error }
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "x");
    const bad = saveBadCase({ note: "fail" }, { dir: path.join(blocker, "sub") });
    eq(bad.ok, false);
    eq(typeof bad.error, "string");
    ok(bad.error.length > 0, "失败应带 error 信息");
  } finally {
    if (prev === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
    else process.env.PORTABLE_EXECUTABLE_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = async function section104() {
  assert(require("../index").listSections().some((f) => f.startsWith("104-")), "第104节未发现");
  testBasics();
  testDuplicateAndMissing();
  testEarlyNakedSynergy();
  testMalformed();
  testSaveBadCase();
  testPortableDirPriority();
  console.log("  [104] coach-guard-and-capture OK");
};
