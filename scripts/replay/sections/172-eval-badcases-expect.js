"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawnSync } = require("child_process");
const { evaluateBadCases, validateRecord } = require("../../eval-badcases");

const SCRIPT = path.join(__dirname, "../../eval-badcases.js");

function makeSample(expect) {
  const rec = {
    blunderType: "missed_defense",
    severity: 2,
    stateSnapshot: {
      active: true,
      isMyTurn: true,
      turn: 5,
      me: { hp: 20, armor: 0, hand: [], minions: [{ atk: 10, hp: 5, rem: 1 }] },
      opp: { hp: 8, armor: 0, minions: [{ atk: 1, hp: 3, taunt: true }] },
    },
  };
  if (expect !== undefined) rec.expect = expect;
  return rec;
}

module.exports = async function () {
  const size = fs.statSync(SCRIPT).size;
  assert.ok(size <= 8192, `eval-badcases.js size ${size} > 8192`);
  assert.strictEqual(validateRecord(makeSample("bad")), "expect");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-eval-exp-"));
  try {
    // 兼容无 expect 的旧样本 + 带 expect 且全命中的新样本
    fs.writeFileSync(path.join(dir, "legacy.json"), JSON.stringify(makeSample()));
    fs.writeFileSync(path.join(dir, "pass.json"), JSON.stringify(makeSample({
      myLethal: true,
      oppLethal: false,
      oppHasTaunt: true,
      meHasTaunt: false,
      isThreatened: false,
      summaryIncludes: ["敌墙(未扣嘲讽)"],
      summaryExcludes: ["我墙(未扣嘲讽)"],
    })));
    let r = evaluateBadCases(dir);
    assert.strictEqual(r.total, 2);
    assert.strictEqual(r.pass, 2);
    assert.strictEqual(r.fail, 0);

    // 错 1 条 expect 必须 fail 并 exit 1
    fs.writeFileSync(path.join(dir, "fail.json"), JSON.stringify(makeSample({ myLethal: false })));
    r = evaluateBadCases(dir);
    assert.strictEqual(r.total, 3);
    assert.strictEqual(r.pass, 2);
    assert.strictEqual(r.fail, 1);
    assert.ok(r.errors[0].includes("expect.myLethal"), r.errors[0]);

    const cli = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    assert.strictEqual(cli.status, 1, `expected exit 1, got ${cli.status}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("  [172] eval-badcases-expect OK");
};
