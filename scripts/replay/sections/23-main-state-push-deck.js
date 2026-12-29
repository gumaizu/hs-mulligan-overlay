"use strict";

const fs = require("fs");
const path = require("path");
const { assert, mkSpy } = require("../helpers");
const { createRendererState } = require("../../../src/main/rendererState");
const { createTrackerPush, PUSH_INTERVAL_MS } = require("../../../src/main/trackerPush");
const { createDeckSelection, DECKS_MATCH_TTL_MS } = require("../../../src/main/deckSelection");

/**
 * 23. D51 main.js 减负收尾：渲染态 / 记牌推送 / 卡组选择。
 *
 * 三块都是「有明确输入输出、不依赖 Electron 生命周期」的逻辑，抽出来的前提是依赖全注入。
 * 这一节先在纯 Node 下 require，再用桩验证组装、节流合并与三级优先级。
 */

const MAIN_DIR = path.join(__dirname, "../../../src/main");

function testElectronFree() {
  for (const name of ["rendererState.js", "trackerPush.js", "deckSelection.js"]) {
    const src = fs.readFileSync(path.join(MAIN_DIR, name), "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${name} 不应 require electron`);
    assert(!/\bnew\s+BrowserWindow\b/.test(src), `${name} 不应直接构造 BrowserWindow`);
    assert(!/\bfrom\s+["']electron["']/.test(src), `${name} 不应 import electron`);
  }
}

/* ------------------------------ 渲染态组装 ------------------------------ */

function mkRendererCtx(over = {}) {
  const spy = mkSpy();
  const state = Object.assign(
    {
      parser: {
        getState: () => ({ phase: "IN_GAME", mulliganCards: [] }),
        getBoardState: () => ({ turn: 6 }),
      },
      dataClient: { decks: [], cardIdIndex: new Map() },
      configStore: {
        getAll: () => ({ pinned: true, hotkey: "Ctrl+M", slotStripEnabled: true }),
      },
      windowManager: { getMode: () => "expanded" },
      hotkeyRegistered: true,
      selectedDeckFull: {
        卡组代码: "AAE",
        职业: "恶魔猎手",
        职业英文: "DemonHunter",
        卡组原型: "快攻瞎",
        卡组原型英文: "AggroDH",
        总场次: 120,
        "总胜率(%)": "55.5",
      },
      dataStatus: { loading: false },
      logConfigStatus: { exists: true },
      watcherStatus: { status: "watching" },
      decksWatcherStatus: { status: "watching" },
      autoMatch: null,
      manualDeckOverrideInGame: false,
      mulliganAdvice: null,
      deckOverview: null,
      matchHistory: { getStats: () => ({ games: 3 }) },
      coachController: { getState: () => ({ status: "idle" }) },
      cardTextIndex: new Map(),
      slotStripKey: "k1",
      slotStripKind: "mulligan",
    },
    over.state || {}
  );
  const ctx = {
    state,
    CLASS_COLORS: { 恶魔猎手: "#a330c9" },
    evaluateBoard: over.evaluateBoard || (() => ({ active: true, isMyTurn: true })),
    derivePosture: over.derivePosture || (() => ({ code: "RACE", label: "抢血", reason: "r" })),
    buildKeyTurnWarning: over.buildKeyTurnWarning || (() => "法师 6 费防烈焰风暴"),
    attachPosture: over.attachPosture || ((t, p) => Object.assign(t, { posture: p })),
  };
  return { ctx, state, spy };
}

function testRendererState() {
  {
    const { ctx, state } = mkRendererCtx({ evaluateBoard: (_, opts) => opts });
    const r = createRendererState(ctx);
    state.dataClient.decks = [state.selectedDeckFull];
    state.selectedDeckFull = null;
    state.autoMatch = { archetype: "old" };
    state.manualDeckOverrideInGame = true;
    state.sceneSync = { isArenaMatch: () => true };
    state.lastPostGameReview = { card: "复盘" };
    const std = r.buildPanelState(false);
    assert(std.autoMatch === state.autoMatch && std.manualLocked && std.decks.length === 1, "标准面板");
    assert(r.buildTacticalState(false).cardStats instanceof Map, "标准首套回退");
    const fail = () => { throw new Error("读取构筑数据"); };
    Object.defineProperty(state, "selectedDeckFull", { get: fail });
    Object.defineProperty(state.dataClient, "decks", { get: fail });
    const p = r.buildPanelState();
    assert(p.isArena === true && p.mode === "arena" && !p.decks.length && p.selectedDeckCode === "" &&
      p.selectedDeckMeta === null && p.autoMatch === null && p.manualLocked === false, "竞技场隔离");
    assert(p.game && p.matchStats && p.aiCoach && p.postGameReview && r.buildTacticalState().cardStats === null, "通用分析");
  }
  // 1) buildPanelState：字段齐、卡组元信息按中文键映射、错配判定要 game
  {
    const { ctx, state } = mkRendererCtx();
    const r = createRendererState(ctx);
    const out = r.buildPanelState();
    assert(out.selectedDeckCode === "AAE", "已选卡组代码要透出");
    assert(out.selectedDeckMeta.archetype === "快攻瞎", "卡组原型要映射");
    assert(out.selectedDeckMeta.games === 120 && out.selectedDeckMeta.winrate === 55.5, "场次与胜率要转数字");
    assert(out.decks.length === 0, "空卡组列表应返回空数组");
    assert(out.matchStats.games === 3, "统计要透出");
    assert(out.game && out.game.phase === "IN_GAME", "错配提示要判职业，game 必须留着");
    // D73：只喂主窗的字段全部删除
    for (const gone of ["mode", "pinned", "hotkey", "hotkeyRegistered", "siteOrigin", "mulliganAdvice", "deckOverview", "slotStrip"]) {
      assert(!(gone in out), `面板投影不该再有 ${gone}`);
    }
    assert(out.tactical === undefined, "面板投影不携带战术态（只走记牌窗通道）");

    // 没有 dataClient / 没有选卡组时不能炸
    state.dataClient = null;
    state.selectedDeckFull = null;
    const out2 = r.buildPanelState();
    assert(out2.decks.length === 0 && out2.selectedDeckMeta === null, "空数据要降级不抛");
  }

  // 2) summarizeDeckList：中文键 → 英文键，缺字段给默认值
  {
    const { ctx } = mkRendererCtx();
    ctx.state.dataClient = {
      decks: [{ 卡组代码: "B", 职业: "法师", 总场次: "8" }],
      cardIdIndex: new Map(),
    };
    const list = createRendererState(ctx).summarizeDeckList();
    assert(list[0].code === "B" && list[0].classZh === "法师", "代码与职业要映射");
    assert(list[0].partition === "主流", "分区缺省为主流");
    assert(list[0].games === 8 && list[0].winrate === null, "场次转数字、胜率缺失为 null");
  }

  // 3) withPosture：只在「我方回合 + 有快照」时挂，姿态与防关键回合一起进 warnings
  {
    const { ctx } = mkRendererCtx();
    const r = createRendererState(ctx);
    const tactical = { active: true, isMyTurn: true, warnings: [{ code: "mill" }] };
    r.withPosture(tactical, { boardSnapshot: { turn: 6 }, deckName: "快攻瞎", oppKeyCards: [] });
    assert(tactical.posture.code === "RACE", "应挂上姿态");
    assert(tactical.warnings.length === 2, "防关键回合要并进 warnings");
    assert(tactical.warnings[1].code === "key_turn", "并入的是 key_turn");

    // 三种不该挂的情形：没激活 / 不是我的回合 / 没有快照
    for (const [label, t, snap] of [
      ["未激活", { active: false, isMyTurn: true }, { turn: 1 }],
      ["对手回合", { active: true, isMyTurn: false }, { turn: 1 }],
      ["无快照", { active: true, isMyTurn: true }, null],
    ]) {
      const out = r.withPosture(t, { boardSnapshot: snap, deckName: "", oppKeyCards: [] });
      assert(out === t && !t.posture, `${label} 时不应挂姿态`);
    }
  }

  // 4) 必斩让位：姿态不能覆盖本地已算出的斩杀结论（记牌卡红卡靠 lethal 决定是否让位）
  {
    const { ctx } = mkRendererCtx({
      evaluateBoard: () => ({ active: true, isMyTurn: true, lethal: { found: true, steps: ["甲"] } }),
    });
    const r = createRendererState(ctx);
    const tactical = r.buildTacticalState();
    assert(tactical.lethal.found === true, "战术引擎的必斩结论要保留");
    r.withPosture(tactical, { boardSnapshot: { turn: 6 }, deckName: "", oppKeyCards: [] });
    assert(tactical.lethal.found === true, "挂姿态不能抹掉 lethal");
    assert(tactical.posture.code === "RACE", "姿态仍要挂上，让位由记牌卡决定");
  }

  // 5) withPosture 内部异常必须吞掉（姿态只是加分项）
  {
    const { ctx } = mkRendererCtx({
      derivePosture: () => {
        throw new Error("boom");
      },
    });
    const r = createRendererState(ctx);
    const t = { active: true, isMyTurn: true };
    assert(r.withPosture(t, { boardSnapshot: {}, deckName: "", oppKeyCards: [] }) === t, "异常时原样返回");
    assert(!t.posture, "异常时不应挂半成品");
  }
}

/* ------------------------------ 记牌推送 ------------------------------ */

function mkPushCtx() {
  const spy = mkSpy();
  const state = {
    parser: {
      getTrackerInput: () => ({ phase: "IN_GAME" }),
      getBoardState: () => ({ turn: 7 }),
    },
    trackerEngine: {
      buildSnapshot: () => ({
        active: true,
        opponent: { prediction: { status: "matched", best: { archetype: "快攻萨" }, keyCards: ["A"] } },
        boardSnapshot: { turn: 7 },
      }),
    },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [] },
    configStore: { getAll: () => ({ trackerLocked: true, trackerHotkey: "Ctrl+D" }) },
    selectedDeckFull: { 卡组原型: "快攻瞎", 职业: "恶魔猎手" },
    autoMatch: null,
    cardTextIndex: new Map(),
    lastOppArchetype: null,
    _trackerPushTimer: null,
    coachController: { onBoardUpdate: spy.fn("coachOnBoard"), getState: () => ({ status: "idle" }) },
    windowManager: {
      sendTracker: spy.fn("sendTracker"),
      sendTrackerSide: spy.fn("sendTrackerSide"),
    },
  };
  const ctx = {
    state,
    CLASS_COLORS: { 恶魔猎手: "#a330c9" },
    buildTacticalState: () => ({ active: true, isMyTurn: true }),
    withPosture: (t) => Object.assign(t, { posture: { code: "RACE", label: "抢血" } }),
  };
  return { ctx, state, spy };
}

function testTrackerPush() {
  // 1) buildTrackerState：配置透出 + 顺手记下对手原型（结算要复用）
  {
    const { ctx, state } = mkPushCtx();
    const out = createTrackerPush(ctx).buildTrackerState();
    assert(out.locked === true && out.trackerHotkey === "Ctrl+D", "记牌器配置要透出");
    assert(out.tactical.active === true, "快照要带战术态");
    // 姿态只在 flushTrackerPush 里挂（buildTrackerState 是纯投影，不额外算姿态）
    assert(!out.tactical.posture, "buildTrackerState 不该自己挂姿态");
    assert(state.lastOppArchetype === "快攻萨", "匹配到原型要记在 state 上");
  }

  // 2) flushTrackerPush：教练 + 记牌窗通道要收到，主窗已不存在（D73）
  {
    const { ctx, spy } = mkPushCtx();
    createTrackerPush(ctx).flushTrackerPush();
    assert(spy.count("coachOnBoard") === 1, "教练要收到");
    assert(spy.count("sendTracker") === 1, "记牌窗要收到");
    assert(spy.count("sendTrackerSide") === 1, "玩家侧要收到战术态");
    assert(spy.calls.sendTrackerSide[0][1] === "tactical:state", "战术态通道应为 tactical:state");

    const coachTactical = spy.calls.coachOnBoard[0][0].tactical;
    assert(coachTactical.posture.code === "RACE", "姿态只算一次就够");
    assert(spy.calls.coachOnBoard[0][0].oppArchetype === "快攻萨", "对手原型要传给教练");
  }

  // 3) 节流合并：窗口内多次触发只排一个定时器，到点补一帧最新状态
  {
    const { ctx, state } = mkPushCtx();
    const push = createTrackerPush(ctx);
    const realSetTimeout = global.setTimeout;
    const realClearTimeout = global.clearTimeout;
    const timers = [];
    global.setTimeout = (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    };
    global.clearTimeout = () => {};
    try {
      push.scheduleTrackerPush();
      push.scheduleTrackerPush();
      push.scheduleTrackerPush();
      assert(timers.length === 1, "窗口内三次触发只应排一个定时器");
      assert(timers[0].ms === PUSH_INTERVAL_MS, `间隔应为 ${PUSH_INTERVAL_MS}ms`);
      timers[0].fn();
      assert(state._trackerPushTimer === null, "触发后要清掉定时器句柄");
      push.scheduleTrackerPush();
      assert(timers.length === 2, "上一帧跑完后可以再排新的");
    } finally {
      global.setTimeout = realSetTimeout;
      global.clearTimeout = realClearTimeout;
    }
  }

  // 5) 待发的定时器在 flush 时先被取消（否则会多推一帧）
  {
    const { ctx, state } = mkPushCtx();
    const push = createTrackerPush(ctx);
    const realClearTimeout = global.clearTimeout;
    const cleared = [];
    global.clearTimeout = (id) => cleared.push(id);
    try {
      state._trackerPushTimer = 42;
      push.flushTrackerPush();
      assert(cleared.length === 1 && cleared[0] === 42, "应取消待发的定时器");
      assert(state._trackerPushTimer === null, "取消后句柄要清空");
    } finally {
      global.clearTimeout = realClearTimeout;
    }
  }
}

/* ------------------------------ 卡组选择 ------------------------------ */

function mkDeckCtx(over = {}) {
  const spy = mkSpy();
  const state = Object.assign(
    {
      parser: {
        getState: () => over.game || { phase: "IN_GAME", friendlyClassZh: "恶魔猎手", mulliganCards: [] },
      },
      dataClient: {
        decks: [{ 卡组代码: "AAE", 职业: "恶魔猎手", 卡组原型: "快攻瞎" }],
        decksByCode: new Map([["AAE", { 卡组代码: "AAE", 卡组原型: "快攻瞎" }]]),
        cardIdIndex: new Map(),
        getDeckFull: over.getDeckFull || (() => Promise.resolve({ 卡组代码: "AAE", 职业: "恶魔猎手", 卡组原型: "快攻瞎" })),
      },
      configStore: { set: spy.fn("configSet") },
      selectedDeckFull: null,
      autoMatch: null,
      manualDeckOverrideInGame: false,
      recentDecksLogMatch: null,
      dataStatus: { loading: false, error: null },
      gameSeq: 0,
    },
    over.state || {}
  );
  const ctx = {
    state,
    matchDeckByCode: over.matchDeckByCode || (() => ({ deck: state.dataClient.decks[0], overlap: 30, total: 30 })),
    matchDeckByClassAndHand: over.matchDeckByClassAndHand || (() => ({ deck: state.dataClient.decks[0], handHits: 3, handTotal: 3 })),
    recomputeMulliganAdvice: spy.fn("recomputeMulliganAdvice"),
    pushPanelState: spy.fn("pushPanelState"),
  };
  return { ctx, state, spy };
}

async function testDeckSelection() {
  // 1) 手动切：局内切会锁自动匹配，选牌前切不锁
  {
    const inGame = mkDeckCtx();
    const a = createDeckSelection(inGame.ctx);
    const full = await a.selectDeckByCode("AAE", { isManual: true });
    assert(full && full["卡组代码"] === "AAE", "应返回卡组详情");
    assert(inGame.state.manualDeckOverrideInGame === true, "局内手动切要锁自动匹配");
    assert(inGame.spy.count("configSet") === 1, "选中卡组要落配置");
    assert(inGame.spy.count("recomputeMulliganAdvice") === 1, "要重算留牌建议");
    assert(inGame.spy.count("pushPanelState") === 1, "要刷记牌窗面板");

    const beforeMulligan = mkDeckCtx({ game: { phase: "MULLIGAN" } });
    // MULLIGAN 阶段也算「已开局」，要锁
    await createDeckSelection(beforeMulligan.ctx).selectDeckByCode("AAE", { isManual: true });
    assert(beforeMulligan.state.manualDeckOverrideInGame === true, "选牌阶段手动切也要锁");

    const idle = mkDeckCtx({ game: { phase: "IDLE" } });
    await createDeckSelection(idle.ctx).selectDeckByCode("AAE", { isManual: true });
    assert(idle.state.manualDeckOverrideInGame === false, "未开局时手动切不锁");
  }

  // 2) 拉详情失败：退回列表里的那一份，并把错误挂到 dataStatus（不抛）
  {
    const { ctx, state } = mkDeckCtx({
      getDeckFull: () => Promise.reject(new Error("network down")),
    });
    const full = await createDeckSelection(ctx).selectDeckByCode("AAE");
    assert(full && full["卡组代码"] === "AAE", "应退回列表缓存");
    assert(state.dataStatus.error === "network down", "错误要挂到 dataStatus");
  }

  // 3) 没有 dataClient 时直接返回 null，不炸
  {
    const { ctx, state } = mkDeckCtx();
    state.dataClient = null;
    assert((await createDeckSelection(ctx).selectDeckByCode("AAE")) === null, "无数据源应返回 null");
  }

  // 4) Decks.log 匹配：手动覆盖时让路；匹配成功要记 recentDecksLogMatch 并带上来源
  {
    const blocked = mkDeckCtx({ state: { manualDeckOverrideInGame: true } });
    assert(
      (await createDeckSelection(blocked.ctx).applyDecksLogMatch({ code: "AAE", name: "我的瞎" })) === false,
      "手动覆盖后自动匹配必须让路"
    );

    const empty = mkDeckCtx();
    empty.state.dataClient.decks = [];
    assert((await createDeckSelection(empty.ctx).applyDecksLogMatch({ code: "AAE" })) === false, "没有卡组列表就不匹配");

    const ok = mkDeckCtx();
    const applied = await createDeckSelection(ok.ctx).applyDecksLogMatch({ code: "AAE", name: "我的瞎" });
    assert(applied === true, "应匹配成功");
    assert(ok.state.recentDecksLogMatch.deckCode === "AAE", "要记下本次匹配");
    assert(ok.state.autoMatch.source === "decks_log", "来源应标 decks_log");
    assert(ok.state.autoMatch.label.includes("30/30"), "标签要带命中数");
  }

  // 5) Power.log 兜底：四种让路条件 + 成功路径
  {
    // a. Decks.log 刚匹配过（90 秒内）→ 让路
    const fresh = mkDeckCtx({ state: { recentDecksLogMatch: { matchedAt: Date.now() - 1000 } } });
    assert((await createDeckSelection(fresh.ctx).maybeApplyPowerFallback(0)) === false, "90 秒内让位给精确匹配");

    // b. 已选卡组且职业一致 → 让路
    const sameClass = mkDeckCtx({ state: { selectedDeckFull: { 职业: "恶魔猎手" } } });
    assert((await createDeckSelection(sameClass.ctx).maybeApplyPowerFallback(0)) === false, "职业一致不需要兜底");

    // c. 手动覆盖 → 让路
    const manual = mkDeckCtx({ state: { manualDeckOverrideInGame: true } });
    assert((await createDeckSelection(manual.ctx).maybeApplyPowerFallback(0)) === false, "手动覆盖优先");

    // d. 异步回来时对局已经换了 → 让路
    const raced = mkDeckCtx({ state: { gameSeq: 5 } });
    assert((await createDeckSelection(raced.ctx).maybeApplyPowerFallback(0)) === false, "局序号不匹配要放弃");

    // e. 过期匹配（超过 TTL）不算「刚匹配过」，可以兜底
    const stale = mkDeckCtx({
      state: { recentDecksLogMatch: { matchedAt: Date.now() - DECKS_MATCH_TTL_MS - 1000 } },
    });
    const applied = await createDeckSelection(stale.ctx).maybeApplyPowerFallback(0);
    assert(applied === true, "过期的 Decks.log 匹配不该继续挡兜底");
    assert(stale.state.autoMatch.source === "power_fallback", "来源应标 power_fallback");
    assert(stale.state.autoMatch.label.includes("起手命中 3/3"), "标签要带起手命中数");
    assert(stale.spy.count("recomputeMulliganAdvice") === 1, "兜底成功后要重算留牌");
  }

  // 6) 优先级总览：手动 > Decks.log > Power.log 兜底
  {
    const { ctx, state } = mkDeckCtx();
    const sel = createDeckSelection(ctx);
    await sel.selectDeckByCode("AAE", { isManual: true });
    assert(state.manualDeckOverrideInGame === true, "先手动");
    assert((await sel.applyDecksLogMatch({ code: "AAE" })) === false, "Decks.log 让位");
    assert((await sel.maybeApplyPowerFallback(0)) === false, "Power.log 也让位");
  }
}

module.exports = async function testMainStatePushDeck() {
  console.log("\n=== 23. D51 渲染态 / 记牌推送 / 卡组选择断言 ===");
  testElectronFree();
  testRendererState();
  testTrackerPush();
  await testDeckSelection();
  console.log("  [PASS] 三模块零 Electron 依赖 + 面板投影与必斩让位 + 节流合并与教练/记牌窗同源 + 三级优先级");
};
