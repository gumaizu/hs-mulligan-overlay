"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const {
  DEFAULT_MODEL_PATH,
  SIM_MODEL_PATH,
  RES_MLP_MODEL_PATH,
  HGB_MODEL_PATH,
  LGB_MODEL_PATH,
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
const { DERIVED_FEATURE_KEYS, withDerivedFeatures } = require("../../../src/core/winRateFeatures");

const logit = (p) => Math.log(p / (1 - p));
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const logitMix = (pHgb, pLgb, pMlp, w) => sigmoid(w.hgb * logit(pHgb) + w.lgb * logit(pLgb) + w.mlp * logit(pMlp) + w.bias);

/** 179. 65 维三模 Logit 空间校准融合（hgb65/lgb65/resmlp65）、派生特征与任一缺失回退现有路径。 */
module.exports = async function testResMlpBlend() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-resmlp-blend-"));
  try {
    const bundle = loadResMlpModel(RES_MLP_MODEL_PATH);
    const hgb = loadGbdtModel(HGB_MODEL_PATH);
    const lgb = loadGbdtModel(LGB_MODEL_PATH);
    const v3 = loadGbdtModel(DEFAULT_MODEL_PATH);
    const sim = loadGbdtModel(SIM_MODEL_PATH);
    assert(bundle && bundle.hidden === 96 && bundle.models.length === 5, "ResMLP 资产应为 hidden=96 的 5 模型");
    assert(bundle.featureKeys.length === 65 && hgb && hgb.featureKeys.length === 65 && lgb && lgb.featureKeys.length === 65, "三个模型均应为 65 维特征");
    assert.deepStrictEqual(bundle.featureKeys, hgb.featureKeys, "ResMLP 与 HGB featureKeys 应一致");
    assert.deepStrictEqual(bundle.featureKeys, lgb.featureKeys, "ResMLP 与 LGB featureKeys 应一致");
    assert.deepStrictEqual(bundle.logitBlendWeights, { hgb: 0.167, lgb: 0.38, mlp: 0.434, bias: 0.0115 }, "默认 logitBlendWeights 应为 0.167/0.380/0.434 + 0.0115");

    // 0) 16 个派生特征公式校验（不修改原对象，额外保留基础字段）。
    const df = {
      myHp: 20, myArmor: 4, oppHp: 18, oppArmor: 2,
      manaMax: 5, myBoardAtk: 8, myBoardHp: 10, myBoardCount: 3,
      oppBoardAtk: 5, oppBoardHp: 12, oppBoardCount: 2,
      myHandCount: 6, myDeckCount: 20, oppHandCount: 4, oppDeckCount: 24,
      myTauntCount: 2, oppTauntCount: 1, myHandCostSum: 15,
    };
    const dOut = withDerivedFeatures(df);
    assert.strictEqual(DERIVED_FEATURE_KEYS.length, 16, "派生特征清单应为 16 项");
    for (const k of DERIVED_FEATURE_KEYS) assert(Number.isFinite(dOut[k]), `派生特征 ${k} 应为有限数值`);
    assert.strictEqual(df.effHpDiff, undefined, "不应修改入参对象");
    const expectedDerived = {
      effHpDiff: 4, boardAtkDiff: 3, boardHpDiff: -2, boardCountDiff: 1,
      cardAdv: -2, handDiff: 2, myBoardPower: 18, oppBoardPower: 17, boardPowerDiff: 1,
      myTempoRatio: 8 / 5, myTurnsToKill: 20 / 8, oppTurnsToKill: 24 / 5,
      ttkDiff: 24 / 5 - 20 / 8,
      boardAtkHpRatioDiff: 8 / 10 - 5 / 12,
      handCostPressure: 15 / 5,
      boardTauntValueDiff: (8 + 2) - (5 + 1),
    };
    for (const [k, v] of Object.entries(expectedDerived)) {
      assert(Math.abs(dOut[k] - v) < 1e-12, `派生特征 ${k} 公式错误：${dOut[k]} != ${v}`);
    }

    // 1) 单种子推理 + 5 种子均值一致性（数组与对象两种输入等价、种子间独立、clip 有界）。
    const objFeatures = {};
    bundle.featureKeys.forEach((k, i) => { objFeatures[k] = (i % 7) - 3; });
    const seeds = bundle.models.map((_, i) => predictSingleModel(objFeatures, i, bundle));
    for (const s of seeds) assert(s !== null && s > 0 && s < 1, "单种子输出应为 (0,1) 概率");
    for (let i = 1; i < seeds.length; i++) assert(seeds[i] !== seeds[0], "不同随机种子权重应产生不同概率");
    const mean = predictResMlp(objFeatures, bundle);
    const arrMean = predictResMlp(bundle.featureKeys.map((k) => objFeatures[k]), bundle);
    const refMean = seeds.reduce((a, b) => a + b, 0) / seeds.length;
    assert(Math.abs(mean - refMean) < 1e-12 && Math.abs(arrMean - mean) < 1e-15, "5 种子均值应与单种子均值一致且数组/对象输入等价");
    const extreme = Array.from({ length: 65 }, (_, i) => (i % 2 === 0 ? 1e9 : -1e9));
    const pExtreme = predictResMlp(extreme, bundle);
    assert(pExtreme !== null && pExtreme > 0 && pExtreme < 1, "极端特征应先经 StandardScaler 再 clip 到 [-8, 8]");
    for (const f of [{}, { myHp: 20, manaCur: 4 }, null]) {
      const p = predictResMlp(f, bundle);
      if (f === null) assert.strictEqual(p, null, "null 特征应返回 null");
      else assert(p !== null && p > 0 && p < 1, "部分/空特征经缺失填 0 后仍应输出有限概率");
    }

    // 2) 默认三模 Logit 空间校准融合公式与遥测口径。
    const features = {
      manaMax: 6, manaCur: 5, myHp: 24, myArmor: 2, oppHp: 19, oppArmor: 0,
      myBoardAtk: 7, myBoardCount: 3, myBoardHp: 11, myDeckCount: 21,
      myDivineShieldCount: 1, myHandAvgCost: 3.4, myHandCount: 5, myTauntCount: 1,
      oppBoardAtk: 5, oppBoardCount: 2, oppBoardHp: 8, oppDeckCount: 19,
      oppDivineShieldCount: 0, oppHandCount: 4, oppTauntCount: 1, myPlayableCount: 4,
    };
    const pV3 = predictModel(features, v3);
    const pSim = predictModel(features, sim);
    const wSim = Number(sim.blendWeight);
    const expectedFallback = (1 - wSim) * pV3 + wSim * pSim;
    const refLogitMix = (f, w = bundle.logitBlendWeights) => {
      const f65 = withDerivedFeatures(f);
      return logitMix(predictModel(f65, hgb), predictModel(f65, lgb), predictResMlp(f65, bundle), w);
    };
    resetGbdtStats();
    const blended = predictWinRate(features);
    assert(blended !== null && Math.abs(blended - refLogitMix(features)) < 1e-12, `默认 Logit 三模融合概率错误：${blended}`);
    assert(Math.abs(blended - expectedFallback) > 1e-4, "Logit 三模融合结果应与回退两模结果有区分度");
    const st = getGbdtStats();
    assert(st.calls === 1 && st.lastWinRate === Number(blended.toFixed(4)), "三模融合遥测口径保持不变");
    for (const f of [{ manaMax: 3, myHandCount: 6 }, {}]) {
      const p = predictWinRate(f);
      assert(Number.isFinite(p) && Math.abs(p - refLogitMix(f)) < 1e-12, "缺字段时 Logit 三模融合仍应按公式计算");
    }

    // 3) 自定义有效 logitBlendWeights 生效；非法 logitBlendWeights / ResMLP 缺失或损坏 → 回退现有两模。
    const customLw = { hgb: 0.25, lgb: 0.35, mlp: 0.4, bias: -0.08 };
    const customResPath = path.join(dir, "custom-resmlp.json");
    fs.writeFileSync(customResPath, JSON.stringify({ ...bundle, logitBlendWeights: customLw }), "utf8");
    const custom = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, customResPath);
    assert(Math.abs(custom - refLogitMix(features, customLw)) < 1e-12, "自定义 logitBlendWeights 未生效");

    const missingRes = path.join(dir, "missing-resmlp.json");
    assert.strictEqual(loadResMlpModel(missingRes), null, "缺失文件应返回 null");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, missingRes) - expectedFallback) < 1e-12, "ResMLP 缺失应回退 v3+sim17 两模");

    const badJsonPath = path.join(dir, "bad-resmlp.json");
    fs.writeFileSync(badJsonPath, "{broken json", "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badJsonPath) - expectedFallback) < 1e-12, "ResMLP JSON 损坏应回退两模");

    const badShapePath = path.join(dir, "bad-shape.json");
    fs.writeFileSync(badShapePath, JSON.stringify({ ...bundle, models: bundle.models.slice(0, 4) }), "utf8");
    assert(loadResMlpModel(badShapePath) === null, "非 5 模型结构必须判为无效");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badShapePath) - expectedFallback) < 1e-12, "ResMLP 结构非法应回退两模");

    const badLwPath = path.join(dir, "bad-logit-weight.json");
    fs.writeFileSync(badLwPath, JSON.stringify({ ...bundle, logitBlendWeights: { hgb: 0.3, lgb: 0.3, mlp: 0.4 } }), "utf8");
    assert(loadResMlpModel(badLwPath) === null, "缺少 bias 的 logitBlendWeights 必须判为无效");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badLwPath) - expectedFallback) < 1e-12, "非法 logitBlendWeights 应回退两模");

    // 4) HGB / LGB 任一缺失或损坏同样回退现有路径；回退路径中 sim 再缺失则回退纯 v3。
    const missingTree = path.join(dir, "missing-tree.json");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, missingTree) - expectedFallback) < 1e-12, "HGB 缺失应回退两模");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, HGB_MODEL_PATH, missingTree) - expectedFallback) < 1e-12, "LGB 缺失应回退两模");
    const badTreeJson = path.join(dir, "bad-tree.json");
    fs.writeFileSync(badTreeJson, "{broken json", "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, badTreeJson) - expectedFallback) < 1e-12, "HGB 损坏应回退两模");
    const non65Path = path.join(dir, "non-65-tree.json");
    fs.writeFileSync(non65Path, JSON.stringify({ ...hgb, featureKeys: hgb.featureKeys.slice(0, 49) }), "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, non65Path) - expectedFallback) < 1e-12, "非 65 维 HGB 不应触发 65 维融合");

    const missingSim = path.join(dir, "missing-sim.json");
    const pureV3 = predictWinRate(features, DEFAULT_MODEL_PATH, missingSim, missingRes);
    assert(pureV3 === pV3, "回退路径中 ResMLP 与 sim 均缺失时应回退纯 v3");
    assert.strictEqual(predictWinRate(null), null, "features 为空应返回 null");

    console.log(`  [PASS] 65 维 Logit 三模融合: p_hgb=${predictModel(withDerivedFeatures(features), hgb).toFixed(6)} p_lgb=${predictModel(withDerivedFeatures(features), lgb).toFixed(6)} p_mlp=${predictResMlp(withDerivedFeatures(features), bundle).toFixed(6)} p_blend=${blended.toFixed(6)}（派生特征/单模均值/回退均通过）`);
  } finally {
    resetGbdtStats();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
