"use strict";

const fs = require("fs");
const path = require("path");
const {
  DEFAULT_RESMLP_PATH,
  loadResMlpModel,
  predictResMlp,
  isValidBlendWeights,
  isValidLogitBlendWeights,
  isValidLogit75BlendWeights,
  isValidLogit85BlendWeights,
} = require("./winRateResMlp");
const { withDerivedFeatures } = require("./winRateFeatures");

const DEFAULT_MODEL_PATH = path.join(__dirname, "../../assets/v3_gbdt_model.json");
const SIM_MODEL_PATH = path.join(__dirname, "../../assets/sim_prior_gbdt_model.json");
const RES_MLP_MODEL_PATH = DEFAULT_RESMLP_PATH;
const HGB_MODEL_PATH = path.join(__dirname, "../../assets/hgb_65_model.json");
const LGB_MODEL_PATH = path.join(__dirname, "../../assets/lgb_65_model.json");
const CAT_MODEL_PATH = path.join(__dirname, "../../assets/cat_75_model.json");
const LGB75_MODEL_PATH = path.join(__dirname, "../../assets/lgb_75_model.json");
const XGB85_MODEL_PATH = path.join(__dirname, "../../assets/xgb_85_model.json");
const LGB85_MODEL_PATH = path.join(__dirname, "../../assets/lgb_85_model.json");
const modelCache = new Map();
let gbdtStats = { calls: 0, lastWinRate: null, best: null, hold: null };

function loadGbdtModel(modelPath = DEFAULT_MODEL_PATH) {
  const key = path.resolve(modelPath || DEFAULT_MODEL_PATH);
  if (modelCache.has(key)) return modelCache.get(key);
  let model = null;
  try {
    const raw = JSON.parse(fs.readFileSync(key, "utf8"));
    if (raw && Array.isArray(raw.trees) && Array.isArray(raw.featureKeys)) {
      model = raw;
    }
  } catch {
    model = null;
  }
  modelCache.set(key, model);
  return model;
}

/** 单模型纯推理：对象或数组特征均可，缺失/非数值特征走树内 missing 分支。 */
function predictModel(features, model) {
  if (!model || !features) return null;

  const keys = model.featureKeys;
  const isArr = Array.isArray(features);
  const vec = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const raw = isArr ? features[i] : features[keys[i]];
    if (raw === null || raw === undefined || raw === "") {
      vec[i] = NaN;
    } else {
      const n = Number(raw);
      vec[i] = Number.isFinite(n) ? n : NaN;
    }
  }

  let logit = Number.isFinite(model.baselineLogit) ? model.baselineLogit : 0;
  const trees = model.trees;
  for (let t = 0; t < trees.length; t++) {
    const tree = trees[t];
    let idx = 0;
    while (idx >= 0 && idx < tree.length) {
      const node = tree[idx];
      if (node.length === 1) {
        logit += node[0];
        break;
      }
      const v = vec[node[0]];
      const goLeft = Number.isNaN(v) ? node[4] === 1 : v <= node[1];
      idx = goLeft ? node[2] : node[3];
    }
  }

  const p = 1 / (1 + Math.exp(-logit));
  return Number.isFinite(p) ? p : null;
}

const isGbdt65 = (m) => !!(m && Array.isArray(m.featureKeys) && m.featureKeys.length === 65);
const isGbdt75 = (m) => !!(m && Array.isArray(m.featureKeys) && m.featureKeys.length === 75);
const isGbdt85 = (m) => !!(m && Array.isArray(m.featureKeys) && m.featureKeys.length === 85);
const logit = (p) => {
  const c = Math.min(1 - 1e-9, Math.max(1e-9, p));
  return Math.log(c / (1 - c));
};

/**
 * 线上胜率：优先 xgb85 / lgb85 / resmlp85 三模 Logit 融合（preprocess="slog1p"）；
 * 缺失/异常平滑回退 75d → 65d → v3+sim17+旧 ResMLP → v3+sim17 → 纯 v3。
 */
function predictWinRate(
  features,
  modelPath = DEFAULT_MODEL_PATH,
  simModelPath = SIM_MODEL_PATH,
  resMlpModelPath = RES_MLP_MODEL_PATH,
  hgbModelPath = HGB_MODEL_PATH,
  lgbModelPath = LGB_MODEL_PATH,
  catModelPath = CAT_MODEL_PATH,
  lgb75ModelPath = LGB75_MODEL_PATH,
  xgb85ModelPath = XGB85_MODEL_PATH,
  lgb85ModelPath = LGB85_MODEL_PATH
) {
  const model = loadGbdtModel(modelPath);
  if (!model || !features) return null;
  const pV3 = predictModel(features, model);
  if (pV3 === null) return null;

  const resModel = loadResMlpModel(resMlpModelPath);
  let p = null;
  if (resModel && resModel.blendMode === "logit" && resModel.featureKeys.length === 85
    && isValidLogit85BlendWeights(resModel.blendWeights)) {
    const xgb85 = loadGbdtModel(xgb85ModelPath);
    const lgb85 = loadGbdtModel(lgb85ModelPath);
    if (isGbdt85(xgb85) && isGbdt85(lgb85)) {
      const f85 = withDerivedFeatures(features);
      const pXgb = predictModel(f85, xgb85);
      const pLgb = predictModel(f85, lgb85);
      const pMlp = predictResMlp(f85, resModel);
      if (pXgb !== null && pLgb !== null && pMlp !== null) {
        const w = resModel.blendWeights;
        const z = w.xgb * logit(pXgb) + w.lgb * logit(pLgb) + w.mlp * logit(pMlp) + w.bias;
        const lp = 1 / (1 + Math.exp(-z));
        if (Number.isFinite(lp)) p = lp;
      }
    }
  }

  if (p === null && resModel && resModel.blendMode === "logit" && resModel.featureKeys.length === 75
    && isValidLogit75BlendWeights(resModel.blendWeights)) {
    const cat = loadGbdtModel(catModelPath);
    const lgb75 = loadGbdtModel(lgb75ModelPath);
    if (isGbdt75(cat) && isGbdt75(lgb75)) {
      const f75 = withDerivedFeatures(features);
      const pCat = predictModel(f75, cat);
      const pLgb = predictModel(f75, lgb75);
      const pMlp = predictResMlp(f75, resModel);
      if (pCat !== null && pLgb !== null && pMlp !== null) {
        const w = resModel.blendWeights;
        const z = w.lgb * logit(pLgb) + w.cat * logit(pCat) + w.mlp * logit(pMlp) + w.bias;
        const lp = 1 / (1 + Math.exp(-z));
        if (Number.isFinite(lp)) p = lp;
      }
    }
  }

  if (p === null) {
    const hgb = loadGbdtModel(hgbModelPath);
    const lgb = loadGbdtModel(lgbModelPath);
    const lw = resModel ? resModel.logitBlendWeights : null;
    if (isGbdt65(hgb) && isGbdt65(lgb)
      && resModel && resModel.featureKeys.length === 65 && isValidLogitBlendWeights(lw)) {
      const f65 = withDerivedFeatures(features);
      const pHgb = predictModel(f65, hgb);
      const pLgb = predictModel(f65, lgb);
      const pMlp = predictResMlp(f65, resModel);
      if (pHgb !== null && pLgb !== null && pMlp !== null) {
        const z = lw.hgb * logit(pHgb) + lw.lgb * logit(pLgb) + lw.mlp * logit(pMlp) + lw.bias;
        const lp = 1 / (1 + Math.exp(-z));
        if (Number.isFinite(lp)) p = lp;
      }
    }
  }

  if (p === null) {
    p = pV3;
    let usedResMlp = false;
    const sim = loadGbdtModel(simModelPath);
    const w = sim ? Number(sim.blendWeight) : NaN;
    const pSim = sim ? predictModel(features, sim) : null;
    const resW = resModel ? resModel.blendWeights : null;
    if (resModel && isValidBlendWeights(resW) && pSim !== null) {
      const pMlp = predictResMlp(features, resModel);
      if (pMlp !== null) {
        p = resW.v3 * pV3 + resW.sim17 * pSim + resW.mlp * pMlp;
        usedResMlp = true;
      }
    }
    if (!usedResMlp && pSim !== null && Number.isFinite(w) && w >= 0 && w <= 1) {
      p = (1 - w) * pV3 + w * pSim;
    }
  }

  if (!Number.isFinite(p)) return null;
  gbdtStats.calls += 1;
  gbdtStats.lastWinRate = Number(p.toFixed(4));
  return p;
}

function getGbdtStats() {
  return { ...gbdtStats };
}

function resetGbdtStats() {
  gbdtStats = { calls: 0, lastWinRate: null, best: null, hold: null };
}

/** 记录本回合推演的空过基准 / 最优路线胜率（遥测读 getGbdtStats().best/hold）。 */
function recordGbdtRoute({ best, hold } = {}) {
  const r4 = (v) => (Number.isFinite(v) ? Number(v.toFixed(4)) : null);
  if (best !== undefined) gbdtStats.best = r4(best);
  if (hold !== undefined) gbdtStats.hold = r4(hold);
}

module.exports = {
  DEFAULT_MODEL_PATH,
  SIM_MODEL_PATH,
  RES_MLP_MODEL_PATH,
  HGB_MODEL_PATH,
  LGB_MODEL_PATH,
  CAT_MODEL_PATH,
  LGB75_MODEL_PATH,
  XGB85_MODEL_PATH,
  LGB85_MODEL_PATH,
  loadGbdtModel,
  predictModel,
  predictWinRate,
  getGbdtStats,
  resetGbdtStats,
  recordGbdtRoute,
};
