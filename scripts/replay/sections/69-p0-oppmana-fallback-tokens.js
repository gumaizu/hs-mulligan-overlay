"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { PowerLogParser } = require("../../../src/core/powerParser");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { evaluateThreatAlert } = require("../../../src/core/threatAlert");
const { buildFreePlanPrompt } = require("../../../src/core/freePlan");
const { buildFallbackSteps } = require("../../../src/core/fallbackSteps");
const { loadCardTextIndex, getCardEffectText } = require("../../../src/core/cardTextIndex");
const { validateFullSteps } = require("../../../src/core/fullPlanGuard");
const { executeCoach } = require("../../../src/main/coachExecute");
const { createCoachTelemetry } = require("../../../src/main/coachTelemetry");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function testUnknownOppManaRadarAndPrivacy() {
  const parser = new PowerLogParser();
  parser.feedLines([
    "D 04:36:39.950 GameState.DebugPrintPower() - CREATE_GAME",
    "D 04:36:39.950 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "D 04:36:39.950 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]",
    "D 04:36:39.950 GameState.DebugPrintGame() - PlayerID=1, PlayerName=UNKNOWN HUMAN PLAYER",
    "D 04:36:39.950 GameState.DebugPrintGame() - PlayerID=2, PlayerName=我方测试#1234",
    "D 04:36:40.000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=69 CardID=HERO_07d",
    "D 04:36:40.000 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 04:36:40.000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 04:36:40.000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=57 CardID=HERO_02",
    "D 04:36:40.000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 04:36:40.000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 04:36:40.000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=58 CardID=CORE_WC_042",
    "D 04:36:40.000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 04:36:40.000 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 04:36:40.000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION",
    "D 04:36:40.010 GameState.DebugPrintEntityChoices() - id=1 Player=我方测试#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 04:36:40.010 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=哀嚎蒸汽 id=58 zone=HAND zonePos=1 cardId=CORE_WC_042 player=2]",
    "D 04:36:40.100 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION",
    "D 04:36:40.101 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=1",
    "D 04:37:00.000 GameState.DebugPrintPower() - TAG_CHANGE Entity=神秘对手#8888 tag=RESOURCES value=5",
    "D 04:37:00.001 GameState.DebugPrintPower() - TAG_CHANGE Entity=神秘对手#8888 tag=PLAYSTATE value=PLAYING",
    "D 04:37:00.002 GameState.DebugPrintPower() - TAG_CHANGE Entity=我方测试#1234 tag=RESOURCES value=6",
  ]);
  const bsRaw = parser.getBoardState();
  assert.strictEqual(bsRaw.opponentResources, 5, "opp resources should bind from UNKNOWN HUMAN PLAYER");
  const snap = buildBoardSnapshot(bsRaw);
  assert.strictEqual(snap.mana.oppMax, 5, "snap.mana.oppMax must equal 5");

  const prompt = buildFreePlanPrompt({ boardSnapshot: snap, deckName: "Zee萨", oppArchetype: "哈罗德克苏恩术" });
  assert(prompt.includes("敌下回6费"), `expected 敌下回6费, got prompt snippet: ${prompt.slice(0, 260)}`);
  assert(!JSON.stringify(snap).includes("神秘对手#8888"), "snap must not leak opp battle tag");
  assert(!prompt.includes("神秘对手#8888") && !prompt.includes("我方测试#1234"), "prompt must not leak battle tags");

  const catalog = new Map([
    ["奥卓克希昂", { name: "奥卓克希昂", cost: 6, text: "战吼：兆示。" }],
    ["地狱烈焰", { name: "地狱烈焰", cost: 3, text: "对所有角色造成3点伤害。" }],
  ]);
  const radar = evaluateThreatAlert({
    detection: {
      state: "locked",
      deck: {
        slug: "harold-cthun-warlock",
        name: "哈罗德克苏恩术",
        cls: "术士",
        keyCards: [{ name: "奥卓克希昂", copies: 1 }, { name: "地狱烈焰", copies: 2 }],
      },
    },
    oppMaxMana: snap.mana.oppMax,
    cardCatalog: catalog,
  });
  assert(radar && radar.alert && radar.alert.name === "奥卓克希昂", "oppMax=5 -> nextMana=6 should light 奥卓克希昂 alert");
  console.log("  [PASS] P0-1 UNKNOWN HUMAN PLAYER -> oppMax=5 + radar alert + privacy");
}

function testFallbackStepsFixes() {
  const turnSim = {
    bestLine: {
      plays: [
        { name: "癫狂元素", cost: 3, type: "M" },
        { name: "癫狂元素", cost: 3, type: "M" },
        { name: "被破解的安保机器人 (1费站场) -2.3%抽到", cost: 1, type: "M" },
      ],
    },
  };
  const tactical = {
    playSuggestion: {
      steps: [
        "打出 被破解的安保机器人 (1费站场) -2.3%抽到",
        "火羽精灵 白吃 小鬼马仔",
      ],
    },
  };
  const steps = buildFallbackSteps(turnSim, tactical);
  assert.deepStrictEqual(steps, [
    "打出 癫狂元素",
    "打出 癫狂元素",
    "打出 被破解的安保机器人",
    "火羽精灵 白吃 小鬼马仔",
  ]);
  console.log("  [PASS] P0-2 fallbackSteps preserves duplicate names & drops stat-note false trades");
}

function testTokenFallbackAndZeroCost() {
  const ct = loadCardTextIndex({ dirs: [] });
  assert.strictEqual(ct.extraNames.get("DREAM_01"), "欢笑的姐妹");
  assert.strictEqual(ct.extraNames.get("CATA_565T"), "奥拉基尔的士兵");
  assert.strictEqual(ct.extraNames.get("JAIL_800HP2"), "兹伊的力量");
  assert(getCardEffectText("DREAM_04", null).includes("移回"), "DREAM_04 fallback text missing");
  assert(getCardEffectText("CATA_565t", null).includes("+1"), "CATA_565t fallback text missing");

  const snap = buildBoardSnapshot({
    active: true,
    isMyTurn: true,
    turn: 13,
    friendlyResources: 10,
    friendlyResourcesUsed: 0,
    friendlyHeroPower: { cardId: "JAIL_800hp2", exhausted: false },
    friendlyHand: [
      { id: 1, cardId: "DREAM_04", cardType: "SPELL", cost: null, zonePos: 1 },
      { id: 2, cardId: "DREAM_05", cardType: "SPELL", cost: null, zonePos: 2 },
      { id: 3, cardId: "DREAM_01", cardType: "MINION", cost: null, zonePos: 3 },
      { id: 4, cardId: "BE_877", cardType: "SPELL", cost: null, zonePos: 4 },
      { id: 9, cardId: "", cardType: null, cost: null, zonePos: 5 },
    ],
  });
  assert.strictEqual(snap.me.heroPower.name, "兹伊的力量");
  assert.strictEqual(snap.me.heroPower.cost, 0);
  assert.strictEqual(snap.me.hand[0].name, "梦境");
  assert.strictEqual(snap.me.hand[0].cost, 0);
  assert.strictEqual(snap.me.hand[1].name, "梦魇");
  assert.strictEqual(snap.me.hand[1].cost, 0);
  assert.strictEqual(snap.me.hand[2].name, "欢笑的姐妹");
  assert.strictEqual(snap.me.hand[2].cost, 2);
  assert.strictEqual(snap.me.hand[3].cost, 0, "revealed 0-cost card with omitted COST -> 0");
  assert.strictEqual(snap.me.hand[4].cost, null, "unrevealed card must stay cost=null");
  console.log("  [PASS] P0-3 tokenCardFallback & revealed 0-cost inference without touching hidden opp hand");
}

function makeCoachHarness(tmpDir, cloudResp) {
  const tel = createCoachTelemetry({ userDataDir: tmpDir });
  const emitted = [];
  const turnSim = {
    bestLine: { id: "A", plays: [{ name: "癫狂元素", cost: 3, type: "M" }], attack: "face", score: 10 },
    lines: [{ id: "A", plays: [{ name: "癫狂元素", cost: 3, type: "M" }], attack: "face", score: 10 }],
  };
  const boardSnapshot = {
    active: true,
    isMyTurn: true,
    turn: 7,
    displayTurn: 7,
    mana: { avail: 7, max: 7, oppMax: 7 },
    me: {
      hp: 24,
      armor: 0,
      atk: 0,
      rem: 0,
      hand: [
        { cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M" },
        { cardId: "BE_349", name: "附眼战槌", cost: 4, type: "W" },
      ],
      minions: [],
      heroPower: { name: "兹伊的力量", cost: 0, ready: false },
    },
    opp: { hp: 23, armor: 0, handCount: 5, minions: [{ name: "破坏魔渗透者", atk: 9, hp: 7 }] },
  };
  const ctrl = {
    _runToken: 0,
    _cache: new Map(),
    _state: { status: "idle" },
    telemetry: tel,
    gamePlan: { promptText: () => "", snapshot: () => null },
    _weights: { getWeights: () => ({}) },
    _prefs: null,
    cloudClient: { generateCoachAdvice: async () => cloudResp },
    _readConfig: () => ({ enabled: true, engine: "gemini", model: "test" }),
    _activeClient: () => ctrl.cloudClient,
    _activeEngine: () => "gemini",
    _cancelInFlight: () => {},
    _emitState: (s) => {
      ctrl._state = s;
      emitted.push(s);
    },
    getState: () => ctrl._state,
    _latestCtx: {
      boardSnapshot,
      cardTextIndex: new Map([["BE_870", "战吼：发现一张法术牌。"]]),
      tactical: {
        active: true,
        isMyTurn: true,
        hasLethal: false,
        playSuggestion: { steps: ["打出 癫狂元素"] },
      },
      turnSim,
      deckName: "Zee萨",
      oppArchetype: "哈罗德克苏恩术",
    },
  };
  return { ctrl, emitted, tel };
}

async function testD83GuardAndPickAGen() {
  assert.strictEqual(
    validateFullSteps(
      ["打出 附眼战槌", "英雄 -> 小鬼马仔"],
      { me: { atk: 0, hand: [{ name: "附眼战槌", cost: 4, type: "W" }], minions: [] } }
    ).ok,
    true,
    "playing weapon then attacking with hero must be allowed"
  );

  const dir1 = makeTmpDir("hs-p0-hallu-");
  try {
    const h1 = makeCoachHarness(dir1, {
      ok: true,
      status: "ready",
      engine: "gemini",
      latencyMs: 1200,
      model: "test",
      advice: {
        pick: "C",
        steps: ["打出 癫狂元素", "两个 3/3 元素 -> 9/7 破坏魔渗透者"],
        reason: "解场",
      },
    });
    const out1 = await executeCoach(h1.ctrl);
    assert.strictEqual(out1.fallback, true);
    assert.strictEqual(out1.source, "local_baseline");
    assert.deepStrictEqual(out1.steps, ["打出 癫狂元素"]);
    const rows = fs.readFileSync(h1.tel.filePath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const cRow = rows.find((r) => r.type === "coach");
    assert(cRow && cRow.ok === false && cRow.fallbackReason === "full_hallucination");
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
  }

  const dir2 = makeTmpDir("hs-p0-picka-");
  try {
    const h2 = makeCoachHarness(dir2, {
      ok: true,
      status: "ready",
      engine: "gemini",
      latencyMs: 900,
      model: "test",
      advice: {
        pick: "A",
        steps: ["打出 附眼战槌", "英雄 -> 破坏魔渗透者"],
        reason: "按A执行顺带补刀",
      },
    });
    const out2 = await executeCoach(h2.ctrl);
    assert.strictEqual(out2.agreed, true, "pick=A must yield agreed=true even with extra attack step");
    assert.strictEqual(out2.verdict, "confirmed", "pick=A must yield verdict=confirmed");

    const h3 = makeCoachHarness(dir2, {
      ok: true,
      status: "ready",
      engine: "gemini",
      latencyMs: 900,
      model: "test",
      advice: {
        pick: "B",
        steps: ["打出 附眼战槌", "英雄 -> 破坏魔渗透者"],
        reason: "改打武器",
      },
    });
    const out3 = await executeCoach(h3.ctrl);
    assert.strictEqual(out3.agreed, false, "pick=B with different steps must yield agreed=false");
    assert.strictEqual(out3.verdict, "revised");
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
  console.log("  [PASS] P0-4 D83 full_hallucination blocked & pick=A confirmed without false revision");
}

function testBlunderEndTelemetryPersist() {
  const dir = makeTmpDir("hs-p0-blunder-");
  try {
    const loop = createBlunderLoop({
      state: { selectedDeckFull: { "卡组原型英文": "zee-shaman" } },
      userDataDir: dir,
      smokeTest: false,
      log: () => {},
    });
    loop.onTrackerSnapshot(
      {
        active: true,
        phase: "IN_GAME",
        displayTurn: 1,
        opponent: { radar: { slug: "harold-cthun-warlock", state: "locked" } },
        boardSnapshot: { isMyTurn: true, mana: { avail: 1, max: 1 }, me: { hp: 30, hand: [], minions: [] }, opp: { hp: 30, minions: [] } },
      },
      { hasLethal: false, lethalSteps: [], playSuggestion: null }
    );
    loop.onGameEnd({ result: "win", turns: 13, fingerprint: "seed:1976001759", oppClassZh: "术士" });
    const rows = fs
      .readFileSync(path.join(dir, "coach-telemetry.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const bRow = rows.find((r) => r.type === "blunder_end");
    assert(bRow && bRow.result === "win" && bRow.turns === 13 && bRow.status === "skip:win_no_blunder");
    assert.strictEqual(bRow.mySlug, "zee-shaman");
    assert.strictEqual(bRow.oppSlug, "harold-cthun-warlock");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("  [PASS] P2-2 blunder_end persisted to coach-telemetry.jsonl");
}

async function run() {
  console.log("\n[69] P0 修复：对手满费绑定 / 保底去重 / 衍生牌与0费 / D83幻觉拦截与假改判 / 抓捕落盘");
  await testUnknownOppManaRadarAndPrivacy();
  testFallbackStepsFixes();
  testTokenFallbackAndZeroCost();
  await testD83GuardAndPickAGen();
  testBlunderEndTelemetryPersist();
}

module.exports = run;
