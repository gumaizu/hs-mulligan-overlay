"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { formatBadCaseLessonsSnippet } = require("../../../src/core/badCaseMemory");
const bridge = require("../../../src/core/decisionIntelBridge");
const { resolveDefaultDir } = require("../../../src/core/badCaseCapture");

const eq = assert.strictEqual;
const ok = (v, msg) => assert.ok(v, msg);

function writeCase(dir, name, record) {
  fs.writeFileSync(path.join(dir, name), JSON.stringify(record, null, 2), "utf8");
}

function sampleRecord(extra) {
  return {
    timestamp: "2026-12-17T10:00:00.000Z",
    stateSnapshot: {
      isArena: false,
      displayTurn: 1,
      turn: 1,
      me: { hand: [{ name: "时光扭曲先知", cardId: "TIME_WARP" }], minions: [] },
      opp: { classZh: "德鲁伊", minions: [] },
    },
    coachPlan: { status: "ready", steps: ["打出 时光扭曲先知"], think: "" },
    guardAudit: {
      severity: "warn",
      warnings: ["前期空场慎裸卖法强/组件：时光扭曲先知"],
      flags: ["EARLY_NAKED_SYNERGY"],
    },
    note: "ui-capture",
    ...(extra || {}),
  };
}

module.exports = async function testBadCaseMemory() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-bad-case-memory-"));
  try {
    // 1) 导出与默认目录：便携版与开发模式均落在 bad-cases 目录
    ok(typeof resolveDefaultDir === "function", "resolveDefaultDir exported");
    const prevPortable = process.env.PORTABLE_EXECUTABLE_DIR;
    try {
      process.env.PORTABLE_EXECUTABLE_DIR = tmp;
      eq(resolveDefaultDir(), path.join(path.resolve(tmp), "bad-cases"), "portable dir");
    } finally {
      if (prevPortable === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
      else process.env.PORTABLE_EXECUTABLE_DIR = prevPortable;
    }

    // 2) 真实格式抓包：T1 对德鲁伊空场误荐「打出 时光扭曲先知」
    writeCase(tmp, "20261217-100000.json", sampleRecord());
    const stateHit = {
      isArena: false,
      displayTurn: 1,
      me: { hand: [{ name: "时光扭曲先知", cardId: "TIME_WARP" }] },
      opp: { classZh: "德鲁伊" },
    };
    const hit = formatBadCaseLessonsSnippet(stateHit, { dir: tmp });
    ok(hit.startsWith("历史错题避坑: "), "lesson prefix");
    ok(hit.includes("T1对德鲁伊曾误荐"), `turn+class ${hit}`);
    ok(hit.includes("打出 时光扭曲先知"), `card label ${hit}`);
    ok(hit.includes("(前期空场慎裸卖法强/组件)"), `reason ${hit}`);
    ok(hit.includes("已被否定") && hit.includes("无合适牌可空过"), "negated + pass hint");
    ok(hit.length <= 200, `default maxChars ${hit.length}`);
    eq(formatBadCaseLessonsSnippet({ ...stateHit, isArena: true }, { dir: tmp }), "", "manual case isolated");
    const legacy = sampleRecord();
    delete legacy.stateSnapshot.isArena;
    writeCase(tmp, "legacy.json", legacy);
    eq(formatBadCaseLessonsSnippet(stateHit, { dir: tmp }), hit, "unmarked manual case excluded");
    eq(bridge.formatCoachContextSnippet({ state: { ...stateHit, isArena: true } }, [], {
      lessonOpts: { dir: tmp },
    }).includes("历史错题避坑"), false, "overlay state cannot bypass mode filtering");

    // 3) 手牌无关时返回 ""
    const stateMiss = {
      isArena: false,
      displayTurn: 1,
      me: { hand: [{ name: "火球术", cardId: "CS2_029" }] },
      opp: { classZh: "德鲁伊" },
    };
    eq(formatBadCaseLessonsSnippet(stateMiss, { dir: tmp }), "", "unrelated hand empty");
    eq(formatBadCaseLessonsSnippet({ isArena: false, me: { hand: [] } }, { dir: tmp }), "", "empty hand");
    eq(formatBadCaseLessonsSnippet(null, { dir: tmp }), "", "null state safe");

    // 4) maxChars 严格截断
    const cut = formatBadCaseLessonsSnippet(stateHit, { dir: tmp, maxChars: 32 });
    ok(cut.length <= 32 && cut.endsWith("…"), `truncated len=${cut.length}`);
    eq(formatBadCaseLessonsSnippet(stateHit, { dir: tmp, maxChars: 4 }), "", "tiny maxChars");

    // 5) 损坏 JSON / 非抓包 JSON / 空目录安全返回 ""
    writeCase(tmp, "20261217-100001.json", { broken: true });
    fs.writeFileSync(path.join(tmp, "20261217-100002.json"), "{ not valid json", "utf8");
    fs.writeFileSync(path.join(tmp, "20261217-100003.json"), JSON.stringify({ coachPlan: { steps: ["打出 时光扭曲先知"] }, stateSnapshot: { me: { hand: [] }, opp: {} } }), "utf8");
    // 空目录与不存在目录
    const empty = path.join(tmp, "empty");
    fs.mkdirSync(empty);
    eq(formatBadCaseLessonsSnippet(stateHit, { dir: empty }), "", "empty dir");
    eq(formatBadCaseLessonsSnippet(stateHit, { dir: path.join(tmp, "nope") }), "", "missing dir");

    // 6) 综合拼装：带 state 命中自动拼入，无命中/无 state 输出不变
    const base = bridge.formatCoachContextSnippet(null, [{ cardId: "TIME_WARP" }], {
      db: { getCardMeta: () => ({ name: "时光扭曲先知", cost: 1, text: "法术伤害+1" }) },
    });
    const withState = bridge.formatCoachContextSnippet(null, [{ cardId: "TIME_WARP" }], {
      db: { getCardMeta: () => ({ name: "时光扭曲先知", cost: 1, text: "法术伤害+1" }) },
      state: stateHit,
      lessonOpts: { dir: tmp },
    });
    ok(withState.includes("历史错题避坑: "), "bridge includes lesson");
    ok(!base.includes("历史错题避坑"), "bridge baseline clean");
    ok(withState.includes(bridge.COACH_SYNERGY_GUARD_RULE), "guard rule kept");
    ok(bridge.COACH_SYNERGY_GUARD_RULE.includes("若仅剩组件可出，宁可空过结束回合"), "guard rule extended");
    const withMiss = bridge.formatCoachContextSnippet(null, [{ cardId: "TIME_WARP" }], {
      db: { getCardMeta: () => ({ name: "时光扭曲先知", cost: 1, text: "法术伤害+1" }) },
      state: stateMiss,
      lessonOpts: { dir: tmp },
    });
    eq(withMiss, base, "no hit keeps output identical");

    // 7) 同分相关性：手牌匹配优先于无关文件（最新文件手牌不匹配时仍能召回旧错题）
    const dir2 = path.join(tmp, "rank");
    fs.mkdirSync(dir2);
    writeCase(dir2, "20261217-090000.json", sampleRecord());
    writeCase(
      dir2,
      "20261217-110000.json",
      sampleRecord({
        stateSnapshot: { isArena: false, displayTurn: 1, me: { hand: [] }, opp: { classZh: "法师" } },
        coachPlan: { steps: ["打出 火球术"] },
        guardAudit: { severity: "warn", warnings: ["前期空场慎裸卖法强/组件：火球术"], flags: [] },
      })
    );
    const ranked = formatBadCaseLessonsSnippet(stateHit, { dir: dir2 });
    ok(ranked.includes("时光扭曲先知") && !ranked.includes("火球术"), `ranked by hand ${ranked}`);
    const arena = sampleRecord({ guardAudit: { warnings: ["ArenaOnly taunt：时光扭曲先知"] } });
    arena.stateSnapshot.isArena = true;
    writeCase(dir2, "arena.json", arena);
    const taunt = { ...stateHit, opp: { ...stateHit.opp, minions: [{ taunt: true }] } };
    eq(formatBadCaseLessonsSnippet(taunt, { dir: dir2, maxItems: 1 }), ranked,
      "higher scoring arena case cannot take the single standard slot");
    const tagOnly = { ...taunt, me: { hand: [{ name: "Other" }] } };
    eq(formatBadCaseLessonsSnippet(tagOnly, { dir: dir2 }), "", "tag-only cross-mode match blocked");
    ok(formatBadCaseLessonsSnippet({ ...tagOnly, isArena: true }, { dir: dir2 }).includes("ArenaOnly"),
      "tag-only same-mode match kept");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  ok(!fs.existsSync(tmp), "temp dir cleaned");
};
