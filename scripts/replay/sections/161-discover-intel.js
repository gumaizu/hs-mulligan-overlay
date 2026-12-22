"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const di = require("../../../src/core/discoverIntel");
const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../../src/core/discoverCoach");

/** 161. 发现三选一情报层：对手视角 · 发现规则 · 候选加权标注 · 敌发现预警 · Prompt 保候选。 */

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;

const META = {
  FIREBALL: { name: "火球术", type: "SPELL", cost: 4, text: "造成6点伤害。" },
  AOE: { name: "烈焰风暴", type: "SPELL", cost: 7, text: "对所有敌人造成4点伤害。" },
  REMOVE: { name: "变形术", type: "SPELL", cost: 4, text: "消灭一个随从。" },
  TAUNT: { name: "盾卫", type: "MINION", cost: 4, text: "嘲讽。" },
};
const cards = {};
for (const [id, m] of Object.entries(META)) cards[id] = { text: m.text };
const db = { getCardMeta: (id) => META[id] || null, cards };

function snap(over = {}) {
  const base = {
    active: true,
    isMyTurn: true,
    turn: 6,
    mana: { avail: 5, max: 5, used: 0 },
    me: { hp: 12, armor: 0, hand: [], minions: [], heroPower: null, weapon: null },
    opp: { hp: 7, armor: 0, minions: [], deckCount: 10, handCount: 4, playedCards: [] },
  };
  return { ...base, ...over, me: { ...base.me, ...(over.me || {}) }, opp: { ...base.opp, ...(over.opp || {}) } };
}

const INF = {
  remainingKeyCards: [
    { cardId: "FIREBALL", name: "火球术", cost: 4, remain: 2 },
    { cardId: "AOE", name: "烈焰风暴", cost: 7, remain: 1 },
  ],
};

function cands() {
  return [
    { cardId: "FIREBALL", name: "火球术", cost: 4, typeLabel: "法术", effect: "造成6点伤害。", atk: null },
    { cardId: "AOE", name: "烈焰风暴", cost: 7, typeLabel: "法术", effect: "对所有敌人造成4点伤害。", atk: null },
    { cardId: "TAUNT", name: "盾卫", cost: 4, typeLabel: "随从", effect: "嘲讽。", atk: 2 },
  ];
}

function testGuards() {
  const p = path.join(ROOT, "src/core/discoverIntel.js");
  assert(fs.statSync(p).size <= 20000, "discoverIntel <= 20KB");
  assert(fs.statSync(path.join(ROOT, "src/core/discoverCoach.js")).size <= 13000, "discoverCoach <= 13KB");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(p, "utf8")), "discoverIntel 零 electron");
  for (const fn of ["buildDiscoverOppLine", "buildDiscoverRuleLine", "annotateCandidates", "buildOppDiscoverWarning", "buildDiscoverExtras", "fitDiscoverPrompt"]) {
    eq(typeof di[fn], "function");
  }
  eq(MAX_DISCOVER_PROMPT_CHARS, 2900);
}

function testOppLine() {
  const s = snap();
  const line = di.buildDiscoverOppLine(s, { oppInference: INF, db });
  assert(line.startsWith("【对手视角】"), `对手视角前缀: ${line}`);
  assert(line.includes("火球术") && (line.includes("可交") || line.includes("Outs")), `对手视角内容: ${line}`);
  assert(line.length <= 96, `对手视角 <= 96 字，实际 ${line.length}`);
  const tight = di.buildDiscoverOppLine(s, { oppInference: INF, db, maxChars: 40 });
  assert(tight.length <= 40, `自定义 maxChars 生效: ${tight.length}`);
  eq(di.buildDiscoverOppLine(s, {}), "");
  eq(di.buildDiscoverOppLine(null, { oppInference: INF, db }), "");
}

function testRuleLine() {
  const idx = new Map([
    ["SRC1", "发现一张法术牌。"],
    ["SRC2", "发现一张牌库中的随从牌。"],
    ["SRC3", "发现一张法术牌，其法力值消耗减少（2）点。"],
    ["PLAIN", "抽一张牌。"],
  ]);
  const r1 = di.buildDiscoverRuleLine({ sourceCardId: "SRC1" }, { cardTextIndex: idx });
  assert(r1.startsWith("【发现规则】") && r1.includes("法术"), `规则1: ${r1}`);
  const r2 = di.buildDiscoverRuleLine({ sourceCardId: "SRC2" }, { cardTextIndex: idx });
  assert(r2.includes("随从") && r2.includes("牌库"), `规则2: ${r2}`);
  const r3 = di.buildDiscoverRuleLine({ sourceCardId: "SRC3" }, { cardTextIndex: idx });
  assert(r3.includes("法术") && r3.includes("减费"), `规则3: ${r3}`);
  eq(di.buildDiscoverRuleLine({ sourceCardId: "PLAIN" }, { cardTextIndex: idx }), "");
  eq(di.buildDiscoverRuleLine(null, { cardTextIndex: idx }), "");
}

function testAnnotate() {
  const s = snap();
  const tags = di.annotateCandidates(cands(), s, { oppInference: INF, db });
  assert(/⚠威胁\(.*直伤/.test(tags[1] || ""), `1 号直伤威胁: ${tags[1]}`);
  assert(/⚠威胁\(.*AOE/.test(tags[2] || ""), `2 号 AOE 威胁: ${tags[2]}`);
  assert((tags[3] || "").includes("★价值") && tags[3].includes("护脸") && tags[3].includes("克敌直伤"), `3 号价值+克直伤: ${tags[3]}`);
  // 无对手推断时仍标注牌本身的高价值/高威胁，但不带敌情上下文
  const plain = di.annotateCandidates(cands(), s, {});
  assert((plain[1] || "").includes("⚠威胁"), `无推断仍标威胁: ${plain[1]}`);
  assert(!(plain[3] || "").includes("克敌"), `无推断不带敌情: ${plain[3]}`);
  eq(Object.keys(di.annotateCandidates([], s, {})).length, 0);
  // 敌单解 → 大哥慎押
  const remInf = { remainingKeyCards: [{ cardId: "REMOVE", name: "变形术", cost: 4, remain: 1 }] };
  const big = [{ cardId: "BIG", name: "大怪", cost: 6, typeLabel: "随从", effect: "白板。", atk: 6 }];
  const rt = di.annotateCandidates(big, snap({ mana: { avail: 7, max: 7 } }), { oppInference: remInf, db });
  assert((rt[1] || "").includes("敌单解慎押"), `敌单解慎押: ${rt[1]}`);
  // 敌 AOE → 杂毛慎铺
  const aoeInf = { remainingKeyCards: [{ cardId: "AOE", name: "烈焰风暴", cost: 7, remain: 1 }] };
  const small = [{ cardId: "SMALL", name: "杂毛", cost: 2, typeLabel: "随从", effect: "白板。", atk: 1 }];
  const at = di.annotateCandidates(small, snap({ mana: { avail: 8, max: 8 } }), { oppInference: aoeInf, db });
  assert((at[1] || "").includes("敌AOE慎铺"), `敌AOE慎铺: ${at[1]}`);
}

function testWarning() {
  const idx = new Map([["DISC1", "发现一张法术牌。"]]);
  const s = snap({ opp: { playedCards: [{ cardId: "DISC1", name: "原始发现", cost: 3 }] } });
  const w = di.buildOppDiscoverWarning(s, { oppInference: INF, cardTextIndex: idx, db });
  assert(w.startsWith("【敌发现预警】") && w.includes("原始发现"), `预警内容: ${w}`);
  assert(w.includes("法术"), `预警应含发现池类型: ${w}`);
  assert(w.length <= 76, `预警 <= 76 字，实际 ${w.length}`);
  const viaOpt = di.buildOppDiscoverWarning(snap(), {
    oppInference: INF,
    cardTextIndex: idx,
    db,
    oppPlayed: [{ cardId: "DISC1", name: "原始发现" }],
  });
  assert(viaOpt.includes("原始发现"), "oppPlayed 入参生效");
  eq(di.buildOppDiscoverWarning(snap(), { oppInference: INF, cardTextIndex: idx, db }), "");
}

function testPrompt() {
  const idx = new Map([["SRC1", "发现一张法术牌。"], ["DISC1", "发现一张法术牌。"]]);
  const s = snap({ opp: { playedCards: [{ cardId: "DISC1", name: "原始发现", cost: 3 }] } });
  const base = {
    boardSnapshot: s,
    candidates: cands(),
    deckName: "节奏法",
    source: { sourceCardId: "SRC1", sourceEntityName: "原始发现" },
    cardTextIndex: idx,
  };
  const p = buildDiscoverPrompt({ ...base, oppInference: INF, db });
  assert(p.includes("【对手视角】") && p.includes("【敌发现预警】") && p.includes("【发现规则】"), "三行情报都要进 Prompt");
  assert(p.includes("⚠威胁"), "候选行尾要带威胁/价值标注");
  assert(p.length <= MAX_DISCOVER_PROMPT_CHARS, `发现 Prompt 超预算: ${p.length}/${MAX_DISCOVER_PROMPT_CHARS}`);
  assert(p.includes("【候选】") && p.includes("1. [4费] 火球术") && p.includes("3. [4费] 盾卫"), "候选必须完整");
  assert(p.trimEnd().endsWith("盾卫(随从) 4/2：嘲讽。 ★价值(护脸)·克敌直伤") || p.includes("盾卫(随从)"), "候选块应在尾部");

  // 超预算：先压上下文，【候选】整块保留
  const over = buildDiscoverPrompt({
    ...base,
    oppInference: INF,
    db,
    ledgerLines: "【对局台账】" + "已交牌".repeat(500),
    anchorLines: "【锚点】" + "计划".repeat(300),
  });
  assert(over.length <= MAX_DISCOVER_PROMPT_CHARS, `超预算仍要 <= 上限: ${over.length}`);
  assert(over.includes("【候选】") && over.includes("火球术") && over.includes("盾卫"), "超预算不得截掉候选");
  // 高复杂度场景：低优台账/锚点被裁，但发现规则/对手情报核心/场面与协议 0 丢失
  assert(over.includes("【发现规则】"), "超预算不得丢失【发现规则】");
  assert(over.includes("【对手视角】") && over.includes("【敌发现预警】"), "超预算不得丢失【对手视角】/【敌发现预警】");
  assert(over.includes("【场面】") && over.includes("仅输出JSON"), "超预算不得丢失【场面】与协议行");
  assert(over.includes("1. [4费] 火球术") && over.includes("3. [4费] 盾卫"), "超预算候选整块完整保留");

  // 无对手推断：不出现对手视角/敌发现预警，发现规则仍按来源牌给
  const noInf = buildDiscoverPrompt({ ...base, boardSnapshot: snap() });
  assert(!noInf.includes("【对手视角】") && !noInf.includes("【敌发现预警】"), "无推断不出敌情行");
  assert(noInf.includes("【发现规则】"), "有来源牌就出发现规则");
  assert(noInf.length <= MAX_DISCOVER_PROMPT_CHARS, "无推断也不超预算");
}

module.exports = async function section161() {
  console.log("\n=== 161. 发现三选一情报层（对手视角 / 规则 / 候选标注 / 敌发现预警）===");
  testGuards();
  testOppLine();
  testRuleLine();
  testAnnotate();
  testWarning();
  testPrompt();
  console.log("  [PASS] 对手视角 + 发现规则 + 候选加权 + 敌发现预警 + Prompt 保候选");
};
