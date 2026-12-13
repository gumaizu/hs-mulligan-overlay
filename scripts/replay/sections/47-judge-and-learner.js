"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const weightStore = require("../../../src/core/weightStore");
const { learn, trainBucket, clampWeights, consistency, MIN_SAMPLES } = require("../../../src/core/weightLearner");
const {
  createPreferenceCollector,
  featuresOf,
  WIN_WEIGHT,
  LOSS_WEIGHT,
} = require("../../../src/core/preferenceCollector");
const { shortCircuitReason, buildJudgePrompt, parseJudgeResponse } = require("../../../src/core/judgeMode");
const { simulateTurnLines } = require("../../../src/core/turnSimulator");
const { CoachController } = require("../../../src/main/coachController");

/**
 * 47. D80 权重自学习飞轮 + 裁判模式 + 简单回合短路。
 *
 *   ① weightStore：缺失 / 损坏 / 字段不全 → 默认；读写与 .bak 回滚；
 *   ② 短路三态（必杀 / 无分歧 / 无牌可出）0 模型调用；裁判模式只取 pick/reason/tradeoff，
 *      steps 100% 复用选定路线的 JS 牌名；
 *   ③ preferenceCollector：采纳不计样本、分歧生成样本、胜负加权 1.0 / 0.4 与 JSONL；
 *   ④ weightLearner：Pairwise 收敛、[0.65×,1.35×] 限幅、校验集未提升则拒绝落盘。
 */

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hs-d80-"));
}

const unit = (id, name, atk, hp, extra = {}) => ({ id, name, atk, hp, rem: 1, canHitFace: true, ...extra });

function mkSnap({ mana = 4, hand = [], me = [], opp = [], oppHp = 30, myHp = 30 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 5,
    mana: { avail: mana, max: 10 },
    me: { hp: myHp, armor: 0, spellPower: 0, hand, minions: me },
    opp: { hp: oppHp, armor: 0, minions: opp },
  };
}

const ANGER = { cardId: "ANGER", name: "愤怒", cost: 2, type: "S" };
const SKILL = { name: "点技能", cost: 0, type: "HP" };

const tacOf = (plays) => ({
  hasLethal: false,
  playSuggestion: { summary: "本地建议", plan: { plays }, steps: [`打出 ${plays[0].name}`], alternatives: [] },
});

const stubConfig = () => {
  const cfg = { aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" };
  return { getAll: () => cfg, get: (k) => cfg[k] };
};

module.exports = async function testJudgeAndLearner() {
  console.log("\n[47] D80 权重自学习 + 裁判模式 + 简单回合短路");

  // -------------------------------------------------------------------------
  // 1) weightStore：缺失 / 损坏 / 字段不全都回退默认，读写与回滚可用
  // -------------------------------------------------------------------------
  {
    const dir = tmpDir();
    const file = path.join(dir, "coach-weights.json");
    weightStore.reset();
    const missing = weightStore.configure({ filePath: file });
    assert(missing.buckets.default.simBoardDiff === 12, "文件缺失应回退默认");

    fs.writeFileSync(file, "{ 坏掉的 json", "utf8");
    const corrupt = weightStore.configure({ filePath: file });
    assert(corrupt.buckets.aggro.simFacePressure === 1.5, "损坏文件应回退默认");

    fs.writeFileSync(file, JSON.stringify({ version: 1, buckets: { aggro: { simBoardDiff: 30 } } }), "utf8");
    const partial = weightStore.configure({ filePath: file });
    assert(partial.buckets.aggro.simBoardDiff === 30, "给了的字段应生效");
    assert(partial.buckets.aggro.simManaEff === 4, "缺的字段应逐项补默认");
    assert(partial.buckets.control.simBoardDiff === 12, "没给的分桶应整体默认");

    const buckets = weightStore.defaultBuckets();
    buckets.aggro.simFacePressure = 2.2;
    const saved = weightStore.saveWeightsWithBackup(buckets);
    assert(saved.ok, "保存应成功");
    assert(weightStore.getWeights("aggro").simFacePressure === 2.2, "保存后立即可读");
    assert(fs.existsSync(`${file}.bak`), "第二次保存前应留下 .bak");

    buckets.aggro.simFacePressure = 3.3;
    weightStore.saveWeightsWithBackup(buckets);
    const rolled = weightStore.rollbackWeights();
    assert(rolled.ok, "回滚应成功");
    assert(weightStore.getWeights("aggro").simFacePressure === 2.2, `回滚应回到上一版，实际 ${weightStore.getWeights("aggro").simFacePressure}`);
    assert(weightStore.getWeights("unknown-speed").simBoardDiff === 12, "未知 speed 落 default");
    weightStore.reset();
  }

  // -------------------------------------------------------------------------
  // 2) 短路三态 + 裁判模式
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 4, hand: [ANGER] });
    assert(
      shortCircuitReason({ tactical: { hasLethal: true }, lineCompare: { alternative: { id: "B" } }, boardSnapshot: snap }) === "lethal",
      "必杀回合应短路"
    );
    assert(
      shortCircuitReason({ tactical: tacOf([ANGER]), lineCompare: { alternative: null }, boardSnapshot: snap }) === "no_divergence",
      "无实质分歧应短路"
    );
    assert(
      shortCircuitReason({
        tactical: tacOf([ANGER]),
        lineCompare: { alternative: { id: "B" } },
        boardSnapshot: mkSnap({ mana: 4, hand: [] }),
      }) === "no_playable",
      "手牌无牌可出应短路"
    );

    // 裁判响应：只认 A/B + 一句理由
    assert(parseJudgeResponse('{"pick":"B","reason":"抢脸更快"}').pick === "B", "应解析 pick B");
    assert(parseJudgeResponse('{"pick":"C","reason":"x"}') === null, "非法 pick 应判废");
    assert(parseJudgeResponse("不是 json") === null, "非 JSON 应判废");

    const judgePrompt = buildJudgePrompt({
      boardSnapshot: snap,
      beatdownLine: "【定位】进攻方",
      handReadLine: "",
      lineCompare: { promptBlock: "【备选对比】A=解场控场；B=抢脸压血。差：B 多打 6 点脸。" },
    });
    assert(judgePrompt.includes("A=解场控场") && judgePrompt.includes("pick"), "裁判 Prompt 只留对比块与输出协议");
    assert(!judgePrompt.includes("【手牌】"), "裁判 Prompt 不喂手牌效果文本");
    assert(judgePrompt.length < 520, `裁判 Prompt 应精简，实际 ${judgePrompt.length}`);
  }

  // -------------------------------------------------------------------------
  // 3) 控制器：短路 0 调用；裁判模式复用 JS steps
  // -------------------------------------------------------------------------
  {
    const hand = [ANGER];
    const tactical = tacOf([ANGER]);
    let fetches = 0;
    const client = {
      baseUrl: "",
      model: "qwen2.5:3b",
      configure() {},
      cancelInFlight() {},
      async generateCoachAdvice() {
        fetches += 1;
        return { ok: true, status: "ready", advice: { pick: "A", steps: ["打出 愤怒"], reason: "解场" }, latencyMs: 1, model: "m" };
      },
    };
    const ctrl = new CoachController({ configStore: stubConfig(), ollamaClient: client, autoDelayMs: 1 });
    // 单条线 → 无分歧短路
    ctrl.onBoardUpdate({ boardSnapshot: mkSnap({ hand }), tactical, deckName: "法师" });
    const short = await ctrl.requestManual();
    assert(fetches === 0, `无分歧应 0 调用，实际 ${fetches}`);
    assert(short.shortCircuit === true && short.shortReason === "no_divergence", `应标记短路，实际 ${JSON.stringify(short)}`);
    assert(short.steps.length > 0, "短路也要给具体步骤");
    ctrl.dispose();

    // 有分歧 → 裁判模式，steps 来自 Line B 的 JS 牌序
    const snap2 = mkSnap({ mana: 4, hand: [ANGER], me: [unit(1, "3/3", 3, 3)], opp: [unit(9, "3/2 海盗", 3, 2)] });
    const sim = simulateTurnLines(snap2, [
      { id: "A", label: "A", plays: [{ ...ANGER }], attack: "trade" },
      { id: "B", label: "B", plays: [{ ...ANGER }], attack: "face" },
    ], {});
    const judgeClient = {
      baseUrl: "",
      model: "qwen2.5:3b",
      configure() {},
      cancelInFlight() {},
      async generateCoachAdvice(prompt, parseContext, options) {
        fetches += 1;
        assert(options && typeof options.parseFn === "function", "裁判模式应自带解析器");
        assert(!prompt.includes("【手牌】"), "裁判 Prompt 不该带手牌段");
        return {
          ok: true,
          status: "ready",
          advice: options.parseFn('{"pick":"B","reason":"多打脸更快","tradeoff":"取舍：不选解场，因为对面没威胁"}'),
          latencyMs: 2,
          model: "m",
        };
      },
    };
    const ctrl2 = new CoachController({ configStore: stubConfig(), ollamaClient: judgeClient, autoDelayMs: 1 });
    ctrl2.onBoardUpdate({
      boardSnapshot: snap2,
      tactical,
      deckName: "法师",
      turnSim: sim,
      lineCompare: null,
    });
    const judged = await ctrl2.requestManual();
    assert(judged.judge === true, `应走裁判模式，实际 ${JSON.stringify(judged)}`);
    assert(judged.pick === "B", "应采纳模型选的 B");
    assert(judged.steps.some((s) => s.includes("愤怒")), `steps 必须复用 JS 牌名，实际 ${JSON.stringify(judged.steps)}`);
    assert(judged.reason === "多打脸更快", "理由用模型那句");
    assert(judged.tradeoff.includes("不选"), "取舍句应保留");
    ctrl2.dispose();
  }

  // -------------------------------------------------------------------------
  // 4) preferenceCollector：采纳 / 分歧 / 胜负加权 / JSONL
  // -------------------------------------------------------------------------
  {
    const dir = tmpDir();
    const file = path.join(dir, "coach-preferences.jsonl");
    const col = createPreferenceCollector({ filePath: file, clock: () => 1700000000000 });
    const lines = [
      { id: "A", plays: [{ name: "愤怒" }], metrics: { oppHp: 30, handLeft: 2, manaLeft: 2, meBoardAtk: 0 } },
      { id: "B", plays: [{ name: "横扫" }], metrics: { oppHp: 24, handLeft: 2, manaLeft: 0, meBoardAtk: 0 } },
    ];
    col.recordTurn({ gameId: "g1", turn: 5, archetype: "控制牧", speed: "tempo", lines, primaryId: "A", alternativeId: "B" });
    assert(col.observeTurn({ gameId: "g1", turn: 5, plays: [{ name: "愤怒" }] }) === "adopted", "命中 Line A 记采纳");
    assert(col.stats().diverged === 0, "采纳不该生成样本");

    col.recordTurn({ gameId: "g1", turn: 6, archetype: "控制牧", speed: "tempo", lines, primaryId: "A", alternativeId: "B" });
    assert(col.observeTurn({ gameId: "g1", turn: 6, plays: [{ name: "横扫" }] }) === "diverged", "命中 Line B 记分歧");
    assert(col.stats().pending === 1, "分歧应产出一条待写样本");

    const win = col.finishGame({ gameId: "g1", win: true });
    assert(win.written === 1, `胜局应写 1 条，实际 ${win.written}`);
    const rows = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert(rows.length === 1 && rows[0].weight === WIN_WEIGHT, "胜局权重应为 1.0");
    assert(rows[0].winnerId === "B" && rows[0].loserId === "A", "样本应是 B 胜 A");
    assert(rows[0].winnerFeatures.face > rows[0].loserFeatures.face, "特征向量应体现脸伤差");
    assert(rows[0].speed === "tempo" && rows[0].archetype === "控制牧", "样本应带原型与速度桶");

    col.recordTurn({ gameId: "g2", turn: 3, speed: "aggro", lines, primaryId: "A", alternativeId: "B" });
    col.observeTurn({ gameId: "g2", turn: 3, plays: [{ name: "横扫" }] });
    col.finishGame({ gameId: "g2", win: false });
    const rows2 = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert(rows2[1].weight === LOSS_WEIGHT, "败局权重应为 0.4");
    assert(featuresOf(lines[1]).face > featuresOf(lines[0]).face, "归一化特征应能区分两条线");
  }

  // -------------------------------------------------------------------------
  // 5) weightLearner：收敛 / 限幅 / 校验集未提升则拒绝
  // -------------------------------------------------------------------------
  {
    const mk = (i, strong) => ({
      speed: "tempo",
      weight: 1,
      winnerFeatures: { face: strong ? 0.9 : 0.2, board: 0.1, hold: 0.2, mana: 0.3, presence: 0.1 },
      loserFeatures: { face: strong ? 0.2 : 0.9, board: 0.1, hold: 0.2, mana: 0.3, presence: 0.1 },
      _i: i,
    });
    const signal = Array.from({ length: 40 }, (_, i) => mk(i, true));
    const trained = trainBucket(signal, weightStore.DEFAULT_BUCKET);
    assert(trained.prefFace > 1, `有信号时 prefFace 应上调，实际 ${trained.prefFace}`);
    assert(trained.prefFace <= 1.35 + 1e-9, `限幅上限 1.35，实际 ${trained.prefFace}`);
    assert(consistency(signal, trained) >= 0.95, "训练集一致率应接近 1");

    const clamped = clampWeights({ ...weightStore.DEFAULT_BUCKET, prefFace: 99 }, weightStore.DEFAULT_BUCKET);
    assert(clamped.prefFace === 1.35, `硬限幅应夹到 1.35，实际 ${clamped.prefFace}`);
    const low = clampWeights({ ...weightStore.DEFAULT_BUCKET, prefHold: 0.01 }, weightStore.DEFAULT_BUCKET);
    assert(low.prefHold === 0.65, `硬限幅下限应 0.65，实际 ${low.prefHold}`);

    const flat = Array.from({ length: 40 }, (_, i) => ({
      speed: "tempo",
      weight: 1,
      winnerFeatures: { face: 0.5, board: 0.5, hold: 0.5, mana: 0.5, presence: 0.5 },
      loserFeatures: { face: 0.5, board: 0.5, hold: 0.5, mana: 0.5, presence: 0.5 },
      _i: i,
    }));
    const rejected = learn({ samples: flat, minSamples: MIN_SAMPLES });
    assert(rejected.accepted === false, "无信号样本必须被闸门拦下");
    assert(rejected.reason === "no_holdout_gain", `拒绝原因应为无提升，实际 ${rejected.reason}`);

    const few = learn({ samples: signal.slice(0, 4), minSamples: MIN_SAMPLES });
    assert(few.accepted === false && few.reason === "not_enough_samples", "样本不足应拒绝训练");

    // 默认权重会判错的一组：赢家脸伤更低但站场更高 → 学习后把 prefBoard 抬高、prefFace 压低才转正
    const flippable = Array.from({ length: 40 }, () => ({
      speed: "tempo",
      weight: 1,
      winnerFeatures: { face: 0.1, board: 0.4, hold: 0.2, mana: 0.3, presence: 0.2 },
      loserFeatures: { face: 0.5, board: 0.2, hold: 0.2, mana: 0.3, presence: 0.2 },
    }));
    const before = consistency(flippable, weightStore.DEFAULT_BUCKET);
    assert(before < 0.5, `默认权重应判错这组，实际一致率 ${before}`);
    const passed = learn({ samples: flippable, minSamples: MIN_SAMPLES });
    assert(passed.accepted === true, `有信号应过闸门，实际 ${passed.reason}`);
    assert(passed.rates.tempo.newRate > passed.rates.tempo.oldRate, "新一致率应高于旧");
  }

  // -------------------------------------------------------------------------
  // 5) 战略牌防短路守卫：4 费同时有跳费和随从，禁止本地 0.0s 短路，必须走云端
  // -------------------------------------------------------------------------
  {
    const rampCard = { id: 11, cardId: "RAMP_4", name: "攀上新高", cost: 4, type: "S" };
    const cthunMinion = { id: 12, cardId: "CTHUN_4", name: "克苏恩的子嗣", cost: 4, type: "M", atk: 4, hp: 4 };
    const sixDropA = { id: 13, cardId: "SIX_1", name: "6费随从甲", cost: 6, type: "M" };
    const sixDropB = { id: 14, cardId: "SIX_2", name: "6费法术乙", cost: 6, type: "S" };
    const cardTextIndex = new Map([
      ["RAMP_4", "获得一个空的法力水晶，你的法力值上限提高至16点。"],
      ["CTHUN_4", "战吼：使你的克苏恩获得+2/+2。"],
    ]);
    const rampSnap = mkSnap({ mana: 4, hand: [rampCard, cthunMinion, sixDropA, sixDropB] });

    assert(
      shortCircuitReason({
        tactical: tacOf([cthunMinion]),
        lineCompare: { alternative: null },
        boardSnapshot: rampSnap,
        cardTextIndex,
      }) === "",
      "4费同时有跳费和随从时，即使本地推演无分歧也不得短路"
    );

    // 只有 1 张可打牌（只有跳费 + 6费牌）或 2 张纯白板/直伤牌 → 仍允许正常短路
    assert(
      shortCircuitReason({
        tactical: tacOf([rampCard]),
        lineCompare: { alternative: null },
        boardSnapshot: mkSnap({ mana: 4, hand: [rampCard, sixDropA] }),
        cardTextIndex,
      }) === "no_divergence",
      "只有1个可打选项时仍应允许本地短路"
    );
    const burnTextIndex = new Map([
      ["BURN_4", "造成6点伤害。"],
      ["VAN_4", "嘲讽"],
    ]);
    assert(
      shortCircuitReason({
        tactical: tacOf([cthunMinion]),
        lineCompare: { alternative: null },
        boardSnapshot: mkSnap({
          mana: 4,
          hand: [
            { id: 21, cardId: "BURN_4", name: "火球术", cost: 4, type: "S" },
            { id: 22, cardId: "VAN_4", name: "森金持盾卫士", cost: 4, type: "M" },
          ],
        }),
        cardTextIndex: burnTextIndex,
      }) === "no_divergence",
      "无战略牌且本地无分歧时仍允许短路"
    );
    assert(
      shortCircuitReason({
        tactical: { hasLethal: true },
        lineCompare: { alternative: null },
        boardSnapshot: rampSnap,
        cardTextIndex,
      }) === "lethal",
      "必杀回合优先级最高，依然短路"
    );

    // 端到端控制器验证：4 费跳费 vs 随从必须打到云端，不再走 0.0s 本地硬算
    const prevProvider = process.env.COACH_PROVIDER;
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.COACH_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";
    try {
      let cloudCalls = 0;
      const ctrl = new CoachController({
        configStore: stubConfig(),
        ollamaClient: { configure() {}, cancelInFlight() {}, async generateCoachAdvice() { return { ok: false, status: "offline" }; } },
        cloudClient: {
          configured: true,
          configure() {},
          cancelInFlight() {},
          async generateCoachAdvice() {
            cloudCalls += 1;
            return {
              ok: true,
              status: "ready",
              advice: { pick: "C", steps: ["打出 攀上新高"], reason: "手里一堆6费牌，先跳费抢节奏" },
              latencyMs: 85,
              model: "gemini-4-hydrogen",
              engine: "gemini",
            };
          },
        },
        autoDelayMs: 1,
      });
      ctrl.onBoardUpdate({
        boardSnapshot: rampSnap,
        tactical: tacOf([cthunMinion]),
        cardTextIndex,
        deckName: "跳费德",
      });
      const state = await ctrl.requestManual();
      assert(cloudCalls === 1, `4费跳费+随从应走云端模型，实际调用 ${cloudCalls} 次`);
      assert(!state.shortCircuit && state.engine === "gemini", `不应标记为本地短路：${JSON.stringify(state)}`);
      assert(state.steps[0].includes("攀上新高"), "应采纳云端跳费建议");
      console.log("  [PASS] 战略牌防短路守卫：4费跳费+随从禁止0.0s短路并直达云端");
    } finally {
      if (prevProvider == null) delete process.env.COACH_PROVIDER;
      else process.env.COACH_PROVIDER = prevProvider;
      if (prevKey == null) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  }

  console.log("  [PASS] 权重读写回滚 + 短路三态与裁判复用 + 偏好采集与加权 + 学习器收敛限幅与闸门");
};
