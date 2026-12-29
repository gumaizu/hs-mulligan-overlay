"use strict";

const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { assert } = require("../helpers");
const weightStore = require("../../../src/core/weightStore");
const { MIN_SAMPLES, clampWeights, trainBucket, learn, learnAndSave } = require("../../../src/core/weightLearner");
const { WIN_WEIGHT, LOSS_WEIGHT, createPreferenceCollector } = require("../../../src/core/preferenceCollector");
const { simulateTurnLines } = require("../../../src/core/turnSimulator");
const { TELEMETRY_FILENAME } = require("../../../src/main/coachTelemetry");
const { CoachController } = require("../../../src/main/coachController");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const { setupParserEvents } = require("../../../src/main/parserEvents");

/** 170. free_plan verdict==="revised" 样本接入学习全闭环回归。 */

function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((l) => JSON.parse(l));
}

const makeConfigStore = () => {
  const cfg = { aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" };
  return { getAll: () => cfg, get: (k) => cfg[k] };
};

const makeStubLocal = () => ({
  baseUrl: "",
  model: "qwen2.5:3b",
  configure() {},
  cancelInFlight() {},
  async generateCoachAdvice() { return { ok: false, status: "offline", latencyMs: 0, model: "qwen2.5:3b" }; },
});

function mkCriticalSnap(turn, extra = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    mana: { avail: 4, max: 7, oppMax: 6 },
    me: {
      hp: 10, // <=12 触发决胜档低血危急
      armor: 0,
      spellPower: 0,
      handCount: 4,
      hand: [
        { id: 1, cardId: "CS2_029", name: "火球术", cost: 4, type: "S", damage: 6 },
        { id: 2, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S", damage: 3, text: "对一个角色造成3点伤害，并使其冻结。" },
        { id: 3, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
        { id: 4, cardId: "EX1_289", name: "寒冰屏障", cost: 3, type: "S" },
      ],
      minions: [{ id: 11, name: "水元素", atk: 3, hp: 6, rem: 1, canHitFace: true }],
      heroPower: { cost: 2, ready: true },
    },
    opp: {
      hp: 14, // 非 30 起始血线：验证盘面真实差值而非 30-oppHp 假脸伤
      armor: 0,
      classZh: "猎人",
      minions: [{ id: 21, name: "苔原犀牛", atk: 5, hp: 2 }],
    },
    ...extra,
  };
}

module.exports = async function testFreePlanRevisedLearning() {
  console.log("\n=== 170. free_plan revised 样本接入学习全闭环断言 ===");
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hs-rev-learn-170-"));
  const prevProvider = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;

  try {
    process.env.COACH_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";
    const cfg = { model: "gemini-2.5-flash", provider: { provider: "gemini", configured: true } };

    // 1) 采集边界：revised 入池 vs confirmed / 无基线 / 零差值 / stale / 同回合去重
    {
      const dir = path.join(tmpRoot, "case1");
      const queue = [];
      const ctrl = new CoachController({
        configStore: makeConfigStore(),
        ollamaClient: makeStubLocal(),
        userDataDir: dir,
        cloudClient: { configure() {}, cancelInFlight() {}, async generateFreePlan() { const fn = queue.shift(); return fn ? fn() : null; } },
      });
      const runTurn = (turn, localSteps, extraCtx = {}, token = ctrl._runToken) =>
        maybeRunFreePlan({
          ctrl,
          ctx: { gameId: "g1", boardSnapshot: mkCriticalSnap(turn), deckProfile: { speed: "tempo" }, deckName: "节奏法", oppArchetype: "快攻猎", ...extraCtx },
          cfg,
          signature: `sig-${turn}`,
          runToken: token,
          plan: { mode: "full" },
          localSteps,
          silent: true,
        });

      // T5：revised（本地火球+水元素打9脸 vs 云端寒冰箭解5/2+水元素打3脸）
      queue.push(async () => ({
        ok: true,
        status: "ready",
        advice: { steps: [{ kind: "play", name: "寒冰箭", target: "苔原犀牛" }, { kind: "attack", name: "水元素", target: "face" }], reason: "先解5攻" },
        latencyMs: 30,
      }));
      assert((await runTurn(5, ["打出 火球术", "水元素 打脸"])) === true && ctrl.getState().verdict === "revised", "T5 应为 revised");
      assert(ctrl._prefs.stats().pending === 1 && ctrl._prefs.stats().revised === 1, "revised 应入待写池");

      // 同回合去重
      const dup = ctrl._prefs.recordRevision({
        gameId: "g1", turn: 5, verdict: "revised", boardSnapshot: mkCriticalSnap(5),
        winnerActions: [{ kind: "play", name: "寒冰箭", target: "苔原犀牛" }], loserSteps: ["打出 火球术"],
      });
      assert(dup === false && ctrl._prefs.stats().pending === 1, "同回合不重记");

      // T6：confirmed → 不入池
      queue.push(async () => ({ ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "火球术", target: "face" }], reason: "一致" }, latencyMs: 20 }));
      await runTurn(6, ["打出 火球术"]);
      assert(ctrl._prefs.stats().pending === 1, "confirmed 不入池");

      // T7：无本地基线 → 不入池
      queue.push(async () => ({ ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "奥术智慧" }], reason: "过牌" }, latencyMs: 20 }));
      await runTurn(7, []);
      assert(ctrl._prefs.stats().pending === 1, "无基线不入池");

      // T8：五维零差值（同费奥术智慧 vs 寒冰屏障）→ 丢弃防死样本
      queue.push(async () => ({ ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "寒冰屏障" }], reason: "挂奥秘" }, latencyMs: 20 }));
      await runTurn(8, ["打出 奥术智慧"]);
      assert(ctrl.getState().verdict === "revised" && ctrl._prefs.stats().pending === 1, "五维零差值样本必须丢弃");

      // T9：stale 过期令牌 → 不入池
      const tok9 = ctrl._runToken;
      queue.push(async () => {
        ctrl._runToken += 1;
        return { ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "寒冰箭", target: "苔原犀牛" }], reason: "过期" }, latencyMs: 20 };
      });
      await runTurn(9, ["打出 火球术"], {}, tok9);
      assert(ctrl._prefs.stats().pending === 1, "stale 改判不入池");

      // active=false 未带明确胜负时不得误按败局 0.4 刷盘
      ctrl.onBoardUpdate({ gameId: "g1", boardSnapshot: { active: false } });
      assert(ctrl._prefs.stats().pending === 1, "active=false 无胜负不误刷");

      ctrl.finishGame(true);
      const tel = readJsonl(path.join(dir, TELEMETRY_FILENAME));
      assert(tel[0].verdict === "revised" && tel[1].verdict === "confirmed" && tel[2].verdict === "", "遥测需落 verdict");
      const rows = readJsonl(path.join(dir, "coach-preferences.jsonl"));
      assert(rows.length === 1, `胜局应落 1 条有效样本，实际 ${rows.length}`);
      const s = rows[0];
      assert(s.source === "free_plan_revised" && s.verdict === "revised" && s.win === true && s.weight === WIN_WEIGHT, "胜局样本字段与 1.0 权重应正确");
      assert(s.winnerId === "C" && s.loserId === "A" && s.speed === "tempo" && s.archetype === "快攻猎", "桶与对手原型字段应齐全");
      assert(s.localSig.includes("火球术") && s.cloudSig.includes("寒冰箭"), "签名应落盘");
      assert(s.winnerFeatures.face === 0.2 && s.winnerFeatures.board === 0.5 && s.winnerFeatures.mana === 0.2, `云端特征异常: ${JSON.stringify(s.winnerFeatures)}`);
      assert(s.loserFeatures.face === 0.6 && s.loserFeatures.board === 0 && s.loserFeatures.mana === 0, `本地特征异常: ${JSON.stringify(s.loserFeatures)}`);

      // 同一控制器从标准切竞技场，再切回标准。云端改判仍可采用，但不能参与学习。
      const weights = path.join(dir, "coach-weights.json");
      fs.writeFileSync(weights, JSON.stringify({ buckets: { default: { prefFace: 1.2 } } }));
      weightStore.loadWeights();
      assert.strictEqual(ctrl._weights.getWeights("").prefFace, 1.2);
      const arena = { trackerSnapshot: { isArena: true }, boardSnapshot: mkCriticalSnap(10), gameId: "arena" };
      ctrl.onBoardUpdate(arena);
      assert.deepStrictEqual(ctrl._weights.getWeights(""), weightStore.DEFAULT_BUCKET);
      ctrl.recordPlay(10, { name: "火球术" });
      assert.strictEqual(ctrl._turnPlays.length, 0);
      const winnerActions = [{ kind: "play", name: "寒冰箭", target: "苔原犀牛" }, { kind: "attack", name: "水元素", target: "face" }];
      const loserSteps = ["打出 火球术", "水元素 打脸"];
      queue.push(async () => ({ ok: true, status: "ready", advice: { steps: winnerActions, reason: "先解5攻" }, latencyMs: 30 }));
      assert(await runTurn(10, loserSteps, arena));
      assert.strictEqual(ctrl.getState().verdict, "revised");
      assert.strictEqual(ctrl._prefs.stats().pending, 0);
      ctrl.finishGame(true);
      assert.strictEqual(readJsonl(path.join(dir, "coach-preferences.jsonl")).length, 1);
      ctrl.onBoardUpdate({ gameId: "standard", boardSnapshot: mkCriticalSnap(11) });
      assert.strictEqual(ctrl._weights.getWeights("").prefFace, 1.2);
      const late = { ...arena, turn: 10, verdict: "revised", winnerActions, loserSteps };
      assert.strictEqual(ctrl._prefs.recordRevision(late), false);
      assert.strictEqual(ctrl._prefs.recordRevision({ ...late, gameId: "standard", boardSnapshot: mkCriticalSnap(11) }), true);
      ctrl.dispose();
      console.log("  [PASS] revised 采集、盘面真实差值、confirmed/无基线/零差值/stale/去重与胜 1.0 落盘");
    }

    // 2) 败局 0.4 与 parserEvents 残局隔离（tie / isCatchup / game:create）
    {
      const dir = path.join(tmpRoot, "case2");
      const parser = new EventEmitter();
      const ctrl = new CoachController({ configStore: makeConfigStore(), ollamaClient: makeStubLocal(), userDataDir: dir });
      const state = {
        parser, decksParser: new EventEmitter(), watcher: { isCatchup: false },
        coachController: ctrl, configStore: { get: () => false, getAll: () => ({}) }, gameSeq: 1,
      };
      const noop = () => {};
      setupParserEvents({
        state, applyDecksLogMatch: async () => {}, flushTrackerPush: noop, scheduleTrackerPush: noop,
        recomputeMulliganAdvice: noop, syncSlotStrip: noop, pushPanelState: noop,
        maybeApplyPowerFallback: async () => {}, buildTrackerState: () => null, buildTacticalState: () => ({ active: false }),
      });
      const addRev = (turn) =>
        ctrl._prefs.recordRevision({
          turn, speed: "aggro", verdict: "revised", boardSnapshot: mkCriticalSnap(turn),
          winnerActions: [{ kind: "play", name: "寒冰箭", target: "苔原犀牛" }], loserSteps: ["打出 火球术"],
        });

      assert(addRev(5) === true, "败局样本入池");
      parser.emit("game:end", { result: "loss", turns: 7 });
      const r1 = readJsonl(path.join(dir, "coach-preferences.jsonl"));
      assert(r1.length === 1 && r1[0].win === false && r1[0].weight === LOSS_WEIGHT, "败局权重应为 0.4");

      assert(addRev(5) === true, "新局同回合可再采");
      parser.emit("game:end", { result: "tie", turns: 9 });
      assert(readJsonl(path.join(dir, "coach-preferences.jsonl")).length === 1 && ctrl._prefs.stats().pending === 0, "平局不写盘且清池");

      assert(addRev(6) === true, "追赶局样本");
      state.watcher.isCatchup = true;
      parser.emit("game:end", { result: "win", turns: 8 });
      state.watcher.isCatchup = false;
      assert(readJsonl(path.join(dir, "coach-preferences.jsonl")).length === 1 && ctrl._prefs.stats().pending === 0, "追赶局不写盘且清池");

      assert(addRev(4) === true, "退局残局样本");
      parser.emit("game:create");
      assert(ctrl._prefs.stats().pending === 0, "开新局 reset 清残局");
      parser.emit("game:end", { result: "win", turns: 6 });
      assert(readJsonl(path.join(dir, "coach-preferences.jsonl")).length === 1, "残局不串入下局胜负");
      ctrl.dispose();
      console.log("  [PASS] 败 0.4 加权与平局/追赶/新局 reset 隔离");
    }

    // 3) 学习器三道护栏（L2 / [0.65,1.35] / <12 拒训 / 8:2 留出集闸门）+ CLI 落盘备份 + 推演反哺
    {
      const dir = path.join(tmpRoot, "case3");
      const prefPath = path.join(dir, "coach-preferences.jsonl");
      const weightsPath = path.join(dir, "coach-weights.json");
      weightStore.reset();
      weightStore.configure({ filePath: weightsPath });

      const extreme = Array.from({ length: 20 }, () => ({
        speed: "tempo", weight: 1.0,
        winnerFeatures: { face: 0, board: 1, hold: 0.2, mana: 0.2, presence: 0.3 },
        loserFeatures: { face: 1, board: 0, hold: 0.2, mana: 0.2, presence: 0.1 },
      }));
      const withL2 = trainBucket(extreme.slice(0, 2), weightStore.DEFAULT_BUCKET, { epochs: 6, lr: 0.04, l2: 0.35 });
      const noL2 = trainBucket(extreme.slice(0, 2), weightStore.DEFAULT_BUCKET, { epochs: 6, lr: 0.04, l2: 0 });
      assert(Math.abs(withL2.prefBoard - 1) < Math.abs(noL2.prefBoard - 1), "L2 应向默认 1.0 回拉");

      const clamped = trainBucket(extreme, weightStore.DEFAULT_BUCKET, { epochs: 400, lr: 0.8, l2: 0 });
      for (const k of ["prefFace", "prefBoard", "prefHold", "prefMana", "prefPresence"]) {
        assert(clamped[k] >= 0.65 && clamped[k] <= 1.35, `${k} 越界: ${clamped[k]}`);
      }
      assert(clampWeights({ prefFace: 0.1 }).prefFace === 0.65 && clampWeights({ prefBoard: 9 }).prefBoard === 1.35, "硬限幅边界 0.65/1.35");

      // 掺入零差值废行凑数不得绕过 MIN_SAMPLES=12
      const padded = [
        ...extreme.slice(0, 6),
        ...Array.from({ length: 15 }, () => ({
          speed: "tempo", weight: 1.0,
          winnerFeatures: { face: 0.3, board: 0.3, hold: 0.2, mana: 0.2, presence: 0.1 },
          loserFeatures: { face: 0.3, board: 0.3, hold: 0.2, mana: 0.2, presence: 0.1 },
        })),
      ];
      const few = learn({ samples: padded, minSamples: MIN_SAMPLES });
      assert(few.accepted === false && few.reason === "not_enough_samples", "零差值凑数必须拒训");

      // 8:2 留出集未严格提分（oldRate=1 -> newRate=1）必须拒写
      const aligned = Array.from({ length: 20 }, () => ({
        speed: "aggro", weight: 1.0,
        winnerFeatures: { face: 0.8, board: 0.4, hold: 0.2, mana: 0.2, presence: 0.2 },
        loserFeatures: { face: 0.1, board: 0.1, hold: 0.2, mana: 0.2, presence: 0.1 },
      }));
      const noGain = learnAndSave({ samples: aligned, filePath: weightsPath });
      assert(noGain.accepted === false && noGain.reason === "no_holdout_gain" && !fs.existsSync(weightsPath), "未提分严禁落盘");

      // 实战闭环：采集 16 条未知 speed（归 default 桶，12 胜 1.0 + 4 负 0.4）走 CLI 训练并验证备份与推演反哺
      weightStore.saveWeightsWithBackup(weightStore.defaultBuckets(), { filePath: weightsPath });
      const col = createPreferenceCollector({ filePath: prefPath, clock: () => 1766500000000 });
      for (let g = 0; g < 16; g += 1) {
        const snap = mkCriticalSnap(5 + (g % 3), { opp: { hp: 20, armor: 0, minions: [{ id: 21, name: "奥术傀儡", atk: 3, hp: 2 }] } });
        assert(col.recordRevision({
          gameId: `g-${g}`, turn: 5, speed: "mystery-speed", archetype: "T7猎", verdict: "revised",
          boardSnapshot: snap, winnerActions: [{ kind: "play", name: "寒冰箭", target: "奥术傀儡" }], loserSteps: ["打出 火球术", "水元素 打脸"],
        }) === true);
        col.finishGame({ gameId: `g-${g}`, win: g < 12 });
      }
      const cliOut = execFileSync(process.execPath, [path.join(__dirname, "../../coach-learn.js"), "--dir", dir], { encoding: "utf8" });
      assert(cliOut.includes("default: n=16") && cliOut.includes("已落盘"), `CLI 训练应落盘: ${cliOut}`);
      assert(fs.existsSync(weightsPath) && fs.existsSync(`${weightsPath}.bak`), "落盘必须生成 .bak 备份");

      weightStore.configure({ filePath: weightsPath });
      const learned = weightStore.getWeights("mystery-speed");
      assert(learned.prefBoard > 1 && learned.prefBoard <= 1.35 && learned.prefFace < 1 && learned.prefFace >= 0.65, "学习方向与限幅应正确");

      const boardForSim = {
        active: true, isMyTurn: true, turn: 4, displayTurn: 4, mana: { avail: 4, max: 4 },
        me: { hp: 24, armor: 0, spellPower: 0, hand: [{ id: 1, cardId: "CS2_029", name: "火球术", cost: 4, type: "S", damage: 6 }], minions: [{ id: 10, name: "水元素", atk: 3, hp: 6, rem: 1, canHitFace: true }] },
        opp: { hp: 18, armor: 0, minions: [{ id: 20, name: "狼骑兵", atk: 3, hp: 1 }] },
      };
      const cands = [{ id: "burn", label: "火球", plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, type: "S", damage: 6 }] }];
      const before = simulateTurnLines(boardForSim, cands, { strategies: ["face", "trade"], weights: weightStore.DEFAULT_BUCKET });
      const after = simulateTurnLines(boardForSim, cands, { strategies: ["face", "trade"], weights: learned });
      const tradeGainBefore = before.lines.find((l) => l.attack === "trade").score - before.lines.find((l) => l.attack === "face").score;
      const tradeGainAfter = after.lines.find((l) => l.attack === "trade").score - after.lines.find((l) => l.attack === "face").score;
      assert(tradeGainAfter > tradeGainBefore, `学习后解场相对走脸的得分优势应扩大（${tradeGainBefore} -> ${tradeGainAfter}）`);
      weightStore.reset();
      console.log("  [PASS] L2 / [0.65,1.35] / <12 拒训 / 8:2 留出集闸门 / CLI .bak 备份与推演反哺");
    }
  } finally {
    weightStore.reset();
    if (prevProvider === undefined) delete process.env.COACH_PROVIDER;
    else process.env.COACH_PROVIDER = prevProvider;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
};
