"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");

const { CoachController } = require("../../../src/main/coachController");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const { maybeLookahead } = require("../../../src/main/mulliganCoach");
const { setupCoach } = require("../../../src/main/coachWiring");
const { buildFreePlanPrompt, parseFreePlanResponse } = require("../../../src/core/freePlan");
const { comparePlans } = require("../../../src/core/planDiff");
const { TELEMETRY_FILENAME } = require("../../../src/main/coachTelemetry");

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const mkConfig = () => ({
  getAll: () => ({ aiCoachEnabled: true, aiCoachAutoTrigger: true, aiCoachModel: "qwen2.5:7b" }),
  get: () => "",
});

function mkSnap({ turn = 11, displayTurn = 6, mana = 6, hand = null, hp = 14 } = {}) {
  const list = hand || [
    { id: 101, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
    { id: 102, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" },
  ];
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn,
    mana: { avail: mana, max: mana, oppMax: 5 },
    me: { hp, armor: 0, atk: 0, rem: 0, handCount: list.length, heroPower: { cost: 2, ready: true, name: "生命分流" }, minions: [], locations: [], hand: list },
    opp: { classZh: "德鲁伊", hp: 22, armor: 0, max: 5, handCount: 5, minions: [] },
  };
}

function mkTactical(name = "奥术智慧", cardId = "CS2_023", cost = 3, id = 101) {
  const play = { id, entityId: id, cardId, name, cost, type: "M", atk: 4, hp: 5 };
  const alt = { id: 199, entityId: 199, cardId: "CS2_189", name: "精灵弓箭手", cost: 1, type: "S" };
  return {
    active: true,
    isMyTurn: true,
    hasLethal: false,
    maxTotalDamage: 4,
    boardFaceDamage: 0,
    handAndPowerDamage: 4,
    oppEffectiveHp: 22,
    playSuggestion: {
      summary: name,
      steps: [`打出 ${name}`],
      plan: { plays: [play] },
      alternatives: [
        { label: "A", summary: name, steps: [`打出 ${name}`], plan: { plays: [play] } },
        { label: "B", summary: "精灵弓箭手", steps: ["打出 精灵弓箭手"], plan: { plays: [alt] } },
      ],
    },
  };
}

function mkEl() {
  const cls = new Set();
  return { hidden: false, className: "", innerHTML: "", offsetWidth: 100, classList: { add: (c) => cls.add(c), has: (c) => cls.has(c) } };
}

async function testRouteBBaselineAndUi() {
  const prevProv = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.COACH_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";

  try {
    const wired = setupCoach({ state: { configStore: mkConfig() }, smokeTest: false });
    assert(wired.autoDelayMs === 200, `autoDelayMs expected 200, got ${wired.autoDelayMs}`);
    wired.dispose();

    let resolveCloud = null;
    const emitted = [];
    const ctrl = new CoachController({
      configStore: mkConfig(),
      ollamaClient: { configure() {}, cancelInFlight() {} },
      cloudClient: {
        configure() {},
        cancelInFlight() {},
        generateFreePlan: () => new Promise((r) => { resolveCloud = r; }),
        generateCoachAdvice: async () => { throw new Error("unexpected D83"); },
      },
      onStateChange: (s) => emitted.push(s),
      autoDelayMs: 5,
      handDelayMs: 5,
    });

    const pushed = [];
    const state = {
      configStore: mkConfig(),
      parser: { getTrackerInput: () => ({ phase: "MAIN_ACTION", opponentClassZh: "德鲁伊" }), getBoardState: () => ({ active: true }) },
      trackerEngine: { buildSnapshot: () => ({ active: true, boardSnapshot: mkSnap(), opponent: {} }) },
      coachController: ctrl,
      windowManager: { sendTracker: (_c, p) => pushed.push(p), sendTrackerSide() {} },
    };
    const tac = mkTactical("奥术智慧", "CS2_023", 3, 101);
    const { flushTrackerPush } = createTrackerPush({ state, CLASS_COLORS: {}, buildTacticalState: () => tac, withPosture: () => {} });
    flushTrackerPush();

    assert(emitted.length >= 1, "baseline should emit synchronously");
    const base = emitted[0];
    assert(base.status === "ready" && base.source === "local_baseline" && base.refreshing === true, "baseline should be ready+refreshing");
    assert(base.steps[0] === "打出 奥术智慧", `got ${JSON.stringify(base.steps)}`);
    assert(!emitted.some((s) => s.status === "loading"), "baseline avoids loading state");
    assert(pushed[0] && pushed[0].aiCoach && pushed[0].aiCoach.source === "local_baseline", "tracker:state includes fresh baseline");

    global.window = global.window || {};
    delete require.cache[require.resolve("../../../src/renderer/trackerCoach")];
    require("../../../src/renderer/trackerCoach");
    const render = global.window.renderTrackerCoachCard;
    const cardEl = mkEl();
    let fk = render({ cardEl, side: "player", tac: { active: true, isMyTurn: true }, coach: base, lastFlashKey: "" });
    assert(cardEl.innerHTML.includes("本地保底") && cardEl.innerHTML.includes("云端复核中…") && !cardEl.classList.has("flash"));

    await tick(25);
    assert(typeof resolveCloud === "function", "free_plan dispatched after debounce");
    resolveCloud({ ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "奥术智慧", entityId: 101 }], reason: "先抽" }, latencyMs: 320, model: "m" });
    await tick(10);
    const confirmed = ctrl.getState();
    assert(confirmed.verdict === "confirmed" && confirmed.agreed === true && confirmed.refreshing === false);
    fk = render({ cardEl, side: "player", tac: { active: true, isMyTurn: true }, coach: confirmed, lastFlashKey: fk });
    assert(cardEl.innerHTML.includes("云端已确认") && !cardEl.classList.has("flash"), "confirmed does not flash");

    const cardEl2 = mkEl();
    const fk2 = render({ cardEl: cardEl2, side: "player", tac: { active: true, isMyTurn: true }, coach: base, lastFlashKey: "" });
    render({ cardEl: cardEl2, side: "player", tac: { active: true, isMyTurn: true }, coach: { ...confirmed, steps: ["打出 火球术"], verdict: "revised", agreed: false, reason: "抢血", tradeoff: "抢脸", watchOut: "防6费暴风雪" }, lastFlashKey: fk2 });
    assert(cardEl2.innerHTML.includes("云端改判") && cardEl2.className.includes("revised") && cardEl2.classList.has("flash"));
    assert(cardEl2.innerHTML.includes("coach-watch-out") && cardEl2.innerHTML.includes(">6费暴风雪<") && !cardEl2.innerHTML.includes(">防6费暴风雪<"), "云端结果应渲染 watchOut 预警行且不重复「防」");
    render({ cardEl: cardEl2, side: "player", tac: { active: true, isMyTurn: true }, coach: { ...base, watchOut: "不应显示" }, lastFlashKey: fk2 });
    assert(!cardEl2.innerHTML.includes("coach-watch-out"), "local_baseline 不应渲染云端专属预警");

    assert(comparePlans(["打出 奥卓克希昂", "全员走脸"], ["打出 奥卓克希昂", "怪A 攻击 脸", "怪B 攻击 脸"]).agreed === true);
    assert(comparePlans(["打出 奥术智慧"], ["打出 火球术"]).agreed === false);
    // planDiff 放宽：仅差末尾打脸 → 一致，且签名仍原样保留
    const trailingFace = comparePlans(["打出 奥术智慧", "打出 火球术"], ["打出 奥术智慧", "打出 火球术", "全员走脸"]);
    assert(trailingFace.agreed === true && trailingFace.localSig === "打出:奥术智慧>打出:火球术" && trailingFace.cloudSig === "打出:奥术智慧>打出:火球术>打脸");
    // 纯顺序对调 → 一致
    assert(comparePlans(["打出 奥术智慧", "打出 火球术"], ["打出 火球术", "打出 奥术智慧"]).agreed === true);
    // 白吃 vs 打脸 → 不一致
    assert(comparePlans(["白吃"], ["全员走脸"]).agreed === false);
    // 打不同牌 → 不一致
    assert(comparePlans(["打出 奥术智慧", "打出 火球术"], ["打出 奥术智慧", "打出 寒冰箭"]).agreed === false);
    ctrl.dispose();
    console.log("  [PASS] Route B baseline + trackerPush sync + confirmed vs revised UI");
  } finally {
    if (prevProv == null) delete process.env.COACH_PROVIDER; else process.env.COACH_PROVIDER = prevProv;
    if (prevKey == null) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
  }
}

async function testAbortRacesAndTimeoutCutoff() {
  const prevProv = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.COACH_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";

  try {
    let cancelCount = 0;
    let d83Calls = 0;
    const freeRes = [];
    const d83Res = [];
    const emitted = [];
    const ctrl = new CoachController({
      configStore: mkConfig(),
      ollamaClient: { configure() {}, cancelInFlight() {} },
      cloudClient: {
        configure() {},
        cancelInFlight: () => { cancelCount += 1; },
        generateFreePlan: () => new Promise((r) => freeRes.push(r)),
        generateCoachAdvice: () => { d83Calls += 1; return new Promise((r) => d83Res.push(r)); },
      },
      onStateChange: (s) => emitted.push(s),
      autoDelayMs: 5,
      midturnDelayMs: 25,
    });

    ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ displayTurn: 6, mana: 6 }), tactical: mkTactical() });
    await tick(15);
    assert(freeRes.length === 1 && ctrl.getState().status === "ready" && ctrl.getState().refreshing === true);

    const beforeCancel = cancelCount;
    ctrl.onBoardUpdate({
      boardSnapshot: mkSnap({ displayTurn: 6, mana: 3, hand: [{ id: 103, cardId: "EX1_169", name: "火羽精灵", cost: 1, type: "M" }] }),
      tactical: mkTactical("火羽精灵", "EX1_169", 1, 103),
    });
    assert(cancelCount > beforeCancel, "early play during ready+refreshing aborts immediately");

    await tick(40);
    assert(d83Calls === 1);
    d83Res[0]({ ok: true, status: "ready", advice: { pick: "A", steps: ["打出 火羽精灵"], reason: "占场" }, latencyMs: 120, model: "m" });
    await tick(10);
    assert(ctrl.getState().steps[0] === "打出 火羽精灵");

    const lenBeforeStale = emitted.length;
    freeRes[0]({ ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "奥术智慧", entityId: 101 }], reason: "旧" }, latencyMs: 4000, model: "m" });
    await tick(10);
    assert(emitted.length === lenBeforeStale && ctrl.getState().steps[0] === "打出 火羽精灵", "stale free_plan is silent");

    ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ turn: 13, displayTurn: 7, mana: 2, hp: 30, hand: [{ id: 103, cardId: "EX1_169", name: "火羽精灵", cost: 1, type: "M" }] }), tactical: mkTactical("火羽精灵", "EX1_169", 1, 103) });
    await tick(20);
    assert(d83Calls === 2);
    const doneSnap = mkSnap({ turn: 13, displayTurn: 7, mana: 0, hp: 30, hand: [{ id: 102, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }] });
    doneSnap.me.heroPower = { cost: 2, ready: false };
    ctrl.onBoardUpdate({ boardSnapshot: doneSnap, tactical: mkTactical() });
    assert(ctrl.getState().status === "skipped");
    d83Res[1]({ ok: true, status: "ready", advice: { pick: "A", steps: ["打出 火羽精灵"], reason: "晚" }, latencyMs: 300, model: "m" });
    await tick(10);
    assert(ctrl.getState().status === "skipped", "stale D83 blocked by runToken");

    const d83BeforeTo = d83Calls;
    const toCtrl = new CoachController({
      configStore: mkConfig(),
      ollamaClient: { configure() {}, cancelInFlight() {} },
      cloudClient: {
        configure() {},
        cancelInFlight() {},
        generateFreePlan: async () => ({ ok: false, status: "timeout", latencyMs: 10000, model: "m" }),
        generateCoachAdvice: async () => { d83Calls += 1; return { ok: true, status: "ready", advice: { pick: "A", steps: ["打出 奥术智慧"], reason: "x" } }; },
      },
      autoDelayMs: 5,
    });
    toCtrl.onBoardUpdate({ boardSnapshot: mkSnap({ turn: 15, displayTurn: 8 }), tactical: mkTactical() });
    await tick(30);
    assert(d83Calls === d83BeforeTo, "free_plan timeout skips D83 waterfall");
    const ts = toCtrl.getState();
    assert(ts.status === "ready" && ts.source === "local_baseline" && ts.verdict === "timeout" && ts.refreshing === false && ts.reason === "本地保底 · 云端超时");

    ctrl.dispose();
    toCtrl.dispose();
    console.log("  [PASS] 4 abort/race fixes + timeout D83 waterfall cutoff");
  } finally {
    if (prevProv == null) delete process.env.COACH_PROVIDER; else process.env.COACH_PROVIDER = prevProv;
    if (prevKey == null) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
  }
}

function testFreePlanSlimming() {
  const cardTextIndex = new Map([
    ["CATA_497", "战吼：兆示。每当一个友方随从攻击时，使其获得+1/+1。"],
    ["CORE_DMF_067", "战吼，亡语：每个玩家抽一张牌。"],
    ["DINO_411", "战吼：将两张1/1的蛋洗入你的牌库。"],
    ["CATA_565", "对一个随从造成3点伤害。兆示。"],
    ["HIGH_DUMMY", "这是一张九费大怪，正常不该在六费时塞进提示词占字数。"],
    ["HIGH_DISCOUNT", "如果本回合打过元素牌，本牌法力值消耗减少（4）点。"],
    ["CATA_551", "嘲讽，圣盾，突袭。每当你兆示时，获得+1/+1。"],
  ]);
  const snap = {
    active: true, isMyTurn: true, turn: 11, displayTurn: 6, heraldCount: 3, heraldAtkBonus: 2,
    mana: { avail: 6, max: 6, oppMax: 5 },
    me: {
      hp: 24, armor: 0, handCount: 6,
      heroPower: { cardId: "JAIL_800hp2", name: "兹伊的力量", cost: 0, ready: true, scriptDataNum1: 5 },
      hand: [
        { id: "101", cardId: "CATA_497", name: "奥卓克希昂", cost: 6, type: "M" },
        { id: "102", cardId: "CORE_DMF_067", name: "奖品商贩", cost: 2, type: "M" },
        { id: "103", cardId: "DINO_411", name: "神圣布蛋者", cost: 2, type: "M" },
        { id: "104", cardId: "CATA_565", name: "风暴之兆", cost: 3, type: "S" },
        { id: "105", cardId: "HIGH_DUMMY", name: "九费大怪", cost: 9, type: "M" },
        { id: "106", cardId: "HIGH_DISCOUNT", name: "减费巨人", cost: 9, type: "M" },
      ],
      minions: [
        { id: "201", cardId: "CATA_551", name: "天空之墙哨兵", atk: 2, hp: 1, rem: 1, taunt: true, rush: true },
        { id: "202", cardId: "CATA_565t", name: "奥拉基尔的士兵", atk: 2, hp: 4, rem: 1, scriptDataNum1: 2 },
      ],
    },
    opp: { classZh: "德鲁伊", archetype: "跳费德", hp: 18, armor: 2, handCount: 6, minions: [{ id: 301, name: "树人", atk: 2, hp: 2 }] },
  };
  const prevPortable = process.env.PORTABLE_EXECUTABLE_DIR;
  process.env.PORTABLE_EXECUTABLE_DIR = os.tmpdir();
  let p;
  try {
    p = buildFreePlanPrompt({
      boardSnapshot: snap,
      ledgerLines: "【剩余牌库】风暴之兆×1\n【已交牌】我：火羽×2",
      anchorLines: "【锚点】抢血铺场",
      plan: { triggers: ["对手到5费"] },
      deckName: "兹伊兆示萨", oppArchetype: "跳费德", cardTextIndex,
      tactical: { maxTotalDamage: 14, boardFaceDamage: 4, handAndPowerDamage: 0, oppEffectiveHp: 20 },
    });
  } finally {
    if (prevPortable == null) delete process.env.PORTABLE_EXECUTABLE_DIR;
    else process.env.PORTABLE_EXECUTABLE_DIR = prevPortable;
  }
  assert(p.length <= 1680, `prompt length ${p.length} > 1680`);
  assert(!p.includes('"think":') && p.includes("依赖结果只写到该步"));
  assert(p.includes("九费大怪(id=105,9费,M)") && !p.includes("塞进提示词占字数"));
  assert(p.includes("法力值消耗减少（4）点"));
  assert((p.match(/兆示：召奥拉基尔的士兵/g) || []).length === 1);
  const noThink = parseFreePlanResponse('{"steps":[{"kind":"play","name":"风暴之兆","entityId":"104"}],"reason":"ok"}');
  assert(noThink && noThink.steps.length === 1 && noThink.think === "");
  assert(parseFreePlanResponse('{"think":"compat","steps":[{"kind":"play","name":"风暴之兆","entityId":"104"}],"reason":"ok"}').think === "compat");
  console.log(`  [PASS] Prompt slimming (${p.length} <= 1680) + draw-cut + herald dedup + compat`);
}

async function testFullTelemetry() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-route-b-tel-"));
  const prevProv = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.COACH_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";

  try {
    const ctrl = new CoachController({
      configStore: mkConfig(),
      userDataDir: tmpDir,
      ollamaClient: { configure() {}, cancelInFlight() {} },
      cloudClient: {
        configure() {},
        cancelInFlight() {},
        generateFreePlan: async () => ({ ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "火球术", entityId: 102 }], reason: "改判" }, latencyMs: 4100, model: "m", usage: { inTok: 1200, outTok: 95 } }),
        generateCoachAdvice: async () => ({ ok: true, status: "ready", advice: { pick: "A", reason: "确认", tradeoff: "选A" }, latencyMs: 2300, model: "m", usage: { inTok: 420, outTok: 35 } }),
      },
      backgroundClient: {
        configure() {},
        cancelInFlight() {},
        generateLookahead: async () => ({ ok: true, status: "ready", advice: { anchor: "抢血", triggers: [], nextTurnPlan: "施压" }, latencyMs: 1850, model: "m", usage: { inTok: 460, outTok: 90 } }),
      },
      autoDelayMs: 5,
    });
    ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ turn: 11, displayTurn: 6 }), tactical: mkTactical("奥术智慧", "CS2_023", 3, 101) });
    await tick(30);
    ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ turn: 13, displayTurn: 7, mana: 4, hp: 30 }), tactical: mkTactical("奥术智慧", "CS2_023", 3, 101) });
    await tick(30);
    await maybeLookahead(ctrl, { boardSnapshot: mkSnap({ turn: 15, displayTurn: 8, hp: 30 }), deckName: "法师", oppArchetype: "德鲁伊" });

    const rows = fs.readFileSync(path.join(tmpDir, TELEMETRY_FILENAME), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const fp = rows.find((r) => r.type === "free_plan");
    const ch = rows.find((r) => r.type === "coach");
    const la = rows.find((r) => r.type === "lookahead");
    assert(fp && fp.agreed === false && fp.localSig === "打出:奥术智慧" && fp.cloudSig === "打出:火球术");
    assert(ch && ch.mode === "judge" && ch.agreed === true && ch.latencyMs === 2300);
    assert(la && la.latencyMs === 1850);
    assert(!JSON.stringify(rows).includes("AIzaTESTKEY"));
    ctrl.dispose();
    console.log("  [PASS] Full telemetry: agreed/sigs + coach + lookahead latencyMs");
  } finally {
    if (prevProv == null) delete process.env.COACH_PROVIDER; else process.env.COACH_PROVIDER = prevProv;
    if (prevKey == null) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = async function testRouteBSpeedAndAbort() {
  console.log("\n=== 68. Route B baseline + abort fixes + prompt slimming + full telemetry ===");
  await testRouteBBaselineAndUi();
  await testAbortRacesAndTimeoutCutoff();
  testFreePlanSlimming();
  await testFullTelemetry();
};
