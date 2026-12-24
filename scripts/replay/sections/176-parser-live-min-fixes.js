"use strict";

// 176. 体检 5 条最小修法回归：liveIntel 隔离 / _debugOptions 失效与事件 /
//      boardSnapshot 假斩杀与英雄 canHitFace / logWatchers 补扫防重与轮转清表 / 热接入盘面 active 与 localId。

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const EventEmitter = require("events");
const { PowerLogParser } = require("../../../src/core/powerParser");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { PowerLogWatcher } = require("../../../src/core/logWatcher");
const { setupLogWatchers, stopLogWatchers } = require("../../../src/main/logWatchers");

const P = "D 12:00:00.1000000 GameState.DebugPrintPower() - ";
const O = "D 12:00:00.2000000 GameState.DebugPrintOptions() - ";
const SG = "D 12:00:00.3000000 GameState.SendOption() - ";

function testLiveIntelIsolated() {
  const p1 = new PowerLogParser();
  const p2 = new PowerLogParser();
  assert(p1.liveIntelAdapter && p1.liveIntelAdapter !== p2.liveIntelAdapter, "适配器必须实例私有、不共享");
  p1.feedLines([
    `${P}FULL_ENTITY - Creating ID=50 CardID=CS2_029`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=ZONE_POSITION value=1`,
    `${P}BLOCK_END`,
  ]);
  assert.strictEqual(p1.liveIntelAdapter.getSnapshot().oppHand.handCount, 1, "p1 对手手牌入适配器");
  assert.strictEqual(p2.liveIntelAdapter.getSnapshot().oppHand.handCount, 0, "p2 不接收 p1 日志");
  p1.reset();
  assert.strictEqual(p1.liveIntelAdapter.getSnapshot().oppHand.handCount, 0, "reset() 清空适配器残留");
}

function testDebugOptionsLifecycle() {
  const parser = new PowerLogParser();
  parser.feedLines([
    `${P}CREATE_GAME`,
    `${P}    GameEntity EntityID=1`,
    `${P}    Player EntityID=2 PlayerID=1`,
    `${P}    Player EntityID=3 PlayerID=2`,
  ]);
  let updates = 0;
  parser.on("tracker:update", () => { updates += 1; });

  // 1) Options 写完后在非 GameState 切块发 tracker:update
  parser.feedLines([`${O}id=7`, `${O}  option 0 type=END_TURN mainEntity= error=NONE errorParam=`]);
  const beforeCut = updates;
  parser.feedLine("D 12:00:00.4000000 PowerProcessor.EndCurrentTaskList() - m_currentTaskList=1");
  assert(updates > beforeCut, "非 GameState 切块时补发 tracker:update");
  assert.strictEqual(parser.getBoardState().debugOptions.optionsId, 7, "Options 已落库");

  // 2) flush() 补发 tracker:update
  parser.feedLine(`${O}id=8`);
  const beforeFlush = updates;
  parser.flush();
  assert(updates > beforeFlush && parser.getBoardState().debugOptions.optionsId === 8, "flush 收尾补发 tracker:update");

  // 3) SendOption 动作使旧 Options 失效并发事件
  parser.feedLine(`${SG}selectedOption=0 selectedSubOption=-1 selectedTarget=0 selectedPosition=0`);
  assert.strictEqual(parser.getBoardState().debugOptions, null, "SendOption 后旧 _debugOptions 必须清空");

  // 4) DebugPrintPower 动作块开始使旧 Options 失效
  parser.feedLines([`${O}id=9`, `${O}  option 0 type=END_TURN mainEntity= error=NONE errorParam=`]);
  parser.flush();
  assert(parser.getBoardState().debugOptions, "新 Options 就绪");
  parser.feedLine(`${P}BLOCK_START BlockType=POWER Entity=30`);
  assert.strictEqual(parser.getBoardState().debugOptions, null, "BLOCK_START 动作前清旧 Options");

  // 5) 非 DebugPrintPower 方法切入时关闭未结 ENTITY 块并发事件
  parser.feedLines([`${P}FULL_ENTITY - Creating ID=77 CardID=CS2_029`, `${P}    tag=ATK value=3`]);
  assert(parser._currentBlock && parser._currentBlock.type === "ENTITY", "实体块保持打开");
  const beforeSwitch = updates;
  parser.feedLine("D 12:00:00.5000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=A#1");
  assert.strictEqual(parser._currentBlock, null, "切到非 Power 方法时收块");
  assert(updates > beforeSwitch, "切法收块补发 tracker:update");
}

function testBoardSnapshotAttackGuards() {
  const opts = {
    optionsId: 1,
    entities: {
      91: { errors: ["NONE"], playable: true, targets: [20] },
      92: { errors: ["NONE"], playable: true, targets: [20] },
      93: { errors: ["NONE"], playable: true, targets: [20] },
      94: { errors: ["NONE"], playable: true, targets: [20] },
    },
  };
  const mkMin = (id, extra) => ({ id, cardId: "CS2_029", atk: 4, health: 4, zonePos: id, ...extra });
  const snap = buildBoardSnapshot({
    active: true,
    phase: "IN_GAME",
    friendlyHero: { id: 10, health: 30, atk: 3, cantAttackHeroes: true },
    opponentHero: { id: 20, health: 10 },
    friendlyMinions: [
      mkMin(91, { exhausted: true, numAttacksThisTurn: 1 }),
      mkMin(92, { frozen: true }),
      mkMin(93, { dormant: true }),
      mkMin(94, {}),
    ],
    friendlyHand: [],
    debugOptions: opts,
  }, {});
  const byId = Object.fromEntries(snap.me.minions.map((m) => [m.id, m]));
  assert.strictEqual(byId[91].rem, 0, "本回合已攻且 exhausted 的随从不得被旧 Options 抬回 rem=1");
  assert(!byId[91].canHitFace, "已疲劳攻击随从不得假打脸");
  assert.strictEqual(byId[92].canHitFace || false, false, "冻结随从不得被 Options 抬成打脸");
  assert.strictEqual(byId[93].canHitFace || false, false, "休眠随从不得被 Options 抬成打脸");
  assert.strictEqual(byId[94].canHitFace, true, "未疲劳可用随从仍保留 Options 打脸判定");
  assert.strictEqual(snap.me.canHitFace, false, "限解场武器英雄的 canHitFace=false 必须透出");
  const snap2 = buildBoardSnapshot({
    active: true, phase: "IN_GAME",
    friendlyHero: { id: 10, health: 30, atk: 3 }, opponentHero: { id: 20, health: 10 },
    friendlyMinions: [], friendlyHand: [],
  }, {});
  assert.strictEqual(snap2.me.canHitFace, true, "普通可攻英雄 canHitFace=true");
}

class FakeWatcher extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.started = false;
    this.currentFile = null;
    this.offset = 0;
    FakeWatcher.instances.push(this);
  }
  _resolveTargetFile() { return { filePath: "D:/Logs/Power.log", size: 999 }; }
  start() { this.started = true; }
  stop() { this.stopped = true; }
}
FakeWatcher.instances = [];

function mkWatcherCtx(overrides = {}) {
  const state = {
    parser: { feedLine() {}, reset() {} },
    decksParser: { feedLine() {}, reset() {} },
  };
  return Object.assign({
    state,
    inspectLogConfig: () => ({ exists: true }),
    locateLogsDir: () => ({ logsDir: "D:/Logs" }),
    PowerLogWatcher: FakeWatcher,
    watchFile: null,
    customLogsDir: null,
    onStateChange() {},
    onRotate() {},
  }, overrides);
}

function testLogWatchersGuards() {
  // 1) watchFile 模式不跑 _scanActiveGame
  FakeWatcher.instances = [];
  let scans = 0;
  const ctx1 = mkWatcherCtx({ watchFile: "C:/tmp/Power.log" });
  ctx1.state._scanActiveGame = () => { scans += 1; };
  setupLogWatchers(ctx1);
  assert.strictEqual(scans, 0, "watchFile 模式不得补扫真机目录");

  // 2) 目录模式交给原生 watcher 回溯，不预填 currentFile/offset；轮转取消 coachUpdateGate
  FakeWatcher.instances = [];
  const ctx2 = mkWatcherCtx();
  ctx2.state._scanActiveGame = () => { scans += 1; };
  setupLogWatchers(ctx2);
  assert.strictEqual(scans, 0, "目录模式不再额外同步补扫");
  assert.strictEqual(ctx2.state.watcher.currentFile, null, "start 前不得预填 currentFile");
  assert.strictEqual(ctx2.state.watcher.offset, 0, "start 前不得预填 offset");
  assert.strictEqual(ctx2.state.watcher.started, true, "watcher.start() 正常启动");
  ctx2.state.coachUpdateGate.push({ x: 1 });
  assert.strictEqual(ctx2.state.coachUpdateGate.isPending(), true);
  ctx2.state.watcher.emit("file-change", { filePath: "D:/Logs/Power.log", reason: "rotated" });
  assert.strictEqual(ctx2.state.coachUpdateGate.isPending(), false, "轮转必须取消教练延迟门控");
  stopLogWatchers(ctx2.state);

  // 3) 真 PowerLogWatcher + 时间戳子目录：原生尾部锚点回溯恰好一遍，watcherStatus 进入 watching
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lw-"));
  try {
    const subDir = path.join(tmp, "2026-12-24_160000");
    fs.mkdirSync(subDir, { recursive: true });
    const lines = [
      "D 12:00:00.0 GameState.DebugPrintPower() - CREATE_GAME",
      "D 12:00:00.1 GameState.DebugPrintPower() -     tag=STEP value=MAIN_READY",
      "D 12:00:00.2 GameState.DebugPrintPower() -     tag=TURN value=3",
    ];
    fs.writeFileSync(path.join(subDir, "Power.log"), lines.join("\n") + "\n", "utf8");
    FakeWatcher.instances = [];
    const fedCatchup = [];
    const fedLive = [];
    const ctx3 = mkWatcherCtx({ PowerLogWatcher, locateLogsDir: () => ({ logsDir: tmp }) });
    ctx3.state.parser.feedLine = (line) => {
      if (ctx3.state.watcher.isCatchup) fedCatchup.push(line);
      else fedLive.push(line);
    };
    ctx3.state._scanActiveGame = () => { scans += 1; };
    setupLogWatchers(ctx3);
    try {
      assert.strictEqual(scans, 0, "不得再跑根目录全量补扫");
      assert.strictEqual(fedCatchup.length, 3, "原生子目录尾部回溯恰好喂一遍 3 行");
      assert.strictEqual(fedLive.length, 0, "watcher.start() 不得二次重放");
      assert.strictEqual(ctx3.state.watcher.currentFile, path.join(subDir, "Power.log"), "命中子目录最新 Power.log");
      assert.strictEqual(ctx3.state.watcherStatus.status, "watching", "watcherStatus 进入 watching 而非卡 init");
    } finally {
      stopLogWatchers(ctx3.state);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function testParserViewsHotAttach() {
  const p = new PowerLogParser();
  p.phase = "GAME_CREATED"; // 断线重连/热接入跳过 MULLIGAN
  p.mainGameStarted = true;
  p.localPlayerId = null;
  p.opponentPlayerId = null;
  p.players.set(1, { playerId: 1, resources: 6, resourcesUsed: 1 });
  p.players.set(2, { playerId: 2, resources: 6, resourcesUsed: 0 });
  const addEnt = (id, props) => p.entities.set(id, Object.assign({ id, zonePos: 1, cardId: "", cardType: "MINION", isCoinCard: false, controller: null }, props));
  // 对手后手硬币 ID 最小，另有手牌附魔，排在我方真实手牌前
  addEnt(40, { cardId: "GAME_005", isCoinCard: true, cardType: "SPELL", zone: "HAND", controller: 2 });
  addEnt(41, { cardId: "CATA_215E", cardType: "ENCHANTMENT", zone: "HAND", controller: 2 });
  addEnt(42, { cardId: "CS2_029", cardType: "SPELL", zone: "HAND", controller: 1 });
  const bs = p.getBoardState();
  assert.strictEqual(bs.active, true, "mainGameStarted=true 即使跳过换牌 phase 也必须 active");
  assert.deepStrictEqual(bs.friendlyHand.map((c) => c.cardId), ["CS2_029"], "硬币与附魔不得抢 localId 判给对手");
  assert.strictEqual(bs.availableMana, 5, "法力读我方玩家 1（6-1）而非对手 2");
  p.phase = "IDLE"; // STATE=COMPLETE 终局后 mainGameStarted 仍为 true，但盘面必须退出 active
  assert.strictEqual(p.getBoardState().active, false, "终局 IDLE 不得因 mainGameStarted 重亮 active");
}

module.exports = function section176() {
  testLiveIntelIsolated();
  testDebugOptionsLifecycle();
  testBoardSnapshotAttackGuards();
  testLogWatchersGuards();
  testParserViewsHotAttach();
  console.log("  [176] parser-live 5 项最小修法回归 OK");
};
