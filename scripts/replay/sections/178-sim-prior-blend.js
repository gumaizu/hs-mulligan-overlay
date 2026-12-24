"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const {
  DEFAULT_MODEL_PATH,
  SIM_MODEL_PATH,
  loadGbdtModel,
  predictModel,
  predictWinRate,
  getGbdtStats,
  resetGbdtStats,
  recordGbdtRoute,
} = require("../../../src/core/winRateGbdt");
const { createCoachTelemetry } = require("../../../src/main/coachTelemetry");

/** 独立参考推理，避免用被测函数自证融合公式。 */
function refPredict(model, features) {
  let logit = model.baselineLogit;
  for (const tree of model.trees) {
    let i = 0;
    while (i >= 0 && i < tree.length) {
      const n = tree[i];
      if (n.length === 1) {
        logit += n[0];
        break;
      }
      const raw = features[model.featureKeys[n[0]]];
      const v = raw === undefined || raw === null || raw === "" ? NaN : Number(raw);
      i = Number.isNaN(v) || (typeof v === "number" && !Number.isFinite(v)) ? (n[4] === 1 ? n[2] : n[3]) : v <= n[1] ? n[2] : n[3];
    }
  }
  return 1 / (1 + Math.exp(-logit));
}

/** 178. 模拟先验 GBDT 与 v3 加权融合（blendWeight / featureKeys 读取自模型 JSON）、缺字段、静默回退与遥测兼容。 */
module.exports = async function testSimPriorBlend() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-sim-blend-"));
  try {
    const v3 = loadGbdtModel(DEFAULT_MODEL_PATH);
    const sim = loadGbdtModel(SIM_MODEL_PATH);
    const simJson = JSON.parse(fs.readFileSync(SIM_MODEL_PATH, "utf8"));
    assert(v3 && sim, "v3 与 sim_prior 模型均应可加载");
    assert.deepStrictEqual(sim.featureKeys, simJson.featureKeys, "sim_prior featureKeys 应与 JSON 一致");
    const blendW = Number(simJson.blendWeight);
    assert(Number.isFinite(blendW) && blendW >= 0 && blendW <= 1, "sim_prior blendWeight 应在 [0,1] 区间");

    const features = {
      manaMax: 6, myBoardAtk: 7, myBoardCount: 3, myBoardHp: 11, myDeckCount: 21,
      myDivineShieldCount: 1, myHandAvgCost: 3.4, myHandCount: 5, myTauntCount: 1,
      oppBoardAtk: 5, oppBoardCount: 2, oppBoardHp: 8, oppDeckCount: 19,
      oppDivineShieldCount: 0, oppHandCount: 4, oppTauntCount: 1, myPlayableCount: 4,
    };
    const pV3 = refPredict(v3, features);
    const pSim = refPredict(sim, features);
    assert(Math.abs(predictModel(features, v3) - pV3) < 1e-12, "predictModel 单模型推理应与参考一致");
    assert(Math.abs(predictModel(features, sim) - pSim) < 1e-12, "sim 推理应与参考一致");
    assert(Math.abs(pV3 - pSim) > 1e-6, "测试特征下 v3 与 sim 概率应有差异");

    // 本节只测两模融合：第 4 参数指向不存在的 ResMLP、第 11 参数指向不存在的 TCN，默认三模融合由 179/180 节覆盖。
    const noResMlp = path.join(dir, "no-resmlp.json");
    const noTcn = path.join(dir, "no-tcn.json");
    resetGbdtStats();
    const blended = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, noResMlp, undefined, undefined, undefined, undefined, undefined, undefined, noTcn);
    const expected = (1 - blendW) * pV3 + blendW * pSim;
    assert(blended !== null && Math.abs(blended - expected) < 1e-12, `默认融合概率错误：${blended} != ${expected}`);
    const st1 = getGbdtStats();
    assert(st1.calls === 1 && st1.lastWinRate === Number(blended.toFixed(4)), "融合胜率遥测统计应保持原口径");

    // 缺字段（部分缺失 / 全空对象）复用同一特征对象按 missing 分支推理，结果有限且符合融合公式。
    const partial = { manaMax: 3, myHandCount: 6, oppBoardAtk: 4 };
    for (const f of [partial, {}]) {
      const p = predictWinRate(f, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, noResMlp, undefined, undefined, undefined, undefined, undefined, undefined, noTcn);
      const exp = (1 - blendW) * refPredict(v3, f) + blendW * refPredict(sim, f);
      assert(p !== null && Number.isFinite(p) && Math.abs(p - exp) < 1e-12, "缺字段时应按 missing 分支正常融合");
    }

    // sim 模型缺失或损坏：静默回退纯 v3。
    const missingSim = path.join(dir, "missing-sim.json");
    assert.strictEqual(predictWinRate(features, DEFAULT_MODEL_PATH, missingSim, noResMlp, undefined, undefined, undefined, undefined, undefined, undefined, noTcn), predictModel(features, v3), "sim 缺失应回退纯 v3");
    const badSim = path.join(dir, "bad-sim.json");
    fs.writeFileSync(badSim, "{broken json", "utf8");
    assert.strictEqual(predictWinRate(features, DEFAULT_MODEL_PATH, badSim, noResMlp, undefined, undefined, undefined, undefined, undefined, undefined, noTcn), predictModel(features, v3), "sim 损坏应回退纯 v3");

    // blendWeight 从 JSON 读取：自定义 0.3 时按 0.7/0.3 融合。
    const customSimPath = path.join(dir, "custom-sim.json");
    fs.writeFileSync(customSimPath, JSON.stringify({ ...sim, blendWeight: 0.3 }), "utf8");
    const custom = predictWinRate(features, DEFAULT_MODEL_PATH, customSimPath, noResMlp, undefined, undefined, undefined, undefined, undefined, undefined, noTcn);
    assert(Math.abs(custom - (0.7 * pV3 + 0.3 * pSim)) < 1e-12, "自定义 blendWeight 未生效");

    // 遥测 gbdtBest / gbdtHold / gbdtDelta 字段兼容。
    recordGbdtRoute({ best: blended, hold: pV3 });
    const st = getGbdtStats();
    assert(st.best === Number(blended.toFixed(4)) && st.hold === Number(pV3.toFixed(4)), "recordGbdtRoute 遥测兼容");
    const logFile = path.join(dir, "coach-telemetry.jsonl");
    assert(createCoachTelemetry({ filePath: logFile }).logCoach({ turn: 3 }), "遥测写入失败");
    const row = JSON.parse(fs.readFileSync(logFile, "utf8").trim().split("\n").pop());
    assert(
      row.gbdtBest === st.best && row.gbdtHold === st.hold && row.gbdtDelta === Number((st.best - st.hold).toFixed(4)),
      "gbdtBest / gbdtHold / gbdtDelta 字段形状必须保持不变"
    );

    console.log(`  [PASS] sim_prior 融合: p_v3=${pV3.toFixed(6)} p_sim=${pSim.toFixed(6)} p_blend=${blended.toFixed(6)}（回退/缺字段/遥测兼容均通过）`);
  } finally {
    resetGbdtStats();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
