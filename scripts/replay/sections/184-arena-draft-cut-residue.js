"use strict";

const { assert, fs, os, path } = require("../helpers");
const {
  toggleArenaDraftScan,
  runDraftScanOnce,
  clearArenaDraftState,
} = require("../../../src/main/arenaDraftOcr");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { createWindowRestore } = require("../../../src/main/windowRestore");
const { createDataSync } = require("../../../src/main/dataSync");
const { evaluateMulligan } = require("../../../src/core/matcher");
const { setArenaTierIndex } = require("../../../src/core/arenaTierDb");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const {
  layoutFor,
  computeStripFrame,
  clampFrameToBounds,
  COMPACT_STRIP_HEIGHT,
} = require("../../../src/core/choiceSlots");
const { buildStripData } = require("../../../src/core/slotAdvisor");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function build35CardDeck() {
  const base = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? "VAC_324" : "END_028"));
  return base.concat(["WW_044", "WW_819", "WW_826", "TIME_890", "VAC_324"]);
}

async function testArenaAdviceIsolation(tmpDir) {
  const cardIdIndex = new Map([
    ["TEST_A", { name: "群解", cost: 4, type: "S" }],
    ["TEST_B", { name: "白板", cost: 3, type: "M" }],
    ["TEST_C", { name: "资源", cost: 2, type: "S" }],
  ]);
  const cards = Array.from(cardIdIndex.keys(), (cardId) => ({ cardId }));
  const game = { phase: "MULLIGAN", mulliganCards: cards };
  const deck = {
    卡组原型: "测试构筑",
    先后手留牌: { 先手: { 卡牌列表: cards.map(({ cardId }) => ({
      卡牌ID: cardId, "起手胜率增益(%)": -5, "留牌率(%)": 12,
    })) } },
    发现牌胜率: [{ 卡牌ID: "TEST_B", 发现次数: 600, "发现胜率(%)": 72, "胜率增益(%)": 6 }],
  };
  const profile = { speed: "control" };
  const state = {
    parser: { getState: () => game },
    dataClient: { cardIdIndex },
    cardTextIndex: new Map([["TEST_A", "对所有敌方随从造成4点伤害。"], ["TEST_C", "抽一张牌。"]]),
    isArenaMatch: false,
    sceneSync: { isArenaMatch: () => false },
    get selectedDeckFull() {
      assert(!this.isArenaMatch && !this.sceneSync.isArenaMatch(), "竞技场读取了上局卡组");
      return deck;
    },
  };
  const calls = [];
  const { recomputeMulliganAdvice, loadCardTextAsync } = createDataSync({
    state,
    loadCardTextIndexAsync: async () => ({ map: state.cardTextIndex }),
    pushPanelState: () => calls.push("refresh"),
    evaluateMulligan(args) {
      calls.push(args.deck);
      return evaluateMulligan(args);
    },
    getDeckOverviewTips(d) { calls.push("overview"); return d.卡组原型; },
    findPlaybook(_, { deckName }) { calls.push("playbook"); return deckName; },
    buildDeckProfile(args) {
      calls.push("profile");
      assert.strictEqual(args.deck, deck);
      assert.strictEqual(args.playbook, deck.卡组原型);
      return profile;
    },
  });
  let input;
  const { resolveSlotStripData } = createWindowRestore({
    state,
    buildStripData(args) { input = args; return buildStripData(args); },
  });

  recomputeMulliganAdvice();
  const standard = state.mulliganAdvice;
  assert.deepStrictEqual(calls, [deck, "overview", "playbook", "profile"]);
  assert.strictEqual(state.deckOverview, deck.卡组原型);
  assert.strictEqual(state.deckProfile, profile);
  const first = resolveSlotStripData().slots[0];
  assert.deepStrictEqual([first.badge, first.delta, first.ref], ["换", "-5.0%", "留率 12%"]);

  // 场景先于对局标记切换。既测重算，也将旧构筑结论直接交给核心层。
  state.sceneSync.isArenaMatch = () => true;
  calls.length = 0;
  recomputeMulliganAdvice();
  assert.deepStrictEqual(calls, [null]);
  assert.strictEqual(state.deckOverview, null);
  assert.strictEqual(state.deckProfile, null);
  assert.strictEqual(state.mulliganAdvice.deckMeta, null);
  const arena = resolveSlotStripData();
  const [rated, unknown] = arena.slots;
  assert.deepStrictEqual([rated.badge, rated.tone, rated.delta, rated.deltaTone, rated.ref],
    ["留", "keep", "S 92", "up", "4费 竞技场S"]);
  assert.deepStrictEqual([unknown.badge, unknown.delta, unknown.ref], ["无数据", "", ""]);
  assert.deepStrictEqual(buildStripData({ kind: "mulligan", isArena: true, mulliganAdvice: standard }), arena);

  // 仅对局标记有效，带入旧画像和对手预测。低血量时仍须推荐清场。
  state.sceneSync.isArenaMatch = () => false;
  state.isArenaMatch = true;
  calls.length = 0;
  await loadCardTextAsync({ dirs: [tmpDir] });
  assert.deepStrictEqual(calls, [null, "refresh"]);
  state.deckProfile = profile;
  game.phase = "IN_GAME";
  game.discoverCards = cards;
  const snap = {
    opponent: { prediction: { best: { archetype: "快攻猎" } } },
    boardSnapshot: buildBoardSnapshot({
      active: true, phase: "IN_GAME", turn: 6, displayTurn: 6, isMyTurn: true,
      availableMana: 5, resources: 5, friendlyHero: { health: 10 }, opponentHero: { health: 30 },
    }),
  };
  const discover = resolveSlotStripData(snap);
  assert.deepStrictEqual([input.isArena, input.deck, input.deckProfile, input.oppArchetype],
    [true, null, null, ""]);
  assert.strictEqual(discover.slots.length, 3);
  assert(discover.slots.every(s => !s.discoverSource && !s.discoverWinrate && !s.discoverImpact && !s.discoverGames));
  assert.deepStrictEqual(discover.slots.filter(s => s.recommend).map(s => s.cardId), ["TEST_A"]);
  assert.deepStrictEqual(buildStripData({
    ...input,
    deck: { get 发现牌胜率() { assert.fail("竞技场读取构筑发现胜率"); } },
    deckProfile: { get speed() { assert.fail("竞技场读取构筑速度"); } },
    oppArchetype: "快攻猎",
  }), discover);

  state.arenaDraftStrip = { kind: "arenaDraft", slots: cards };
  assert.strictEqual(resolveSlotStripData(snap), state.arenaDraftStrip);
  state.arenaDraftStrip = null;
  state.isArenaMatch = false;
  const normal = resolveSlotStripData(snap).slots[1];
  assert.deepStrictEqual([input.isArena, input.deck, input.deckProfile, input.oppArchetype],
    [false, deck, profile, "快攻猎"]);
  assert.deepStrictEqual([normal.discoverSource, normal.discoverWinrate, normal.discoverImpact],
    ["deck", "72%", "+6.0%"]);
}

module.exports = async function testArenaDraftToCutResidue() {
  console.log("\n=== 184. 竞技场选牌→弃牌残留清理与 OCR 空结果防旧条回归 ===");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-arena-residue-"));
  try {
    // 伪造一份 30 张历史 Arena.log，验证退场或空屏时绝不会误读旧日志弹弃牌条
    const fakeLogLines = ["D 12:00:00.000 Client chooses: 萨尔 (HERO_02)"];
    for (let i = 0; i < 30; i++) {
      fakeLogLines.push(`D 12:00:${String(i % 60).padStart(2, "0")}.000 Client chooses: 卡牌 (${i % 2 === 0 ? "VAC_324" : "END_028"})`);
    }
    fs.writeFileSync(path.join(tmpDir, "Arena.log"), fakeLogLines.join("\n"), "utf8");

    // 1) 内存模式带旧 mem.choices + inCut=true：必须优先切到 arenaCut 并清空选牌残留
    {
      const fullDeck = build35CardDeck();
      const st = {
        logsDir: tmpDir,
        _arenaDraftEmptyTicks: 3,
        _arenaCutCardSet: new Set(["OLD_CARD"]),
      };
      let syncCount = 0;
      const res = await toggleArenaDraftScan({
        state: st,
        syncSlotStrip: () => {
          syncCount += 1;
        },
        autoRefresh: false,
        readMemory: async () => ({
          ok: true,
          source: "memory",
          heroClass: "SHAMAN",
          // 模拟 DraftDisplay.m_choices 在进入弃牌阶段时仍残留最后一轮 3 张候选
          choices: ["WW_826", "TIME_890", "VAC_324"],
          redraftCardIds: ["WW_044"],
          deckCardIds: fullDeck,
        }),
      });
      assert.ok(res && res.kind === "arenaCut", `带旧 choices 进入 inCut 必须切到 arenaCut，实际 ${JSON.stringify(res)}`);
      assert.strictEqual(st.arenaDraftStrip.kind, "arenaCut");
      assert.strictEqual(st._arenaDraftEmptyTicks, 0, "切入弃牌时必须清零 _arenaDraftEmptyTicks");
      assert.strictEqual(st._arenaCutCardSet, null, "内存弃牌模式必须清空 _arenaCutCardSet");
      assert.strictEqual(syncCount, 1);
    }

    // 2) 自动轮询：选牌(arenaDraft) → 带旧 choices 进入弃牌(arenaCut) → 弃完剩30张(带旧 choices) 自动收起
    {
      const deck29 = build35CardDeck().slice(0, 29);
      const deck35 = build35CardDeck();
      const deck30 = build35CardDeck().slice(0, 30);
      let phase = "draft";
      const st = { logsDir: tmpDir };
      await toggleArenaDraftScan({
        state: st,
        syncSlotStrip: () => {},
        isForeground: () => true,
        pollMs: 35,
        logCheckMs: 20,
        readMemory: async () => {
          if (phase === "draft") {
            return {
              ok: true,
              source: "memory",
              heroClass: "SHAMAN",
              choices: ["WW_826", "TIME_890", "VAC_324"],
              redraftCardIds: [],
              deckCardIds: deck29,
            };
          }
          if (phase === "cut") {
            return {
              ok: true,
              source: "memory",
              heroClass: "SHAMAN",
              choices: ["WW_826", "TIME_890", "VAC_324"], // 旧 choices 仍未清
              redraftCardIds: ["WW_044", "WW_819"],
              deckCardIds: deck35,
            };
          }
          return {
            ok: true,
            source: "memory",
            heroClass: "SHAMAN",
            choices: [], // 待开局界面无候选且套牌已缩回 30 张
            redraftCardIds: [],
            deckCardIds: deck30,
          };
        },
      });
      assert.strictEqual(st.arenaDraftStrip && st.arenaDraftStrip.kind, "arenaDraft");

      phase = "cut";
      await wait(110);
      assert.strictEqual(
        st.arenaDraftStrip && st.arenaDraftStrip.kind,
        "arenaCut",
        "自动轮询遇到 inCut=true 即使残留旧 choices 也必须立刻切换 arenaCut"
      );

      // 即使弃牌完成后内存中仍残留旧 choices，只要 redraftCardIds 清空且 deck<=30，startArenaCutWatch 也必须自动收起
      phase = "done_with_stale_choices";
      // 覆盖 readMemory 返回残留 choices + 30 张卡 + 空 redraftCardIds
      clearArenaDraftState(st);
      let cutReads = 0;
      await toggleArenaDraftScan({
        state: st,
        syncSlotStrip: () => {},
        isForeground: () => true,
        pollMs: 35,
        logCheckMs: 20,
        readMemory: async () => {
          cutReads += 1;
          if (cutReads === 1) {
            return {
              ok: true,
              source: "memory",
              heroClass: "SHAMAN",
              choices: ["WW_826", "TIME_890", "VAC_324"],
              redraftCardIds: ["WW_044"],
              deckCardIds: deck35,
            };
          }
          return {
            ok: true,
            source: "memory",
            heroClass: "SHAMAN",
            choices: ["WW_826", "TIME_890", "VAC_324"],
            redraftCardIds: [],
            deckCardIds: deck30,
          };
        },
      });
      assert.strictEqual(st.arenaDraftStrip && st.arenaDraftStrip.kind, "arenaCut");
      await wait(130);
      assert.strictEqual(st.arenaDraftStrip, null, "弃牌完成后即使残留旧 choices 也必须自动收起弃牌条");
      assert.strictEqual(st._arenaDraftWatchTimer, null);
    }

    // 3) 退出选牌清空残留：内存选牌中途 DraftDisplay 失活，不得回退 OCR 误读旧 Arena.log
    {
      let exited = false;
      let ocrFallbackCalls = 0;
      const st = { logsDir: tmpDir };
      await toggleArenaDraftScan({
        state: st,
        syncSlotStrip: () => {},
        isForeground: () => true,
        pollMs: 35,
        logCheckMs: 20,
        runOcr: async () => {
          ocrFallbackCalls += 1;
          return ["列车机务工", "统一着装", "力敌万世"];
        },
        readMemory: async () =>
          exited
            ? { ok: false, reason: "draft_display_not_active" }
            : {
                ok: true,
                source: "memory",
                heroClass: "SHAMAN",
                choices: ["WW_826", "TIME_890", "VAC_324"],
                redraftCardIds: [],
                deckCardIds: ["WW_819"],
              },
      });
      assert.strictEqual(st.arenaDraftStrip && st.arenaDraftStrip.kind, "arenaDraft");
      exited = true;
      await wait(130);
      assert.strictEqual(st.arenaDraftStrip, null, "退出选牌后必须清空 arenaDraftStrip");
      assert.strictEqual(st._arenaDraftEmptyTicks, 0, "退出选牌后 _arenaDraftEmptyTicks 必须归零");
      assert.strictEqual(st._arenaCutCardSet, null, "退出选牌后 _arenaCutCardSet 必须清空");
      assert.strictEqual(ocrFallbackCalls, 0, "内存模式退场不得误触发桌面 OCR");
    }

    // 4) OCR 回退空结果不留旧条，且不在无侧栏卡表时误读历史 Arena.log
    {
      let syncCalls = 0;
      const st = {
        logsDir: tmpDir,
        arenaDraftStrip: { kind: "arenaDraft", slots: [{ cardId: "WW_826" }] },
        _arenaDraftEmptyTicks: 2,
        _arenaCutCardSet: new Set(["WW_826"]),
      };
      const emptyRes = await runDraftScanOnce({
        state: st,
        syncSlotStrip: () => {
          syncCalls += 1;
        },
        readMemory: async () => ({ ok: false, reason: "hs_not_running" }),
        runOcr: async () => ["", "", ""],
        runDeckOcr: async () => "",
        isAuto: false,
      });
      assert.strictEqual(emptyRes, null, "OCR 空结果必须返回 null 而非未识别空槽位");
      assert.strictEqual(st.arenaDraftStrip, null, "OCR 空结果必须清空旧 arenaDraftStrip");
      assert.strictEqual(st._arenaCutCardSet, null, "OCR 空结果必须清空 _arenaCutCardSet");
      assert.strictEqual(st._arenaDraftEmptyTicks, 0);
      assert.strictEqual(syncCalls, 1, "清理旧条时必须触发 syncSlotStrip 刷新渲染层");
    }

    // 5) 对局生命周期（game:create）与 syncSlotStrip 跨 kind 切换清空旧 DOM 帧
    {
      const events = [];
      const fakeWm = {
        showSlotStrip: (_frame, payload) => events.push({ op: "show", kind: payload && payload.kind }),
        hideSlotStrip: () => events.push({ op: "hide" }),
        sendSlotStrip: (_ch, payload) => events.push({ op: "clear", kind: payload && payload.kind }),
        setMatchActive: () => {},
        showTrackers: () => {},
        hideTrackers: () => {},
      };
      const st = {
        configStore: {
          get: (k) => (k === "slotStripEnabled" ? true : null),
          getAll: () => ({ slotStripEnabled: true }),
        },
        windowManager: fakeWm,
        parser: {
          entities: new Map(),
          on(ev, fn) {
            this._h = this._h || {};
            this._h[ev] = fn;
          },
          emit(ev, p) {
            if (this._h && this._h[ev]) this._h[ev](p);
          },
          getState: () => ({ phase: "IDLE", discoverCards: [] }),
          reset: () => {},
        },
        decksParser: { on: () => {} },
        arenaDraftStrip: {
          kind: "arenaDraft",
          slots: [
            { kind: "arenaDraft", cardId: "A", badge: "S 90" },
            { kind: "arenaDraft", cardId: "B", badge: "A 80" },
            { kind: "arenaDraft", cardId: "C", badge: "B 70" },
          ],
        },
        _arenaDraftWatchTimer: setInterval(() => {}, 60000),
        _arenaDraftEmptyTicks: 2,
        _arenaCutCardSet: new Set(["A"]),
      };
      const wr = createWindowRestore({
        state: st,
        screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
        buildStripData,
        layoutFor,
        computeStripFrame,
        clampFrameToBounds,
        COMPACT_STRIP_HEIGHT,
      });

      wr.syncSlotStrip();
      assert.strictEqual(st.slotStripKind, "arenaDraft");

      // 从 arenaDraft 切到 arenaCut：必须先 hide + clear 再 show arenaCut
      st.arenaDraftStrip = {
        kind: "arenaCut",
        totalCards: 35,
        uniqueCount: 30,
        source: "memory",
        cuts: [{ rank: 1, cardId: "C", name: "测试卡", tier: "D", score: 40, keepScore: 40 }],
      };
      events.length = 0;
      wr.syncSlotStrip();
      assert.deepStrictEqual(
        events.map((e) => e.op),
        ["hide", "clear", "show"],
        `arenaDraft 切 arenaCut 必须先藏窗清旧 DOM 再显示新条，实际 ${JSON.stringify(events)}`
      );
      assert.strictEqual(events[2].kind, "arenaCut");

      // 进入对局 game:create 时必须停表并清空选牌/弃牌残留条
      setupParserEvents({
        state: st,
        applyDecksLogMatch: async () => {},
        flushTrackerPush: () => {},
        scheduleTrackerPush: () => {},
        recomputeMulliganAdvice: () => {},
        syncSlotStrip: () => wr.syncSlotStrip(),
        pushPanelState: () => wr.syncSlotStrip(),
        maybeApplyPowerFallback: async () => {},
        buildTrackerState: () => null,
        buildTacticalState: () => null,
      });
      st.parser.emit("game:create");
      assert.strictEqual(st.arenaDraftStrip, null, "game:create 必须清空残留 arenaDraftStrip");
      assert.strictEqual(st._arenaDraftWatchTimer, null, "game:create 必须停止选牌轮询定时器");
      assert.strictEqual(st._arenaCutCardSet, null);
      assert.strictEqual(st.slotStripKind, null, "贴牌条同步后应彻底收起");
    }

    setArenaTierIndex({ cards: { TEST_A: { tier: "S", score: 92, cost: 4 } } });
    try {
      await testArenaAdviceIsolation(tmpDir);
    } finally {
      setArenaTierIndex(null);
    }
    console.log("  [PASS] 竞技场起手与发现隔离 + 构筑统计恢复 + 独立选牌优先");
    console.log("  [PASS] 内存 inCut 优先于旧 choices + 自动切弃牌与收起 + 退场防误扫 + OCR 空结果清旧条 + 跨 kind 清帧");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};
