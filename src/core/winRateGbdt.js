"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_MODEL_PATH = path.join(__dirname, "../../assets/v3_gbdt_model.json");
const modelCache = new Map();
let gbdtStats = { calls: 0, lastWinRate: null };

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

function predictWinRate(features, modelPath = DEFAULT_MODEL_PATH) {
  const model = loadGbdtModel(modelPath);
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
  if (!Number.isFinite(p)) return null;
  gbdtStats.calls += 1;
  gbdtStats.lastWinRate = Number(p.toFixed(4));
  return p;
}

function getGbdtStats() {
  return { ...gbdtStats };
}

function resetGbdtStats() {
  gbdtStats = { calls: 0, lastWinRate: null };
}

module.exports = {
  DEFAULT_MODEL_PATH,
  loadGbdtModel,
  predictWinRate,
  getGbdtStats,
  resetGbdtStats,
};
