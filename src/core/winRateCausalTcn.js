"use strict";

/**
 * 85 维 5-Fold Causal-TCN-64 纯 JS 推理（零依赖、零 Electron）。
 * 前向：slog1p → (x-mean)/std → clamp(-8,8) → inpLinear(85→64) → 逐帧 LayerNorm(1e-5)
 *   → GELU(erf) → 4 个残差块[左补零 (k-1)*d、Conv1d(k=3,d=1/2/4/8)、逐帧 LayerNorm、GELU]
 *   → headLinear(64→1) → sigmoid；5 个 fold 各自输出概率后取算术平均（prob_mean）。
 * 感受野 = 1 + (3-1)*(1+2+4+8) = 31 帧，因此按 gameKey 只保留最近 31 帧原始特征。
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_TCN_PATH = path.join(__dirname, "../../assets/tcn_85_64_ensemble.json");
const CHANNELS = 64;
const KERNEL = 3;
const DIM = 85;
const SEQ_LEN = 31;
const CLIP = 8;
const LN_EPS = 1e-5;
const MODEL_COUNT = 5;
const MAX_GAME_KEYS = 8;
const modelCache = new Map();
const validatedBundles = new WeakSet();
const stepBuffers = new Map();

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isVec = (v, n) => Array.isArray(v) && v.length === n && v.every(isNum);
const isMat = (m, r, c) => Array.isArray(m) && m.length === r && m.every((row) => isVec(row, c));

function isValidLogitTcnBlendWeights(bw) {
  return !!bw && [bw.xgb, bw.lgb, bw.tcn, bw.bias].every(isNum);
}

function isValidBlock(b, dilation, kernelSize) {
  return !!b
    && b.dilation === dilation
    && b.kernelSize === kernelSize
    && Array.isArray(b.convW)
    && b.convW.length === CHANNELS
    && b.convW.every((o) => isMat(o, CHANNELS, KERNEL))
    && isVec(b.convB, CHANNELS)
    && isVec(b.normW, CHANNELS)
    && isVec(b.normB, CHANNELS);
}

function isValidModel(m, dilations, kernelSize) {
  return !!m
    && isVec(m.mean, DIM)
    && isVec(m.std, DIM)
    && m.std.every((s) => s > 0)
    && isMat(m.inpLinearW, CHANNELS, DIM)
    && isVec(m.inpLinearB, CHANNELS)
    && isVec(m.inpNormW, CHANNELS)
    && isVec(m.inpNormB, CHANNELS)
    && Array.isArray(m.blocks)
    && m.blocks.length === dilations.length
    && m.blocks.every((b, i) => isValidBlock(b, dilations[i], kernelSize))
    && isMat(m.headW, 1, CHANNELS)
    && isVec(m.headB, 1);
}

function isValidBundle(raw) {
  return !!raw
    && raw.schema === "causal_tcn_85_64_v1"
    && raw.channels === CHANNELS
    && raw.kernelSize === KERNEL
    && raw.activation === "gelu_exact_erf"
    && raw.norm === "layernorm_eps_1e-5_per_frame"
    && raw.preprocess === "slog1p"
    && raw.seedAgg === "prob_mean"
    && raw.blendMode === "logit"
    && isValidLogitTcnBlendWeights(raw.blendWeights)
    && Array.isArray(raw.dilations)
    && raw.dilations.length > 0
    && raw.dilations.every((d) => Number.isInteger(d) && d > 0)
    && Array.isArray(raw.featureKeys)
    && raw.featureKeys.length === DIM
    && raw.featureKeys.every((k) => typeof k === "string" && k.length > 0)
    && Array.isArray(raw.models)
    && raw.models.length === MODEL_COUNT
    && raw.models.every((m) => isValidModel(m, raw.dilations, KERNEL));
}

/** 加载并缓存校验后的 Causal-TCN 权重包；缺失/损坏/结构不符时返回 null。 */
function loadCausalTcnModel(modelPath = DEFAULT_TCN_PATH) {
  const key = path.resolve(modelPath || DEFAULT_TCN_PATH);
  if (modelCache.has(key)) return modelCache.get(key);
  let bundle = null;
  try {
    const raw = JSON.parse(fs.readFileSync(key, "utf8"));
    if (isValidBundle(raw)) {
      bundle = raw;
      validatedBundles.add(bundle);
    }
  } catch {
    bundle = null;
  }
  modelCache.set(key, bundle);
  return bundle;
}

function resolveBundle(model) {
  const bundle = model === undefined || typeof model === "string" ? loadCausalTcnModel(model) : model;
  if (!bundle) return null;
  if (!validatedBundles.has(bundle)) {
    if (!isValidBundle(bundle)) return null;
    validatedBundles.add(bundle);
  }
  return bundle;
}

/** erf 用 Abramowitz-Stegun 7.1.26（最大误差 ~1.5e-7），足够 1e-4 自检。 */
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return sign * y;
}

const gelu = (z) => 0.5 * z * (1 + erf(z * Math.SQRT1_2));

function layerNorm(x, w, b) {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i] - mean;
    variance += d * d;
  }
  const inv = 1 / Math.sqrt(variance / n + LN_EPS);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = (x[i] - mean) * inv * w[i] + b[i];
  return out;
}

const toNum = (raw) => {
  if (raw === null || raw === undefined || raw === "") return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
};

/** 取一帧 85 维原始特征（数组按位取，对象按 featureKeys 取；缺失/非数值兜底 0）。 */
function frameVector(frame, keys) {
  const vec = new Array(DIM);
  const isArr = Array.isArray(frame);
  for (let i = 0; i < DIM; i++) {
    const raw = frame === null || frame === undefined ? undefined : isArr ? frame[i] : frame[keys[i]];
    vec[i] = toNum(raw);
  }
  return vec;
}

/** 单个 fold 的全序列前向：输入 T×85 原始数值帧，返回 T 个 sigmoid 概率。 */
function forwardSeed(frames, m) {
  const T = frames.length;
  let h = new Array(T);
  for (let t = 0; t < T; t++) {
    const fr = frames[t];
    const x = new Array(DIM);
    for (let i = 0; i < DIM; i++) {
      const v = fr[i];
      const u = Math.sign(v) * Math.log1p(Math.abs(v));
      const s = (u - m.mean[i]) / m.std[i];
      x[i] = s < -CLIP ? -CLIP : s > CLIP ? CLIP : s;
    }
    const z = new Array(CHANNELS);
    for (let r = 0; r < CHANNELS; r++) {
      const row = m.inpLinearW[r];
      let s = m.inpLinearB[r];
      for (let c = 0; c < DIM; c++) s += row[c] * x[c];
      z[r] = s;
    }
    h[t] = layerNorm(z, m.inpNormW, m.inpNormB).map(gelu);
  }
  for (let bi = 0; bi < m.blocks.length; bi++) {
    const blk = m.blocks[bi];
    const d = blk.dilation;
    const pad = (KERNEL - 1) * d;
    const next = new Array(T);
    for (let t = 0; t < T; t++) {
      const z = blk.convB.slice();
      for (let j = 0; j < KERNEL; j++) {
        const src = t - pad + j * d;
        if (src < 0) continue;
        const hv = h[src];
        for (let o = 0; o < CHANNELS; o++) {
          const w = blk.convW[o];
          let s = 0;
          for (let i = 0; i < CHANNELS; i++) s += w[i][j] * hv[i];
          z[o] += s;
        }
      }
      const y = layerNorm(z, blk.normW, blk.normB);
      const base = h[t];
      const out = new Array(CHANNELS);
      for (let o = 0; o < CHANNELS; o++) out[o] = base[o] + gelu(y[o]);
      next[t] = out;
    }
    h = next;
  }
  const hw = m.headW[0];
  const hb = m.headB[0];
  const probs = new Array(T);
  for (let t = 0; t < T; t++) {
    let s = hb;
    const hv = h[t];
    for (let c = 0; c < CHANNELS; c++) s += hw[c] * hv[c];
    probs[t] = 1 / (1 + Math.exp(-s));
  }
  return probs;
}

/**
 * 无状态全序列前向：rawFrames85 为 T 帧原始特征（数组或按 featureKeys 的对象），
 * 返回长度 T 的概率数组（5 个 fold 概率均值）；空序列/非法模型返回 null。
 */
function predictCausalTcnSequence(rawFrames, model = DEFAULT_TCN_PATH) {
  const bundle = resolveBundle(model);
  if (!bundle || !Array.isArray(rawFrames) || rawFrames.length === 0) return null;
  const keys = bundle.featureKeys;
  const frames = rawFrames.map((f) => frameVector(f, keys));
  const T = frames.length;
  const sum = new Array(T).fill(0);
  for (let k = 0; k < bundle.models.length; k++) {
    const probs = forwardSeed(frames, bundle.models[k]);
    for (let t = 0; t < T; t++) {
      if (!Number.isFinite(probs[t])) return null;
      sum[t] += probs[t];
    }
  }
  return sum.map((v) => v / bundle.models.length);
}

/** 清空单个 gameKey 的帧缓冲；不传或传空则清空全部。 */
function clearStepBuffer(gameKey) {
  if (gameKey === undefined || gameKey === null || String(gameKey) === "") stepBuffers.clear();
  else stepBuffers.delete(String(gameKey));
}

/**
 * 单步推理：按 gameKey 维护最近 31 帧原始 85 维缓冲并返回当前帧概率。
 * - gameKey 缺失：按单帧退化推理（不读写缓冲、不串局）；
 * - reset=true：先清空该局缓冲（无 gameKey 则清空全部），再处理当前帧；
 * - 换局由不同 gameKey 天然隔离，缓冲 Map 超过 8 局时淘汰最久未用的一局。
 */
function predictCausalTcnStep(features85, opts = {}, model = DEFAULT_TCN_PATH) {
  const bundle = resolveBundle(model);
  if (!bundle) return null;
  const { gameKey, reset } = opts || {};
  const hasKey = gameKey !== undefined && gameKey !== null && String(gameKey) !== "";
  const key = hasKey ? String(gameKey) : "";
  if (reset) clearStepBuffer(key);
  if (!features85) return null;
  const frame = frameVector(features85, bundle.featureKeys);
  if (!hasKey) {
    const probs = predictCausalTcnSequence([frame], bundle);
    return probs ? probs[0] : null;
  }
  let buf = stepBuffers.get(key);
  if (buf) stepBuffers.delete(key);
  else buf = [];
  buf.push(frame);
  if (buf.length > SEQ_LEN) buf.splice(0, buf.length - SEQ_LEN);
  stepBuffers.set(key, buf);
  while (stepBuffers.size > MAX_GAME_KEYS) stepBuffers.delete(stepBuffers.keys().next().value);
  const probs = predictCausalTcnSequence(buf, bundle);
  return probs ? probs[probs.length - 1] : null;
}

module.exports = {
  DEFAULT_TCN_PATH,
  SEQ_LEN,
  loadCausalTcnModel,
  isValidLogitTcnBlendWeights,
  predictCausalTcnSequence,
  predictCausalTcnStep,
  clearStepBuffer,
};
