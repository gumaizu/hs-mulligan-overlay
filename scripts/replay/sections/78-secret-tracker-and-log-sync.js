"use strict";

const fs = require("fs");
const path = require("path");
const { assert, mkSpy } = require("../helpers");
const {
  createSecretTracker, addEnemySecret, triggerEnemySecret, recordPlayerAction,
  summarizeEnemySecrets, summarizeOppSecrets, secretProbeHint,
} = require("../../../src/core/secretTracker");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { findGuaranteedLethal, checkDiscoverCardLethal } = require("../../../src/core/lethalFinder");
const { DEFAULT_TAIL_WINDOW_MS, createSceneSync, createAnimationTailGate } = require("../../../src/main/logSyncGate");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { createTrackerPush } = require("../../../src/main/trackerPush");

/**
 * 78. 敌方奥秘候选排除预警 + 切局/动画尾门控（D98）。
 * 1) 奥秘动态排除：猎人挂奥秘 → 小怪打脸未触发 → 打出随从未触发 → 候选收敛 + 探测顺序；
 * 2) 斩杀与 Prompt 联动：findGuaranteedLethal 附带 hasEnemySecret/提醒，packEnrichedPromptBlocks 输出【敌方奥秘】；
 * 3) 切局清理与动画防抖：LoadingScreen GAMEPLAY→HUB 触发清理；高频块更新只推尾帧。
 */
const CORE_DIR = path.join(__dirname, "../../../src/core");
const MAIN_DIR = path.join(__dirname, "../../../src/main");

function testSizesAndElectronFree() {
  const secBytes = fs.statSync(path.join(CORE_DIR, "secretTracker.js")).size;
  assert(secBytes <= 8500, `secretTracker.js 应 <= 8500 B，实际 ${secBytes}`);
  const gateBytes = fs.statSync(path.join(MAIN_DIR, "logSyncGate.js")).size;
  assert(gateBytes <= 7500, `logSyncGate.js 应 <= 7500 B，实际 ${gateBytes}`);
  for (const [dir, file] of [[CORE_DIR, "secretTracker.js"], [MAIN_DIR, "logSyncGate.js"]]) {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${file} 不应 require electron`);
  }
}

/* ---------------------------- 1) 奥秘动态排除 ---------------------------- */
function testSecretElimination() {
  const st = createSecretTracker();
  assert.strictEqual(summarizeEnemySecrets(st), "", "空追踪应返回空串");
  assert.strictEqual(summarizeEnemySecrets(null), "", "空值应安全返回空串");

  // 敌方猎人挂出奥秘：按职业初始化候选池
  const tracked = addEnemySecret(st, { entityId: "s1", classEnum: "HUNTER", cost: 2 });
  assert(tracked && tracked.pool.length >= 15, "猎人奥秘池应初始化完整");
  const names0 = tracked.pool.map((c) => c.name);
  for (const n of ["爆炸陷阱", "冰冻陷阱", "游荡怪物", "狙击", "毒蛇陷阱"]) assert(names0.includes(n), `猎人池应含 ${n}`);
  assert(!names0.includes("法术反制"), "猎人池不应含法师奥秘");
  const sum0 = summarizeEnemySecrets(st);
  assert(sum0.includes("敌有1奥秘"), `初始提示应含数量：${sum0}`);
  assert(sum0.includes("爆炸陷阱") && sum0.includes("冰冻陷阱"), `初始应点名高概率候选：${sum0}`);
  assert(sum0.includes("先用低费法术探") && sum0.includes("斩杀/大怪打脸前先用小怪探奥秘"), `初始应给探测顺序：${sum0}`);

  // 我方小随从打脸未触发 → 排除打脸/随从攻击类陷阱
  const elim1 = (recordPlayerAction(st, "attack_hero").eliminated[0] || {}).names || [];
  for (const n of ["爆炸陷阱", "冰冻陷阱", "游荡怪物"]) assert(elim1.includes(n), `打脸未触发应排除 ${n}，实际 ${JSON.stringify(elim1)}`);
  const names1 = tracked.pool.map((c) => c.name);
  assert(!names1.includes("爆炸陷阱") && !names1.includes("冰冻陷阱") && !names1.includes("游荡怪物"), "攻击类陷阱应移出候选");
  assert(names1.includes("狙击") && names1.includes("毒蛇陷阱"), "非攻击触发陷阱应保留");
  const sum1 = summarizeEnemySecrets(st);
  assert(sum1.includes("敌有1奥秘") && !sum1.includes("爆炸陷阱") && sum1.includes("狙击"), `排除后提示应更新：${sum1}`);

  // 再打出随从未触发 → 排除狙击/僵尸蜂群/军备宝箱等打出随从触发类
  const elim2 = (recordPlayerAction(st, { type: "play_minion" }).eliminated[0] || {}).names || [];
  for (const n of ["狙击", "僵尸蜂群", "军备宝箱", "折价篓"]) assert(elim2.includes(n), `打出随从未触发应排除 ${n}`);
  const names2 = tracked.pool.map((c) => c.name);
  assert(!names2.includes("狙击") && !names2.includes("游荡怪物"), "狙击/游荡怪物都应被排除");
  assert(names2.includes("毒蛇陷阱") && names2.includes("冰霜陷阱"), "剩余应为随从被攻击 / 法术 / 条件类");
  const sum2 = summarizeEnemySecrets(st);
  assert(sum2.includes("敌有1奥秘") && !sum2.includes("狙击"), `二次排除后提示应更新：${sum2}`);
  assert(sum2.includes("先用低费法术探法术陷阱") && sum2.includes("先小怪撞随从探陷阱"), `应按剩余触发类型给探测顺序：${sum2}`);

  // 仅剩 1–2 个时直接点名；含法术反制时提示探反制
  const narrow = createSecretTracker();
  addEnemySecret(narrow, { entityId: "m1", classEnum: "MAGE", cost: 3 });
  narrow.secrets[0].pool = narrow.secrets[0].pool.filter((c) => c.name === "法术反制" || c.name === "寒冰屏障");
  const sumNarrow = summarizeEnemySecrets(narrow);
  assert(sumNarrow.includes("仅剩:法术反制/寒冰屏障") && sumNarrow.includes("先用低费法术探反制"), `仅剩 1–2 个应点名并提示探反制：${sumNarrow}`);

  // 奥秘触发 / 离场：移除追踪；支持 entityId 与揭示名
  assert(triggerEnemySecret(narrow, "m1") === true && summarizeEnemySecrets(narrow) === "", "触发后应移除追踪");
  addEnemySecret(st, { entityId: "s2", classZh: "猎人" });
  assert(st.secrets.length === 2, "中文职业名也应能初始化候选池");
  assert(triggerEnemySecret(st, "爆炸陷阱") === true && st.secrets.length === 1, "按揭示名应移除对应奥秘");
  recordPlayerAction(st, { type: "play_spell", triggeredEntityId: "s2" });
  assert(st.secrets.length === 0 && summarizeEnemySecrets(st) === "", "带 triggeredEntityId 的动作应先移除触发奥秘");

  // 快照兜底 + 斩杀提醒文案
  const hintSum = summarizeOppSecrets({ secretCount: 1, secretHints: ["爆炸陷阱", "冰冻陷阱"] });
  assert(hintSum.includes("敌有1奥秘") && hintSum.includes("爆炸陷阱"), `快照兜底提示不符：${hintSum}`);
  assert.strictEqual(summarizeOppSecrets({ secretCount: 0, secretHints: [] }), "", "无奥秘返回空串");
  const probe = secretProbeHint({ secretCount: 1, secretHints: ["爆炸陷阱"] });
  assert(probe.includes("未破奥秘") && probe.includes("探"), `探测提醒不符：${probe}`);
}

/* ---------------------------- 2) 斩杀与 Prompt 联动 ---------------------------- */
function makeSnap({ oppHp = 5, secretCount = 0, secretHints = [] } = {}) {
  const hand = [{ id: 401, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }];
  return {
    active: true, isMyTurn: true, turn: 5, displayTurn: 5, mana: { avail: 4, max: 10 },
    me: { hp: 20, armor: 0, spellPower: 0, handCount: 1, hand, minions: [], locations: [], heroPower: null },
    opp: { classZh: "法师", hp: oppHp, armor: 0, handCount: 5, minions: [], secretCount, secretHints },
  };
}

function testLethalAndPrompt() {
  const plain = findGuaranteedLethal(makeSnap({}));
  assert(plain && plain.lethal === true && plain.totalDamage === 6 && plain.hasEnemySecret === undefined, "无奥秘斩杀不带 hasEnemySecret");

  const withSecret = findGuaranteedLethal(makeSnap({ secretCount: 1, secretHints: ["爆炸陷阱", "冰冻陷阱"] }));
  assert(withSecret && withSecret.lethal === true && withSecret.hasEnemySecret === true, "有奥秘时应附 hasEnemySecret: true");
  assert(
    typeof withSecret.secretProbeHint === "string" && withSecret.secretProbeHint.includes("未破奥秘") && withSecret.secretProbeHint.includes("探"),
    `应附简短探测提醒：${withSecret.secretProbeHint}`
  );

  // 寒冰屏障/寒冰护体仍在候选里时保持原有保守拦截
  assert.strictEqual(findGuaranteedLethal(makeSnap({ secretCount: 1, secretHints: ["寒冰屏障"] })), null, "疑有寒冰屏障不得报必杀");
  assert.strictEqual(findGuaranteedLethal(makeSnap({ secretCount: 1, secretHints: ["寒冰护体"] })), null, "疑有寒冰护体不得报必杀");

  const disc = checkDiscoverCardLethal(makeSnap({ secretCount: 1, secretHints: ["爆炸陷阱"] }), { name: "火球术", cost: 4, type: "S", text: "造成 6 点伤害" });
  assert(disc && disc.lethal === true && disc.hasEnemySecret === true, "发现侧斩杀也应带奥秘提醒");

  // Prompt：有追踪状态时输出【敌方奥秘】（含排除后的收敛结果）
  const st = createSecretTracker();
  addEnemySecret(st, { entityId: "s1", classEnum: "HUNTER", cost: 2 });
  recordPlayerAction(st, "attack_hero");
  const snap = makeSnap({ secretCount: 1, secretHints: ["爆炸陷阱", "冰冻陷阱"] });
  const packed = packEnrichedPromptBlocks(snap, null, { secretState: st });
  assert(packed.enemySecrets.startsWith("【敌方奥秘】") && packed.enemySecrets.includes("敌有1奥秘"), `应输出【敌方奥秘】：${packed.enemySecrets}`);
  assert(packed.enemySecrets.includes("狙击") && !packed.enemySecrets.includes("爆炸陷阱"), `应使用排除后的候选：${packed.enemySecrets}`);
  assert(packed.lines.includes(packed.enemySecrets) && packed.text.includes(packed.enemySecrets), "应并入 lines/text");

  // Prompt：无追踪状态时用快照兜底；无奥秘时整行省略
  const fallback = packEnrichedPromptBlocks(snap, null, null);
  assert(fallback.enemySecrets.startsWith("【敌方奥秘】") && fallback.enemySecrets.includes("爆炸陷阱"), "缺追踪状态应回退快照候选");
  const empty = packEnrichedPromptBlocks({ active: true, me: {}, opp: {} }, null, null);
  assert.strictEqual(empty.enemySecrets, "", "无奥秘时整行省略");
  assert.deepStrictEqual(empty.lines, [], "无奥秘不得多出空行");

  // 隐私脱敏：候选里的 BattleTag / 本地路径统一走 sanitizePromptText
  const dirty = { secrets: [{ entityId: "x", pool: [{ name: "丸子#5822 C:\\Users\\secret\\Power.log", triggers: ["play_spell"] }] }] };
  const packedDirty = packEnrichedPromptBlocks({ active: true, me: {}, opp: {} }, null, { secretState: dirty });
  assert(packedDirty.enemySecrets.includes("玩家") && packedDirty.enemySecrets.includes("[路径]"), `应统一脱敏：${packedDirty.enemySecrets}`);
  assert(!packedDirty.enemySecrets.includes("5822") && !packedDirty.enemySecrets.includes("secret"), "不得泄露 BattleTag 或本地路径");
}

/* ---------------------------- 3) 切局清理与动画防抖 ---------------------------- */
function testSceneSync() {
  const leaves = [];
  const sync = createSceneSync({ onLeaveGameplay: (info) => leaves.push(info) });
  assert.strictEqual(sync.feedLine("garbage line"), null, "无关行返回 null");
  const pre = sync.feedLine("LoadingScreen.OnScenePreUnload() - prevMode=GAMEPLAY nextMode=HUB");
  assert(pre && pre.type === "preunload" && leaves.length === 0, "PreUnload 只记录不触发清理");

  sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=HUB currMode=GAMEPLAY");
  assert.strictEqual(sync.getScene(), "GAMEPLAY");
  assert.strictEqual(leaves.length, 0, "进入对局不应触发清理");

  const ev = sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=GAMEPLAY currMode=HUB");
  assert(ev && ev.type === "leave_gameplay" && ev.from === "GAMEPLAY" && ev.to === "HUB", "GAMEPLAY→HUB 应识别为离开对局");
  assert(leaves.length === 1 && leaves[0].to === "HUB", "应触发切局清理回调");
  sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=HUB currMode=TOURNAMENT");
  assert.strictEqual(leaves.length, 1, "大厅内部切换不触发清理");
  sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=HUB currMode=GAMEPLAY");
  sync.feedLine("LoadingScreen.OnSceneLoaded() - prevMode=GAMEPLAY currMode=COLLECTION");
  assert(leaves.length === 2 && leaves[1].to === "COLLECTION", "切往收藏界面也应清理");

  // parserEvents 清理动作：解析器 / 教练 / 记牌窗 / 面板一起收回空闲态
  const spy = mkSpy();
  const state = {
    parser: { on: () => {}, reset: spy.fn("parserReset"), getBoardState: () => ({}), getTrackerInput: () => ({ phase: "IDLE" }) },
    decksParser: { on: () => {} },
    trackerEngine: { setInitialDeckFromCode: () => {} },
    configStore: { get: () => true },
    windowManager: { showTrackers: () => {}, hideTrackers: spy.fn("hideTrackers") },
    coachController: { reset: spy.fn("coachReset"), onDiscoverStart: () => {}, onDiscoverEnd: () => {}, getState: () => ({}) },
    blunderLoop: { onGameCreate: spy.fn("blunderOnGameCreate") },
    lastOppArchetype: "快攻猎", manualDeckOverrideInGame: true, recentDecksLogMatch: { matchedAt: 1 }, mulliganAi: { keep: [] },
    selectedDeckFull: null, autoMatch: null, gameSeq: 3,
  };
  setupParserEvents({
    state,
    applyDecksLogMatch: async () => {},
    flushTrackerPush: spy.fn("flushTrackerPush"),
    scheduleTrackerPush: () => {},
    recomputeMulliganAdvice: spy.fn("recomputeMulliganAdvice"),
    syncSlotStrip: () => {},
    pushPanelState: spy.fn("pushPanelState"),
    maybeApplyPowerFallback: async () => {},
    buildTrackerState: () => ({}),
    buildTacticalState: () => ({}),
  });
  assert(typeof state.onSceneLeaveGameplay === "function", "parserEvents 应注册切局清理回调");
  state.onSceneLeaveGameplay({ from: "GAMEPLAY", to: "HUB" });
  assert(spy.count("parserReset") === 1 && spy.count("coachReset") === 1 && spy.count("blunderOnGameCreate") === 1, "切局应重置解析器/教练/复盘采集");
  assert(spy.count("hideTrackers") === 1 && spy.count("pushPanelState") === 1 && spy.count("flushTrackerPush") === 1, "切局应收起记牌窗并补推面板/记牌器");
  assert(spy.count("recomputeMulliganAdvice") === 1, "切局应重算留牌建议");
  assert(state.lastOppArchetype === null && state.manualDeckOverrideInGame === false && state.mulliganAi === null, "残留对局字段应清空");
}

function testAnimationTailGate() {
  assert(DEFAULT_TAIL_WINDOW_MS >= 250 && DEFAULT_TAIL_WINDOW_MS <= 320, "默认合并窗口应在 250–320ms");

  // windowMs=0：同步执行
  {
    const flushed = [];
    const gate = createAnimationTailGate({ windowMs: 0, onFlush: (p) => flushed.push(p) });
    assert(gate.push("a") === true && gate.push("b") === true, "0ms 应同步触发");
    assert.deepStrictEqual(flushed, ["a", "b"], "每次 push 都立即交付");
  }

  // 默认窗口：短时间连续多帧只保留尾帧，等安静后交付一次
  {
    const flushed = [], timers = [];
    let seq = 0;
    const gate = createAnimationTailGate({
      windowMs: 50,
      onFlush: (p) => flushed.push(p),
      setTimer: (fn, ms) => { const id = ++seq; timers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimer: (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; },
    });
    gate.push("f1"); gate.push("f2"); gate.push("f3");
    assert(flushed.length === 0 && gate.isPending() === true, "窗口内不得抢跑中间态");
    assert(timers.filter((t) => !t.cleared).length === 1, "连续更新只保留一个尾帧定时器");
    const live = timers.find((t) => !t.cleared);
    assert(live.ms === 50, "定时器窗口应为配置值");
    live.fn();
    assert.deepStrictEqual(flushed, ["f3"], "稳定后只推最终盘面");
    assert(gate.isPending() === false, "交付后不应残留待发态");
    gate.push("f4");
    assert(gate.flush() === true && flushed[flushed.length - 1] === "f4", "flush 可立即交付");
    assert(gate.flush() === false, "没有待发帧时 flush 为空操作");
    gate.push("f5"); gate.cancel();
    assert(gate.isPending() === false && gate.flush() === false, "cancel 后不交付");
  }

  // trackerPush 集成：有门控时高频盘面合并成最终一帧再进教练
  {
    const updates = [], timers = [];
    let seq = 0, turn = 0;
    const state = {
      parser: { getTrackerInput: () => ({ phase: "IN_GAME" }), getBoardState: () => ({}) },
      trackerEngine: { buildSnapshot: () => ({ active: true, opponent: null, boardSnapshot: { turn: ++turn } }) },
      dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [] },
      configStore: { getAll: () => ({}) },
      selectedDeckFull: null, autoMatch: null, cardTextIndex: new Map(), _trackerPushTimer: null,
      coachController: { onBoardUpdate: (p) => updates.push(p), getState: () => ({ status: "idle" }) },
      windowManager: { sendTracker: () => {}, sendTrackerSide: () => {} },
      coachUpdateGate: createAnimationTailGate({
        windowMs: 40,
        onFlush: (p) => updates.push(p),
        setTimer: (fn, ms) => { const id = ++seq; timers.push({ id, fn, ms, cleared: false }); return id; },
        clearTimer: (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; },
      }),
    };
    const push = createTrackerPush({
      state, CLASS_COLORS: {}, buildTacticalState: () => ({ active: true, isMyTurn: true }), withPosture: (t) => t,
    });
    push.flushTrackerPush(); push.flushTrackerPush(); push.flushTrackerPush();
    assert(updates.length === 0, "动画窗口内不应把中间态推给教练");
    timers.find((t) => !t.cleared).fn();
    assert(updates.length === 1 && updates[0].boardSnapshot.turn === 3, "安静后只把最后一帧盘面推给教练");
    state.coachUpdateGate = null;
    push.flushTrackerPush();
    assert(updates.length === 2 && updates[1].boardSnapshot.turn === 4, "无门控时保持同步直推");
  }
}

module.exports = async function testSecretTrackerAndLogSync() {
  console.log("\n=== 78. 敌方奥秘候选排除预警 + 切局/动画尾门控（D98）断言 ===");
  testSizesAndElectronFree();
  testSecretElimination();
  testLethalAndPrompt();
  testSceneSync();
  testAnimationTailGate();
  console.log("  [PASS] 奥秘动态排除与探测顺序 + 斩杀/Prompt 联动脱敏 + LoadingScreen 切局清理 + 动画尾帧合并");
};
