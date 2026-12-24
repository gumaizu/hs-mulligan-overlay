"use strict";

const fs = require("fs");
const path = require("path");
const { DEFAULT_RESMLP_PATH, loadResMlpModel, predictResMlp } = require("./winRateResMlp");

const DEFAULT_MODEL_PATH = path.join(__dirname, "../../assets/v3_gbdt_model.json");
const SIM_MODEL_PATH = path.join(__dirname, "../../assets/sim_prior_gbdt_model.json");
const RES_MLP_MODEL_PATH = DEFAULT_RESMLP_PATH;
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

/**
 * 线上胜率：ResMLP 有效时按 blendWeights 融合 v3/sim17/mlp；
 * ResMLP 缺失或异常时回退现有 (v3 + sim17) 两模，sim 再缺失则回退纯 v3。
 */
function predictWinRate(features, modelPath = DEFAULT_MODEL_PATH, simModelPath = SIM_MODEL_PATH, resMlpModelPath = RES_MLP_MODEL_PATH) {
  const model = loadGbdtModel(modelPath);
  if (!model || !features) return null;
  const pV3 = predictModel(features, model);
  if (pV3 === null) return null;

  let p = pV3;
  let usedResMlp = false;
  const sim = loadGbdtModel(simModelPath);
  const w = sim ? Number(sim.blendWeight) : NaN;
  const pSim = sim ? predictModel(features, sim) : null;
  const resModel = loadResMlpModel(resMlpModelPath);
  const resW = resModel ? resModel.blendWeights : null;
  if (resModel && resW && pSim !== null) {
    const pMlp = predictResMlp(features, resModel);
    if (pMlp !== null) {
      p = resW.v3 * pV3 + resW.sim17 * pSim + resW.mlp * pMlp;
      usedResMlp = true;
    }
  }
  if (!usedResMlp && pSim !== null && Number.isFinite(w) && w >= 0 && w <= 1) {
    p = (1 - w) * pV3 + w * pSim;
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
  loadGbdtModel,
  predictModel,
  predictWinRate,
  getGbdtStats,
  resetGbdtStats,
  recordGbdtRoute,
};
