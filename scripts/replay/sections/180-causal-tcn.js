"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const {
  DEFAULT_MODEL_PATH,
  SIM_MODEL_PATH,
  RES_MLP_MODEL_PATH,
  XGB85_MODEL_PATH,
  LGB85_MODEL_PATH,
  TCN85_MODEL_PATH,
  loadGbdtModel,
  predictModel,
  predictWinRate,
  getGbdtStats,
  resetGbdtStats,
} = require("../../../src/core/winRateGbdt");
const {
  SEQ_LEN,
  loadCausalTcnModel,
  predictCausalTcnSequence,
  predictCausalTcnStep,
  clearStepBuffer,
} = require("../../../src/core/winRateCausalTcn");
const { loadResMlpModel, predictResMlp } = require("../../../src/core/winRateResMlp");
const { withDerivedFeatures } = require("../../../src/core/winRateFeatures");

const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const logit = (p) => Math.log(p / (1 - p));

// 独立参考前向：erf 用 Numerical Recipes 近似（与被测模块的 A-S 7.1.26 不同源），验证结构而非自证。
function refErf(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const erfc = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? 1 - erfc : erfc - 1;
}
const refGelu = (z) => 0.5 * z * (1 + refErf(z / Math.SQRT2));
function refLinear(x, w, b) {
  return w.map((row, r) => row.reduce((s, v, c) => s + v * x[c], b[r]));
}
function refLn(x, w, b) {
  const mean = x.reduce((a, v) => a + v, 0) / x.length;
  const variance = x.reduce((a, v) => a + (v - mean) ** 2, 0) / x.length;
  return x.map((v, i) => ((v - mean) / Math.sqrt(variance + 1e-5)) * w[i] + b[i]);
}
function refSeed(frames, m) {
  let h = frames.map((fr) => {
    const x = fr.map((v, i) => {
      const u = Math.sign(v) * Math.log1p(Math.abs(v));
      return Math.max(-8, Math.min(8, (u - m.mean[i]) / m.std[i]));
    });
    return refLn(refLinear(x, m.inpLinearW, m.inpLinearB), m.inpNormW, m.inpNormB).map(refGelu);
  });
  for (const blk of m.blocks) {
    const d = blk.dilation;
    const pad = (blk.kernelSize - 1) * d;
    h = h.map((_, t) => {
      const z = blk.convB.slice();
      for (let j = 0; j < blk.kernelSize; j++) {
        const src = t - pad + j * d;
        if (src < 0) continue;
        for (let o = 0; o < 64; o++) {
          for (let i = 0; i < 64; i++) z[o] += blk.convW[o][i][j] * h[src][i];
        }
      }
      const y = refLn(z, blk.normW, blk.normB).map(refGelu);
      return h[t].map((v, i) => v + y[i]);
    });
  }
  return h.map((hv) => sigmoid(hv.reduce((s, v, c) => s + v * m.headW[0][c], m.headB[0])));
}
function refTcn(frames, bundle) {
  const toVec = (f) => (Array.isArray(f) ? f : bundle.featureKeys.map((k) => {
    const n = f && f[k] !== null && f[k] !== undefined && f[k] !== "" ? Number(f[k]) : 0;
    return Number.isFinite(n) ? n : 0;
  }));
  const per = bundle.models.map((m) => refSeed(frames.map(toVec), m));
  return per[0].map((_, t) => per.reduce((s, p) => s + p[t], 0) / per.length);
}
const mixTcn = (pX, pL, pT, w) => sigmoid(w.xgb * logit(pX) + w.lgb * logit(pL) + w.tcn * logit(pT) + w.bias);

/** 180. 85 维 Causal-TCN-64：selfTest 精度、因果性、31 帧缓冲/reset/换局隔离、三模 Logit 融合与缺失回退。 */
module.exports = async function testCausalTcn() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-causal-tcn-"));
  try {
    const bundle = loadCausalTcnModel(TCN85_MODEL_PATH);
    const xgb = loadGbdtModel(XGB85_MODEL_PATH);
    const lgb85 = loadGbdtModel(LGB85_MODEL_PATH);
    const resModel = loadResMlpModel(RES_MLP_MODEL_PATH);
    const v3 = loadGbdtModel(DEFAULT_MODEL_PATH);
    const sim = loadGbdtModel(SIM_MODEL_PATH);
    assert(bundle && bundle.schema === "causal_tcn_85_64_v1" && bundle.channels === 64, "TCN 资产 schema/channels 不符");
    assert(bundle.models.length === 5 && bundle.seedAgg === "prob_mean" && bundle.preprocess === "slog1p", "TCN 应为 5-fold prob_mean + slog1p");
    assert.deepStrictEqual(bundle.dilations, [1, 2, 4, 8], "TCN 膨胀系数应为 [1,2,4,8]");
    assert(bundle.kernelSize === 3 && bundle.blendMode === "logit", "TCN kernelSize/blendMode 不符");
    assert.strictEqual(SEQ_LEN, 31, "感受野缓冲长度应为 31");
    assert(bundle.models.every((m) => m.blocks.length === 4), "每个 fold 应含 4 个残差块");
    assert.deepStrictEqual(bundle.featureKeys, xgb.featureKeys, "TCN 与 XGB85 featureKeys 应逐位一致");
    assert.deepStrictEqual(bundle.featureKeys, lgb85.featureKeys, "TCN 与 LGB85 featureKeys 应逐位一致");

    // 0) selfTest：5 帧真实序列输出与模型自带期望概率最大误差 < 1e-4，且与独立参考前向一致。
    const st = bundle.selfTest;
    const stProbs = predictCausalTcnSequence(st.rawFrames, bundle);
    assert(Array.isArray(stProbs) && stProbs.length === st.expectedProbs.length, "selfTest 输出长度不符");
    const maxErr = Math.max(...stProbs.map((p, i) => Math.abs(p - st.expectedProbs[i])));
    assert(maxErr < 1e-4, `selfTest 最大误差 ${maxErr} 应 < 1e-4`);
    const refSt = refTcn(st.rawFrames, bundle);
    const refErr = Math.max(...stProbs.map((p, i) => Math.abs(p - refSt[i])));
    assert(refErr < 1e-6, `模块前向与独立参考前向偏差 ${refErr} 过大`);
    const objFrame = {};
    bundle.featureKeys.forEach((k, i) => { objFrame[k] = st.rawFrames[0][i]; });
    assert(Math.abs(predictCausalTcnSequence([objFrame], bundle)[0] - refSt[0]) < 1e-6, "对象帧与数组帧推理应一致");
    const sparse = predictCausalTcnSequence([{}], bundle);
    assert(sparse && sparse[0] > 0 && sparse[0] < 1, "空对象帧应按缺失兜底 0 输出有限概率");
    assert.strictEqual(predictCausalTcnSequence([], bundle), null, "空序列应返回 null");

    // 1) 单步推理逐帧推进：第 t 步输出应等于整段序列的第 t 帧（因果对齐）。
    clearStepBuffer();
    st.rawFrames.forEach((f, i) => {
      const p = predictCausalTcnStep(f, { gameKey: "selftest" }, bundle);
      assert(Math.abs(p - st.expectedProbs[i]) < 1e-4, `单步第 ${i} 帧概率应等于 selfTest 期望值`);
    });

    // 2) 因果性：改动未来帧不改变过去帧概率；改动第 4 帧起应影响第 4 帧及以后。
    const base = st.rawFrames.concat(st.rawFrames.slice(0, 3));
    const mutated = base.map((f) => f.slice());
    for (let t = 4; t < mutated.length; t++) mutated[t] = mutated[t].map((v, i) => v + (i % 3 === 0 ? 25 : -7));
    const pBase = predictCausalTcnSequence(base, bundle);
    const pMut = predictCausalTcnSequence(mutated, bundle);
    for (let t = 0; t < 4; t++) {
      assert(Math.abs(pBase[t] - pMut[t]) < 1e-12, `因果性破坏：未来帧改动影响了第 ${t} 帧`);
    }
    assert(Math.abs(pBase[4] - pMut[4]) > 1e-6, "第 4 帧自身改动应影响第 4 帧输出");
    assert(Math.abs(pBase[7] - pMut[7]) > 1e-6, "历史改动应影响后续帧输出");

    // 3) reset 清空缓冲、换局隔离、缺失 gameKey 单帧退化且不读写缓冲。
    clearStepBuffer();
    const fa = base[0], fb = base[1], fc = base[5];
    predictCausalTcnStep(fa, { gameKey: "g1" }, bundle);
    predictCausalTcnStep(fb, { gameKey: "g1" }, bundle);
    const singleC = predictCausalTcnSequence([fc], bundle)[0];
    const afterReset = predictCausalTcnStep(fc, { gameKey: "g1", reset: true }, bundle);
    assert(Math.abs(afterReset - singleC) < 1e-12, "reset 后应清空历史按单帧推理");
    const g2First = predictCausalTcnStep(fb, { gameKey: "g2" }, bundle);
    assert(Math.abs(g2First - predictCausalTcnSequence([fb], bundle)[0]) < 1e-12, "换局首帧不应混入上一局历史");
    const g1Second = predictCausalTcnStep(fa, { gameKey: "g1" }, bundle);
    assert(Math.abs(g1Second - predictCausalTcnSequence([fc, fa], bundle)[1]) < 1e-12, "g1 缓冲不应被 g2 污染");
    const noKey = predictCausalTcnStep(fb, {}, bundle);
    assert(Math.abs(noKey - predictCausalTcnSequence([fb], bundle)[0]) < 1e-12, "缺失 gameKey 应按单帧退化推理");
    const g1Third = predictCausalTcnStep(fa, { gameKey: "g1" }, bundle);
    assert(Math.abs(g1Third - predictCausalTcnSequence([fc, fa, fa], bundle)[2]) < 1e-12, "缺失 gameKey 调用不应污染已有缓冲");
    assert.strictEqual(predictCausalTcnStep(null, { gameKey: "g1", reset: true }, bundle), null, "仅 reset 无特征时应返回 null");
    const afterNullReset = predictCausalTcnStep(fb, { gameKey: "g1" }, bundle);
    assert(Math.abs(afterNullReset - predictCausalTcnSequence([fb], bundle)[0]) < 1e-12, "仅 reset 调用也应清空该局缓冲");

    // 4) 31 帧上限：连续 35 帧只保留最近 31 帧。
    clearStepBuffer("g3");
    const longFrames = Array.from({ length: 35 }, (_, i) => base[i % base.length]);
    let lastLong = null;
    for (const f of longFrames) lastLong = predictCausalTcnStep(f, { gameKey: "g3" }, bundle);
    const capped = predictCausalTcnSequence(longFrames.slice(-SEQ_LEN), bundle);
    assert(Math.abs(lastLong - capped[capped.length - 1]) < 1e-12, "超过 31 帧应只保留最近 31 帧");

    // 5) 默认三模 Logit 融合：xgb85 / lgb85 / tcn85 + JSON 内 blendWeights。
    const features = {
      turn: 7, manaMax: 6, manaCur: 5, overload: 0, myHp: 24, myArmor: 2, oppHp: 19, oppArmor: 0,
      myBoardAtk: 7, myBoardCount: 3, myBoardHp: 11, myDeckCount: 21, myHandCostSum: 12,
      myHandCosts: [2, 3, 4, 6, 1], myHandBoardClearCount: 1, myHandHealOrArmorCount: 1,
      effectiveBoardAttackDiff: 6, stickyMinionDiff: 3,
      myDivineShieldCount: 1, myHandAvgCost: 3.4, myHandCount: 5, myTauntCount: 1,
      oppBoardAtk: 5, oppBoardCount: 2, oppBoardHp: 8, oppDeckCount: 19,
      oppDivineShieldCount: 0, oppHandCount: 4, oppTauntCount: 1, myPlayableCount: 4,
    };
    const f85 = withDerivedFeatures(features);
    const pXgb = predictModel(f85, xgb);
    const pLgb = predictModel(f85, lgb85);
    const pTcn = predictCausalTcnSequence([f85], bundle)[0];
    assert(Math.abs(pTcn - refTcn([f85], bundle)[0]) < 1e-6, "单帧 TCN 与独立参考不一致");
    const w = bundle.blendWeights;
    assert(w.xgb === 0.228 && w.lgb === 0.144 && w.tcn === 0.622 && w.bias === -0.0095, "TCN 融合权重应与模型 JSON 一致");
    clearStepBuffer();
    resetGbdtStats();
    const blended = predictWinRate(features);
    const expected = mixTcn(pXgb, pLgb, pTcn, w);
    assert(blended !== null && Math.abs(blended - expected) < 1e-12, `默认 TCN 三模融合概率错误：${blended} vs ${expected}`);
    const stt = getGbdtStats();
    assert(stt.calls === 1 && stt.lastWinRate === Number(blended.toFixed(4)), "TCN 融合遥测口径应保持不变");
    const pMlp = predictResMlp(f85, resModel);
    const wRes = resModel.blendWeights;
    const old85 = sigmoid(wRes.xgb * logit(pXgb) + wRes.lgb * logit(pLgb) + wRes.mlp * logit(pMlp) + wRes.bias);
    assert(Math.abs(blended - old85) > 1e-4, "TCN 三模融合应与旧 85d ResMLP 融合有区分度");

    // 6) predictWinRate 传入稳定 gameKey：按局累积序列；{ gameKey, reset } 透传清空。
    const features2 = { ...features, turn: 9, manaMax: 8, myHp: 18, oppHp: 14, myBoardAtk: 11, oppBoardAtk: 7 };
    const f85b = withDerivedFeatures(features2);
    const p1 = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, undefined, undefined, undefined, "live-1");
    const p2 = predictWinRate(features2, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, undefined, undefined, undefined, "live-1");
    const pX2 = predictModel(f85b, xgb), pL2 = predictModel(f85b, lgb85);
    const exp2 = mixTcn(pX2, pL2, refTcn([f85, f85b], bundle)[1], w);
    assert(Math.abs(p1 - expected) < 1e-12 && Math.abs(p2 - exp2) < 1e-6, "predictWinRate 传入稳定 gameKey 应按两帧序列推理");
    const p2Reset = predictWinRate(features2, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { gameKey: "live-1", reset: true });
    const expReset = mixTcn(pX2, pL2, refTcn([f85b], bundle)[0], w);
    assert(Math.abs(p2Reset - expReset) < 1e-6, "predictWinRate 应透传 { gameKey, reset } 清空该局缓冲");

    // 7) 自定义 blendWeights 生效；TCN 缺失/损坏/权重非法/特征顺序不一致 → 平滑回退旧 85d ResMLP 融合。
    const customW = { xgb: 0.3, lgb: 0.2, tcn: 0.5, bias: 0.01 };
    const customPath = path.join(dir, "custom-tcn.json");
    fs.writeFileSync(customPath, JSON.stringify({ ...bundle, blendWeights: customW }), "utf8");
    const viaCustom = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, undefined, undefined, customPath);
    assert(Math.abs(viaCustom - mixTcn(pXgb, pLgb, pTcn, customW)) < 1e-12, "自定义 TCN blendWeights 未生效");

    const missingTcn = path.join(dir, "missing-tcn.json");
    const badTcn = path.join(dir, "bad-tcn.json");
    fs.writeFileSync(badTcn, "{broken json", "utf8");
    const badWPath = path.join(dir, "bad-tcn-weight.json");
    const badW = { ...bundle, blendWeights: { xgb: 0.228, lgb: 0.144, tcn: 0.622 } };
    fs.writeFileSync(badWPath, JSON.stringify(badW), "utf8");
    const swapped = bundle.featureKeys.slice();
    swapped[0] = bundle.featureKeys[1];
    swapped[1] = bundle.featureKeys[0];
    const mismatchPath = path.join(dir, "mismatch-tcn.json");
    fs.writeFileSync(mismatchPath, JSON.stringify({ ...bundle, featureKeys: swapped }), "utf8");
    const badSchemaPath = path.join(dir, "bad-schema-tcn.json");
    fs.writeFileSync(badSchemaPath, JSON.stringify({ ...bundle, channels: 32 }), "utf8");
    assert.strictEqual(loadCausalTcnModel(missingTcn), null, "缺失 TCN 文件应返回 null");
    assert.strictEqual(loadCausalTcnModel(badTcn), null, "损坏 TCN 文件应返回 null");
    assert.strictEqual(loadCausalTcnModel(badWPath), null, "缺少 bias 的 TCN blendWeights 应判无效");
    assert.strictEqual(loadCausalTcnModel(badSchemaPath), null, "channels 不符的 TCN 应判无效");
    for (const [label, tp] of [["缺失", missingTcn], ["损坏", badTcn], ["权重非法", badWPath], ["特征顺序不一致", mismatchPath], ["schema 非法", badSchemaPath]]) {
      const p = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, undefined, undefined, tp);
      assert(Math.abs(p - old85) < 1e-12, `TCN ${label} 时应回退旧 85d ResMLP 融合`);
    }
    const missingXgb = path.join(dir, "missing-xgb.json");
    const pNoXgb = predictWinRate(features, DEFAULT_MODEL_PATH, SIM_MODEL_PATH, RES_MLP_MODEL_PATH, undefined, undefined, undefined, undefined, missingXgb);
    const expectedFallback = (1 - Number(sim.blendWeight)) * predictModel(features, v3) + Number(sim.blendWeight) * predictModel(features, sim);
    assert(Math.abs(pNoXgb - expectedFallback) < 1e-12, "XGB85 缺失时 TCN 三模不成立，应沿用旧回退链落到 v3+sim17");
    assert.strictEqual(predictCausalTcnStep(features, { gameKey: "x" }, missingTcn), null, "TCN 模型缺失时单步推理应返回 null");
    assert.strictEqual(predictWinRate(null), null, "features 为空应返回 null");

    console.log(`  [PASS] Causal-TCN-64: selfTest maxErr=${maxErr.toExponential(2)} p_xgb=${pXgb.toFixed(6)} p_lgb=${pLgb.toFixed(6)} p_tcn=${pTcn.toFixed(6)} p_blend=${blended.toFixed(6)}（因果性/31帧缓冲/reset/换局/回退均通过）`);
  } finally {
    clearStepBuffer();
    resetGbdtStats();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
