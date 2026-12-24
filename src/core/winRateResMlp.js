"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_RESMLP_PATH = path.join(__dirname, "../../assets/resmlp_ensemble_model.json");
const MODEL_COUNT = 5;
const LN_EPS = 1e-5;
const modelCache = new Map();
const validatedBundles = new WeakSet();

const isVec = (v, n) => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x));
const isMat = (m, r, c) => Array.isArray(m) && m.length === r && m.every((row) => isVec(row, c));

function isValidBlendWeights(bw) {
  if (!bw) return false;
  const ws = [Number(bw.v3), Number(bw.sim17), Number(bw.mlp)];
  return ws.every((w) => Number.isFinite(w) && w >= 0 && w <= 1) && ws[0] + ws[1] + ws[2] > 0;
}

function isValidLogitBlendWeights(lbw) {
  if (!lbw) return false;
  return [lbw.hgb, lbw.lgb, lbw.mlp, lbw.bias].every((w) => typeof w === "number" && Number.isFinite(w));
}

function isValidLogit75BlendWeights(bw) {
  if (!bw) return false;
  return [bw.lgb, bw.cat, bw.mlp, bw.bias].every((w) => typeof w === "number" && Number.isFinite(w));
}

function isValidLogit85BlendWeights(bw) {
  if (!bw) return false;
  return [bw.xgb, bw.lgb, bw.mlp, bw.bias].every((w) => typeof w === "number" && Number.isFinite(w));
}

function isValidBlock(m, p, h) {
  return isVec(m[p + "0.weight"], h) && isVec(m[p + "0.bias"], h)
    && isMat(m[p + "3.weight"], h, h) && isVec(m[p + "3.bias"], h)
    && isVec(m[p + "4.weight"], h) && isVec(m[p + "4.bias"], h)
    && isMat(m[p + "7.weight"], h, h) && isVec(m[p + "7.bias"], h);
}

function isValidWeights(m, h, dim) {
  return !!m
    && isMat(m["stem.0.weight"], h, dim) && isVec(m["stem.0.bias"], h)
    && isVec(m["stem.1.weight"], h) && isVec(m["stem.1.bias"], h)
    && isValidBlock(m, "r1.block.", h) && isValidBlock(m, "r2.block.", h)
    && isMat(m["head.weight"], 1, h) && isVec(m["head.bias"], 1);
}

function isValidBundle(raw) {
  const dim = raw && Array.isArray(raw.featureKeys) ? raw.featureKeys.length : 0;
  return dim > 0
    && isVec(raw.scalerMean, dim) && isVec(raw.scalerScale, dim)
    && raw.scalerScale.every((s) => s > 0)
    && Number.isInteger(raw.hidden) && raw.hidden > 0
    && Array.isArray(raw.models) && raw.models.length === MODEL_COUNT
    && (raw.blendMode === "logit"
      ? (isValidLogit75BlendWeights(raw.blendWeights) || isValidLogit85BlendWeights(raw.blendWeights))
      : (isValidBlendWeights(raw.blendWeights) || isValidLogitBlendWeights(raw.logitBlendWeights)))
    && raw.models.every((m) => isValidWeights(m, raw.hidden, dim));
}

/** 加载并缓存校验后的 5 种子 ResMLP 权重；缺失/损坏/结构不符时返回 null。 */
function loadResMlpModel(modelPath = DEFAULT_RESMLP_PATH) {
  const key = path.resolve(modelPath || DEFAULT_RESMLP_PATH);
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

function linear(x, w, b) {
  const out = new Array(w.length);
  for (let r = 0; r < w.length; r++) {
    const row = w[r];
    let s = b[r];
    for (let c = 0; c < x.length; c++) s += row[c] * x[c];
    out[r] = s;
  }
  return out;
}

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
  const invStd = 1 / Math.sqrt(variance / n + LN_EPS);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = (x[i] - mean) * invStd * w[i] + b[i];
  return out;
}

const siluVec = (x) => x.map((v) => v / (1 + Math.exp(-v)));

/** ResBlock: x + Linear(SiLU(LayerNorm(Linear(SiLU(LayerNorm(x)))))) */
function resBlock(x, m, prefix) {
  let h = siluVec(layerNorm(x, m[prefix + "0.weight"], m[prefix + "0.bias"]));
  h = linear(h, m[prefix + "3.weight"], m[prefix + "3.bias"]);
  h = siluVec(layerNorm(h, m[prefix + "4.weight"], m[prefix + "4.bias"]));
  h = linear(h, m[prefix + "7.weight"], m[prefix + "7.bias"]);
  return x.map((v, i) => v + h[i]);
}

/** [slog1p 可选] + StandardScaler + clip(-8, 8)；缺失/非数值原始特征按 0 处理，保证前向有限。 */
function scaleFeatures(features, bundle) {
  const keys = bundle.featureKeys;
  const dim = keys.length;
  const isArr = Array.isArray(features);
  const slog = bundle.preprocess === "slog1p";
  const out = new Array(dim);
  for (let i = 0; i < dim; i++) {
    const raw = features == null ? undefined : isArr ? features[i] : features[keys[i]];
    const n = raw === null || raw === undefined || raw === "" ? 0 : Number(raw);
    const v = Number.isFinite(n) ? n : 0;
    const x = slog ? Math.sign(v) * Math.log1p(Math.abs(v)) : v;
    const scaled = (x - bundle.scalerMean[i]) / bundle.scalerScale[i];
    out[i] = Math.max(-8, Math.min(8, scaled));
  }
  return out;
}

function forwardScaled(m, xScaled) {
  let h = siluVec(layerNorm(linear(xScaled, m["stem.0.weight"], m["stem.0.bias"]), m["stem.1.weight"], m["stem.1.bias"]));
  h = resBlock(h, m, "r1.block.");
  h = resBlock(h, m, "r2.block.");
  const logit = linear(h, m["head.weight"], m["head.bias"])[0];
  const p = 1 / (1 + Math.exp(-logit));
  return Number.isFinite(p) ? p : null;
}

/** 单个种子模型推理；modelIndex 为 0..4。 */
function predictSingleModel(features, modelIndex, bundle = loadResMlpModel()) {
  if (!bundle || !features || !Number.isInteger(modelIndex) || modelIndex < 0 || modelIndex >= bundle.models.length) return null;
  if (!validatedBundles.has(bundle)) {
    if (!isValidBundle(bundle)) return null;
    validatedBundles.add(bundle);
  }
  return forwardScaled(bundle.models[modelIndex], scaleFeatures(features, bundle));
}

/** 5 个种子模型 sigmoid 概率均值；bundle 可传已加载对象或 JSON 路径。 */
function predictResMlp(features, bundle = loadResMlpModel()) {
  const model = typeof bundle === "string" ? loadResMlpModel(bundle) : bundle;
  if (!model || !features || !Array.isArray(model.models)) return null;
  if (!validatedBundles.has(model)) {
    if (!isValidBundle(model)) return null;
    validatedBundles.add(model);
  }
  const xScaled = scaleFeatures(features, model);
  let sum = 0;
  for (let i = 0; i < model.models.length; i++) {
    const p = forwardScaled(model.models[i], xScaled);
    if (p === null) return null;
    sum += p;
  }
  const mean = sum / model.models.length;
  return Number.isFinite(mean) ? mean : null;
}

module.exports = {
  DEFAULT_RESMLP_PATH,
  loadResMlpModel,
  isValidBlendWeights,
  isValidLogitBlendWeights,
  isValidLogit75BlendWeights,
  isValidLogit85BlendWeights,
  predictSingleModel,
  predictResMlp,
};
