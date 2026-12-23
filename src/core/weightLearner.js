"use strict";

/**
 * D80：纯 JS Pairwise 逻辑回归学习器（零第三方依赖）。
 *
 * 样本来自 `preferenceCollector`：`{winnerFeatures, loserFeatures, speed, weight}`。
 * 对每条 `winner > loser` 沿特征差方向做一步梯度更新，学的是**偏好系数**
 * （`prefFace` / `prefBoard` / `prefHold` / `prefMana` / `prefPresence`，默认 1.0 = 中性），
 * 由 `turnScoring` / `turnOrderRules` 乘到对应打分成份上。
 *
 * 三道防学歪护栏（缺一不可）：
 *   ① L2 回拉：`w += lr * (g * diff - l2 * (w - default))`，样本少时天然靠回默认；
 *   ② 硬限幅：所有系数严格夹在默认值的 `[0.65×, 1.35×]`；
 *   ③ 8:2 留出闸门：新权重在 20% 校验集上的一致率**严格高于**旧权重才允许落盘。
 */

const { DEFAULT_BUCKET, bucketOf, defaultBuckets, saveWeightsWithBackup, getStore } = require("./weightStore");

const FEATURES = ["face", "board", "hold", "mana", "presence"];
const PREF_KEY = {
  face: "prefFace",
  board: "prefBoard",
  hold: "prefHold",
  mana: "prefMana",
  presence: "prefPresence",
};
/** 除 5 个偏好系数外，D81 的 2 层反推折算系数同样受硬限幅保护（不参与梯度，只夹紧）。 */
const GUARDED_KEYS = ["simCounterRisk", "simAoeFear"];
const CLAMP_LOW = 0.65;
const CLAMP_HIGH = 1.35;
const MIN_SAMPLES = 12;
const HOLDOUT_RATIO = 0.2;
const EPOCHS = 240;
const LEARNING_RATE = 0.35;
const L2 = 0.03;

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function clamp(v, low, high) {
  return Math.min(high, Math.max(low, v));
}

function featureVector(obj) {
  const src = obj || {};
  const out = {};
  for (const key of FEATURES) out[key] = num(src[key], 0);
  return out;
}

function diffOf(sample) {
  const win = featureVector(sample && sample.winnerFeatures);
  const lose = featureVector(sample && sample.loserFeatures);
  const out = {};
  for (const key of FEATURES) out[key] = win[key] - lose[key];
  return out;
}

function hasSignal(sample) {
  if (!sample || !sample.winnerFeatures || !sample.loserFeatures) return false;
  const d = diffOf(sample);
  return FEATURES.some((k) => Math.abs(d[k]) > 1e-9);
}

function dot(w, diff) {
  let sum = 0;
  for (const key of FEATURES) sum += num(w[PREF_KEY[key]], 1) * diff[key];
  return sum;
}

function sigmoid(z) {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

/** 硬限幅：相对默认值的 [0.65×, 1.35×]。 */
function clampWeights(weights, defaults = DEFAULT_BUCKET) {
  const out = { ...weights };
  for (const key of FEATURES) {
    const k = PREF_KEY[key];
    const base = num(defaults[k], 1) || 1;
    out[k] = clamp(num(weights[k], base), base * CLAMP_LOW, base * CLAMP_HIGH);
  }
  for (const k of GUARDED_KEYS) {
    const base = num(defaults[k], 1) || 1;
    out[k] = clamp(num(weights[k], base), base * CLAMP_LOW, base * CLAMP_HIGH);
  }
  return out;
}

/** 一批样本里「与玩家决策一致」的比例（sigmoid > 0.5 即判对）。 */
function consistency(samples, weights) {
  const list = Array.isArray(samples) ? samples : [];
  if (!list.length) return 0;
  let hit = 0;
  for (const s of list) if (sigmoid(dot(weights, diffOf(s))) > 0.5) hit += 1;
  return Math.round((hit / list.length) * 1000) / 1000;
}

/** 单桶训练：返回夹紧后的新权重（不落盘）。 */
function trainBucket(samples, defaults = DEFAULT_BUCKET, { epochs = EPOCHS, lr = LEARNING_RATE, l2 = L2 } = {}) {
  const list = Array.isArray(samples) ? samples : [];
  const w = { ...defaults };
  for (const key of FEATURES) {
    const k = PREF_KEY[key];
    w[k] = num(defaults[k], 1) || 1;
  }
  if (!list.length) return clampWeights(w, defaults);
  for (let epoch = 0; epoch < epochs; epoch += 1) {
    for (const s of list) {
      const diff = diffOf(s);
      const p = sigmoid(dot(w, diff));
      const g = (1 - p) * num(s && s.weight, 1);
      for (const key of FEATURES) {
        const k = PREF_KEY[key];
        const base = num(defaults[k], 1) || 1;
        w[k] = num(w[k], base) + lr * (g * diff[key] - l2 * (num(w[k], base) - base));
      }
    }
  }
  return clampWeights(w, defaults);
}

/** 确定性 8:2 切分（同一份样本每次结果一致，便于复现）。 */
function splitHoldout(samples, ratio = HOLDOUT_RATIO) {
  const list = Array.isArray(samples) ? samples : [];
  const holdout = [];
  const train = [];
  const step = Math.max(2, Math.round(1 / Math.max(0.05, ratio)));
  list.forEach((s, i) => (i % step === 0 ? holdout : train).push(s));
  if (!holdout.length && list.length) holdout.push(list[list.length - 1]);
  if (!train.length && list.length > 1) train.push(list[0]);
  return { train, holdout };
}

/**
 * 训练 + 闸门判定。返回 `{accepted, reason, buckets, rates}`，不落盘。
 * 只有 `accepted === true` 才允许调用 `saveWeightsWithBackup`。
 */
function learn({ samples = [], current = null, minSamples = MIN_SAMPLES } = {}) {
  const list = (Array.isArray(samples) ? samples : []).filter(
    (s) => s && s.winnerFeatures && s.loserFeatures
  );
  const byBucket = {};
  for (const s of list) {
    const bucket = bucketOf(s.speed);
    (byBucket[bucket] = byBucket[bucket] || []).push(s);
  }
  const store = current || getStore();
  const nextBuckets = {};
  const rates = {};
  let anyTrained = false;
  for (const bucket of Object.keys(byBucket)) {
    const items = byBucket[bucket];
    if (items.length < minSamples) continue;
    const active = items.filter(hasSignal);
    if (!active.length) {
      rates[bucket] = { samples: items.length, oldRate: 0, newRate: 0 };
      anyTrained = true;
      continue;
    }
    if (active.length < minSamples) continue;
    const defaults = { ...DEFAULT_BUCKET, ...((store.buckets && store.buckets[bucket]) || {}) };
    const { train, holdout } = splitHoldout(active);
    if (!train.length) continue;
    const trained = trainBucket(train, defaults);
    const oldRate = consistency(holdout, defaults);
    const newRate = consistency(holdout, trained);
    rates[bucket] = { samples: active.length, oldRate, newRate };
    anyTrained = true;
    if (newRate > oldRate) nextBuckets[bucket] = { ...(store.buckets && store.buckets[bucket]), ...trained };
  }
  if (!anyTrained) return { accepted: false, reason: "not_enough_samples", rates, buckets: null };
  if (!Object.keys(nextBuckets).length) {
    return { accepted: false, reason: "no_holdout_gain", rates, buckets: null };
  }
  return { accepted: true, reason: "improved", rates, buckets: nextBuckets };
}

/** 训练 + 通过闸门才落盘（带 `.bak` 备份）。 */
function learnAndSave({ samples = [], minSamples = MIN_SAMPLES, filePath = "" } = {}) {
  const result = learn({ samples, minSamples });
  if (!result.accepted) return { ...result, saved: false };
  const buckets = { ...defaultBuckets(), ...(getStore().buckets || {}) };
  for (const [bucket, next] of Object.entries(result.buckets)) buckets[bucket] = next;
  const saved = saveWeightsWithBackup(buckets, { filePath });
  return { ...result, saved: saved.ok, saveReason: saved.reason || "" };
}

module.exports = {
  MIN_SAMPLES,
  clampWeights,
  consistency,
  trainBucket,
  learn,
  learnAndSave,
};
