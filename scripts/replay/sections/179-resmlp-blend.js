"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const {
  DEFAULT_MODEL_PATH,
  SIM_MODEL_PATH,
  RES_MLP_MODEL_PATH,
  CAT_MODEL_PATH,
  LGB75_MODEL_PATH,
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
const {
  DERIVED_FEATURE_KEYS,
  V4_FEATURE_KEYS,
  withDerivedFeatures,
} = require("../../../src/core/winRateFeatures");

const logit = (p) => Math.log(p / (1 - p));
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const logitMix75 = (pLgb, pCat, pMlp, w) =>
  sigmoid(w.lgb * logit(pLgb) + w.cat * logit(pCat) + w.mlp * logit(pMlp) + w.bias);

/** 179. 75 维三模 Logit 融合（lgb75/cat75/resmlp75）、v4 派生特征与缺失回退现有路径。 */
module.exports = async function testResMlpBlend() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-resmlp75-blend-"));
  try {
    const bundle = loadResMlpModel(RES_MLP_MODEL_PATH);
    const cat = loadGbdtModel(CAT_MODEL_PATH);
    const lgb75 = loadGbdtModel(LGB75_MODEL_PATH);
    const v3 = loadGbdtModel(DEFAULT_MODEL_PATH);
    const sim = loadGbdtModel(SIM_MODEL_PATH);
    assert(bundle && bundle.hidden === 96 && bundle.models.length === 5, "ResMLP 资产应为 hidden=96 的 5 模型");
    assert(bundle.blendMode === "logit" && bundle.featureKeys.length === 75, "ResMLP 应为 75 维且 blendMode=logit");
    assert(cat && cat.featureKeys.length === 75 && lgb75 && lgb75.featureKeys.length === 75, "CAT 与 LGB75 应为 75 维");
    assert.deepStrictEqual(bundle.featureKeys, lgb75.featureKeys, "ResMLP 与 LGB75 featureKeys 应一致");
    assert.deepStrictEqual(bundle.featureKeys, cat.featureKeys, "ResMLP 与 CAT featureKeys 应一致");
    assert.deepStrictEqual(
      bundle.blendWeights,
      { lgb: 0.369133, cat: 0.287543, mlp: 0.304318, bias: -0.014599 },
      "默认 blendWeights 应与 75 维训练导出一致"
    );

    // 0) 派生特征公式校验（不修改入参，缺失兜底 0，输出覆盖全部 75 键且有限）。
    const df = {
      myHp: 20, myArmor: 4, oppHp: 18, oppArmor: 2,
      manaMax: 5, manaCur: 4, overload: 1, myBoardAtk: 8, myBoardHp: 10, myBoardCount: 3,
      oppBoardAtk: 5, oppBoardHp: 12, oppBoardCount: 2,
      myHandCount: 6, myDeckCount: 20, oppHandCount: 4, oppDeckCount: 24,
      myTauntCount: 2, oppTauntCount: 1, myHandCostSum: 15, myHandAvgCost: 2.5,
      myHandCosts: [1, 3, 4, 6], isCoin: true,
    };
    const dOut = withDerivedFeatures(df);
    assert.strictEqual(DERIVED_FEATURE_KEYS.length, 16, "16 维派生特征清单保持不变");
    assert.strictEqual(V4_FEATURE_KEYS.length, 10, "v4 特征清单应为 10 项");
    assert.strictEqual(df.effHpDiff, undefined, "不应修改入参对象");
    assert.strictEqual(dOut.myHandMaxSpendableNextTurn, 5, "nextMana=5 时 [1,3,4,6] 最大可花费为 5");
    assert.strictEqual(dOut.myHandPlayableNextTurn, 3, "nextMana=5 时费用<=5 的手牌（1,3,4）应为 3 张");
    assert.strictEqual(dOut.cardAdvantageDiff, (6 + 3) - (4 + 2), "cardAdvantageDiff 公式");
    assert.strictEqual(dOut.deckRemainingDiff, 20 - 24, "deckRemainingDiff 公式");
    assert.strictEqual(dOut.__isCoin, 1, "isCoin=true 应映射为 __isCoin=1");
    const ownedKeys = [...DERIVED_FEATURE_KEYS, ...V4_FEATURE_KEYS, "__isCoin"];
    for (const k of ownedKeys) assert(Number.isFinite(dOut[k]), `派生特征 ${k} 应为有限数值`);
    const dSparse = withDerivedFeatures({});
    for (const k of ownedKeys) assert(Number.isFinite(dSparse[k]), `空入参派生键 ${k} 应兜底为有限值`);
    assert.strictEqual(dSparse.myHandPlayableNextTurn, 0, "缺手牌费用时 myHandPlayableNextTurn 兜底 0");

    // 1) 单种子推理 + 5 种子均值一致性（对象与数组输入等价、种子间独立、极端值有界）。
    const objFeatures = {};
    bundle.featureKeys.forEach((k, i) => { objFeatures[k] = (i % 7) - 3; });
    const seeds = bundle.models.map((_, i) => predictSingleModel(objFeatures, i, bundle));
    for (const s of seeds) assert(s !== null && s > 0 && s < 1, "单种子输出应为 (0,1) 概率");
    for (let i = 1; i < seeds.length; i++) assert(seeds[i] !== seeds[0], "不同随机种子权重应产生不同概率");
    const mean = predictResMlp(objFeatures, bundle);
    const arrMean = predictResMlp(bundle.featureKeys.map((k) => objFeatures[k]), bundle);
    const refMean = seeds.reduce((a, b) => a + b, 0) / seeds.length;
    assert(Math.abs(mean - refMean) < 1e-12 && Math.abs(arrMean - mean) < 1e-15, "5 种子均值应与单种子均值一致且数组/对象输入等价");
    const extreme = Array.from({ length: 75 }, (_, i) => (i % 2 === 0 ? 1e9 : -1e9));
    const pExtreme = predictResMlp(extreme, bundle);
    assert(pExtreme !== null && pExtreme > 0 && pExtreme < 1, "极端特征应先经 StandardScaler 再 clip 到 [-8, 8]");

    // 2) 默认 75 维 LGB/CAT/MLP 单模概率与 Logit 融合公式、遥测口径。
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
    const refMix = (f, w = bundle.blendWeights) => {
      const f75 = withDerivedFeatures(f);
      const pLgb = predictModel(f75, lgb75);
      const pCat = predictModel(f75, cat);
      const pMlp = predictResMlp(f75, bundle);
      return logitMix75(pLgb, pCat, pMlp, w);
    };
    const f75Base = withDerivedFeatures(features);
    const pLgb = predictModel(f75Base, lgb75);
    const pCat = predictModel(f75Base, cat);
    const pMlp = predictResMlp(f75Base, bundle);
    for (const [name, v] of [["LGB75", pLgb], ["CAT75", pCat], ["MLP75", pMlp]]) {
      assert(v !== null && v > 0 && v < 1, `${name} 单模概率应在 (0,1) 内`);
    }
    resetGbdtStats();
    const blended = predictWinRate(features);
    assert(blended !== null && Math.abs(blended - refMix(features)) < 1e-12, `默认 75 维 Logit 三模融合概率错误：${blended}`);
    assert(Math.abs(blended - expectedFallback) > 1e-4, "75 维三模融合结果应与回退两模结果有区分度");
    const st = getGbdtStats();
    assert(st.calls === 1 && st.lastWinRate === Number(blended.toFixed(4)), "三模融合遥测口径保持不变");
    for (const f of [{ manaMax: 3, myHandCount: 6 }, {}]) {
      const p = predictWinRate(f);
      assert(Number.isFinite(p) && Math.abs(p - refMix(f)) < 1e-12, "缺字段时 75 维三模融合仍应按公式计算");
    }

    // 3) 自定义有效 blendWeights 生效；非法 blendWeights / ResMLP 缺失或损坏 → 回退 v3+sim17。
    const customW = { lgb: 0.5, cat: 0.25, mlp: 0.25, bias: -0.05 };
    const customResPath = path.join(dir, "custom-resmlp.json");
    fs.writeFileSync(customResPath, JSON.stringify({ ...bundle, blendWeights: customW }), "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, customResPath) - refMix(features, customW)) < 1e-12, "自定义 75 维 blendWeights 未生效");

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

    const badWPath = path.join(dir, "bad-logit-weight.json");
    fs.writeFileSync(badWPath, JSON.stringify({ ...bundle, blendWeights: { lgb: 0.3, cat: 0.3, mlp: 0.4 } }), "utf8");
    assert(loadResMlpModel(badWPath) === null, "logit 模式缺少 bias 的 blendWeights 必须判为无效");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badWPath) - expectedFallback) < 1e-12, "非法 blendWeights 应回退两模");

    // 4) CAT / LGB75 缺失、损坏或非 75 维时回退 v3+sim17；sim 再缺失回退纯 v3。
    const missingTree = path.join(dir, "missing-tree.json");
    const badTreeJson = path.join(dir, "bad-tree.json");
    fs.writeFileSync(badTreeJson, "{broken json", "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, missingTree) - expectedFallback) < 1e-12, "CAT75 缺失应回退两模");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, badTreeJson) - expectedFallback) < 1e-12, "CAT75 损坏应回退两模");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, CAT_MODEL_PATH, missingTree) - expectedFallback) < 1e-12, "LGB75 缺失应回退两模");
    const non75Path = path.join(dir, "non-75-tree.json");
    fs.writeFileSync(non75Path, JSON.stringify({ ...cat, featureKeys: cat.featureKeys.slice(0, 65) }), "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, non75Path) - expectedFallback) < 1e-12, "非 75 维 CAT 不应触发 75 维融合");

    const missingSim = path.join(dir, "missing-sim.json");
    const pureV3 = predictWinRate(features, DEFAULT_MODEL_PATH, missingSim, missingRes);
    assert(pureV3 === pV3, "回退路径中 ResMLP 与 sim 均缺失时应回退纯 v3");
    assert.strictEqual(predictWinRate(null), null, "features 为空应返回 null");

    console.log(`  [PASS] 75 维 Logit 三模融合: p_lgb=${pLgb.toFixed(6)} p_cat=${pCat.toFixed(6)} p_mlp=${pMlp.toFixed(6)} p_blend=${blended.toFixed(6)}（v4特征/单模/融合/回退均通过）`);
  } finally {
    resetGbdtStats();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
