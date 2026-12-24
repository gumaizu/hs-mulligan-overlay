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
  XGB85_MODEL_PATH,
  LGB85_MODEL_PATH,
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
  CROSS85_FEATURE_KEYS,
  withDerivedFeatures,
} = require("../../../src/core/winRateFeatures");

const logit = (p) => Math.log(p / (1 - p));
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const logitMix85 = (pXgb, pLgb, pMlp, w) =>
  sigmoid(w.xgb * logit(pXgb) + w.lgb * logit(pLgb) + w.mlp * logit(pMlp) + w.bias);
const logitMix75 = (pLgb, pCat, pMlp, w) =>
  sigmoid(w.lgb * logit(pLgb) + w.cat * logit(pCat) + w.mlp * logit(pMlp) + w.bias);

// 独立参考前向：用于精确验证 slog1p 预处理 + StandardScaler + clip 后的 5 种子推理。
function refLinear(x, w, b) {
  return w.map((row, r) => row.reduce((s, v, c) => s + v * x[c], b[r]));
}
function refLn(x, w, b) {
  const mean = x.reduce((a, v) => a + v, 0) / x.length;
  const variance = x.reduce((a, v) => a + (v - mean) ** 2, 0) / x.length;
  return x.map((v, i) => (v - mean) / Math.sqrt(variance + 1e-5) * w[i] + b[i]);
}
const refSilu = (x) => x.map((v) => v / (1 + Math.exp(-v)));
function refBlock(x, m, p) {
  let h = refSilu(refLn(x, m[p + "0.weight"], m[p + "0.bias"]));
  h = refLinear(h, m[p + "3.weight"], m[p + "3.bias"]);
  h = refSilu(refLn(h, m[p + "4.weight"], m[p + "4.bias"]));
  h = refLinear(h, m[p + "7.weight"], m[p + "7.bias"]);
  return x.map((v, i) => v + h[i]);
}
function refMlpSeed(features, m, bundle) {
  const x = bundle.featureKeys.map((k, i) => {
    const raw = Array.isArray(features) ? features[i] : features[k];
    const n = raw === null || raw === undefined || raw === "" ? 0 : Number(raw);
    const v = Number.isFinite(n) ? n : 0;
    const u = bundle.preprocess === "slog1p" ? Math.sign(v) * Math.log1p(Math.abs(v)) : v;
    return Math.max(-8, Math.min(8, (u - bundle.scalerMean[i]) / bundle.scalerScale[i]));
  });
  let h = refSilu(refLn(refLinear(x, m["stem.0.weight"], m["stem.0.bias"]), m["stem.1.weight"], m["stem.1.bias"]));
  h = refBlock(h, m, "r1.block.");
  h = refBlock(h, m, "r2.block.");
  return sigmoid(refLinear(h, m["head.weight"], m["head.bias"])[0]);
}

/** 构造结构合法的微型 ResMLP，用于在无 75d 权重副本时验证 75d 回退分支。 */
function makeTinyBundle(featureKeys, blendWeights, seedBase) {
  const h = 4;
  const vec = (n, s) => Array.from({ length: n }, (_, i) => Math.sin(s * 13.7 + i * 1.3) * 0.25);
  const mat = (r, c, s) => Array.from({ length: r }, (_, i) => vec(c, s + i * 0.71));
  const block = (p, s) => ({
    [p + "0.weight"]: vec(h, s), [p + "0.bias"]: vec(h, s + 1),
    [p + "3.weight"]: mat(h, h, s + 2), [p + "3.bias"]: vec(h, s + 3),
    [p + "4.weight"]: vec(h, s + 4), [p + "4.bias"]: vec(h, s + 5),
    [p + "7.weight"]: mat(h, h, s + 6), [p + "7.bias"]: vec(h, s + 7),
  });
  const dim = featureKeys.length;
  const models = [0, 1, 2, 3, 4].map((k) => {
    const s = seedBase + k * 100;
    return {
      "stem.0.weight": mat(h, dim, s), "stem.0.bias": vec(h, s + 1),
      "stem.1.weight": vec(h, s + 2), "stem.1.bias": vec(h, s + 3),
      ...block("r1.block.", s + 10), ...block("r2.block.", s + 20),
      "head.weight": mat(1, h, s + 30), "head.bias": vec(1, s + 31),
    };
  });
  return {
    featureKeys, scalerMean: vec(dim, seedBase).map((v) => v * 0.1),
    scalerScale: vec(dim, seedBase + 7).map((v) => 1 + Math.abs(v)),
    hidden: h, blendMode: "logit", blendWeights, models,
  };
}

/** 179. 85 维 ResMLP 三模非负 Logit 融合（XGB/LGB/ResMLP + slog1p）、交叉特征、75d 回退与缺失回退（TCN 默认优先路径由 180 节覆盖）。 */
module.exports = async function testResMlpBlend() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-resmlp85-blend-"));
  try {
    // 第 11 参数指向不存在的 TCN：本节专测 85d ResMLP 路径，避免默认 TCN 优先分支抢先命中。
    const noTcn = path.join(dir, "no-tcn.json");
    const baseArgs = [DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, undefined, undefined, noTcn];
    const bundle = loadResMlpModel(RES_MLP_MODEL_PATH);
    const xgb = loadGbdtModel(XGB85_MODEL_PATH);
    const lgb85 = loadGbdtModel(LGB85_MODEL_PATH);
    const lgb75 = loadGbdtModel(LGB75_MODEL_PATH);
    const cat75 = loadGbdtModel(CAT_MODEL_PATH);
    const v3 = loadGbdtModel(DEFAULT_MODEL_PATH);
    const sim = loadGbdtModel(SIM_MODEL_PATH);
    assert(bundle && bundle.hidden === 128 && bundle.models.length === 5, "ResMLP 资产应为 hidden=128 的 5 模型");
    assert(bundle.blendMode === "logit" && bundle.preprocess === "slog1p" && bundle.featureKeys.length === 85,
      "ResMLP 应为 85 维、preprocess=slog1p 且 blendMode=logit");
    assert(xgb && xgb.featureKeys.length === 85 && lgb85 && lgb85.featureKeys.length === 85, "XGB85 与 LGB85 应为 85 维");
    assert.deepStrictEqual(bundle.featureKeys, xgb.featureKeys, "ResMLP 与 XGB85 featureKeys 应一致");
    assert.deepStrictEqual(bundle.featureKeys, lgb85.featureKeys, "ResMLP 与 LGB85 featureKeys 应一致");
    for (const k of CROSS85_FEATURE_KEYS) assert(bundle.featureKeys.includes(k), `85 维模型应包含交叉特征 ${k}`);

    // 0) 10 个 85d 交叉特征公式校验（不改入参、缺失兜底有限值、t_norm 截断）。
    assert.strictEqual(CROSS85_FEATURE_KEYS.length, 10, "85d 交叉特征清单应为 10 项");
    const df = {
      turn: 4, myHp: 12, myArmor: 2, oppHp: 20, oppArmor: 0,
      manaMax: 5, overload: 1, myBoardAtk: 8, myBoardHp: 10, myBoardCount: 3,
      oppBoardAtk: 5, oppBoardHp: 12, oppBoardCount: 2,
      myHandCount: 6, myDeckCount: 20, oppHandCount: 4, oppDeckCount: 24,
      myHandCosts: [1, 3, 4, 6], myHandBoardClearCount: 2, myHandHealOrArmorCount: 3,
      effectiveBoardAttackDiff: 4, stickyMinionDiff: -2,
    };
    const snapshot = JSON.stringify(df);
    const d = withDerivedFeatures(df);
    const tNorm = 4 / 10;
    const near = (a, b) => assert(Math.abs(a - b) < 1e-12, `交叉特征不符：${a} vs ${b}`);
    assert.strictEqual(JSON.stringify(df), snapshot, "不应修改入参对象");
    assert.strictEqual(d.effHpDiff, (12 + 2) - 20, "effHpDiff 基础校验");
    near(d.turnXboardPowerDiff, d.boardPowerDiff / (tNorm + 0.5));
    near(d.turnXeffHpDiff, d.effHpDiff * tNorm);
    near(d.turnXcardAdv, d.cardAdv * tNorm);
    near(d.hpBalanceRatio, d.effHpDiff / (Math.abs(d.effHpDiff) + 30));
    near(d.manaSpendRatioNext, d.myHandMaxSpendableNextTurn / Math.max(5 + 1, 1));
    near(d.lethalPressureDiff, (d.boardAtkDiff + 4) * 0.5);
    near(d.tempoPerHand, d.boardPowerDiff / Math.max(6 + 4, 1));
    near(d.stickyXboard, -2 * Math.sign(d.boardPowerDiff));
    near(d.clearVsOppBoard, 2 * Math.max(2, 0));
    near(d.healVsLowHp, 3 * Math.max(20 - 12, 0) / 20);
    near(withDerivedFeatures({ ...df, turn: 50, myHp: 30 }).turnXboardPowerDiff, d.boardPowerDiff / (2 + 0.5));
    assert(Number.isFinite(withDerivedFeatures({ turn: 0 }).turnXboardPowerDiff), "turn=0 经 clamp 后应有限");
    const dSparse = withDerivedFeatures({});
    for (const k of [...DERIVED_FEATURE_KEYS, ...V4_FEATURE_KEYS, ...CROSS85_FEATURE_KEYS, "__isCoin"]) {
      assert(Number.isFinite(dSparse[k]), `空入参派生键 ${k} 应兜底为有限值`);
    }

    // 1) slog1p 预处理 + 单种子/5 种子均值与独立参考前向一致。
    const objFeatures = {};
    bundle.featureKeys.forEach((k, i) => { objFeatures[k] = ((i % 11) - 5) * (i % 3 === 0 ? 100 : 1.5); });
    for (let i = 0; i < 5; i++) {
      const p = predictSingleModel(objFeatures, i, bundle);
      assert(p !== null && p > 0 && p < 1, "单种子输出应为 (0,1) 概率");
      assert(Math.abs(p - refMlpSeed(objFeatures, bundle.models[i], bundle)) < 1e-12, "slog1p 单种子前向与参考不符");
    }
    const refMean = bundle.models.reduce((s, m) => s + refMlpSeed(objFeatures, m, bundle), 0) / 5;
    const mean = predictResMlp(objFeatures, bundle);
    const arrMean = predictResMlp(bundle.featureKeys.map((k) => objFeatures[k]), bundle);
    assert(Math.abs(mean - refMean) < 1e-12 && Math.abs(arrMean - mean) < 1e-15, "slog1p 5 种子均值应与参考一致");
    const noSlog = predictResMlp(objFeatures, { ...bundle, preprocess: undefined });
    assert(Math.abs(noSlog - mean) > 1e-6, "开启 slog1p 应与不做 slog1p 的原始输入结果不同");
    const pExtreme = predictResMlp(Array.from({ length: 85 }, (_, i) => (i % 2 ? -1e9 : 1e9)), bundle);
    assert(pExtreme !== null && pExtreme > 0 && pExtreme < 1, "slog1p 后极端值仍应经 clip 保证有界");

    // 2) 默认 85 维 XGB/LGB/MLP 单模概率、Logit 融合公式与遥测口径。
    const features = {
      turn: 7, manaMax: 6, manaCur: 5, overload: 0, myHp: 24, myArmor: 2, oppHp: 19, oppArmor: 0,
      myBoardAtk: 7, myBoardCount: 3, myBoardHp: 11, myDeckCount: 21, myHandCostSum: 12,
      myHandCosts: [2, 3, 4, 6, 1], myHandBoardClearCount: 1, myHandHealOrArmorCount: 1,
      effectiveBoardAttackDiff: 6, stickyMinionDiff: 3,
      myDivineShieldCount: 1, myHandAvgCost: 3.4, myHandCount: 5, myTauntCount: 1,
      oppBoardAtk: 5, oppBoardCount: 2, oppBoardHp: 8, oppDeckCount: 19,
      oppDivineShieldCount: 0, oppHandCount: 4, oppTauntCount: 1, myPlayableCount: 4,
    };
    const pV3 = predictModel(features, v3);
    const pSim = predictModel(features, sim);
    const wSim = Number(sim.blendWeight);
    const expectedFallback = (1 - wSim) * pV3 + wSim * pSim;
    const refMix85 = (f, w = bundle.blendWeights) => {
      const f85 = withDerivedFeatures(f);
      return logitMix85(predictModel(f85, xgb), predictModel(f85, lgb85), predictResMlp(f85, bundle), w);
    };
    const f85Base = withDerivedFeatures(features);
    const pXgb = predictModel(f85Base, xgb);
    const pLgb = predictModel(f85Base, lgb85);
    const pMlp = predictResMlp(f85Base, bundle);
    for (const [name, v] of [["XGB85", pXgb], ["LGB85", pLgb], ["MLP85", pMlp]]) {
      assert(v !== null && v > 0 && v < 1, `${name} 单模概率应在 (0,1) 内`);
    }
    resetGbdtStats();
    const blended = predictWinRate(features, ...baseArgs);
    assert(blended !== null && Math.abs(blended - refMix85(features)) < 1e-12, `默认 85 维 Logit 融合概率错误：${blended}`);
    assert(Math.abs(blended - expectedFallback) > 1e-4, "85 维三模融合结果应与回退两模结果有区分度");
    const st = getGbdtStats();
    assert(st.calls === 1 && st.lastWinRate === Number(blended.toFixed(4)), "三模融合遥测口径保持不变");
    for (const f of [{ manaMax: 3, myHandCount: 6 }, {}]) {
      const p = predictWinRate(f, ...baseArgs);
      assert(Number.isFinite(p) && Math.abs(p - refMix85(f)) < 1e-12, "缺字段时 85 维三模仍应按公式融合");
    }

    // 3) 自定义 85d blendWeights；非法权重 / ResMLP 缺失或损坏 → 回退 v3+sim17。
    const customW = { xgb: 0.5, lgb: 0.2, mlp: 0.3, bias: -0.05 };
    const customResPath = path.join(dir, "custom-resmlp.json");
    fs.writeFileSync(customResPath, JSON.stringify({ ...bundle, blendWeights: customW }), "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, customResPath, undefined, undefined, undefined, undefined, undefined, undefined, noTcn) - refMix85(features, customW)) < 1e-12,
      "自定义 85 维 blendWeights 未生效");

    const missingRes = path.join(dir, "missing-resmlp.json");
    assert.strictEqual(loadResMlpModel(missingRes), null, "缺失文件应返回 null");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, missingRes, undefined, undefined, undefined, undefined, undefined, undefined, noTcn) - expectedFallback) < 1e-12, "ResMLP 缺失应回退两模");
    const badJsonPath = path.join(dir, "bad-resmlp.json");
    fs.writeFileSync(badJsonPath, "{broken json", "utf8");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badJsonPath, undefined, undefined, undefined, undefined, undefined, undefined, noTcn) - expectedFallback) < 1e-12, "ResMLP 损坏应回退两模");
    const badWPath = path.join(dir, "bad-85-weight.json");
    fs.writeFileSync(badWPath, JSON.stringify({ ...bundle, blendWeights: { xgb: 0.5, lgb: 0.5, mlp: 0.2 } }), "utf8");
    assert(loadResMlpModel(badWPath) === null, "85d logit 模式缺少 bias 的 blendWeights 必须判为无效");
    assert(Math.abs(predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, badWPath, undefined, undefined, undefined, undefined, undefined, undefined, noTcn) - expectedFallback) < 1e-12, "非法 85d blendWeights 应回退两模");

    // 4) 85d XGB/LGB 缺失、损坏、非 85 维时回退 75d（若 ResMLP 也是 75d）或 v3+sim17。
    const missingTree = path.join(dir, "missing-tree.json");
    const badTreeJson = path.join(dir, "bad-tree.json");
    fs.writeFileSync(badTreeJson, "{broken json", "utf8");
    const non85Path = path.join(dir, "non-85-tree.json");
    fs.writeFileSync(non85Path, JSON.stringify({ ...xgb, featureKeys: xgb.featureKeys.slice(0, 75) }), "utf8");
    for (const [label, xp, lp] of [
      ["XGB85 缺失", missingTree, undefined], ["XGB85 损坏", badTreeJson, undefined], ["XGB85 非85维", non85Path, undefined],
      ["LGB85 缺失", undefined, missingTree], ["LGB85 损坏", undefined, badTreeJson],
    ]) {
      const p = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, xp, lp, noTcn);
      assert(Math.abs(p - expectedFallback) < 1e-12, `${label} 且 ResMLP 为 85d 时应回退 v3+sim17`);
    }

    const bw75 = { lgb: 0.4, cat: 0.3, mlp: 0.3, bias: 0.01 };
    const res75Path = path.join(dir, "tiny-75-resmlp.json");
    const tiny75 = makeTinyBundle(lgb75.featureKeys, bw75, 7);
    fs.writeFileSync(res75Path, JSON.stringify(tiny75), "utf8");
    const loaded75 = loadResMlpModel(res75Path);
    assert(loaded75, "75d {lgb,cat,mlp,bias} 结构的 ResMLP 应继续通过校验");
    const f75 = withDerivedFeatures(features);
    const expected75 = logitMix75(predictModel(f75, lgb75), predictModel(f75, cat75), predictResMlp(f75, loaded75), bw75);
    const pVia75 = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, res75Path, undefined, undefined, undefined, undefined, missingTree, undefined, noTcn);
    assert(Math.abs(pVia75 - expected75) < 1e-12, "XGB85 缺失且提供 75d ResMLP 时应回退 75d 三模融合");

    const missingSim = path.join(dir, "missing-sim.json");
    assert.strictEqual(predictWinRate(features, DEFAULT_MODEL_PATH, missingSim, missingRes, undefined, undefined, undefined, undefined, undefined, undefined, noTcn), pV3, "回退末端 ResMLP 与 sim 均缺失时应回退纯 v3");
    assert.strictEqual(predictWinRate(null), null, "features 为空应返回 null");

    console.log(`  [PASS] 85 维 Logit 三模融合: p_xgb=${pXgb.toFixed(6)} p_lgb=${pLgb.toFixed(6)} p_mlp=${pMlp.toFixed(6)} p_blend=${blended.toFixed(6)}（slog1p/交叉特征/75d回退/缺失回退均通过）`);
  } finally {
    resetGbdtStats();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
