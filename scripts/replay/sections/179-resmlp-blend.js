"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const {
  DEFAULT_MODEL_PATH,
  SIM_MODEL_PATH,
  RES_MLP_MODEL_PATH,
  loadGbdtModel,
  predictModel,
  predictWinRate,
  getGbdtStats,
  resetGbdtStats,
} = require("../../../src/core/winRateGbdt");
const {
  loadResMlpModel,
  predictSingleModel,
  predictResMlp,
} = require("../../../src/core/winRateResMlp");

const GOLDEN_VEC = [-5, -3.3, -1.6, 0.1, 1.8, 3.5, 5.2, 6.9, 8.6, 10.3, 12, 13.7, 15.4, 17.1, -4.2, -2.5, -0.8, 0.9, 2.6, 4.3, 6, 7.7, 9.4, 11.1, 12.8, 14.5, 16.2, 17.9, -3.4, -1.7, 0, 1.7, 3.4, 5.1, 6.8, 8.5, 10.2, 11.9, 13.6, 15.3, 17, -4.3, -2.6, -0.9, 0.8, 2.5, 4.2, 5.9, 7.6];
const GOLDEN_SEEDS = [0.5446030744085856, 0.5512135971340815, 0.6541738531536806, 0.6513167905937112, 0.6982359540856343];
const GOLDEN_MEAN = 0.6199086538751386;
const EXTREME_MEAN = 0.5113512820825772;

/** 179. ResMLP-96 五种子单模/均值推理、三模融合、缺失/损坏回退与自定义 blendWeights。 */
module.exports = async function testResMlpBlend() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-resmlp-blend-"));
  try {
    const bundle = loadResMlpModel(RES_MLP_MODEL_PATH);
    const v3 = loadGbdtModel(DEFAULT_MODEL_PATH);
    const sim = loadGbdtModel(SIM_MODEL_PATH);
    assert(bundle && bundle.hidden === 96 && bundle.models.length === 5, "ResMLP 资产应为 hidden=96 的 5 模型");
    assert(bundle.featureKeys.length === 49, "ResMLP 应为 49 维特征");
    assert.deepStrictEqual(bundle.blendWeights, { v3: 0.45, sim17: 0.15, mlp: 0.4 }, "默认融合权重应为 0.45/0.15/0.40");

    // 1) 单种子推理 + 5 种子均值对齐独立 Python 参考实现（数组与按 featureKeys 对象两种输入）。
    const objFeatures = {};
    bundle.featureKeys.forEach((k, i) => { objFeatures[k] = GOLDEN_VEC[i]; });
    const seeds = GOLDEN_SEEDS.map((exp, i) => {
      const p = predictSingleModel(objFeatures, i, bundle);
      assert(Math.abs(p - exp) < 1e-12, `种子 ${i} 推理偏差：${p} != ${exp}`);
      return p;
    });
    for (let i = 1; i < seeds.length; i++) assert(seeds[i] !== seeds[0], "不同随机种子权重应产生不同概率");
    const mean = predictResMlp(objFeatures, bundle);
    const arrMean = predictResMlp(GOLDEN_VEC, RES_MLP_MODEL_PATH);
    assert(Math.abs(mean - GOLDEN_MEAN) < 1e-12 && Math.abs(arrMean - GOLDEN_MEAN) < 1e-12, "5 种子均值应等于各模型 sigmoid 均值");
    assert(Math.abs(mean - arrMean) < 1e-15, "数组与特征名对象输入应等价");

    // clip(-8, 8) 与缺失值有限性。
    const extreme = Array.from({ length: 49 }, (_, i) => (i % 2 === 0 ? 1e9 : -1e9));
    assert(Math.abs(predictResMlp(extreme, bundle) - EXTREME_MEAN) < 1e-12, "极端特征应先经 StandardScaler 再 clip 到 [-8, 8]");
    for (const f of [{}, { myHp: 20, manaCur: 4 }, null]) {
      const p = predictResMlp(f, bundle);
      if (f === null) assert.strictEqual(p, null, "null 特征应返回 null");
      else assert(p !== null && p > 0 && p < 1, "部分/空特征经缺失填 0 后仍应输出有限概率");
    }

    // 2) 默认三模融合：v3*0.45 + sim17*0.15 + mlp*0.40。
    const features = {
      manaMax: 6, manaCur: 5, myHp: 24, myArmor: 2, oppHp: 19, oppArmor: 0,
      myBoardAtk: 7, myBoardCount: 3, myBoardHp: 11, myDeckCount: 21,
      myDivineShieldCount: 1, myHandAvgCost: 3.4, myHandCount: 5, myTauntCount: 1,
      oppBoardAtk: 5, oppBoardCount: 2, oppBoardHp: 8, oppDeckCount: 19,
      oppDivineShieldCount: 0, oppHandCount: 4, oppTauntCount: 1, myPlayableCount: 4,
    };
    const pV3 = predictModel(features, v3);
    const pSim = predictModel(features, sim);
    const pMlp = predictResMlp(features, bundle);
    const bw = bundle.blendWeights;
    const expected3 = bw.v3 * pV3 + bw.sim17 * pSim + bw.mlp * pMlp;
    const wSim = Number(sim.blendWeight);
    const expected2 = (1 - wSim) * pV3 + wSim * pSim;
    resetGbdtStats();
    const blended = predictWinRate(features);
    assert(blended !== null && Math.abs(blended - expected3) < 1e-12, `默认三模融合概率错误：${blended} != ${expected3}`);
    assert(Math.abs(blended - expected2) > 1e-4, "三模融合结果应与旧两模结果有区分度");
    const st = getGbdtStats();
    assert(st.calls === 1 && st.lastWinRate === Number(blended.toFixed(4)), "三模融合遥测口径保持不变");

    // 部分/空特征下同样按三模公式融合且有限。
    for (const f of [{ manaMax: 3, myHandCount: 6 }, {}]) {
      const p = predictWinRate(f);
      const exp = bw.v3 * predictModel(f, v3) + bw.sim17 * predictModel(f, sim) + bw.mlp * predictResMlp(f, bundle);
      assert(Number.isFinite(p) && Math.abs(p - exp) < 1e-12, "缺字段时三模融合仍应按公式计算");
    }

    // 3) ResMLP 缺失 / JSON 损坏 / 结构非法 / blendWeights 非法 → 平滑回退两模。
    const missingRes = path.join(dir, "missing-resmlp.json");
    assert.strictEqual(loadResMlpModel(missingRes), null, "缺失文件应返回 null");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, missingRes) - expected2) < 1e-12, "ResMLP 缺失应回退 v3+sim17 两模");

    const badJsonPath = path.join(dir, "bad-resmlp.json");
    fs.writeFileSync(badJsonPath, "{broken json", "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badJsonPath) - expected2) < 1e-12, "ResMLP JSON 损坏应回退两模");

    const badShapePath = path.join(dir, "bad-shape.json");
    fs.writeFileSync(badShapePath, JSON.stringify({ ...bundle, models: bundle.models.slice(0, 4) }), "utf8");
    assert(loadResMlpModel(badShapePath) === null, "非 5 模型结构必须判为无效");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badShapePath) - expected2) < 1e-12, "ResMLP 结构非法应回退两模");

    const badWeightPath = path.join(dir, "bad-weight.json");
    fs.writeFileSync(badWeightPath, JSON.stringify({ ...bundle, blendWeights: { v3: 0.5, sim17: -0.2, mlp: 0.7 } }), "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badWeightPath) - expected2) < 1e-12, "非法 blendWeights 应回退两模");

    // 4) 自定义有效 blendWeights 生效；ResMLP 与 sim 同时缺失时回退纯 v3。
    const customResPath = path.join(dir, "custom-resmlp.json");
    fs.writeFileSync(customResPath, JSON.stringify({ ...bundle, blendWeights: { v3: 0.2, sim17: 0.3, mlp: 0.5 } }), "utf8");
    const custom = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, customResPath);
    assert(Math.abs(custom - (0.2 * pV3 + 0.3 * pSim + 0.5 * pMlp)) < 1e-12, "自定义 ResMLP blendWeights 未生效");

    const missingSim = path.join(dir, "missing-sim.json");
    const pureV3 = predictWinRate(features, DEFAULT_MODEL_PATH, missingSim, missingRes);
    assert(pureV3 === pV3, "ResMLP 与 sim 均缺失时应回退纯 v3");
    assert.strictEqual(predictWinRate(null), null, "features 为空应返回 null");

    console.log(`  [PASS] ResMLP 三模融合: p_v3=${pV3.toFixed(6)} p_sim=${pSim.toFixed(6)} p_mlp=${pMlp.toFixed(6)} p_blend=${blended.toFixed(6)}（单模/均值/clip/回退均通过）`);
  } finally {
    resetGbdtStats();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
