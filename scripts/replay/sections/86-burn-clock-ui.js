"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const vm = require("vm");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const runner = require("../index");

// 86. 两回合抢脸时钟前端提示条：推送 payload / 面板顶部挂载 / 显隐与可斩杀让位。
const ROOT = path.join(__dirname, "../../..");
const textIndex = new Map([
  ["CS2_029", ["火球术", 4, "造成6点伤害。"]],
  ["CS2_024", ["寒冰箭", 2, "造成3点伤害，并使其冻结。"]],
]);

function snap(over = {}) {
  const base = {
    active: true, isMyTurn: true, turn: 6, displayTurn: 6,
    mana: { avail: 5, max: 5, oppMax: 5 },
    me: {
      hp: 20, armor: 5, atk: 0, rem: 0, spellPower: 0,
      hand: [
        { name: "火球术", cardId: "CORE_CS2_029", type: "SPELL", cost: 4 },
        { name: "寒冰箭", cardId: "CS2_024", type: "SPELL", cost: 2 },
      ],
      minions: [], weapon: null, heroPower: { cardId: "CS2_034", cost: 2, ready: true },
    },
    opp: { hp: 10, armor: 0, minions: [{ name: "敌方随从", atk: 3, hp: 3 }], weapon: null },
  };
  return {
    ...base, ...over,
    me: { ...base.me, ...(over.me || {}) },
    opp: { ...base.opp, ...(over.opp || {}) },
  };
}

function testSizesAndDiscovery() {
  for (const [rel, max] of [
    ["src/main/trackerPush.js", 13500],
    ["src/renderer/myDeckOddsView.js", 15500],
    ["src/renderer/tracker-panels.css", 15500],
    ["src/renderer/tracker.html", 15500],
  ]) {
    const bytes = fs.statSync(path.join(ROOT, rel)).size;
    assert(bytes <= max, `${rel} 应 <= ${max} B，实际 ${bytes}`);
  }
  const pushSrc = fs.readFileSync(path.join(ROOT, "src/main/trackerPush.js"), "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(pushSrc), "trackerPush 不应依赖 electron");
  assert(runner.listSections().some((f) => f.startsWith("86-")), "第 86 节未被自动发现");
  console.log("  [PASS] 推送与渲染文件体积 / 零 Electron / 自动发现");
}

function testPushPayload() {
  const pushed = [];
  const frame = {
    active: true, isMyTurn: true, turn: 6, displayTurn: 6,
    opponent: { classZh: "术士", playedCards: [], prediction: null, secretCount: 0, handCount: 4, secrets: { active: [], triggered: [] } },
    boardSnapshot: snap(),
  };
  const state = {
    gameSeq: 1,
    parser: { getTrackerInput: () => ({ phase: "IN_GAME" }), getBoardState: () => ({}) },
    trackerEngine: { buildSnapshot: () => frame },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [] },
    configStore: { getAll: () => ({}) },
    selectedDeckFull: null, autoMatch: null, cardTextIndex: textIndex, _trackerPushTimer: null,
    coachController: { onBoardUpdate() {}, getState: () => ({}) },
    windowManager: { sendTracker: (ch, p) => { if (ch === "tracker:state") pushed.push(p); }, sendTrackerSide() {} },
  };
  const push = createTrackerPush({
    state, CLASS_COLORS: {},
    buildTacticalState: () => ({ active: true, isMyTurn: true, hasLethal: false }),
    withPosture: (t) => t,
  });
  push.flushTrackerPush();
  const bc = pushed[0] && pushed[0].burnClock;
  assert(bc && bc.mode === "FACE_RACE", "推送 payload 缺 burnClock");
  assert.strictEqual(bc.twoTurnTotalDamage, 11);
  assert.strictEqual(bc.enemyEffectiveHp, 10);
  assert.strictEqual(bc.thisTurnMaxFace, 6);
  assert.strictEqual(bc.turnsToDie, 9);
  assert.strictEqual(pushed[0].turnIntelligence.burnClock.mode, "FACE_RACE");
  frame.boardSnapshot = snap({ opp: { hp: 40, armor: 0 } });
  push.flushTrackerPush();
  assert.strictEqual(pushed[1].burnClock.mode, "NONE", "未激活帧应推送 mode=NONE");
  console.log("  [PASS] trackerPush payload 携带 burnClock 字段 / 未激活 mode=NONE");
}

function testRendererBar() {
  const src = fs.readFileSync(path.join(ROOT, "src/renderer/myDeckOddsView.js"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "src/renderer/tracker-panels.css"), "utf8");
  assert(src.includes("burnClockBar") && src.includes("FACE_RACE") && src.includes("⚡ 两回合抢脸：可打"), "提示条逻辑缺失");
  assert(css.includes(".burn-clock-bar") && /linear-gradient|#b45309|#dc2626/.test(css), "缺少高对比度琥珀/橙红样式");
  assert(!/!important/.test(css), "tracker-panels.css 不许出现 !important");

  const mkEl = (id) => ({
    id, hidden: false, textContent: "", innerHTML: "", value: "", disabled: false, style: {}, parentNode: null,
    children: [], attrs: {}, firstChild: null,
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, focus() {}, select() {},
    insertBefore(child, ref) { child.parentNode = this; this.children.unshift(child); return child; },
  });
  const els = {};
  for (const id of ["myDeckCodeToggle", "myDeckCodeBox", "myDeckCodeInput", "myDeckCodeApply", "myDeckCodeClear", "myDeckCodeStatus", "trackerSummary", "trackerViewDeck"]) els[id] = mkEl(id);
  els.trackerSummary.parentNode = els.trackerViewDeck;
  let onState = null;
  const api = { onTrackerState: (cb) => { onState = cb; }, getTrackerState: () => Promise.resolve({}) };
  vm.runInNewContext(src, {
    window: { hsOverlay: api, location: { search: "" } },
    document: { getElementById: (id) => els[id] || null, createElement: (tag) => mkEl(tag) },
    URLSearchParams, setTimeout, Promise, Number, Boolean, String, Array, console,
  });
  const bar = els.trackerViewDeck.children[0];
  assert(bar && bar.className.includes("burn-clock-bar"), "提示条应挂载在己方记牌面板顶部");
  assert.strictEqual(bar.hidden, true, "初始隐藏");
  onState({ active: true, burnClock: { mode: "FACE_RACE", twoTurnTotalDamage: 11, enemyEffectiveHp: 10, thisTurnMaxFace: 6, turnsToDie: 9 } });
  assert.strictEqual(bar.hidden, false, "FACE_RACE 应显示提示条");
  assert.strictEqual(bar.textContent, "⚡ 两回合抢脸：可打 11 / 敌 10（可抗 9 轮）");
  onState({ active: true, tactical: { hasLethal: true }, burnClock: { mode: "FACE_RACE", twoTurnTotalDamage: 11, enemyEffectiveHp: 10, turnsToDie: 9 } });
  assert.strictEqual(bar.hidden, true, "已可斩杀时必须让位隐藏");
  onState({ active: true, turnIntelligence: { lethal: { lethal: true } }, burnClock: { mode: "FACE_RACE", twoTurnTotalDamage: 11, enemyEffectiveHp: 10, turnsToDie: 9 } });
  assert.strictEqual(bar.hidden, true, "turnIntelligence 可斩杀标记同样隐藏");
  onState({ active: true, burnClock: { mode: "NONE", twoTurnTotalDamage: 11, enemyEffectiveHp: 10, turnsToDie: 9 } });
  assert.strictEqual(bar.hidden, true, "mode 非 FACE_RACE 自动隐藏");
  onState({ active: true, burnClock: { mode: "FACE_RACE", twoTurnTotalDamage: 11, enemyEffectiveHp: 10, turnsToDie: 9 } });
  assert.strictEqual(bar.hidden, false);
  onState({ active: false, burnClock: { mode: "FACE_RACE", twoTurnTotalDamage: 11, enemyEffectiveHp: 10, turnsToDie: 9 } });
  assert.strictEqual(bar.hidden, true, "进入新局/非对局自动隐藏");
  console.log("  [PASS] 面板顶部挂载 / 文案数值 / 可斩杀与切局自动隐藏");
}

module.exports = async function testBurnClockUi() {
  console.log("\n=== 86. 两回合抢脸时钟前端提示条断言 ===");
  testSizesAndDiscovery();
  testPushPayload();
  testRendererBar();
  console.log("  [PASS] Burn Clock 前端提示条全部通过");
};
