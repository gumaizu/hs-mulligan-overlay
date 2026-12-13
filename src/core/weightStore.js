"use strict";

/**
 * D80：可学习权重表（纯 Node，零 Electron）。
 *
 * 把「手感值」从代码里搬到 `coach-weights.json`，按卡组原型分桶（aggro / tempo / combo /
 * control + default 兜底）。**只有数值可学**；斩杀置顶、合法性校验、防爆牌红线、
 * 英雄技能空过惩罚一律留在代码里，永不进这张表。
 *
 * 读取策略：文件缺失 / JSON 损坏 / 字段缺失 → 静默回退默认常数（缺哪个补哪个），
 * 保证没跑过学习器的机器与老单测行为完全一致。
 */

const fs = require("fs");
const path = require("path");

const WEIGHTS_VERSION = 1;
const BUCKETS = ["aggro", "tempo", "combo", "control", "default"];

/** 默认权重（学习器的起点，也是硬限幅的基准）。 */
const DEFAULT_BUCKET = {
  // ---- 推演侧 ----
  simBoardDiff: 12,
  simFacePressure: 1.5,
  simManaEff: 4,
  simHpCap: 6,
  simHpWeight: 0.25,
  simSpWeight: 1.5,
  simTauntWeight: 1.5,
  retainCorePenalty: 18,
  retainComboPenalty: 12,
  retainMaxPenalty: 24,
  // ---- 发现侧四档标签权重 + 任务协同 ----
  discDefendAoe: 40,
  discDefendSurvive: 35,
  discDefendTaunt: 30,
  discDefendRemoval: 25,
  discLethalFaceDmg: 40,
  discLethalCheapSpell: 25,
  discLethalTaunt: 20,
  discLethalValueChain: 10,
  discControlValueChain: 30,
  discControlAoe: 25,
  discControlRemoval: 20,
  discControlSurvive: 15,
  discEvenCheapSpell: 30,
  discEvenValueChain: 25,
  discEvenTaunt: 20,
  discQuestBonus: 20,
  // ---- 偏好学习系数（默认 1.0 = 中性；学习器只在这些键上做乘性微调）----
  prefFace: 1,
  prefBoard: 1,
  prefHold: 1,
  prefMana: 1,
  prefPresence: 1,
  // ---- D81：2 层反推折算系数（1.0 = 原样；`lethalRisk` 不吃这两个系数，属铁律）----
  simCounterRisk: 1,
  simAoeFear: 1,
};

const WEIGHT_KEYS = Object.keys(DEFAULT_BUCKET);

function cloneBucket(bucket) {
  const out = {};
  for (const key of WEIGHT_KEYS) out[key] = Number((bucket && bucket[key]) ?? DEFAULT_BUCKET[key]);
  return out;
}

function defaultBuckets() {
  const out = {};
  for (const name of BUCKETS) out[name] = cloneBucket(DEFAULT_BUCKET);
  return out;
}

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** 只接受有限数值；其余（字符串 / null / NaN）一律回退默认。 */
function sanitizeBucket(raw) {
  const out = {};
  for (const key of WEIGHT_KEYS) out[key] = num(raw && raw[key], DEFAULT_BUCKET[key]);
  return out;
}

/** 校验并补齐整份权重表；任何异常都退回默认。 */
function sanitizeStore(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const buckets = {};
  const srcBuckets = src.buckets && typeof src.buckets === "object" ? src.buckets : {};
  for (const name of BUCKETS) buckets[name] = sanitizeBucket(srcBuckets[name]);
  return {
    version: num(src.version, WEIGHTS_VERSION),
    updatedAt: typeof src.updatedAt === "string" ? src.updatedAt : "",
    buckets,
  };
}

let _state = {
  filePath: "",
  fsImpl: fs,
  store: sanitizeStore(null),
  loaded: false,
};

/** 配置并（懒）加载权重文件；`filePath` 为空表示纯内存（测试 / 未初始化）。 */
function configure({ filePath = "", fsImpl = fs } = {}) {
  _state = { filePath: String(filePath || ""), fsImpl, store: sanitizeStore(null), loaded: false };
  if (_state.filePath) loadWeights();
  return getStore();
}

function loadWeights() {
  if (!_state.filePath) {
    _state.loaded = true;
    return _state.store;
  }
  let raw = null;
  try {
    raw = JSON.parse(_state.fsImpl.readFileSync(_state.filePath, "utf8"));
  } catch {
    raw = null;
  }
  _state.store = sanitizeStore(raw);
  _state.loaded = true;
  return _state.store;
}

function getStore() {
  if (!_state.loaded) loadWeights();
  return _state.store;
}

/** 取某个原型的权重桶；未知 speed 落 default。 */
function getWeights(speed = "") {
  const key = BUCKETS.includes(String(speed || "")) ? String(speed) : "default";
  return { ...getStore().buckets[key] };
}

function bucketOf(speed) {
  return BUCKETS.includes(String(speed || "")) ? String(speed) : "default";
}

function writeStore(store, filePath) {
  const target = filePath || _state.filePath;
  if (!target) return false;
  const dir = path.dirname(target);
  try {
    _state.fsImpl.mkdirSync(dir, { recursive: true });
    _state.fsImpl.writeFileSync(target, `${JSON.stringify(store, null, 2)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/** 落盘前先把当前文件复制成 `.bak`（只有存在旧文件才备份）。 */
function saveWeightsWithBackup(nextBuckets, { filePath = "" } = {}) {
  const target = filePath || _state.filePath;
  if (!target) return { ok: false, reason: "no_path" };
  const store = sanitizeStore({
    version: WEIGHTS_VERSION,
    updatedAt: new Date().toISOString(),
    buckets: nextBuckets,
  });
  try {
    if (_state.fsImpl.existsSync(target)) {
      _state.fsImpl.copyFileSync(target, `${target}.bak`);
    }
  } catch {
    return { ok: false, reason: "backup_failed" };
  }
  if (!writeStore(store, target)) return { ok: false, reason: "write_failed" };
  _state.filePath = target;
  _state.store = store;
  _state.loaded = true;
  return { ok: true, version: store.version };
}

/** 回滚到上一版（`.bak`）；没有备份就原样返回失败，绝不删当前文件。 */
function rollbackWeights({ filePath = "" } = {}) {
  const target = filePath || _state.filePath;
  if (!target) return { ok: false, reason: "no_path" };
  const bak = `${target}.bak`;
  try {
    if (!_state.fsImpl.existsSync(bak)) return { ok: false, reason: "no_backup" };
    _state.fsImpl.copyFileSync(bak, target);
  } catch {
    return { ok: false, reason: "rollback_failed" };
  }
  loadWeights();
  return { ok: true };
}

/** 测试用：清空内存态（不碰磁盘）。 */
function reset() {
  _state = { filePath: "", fsImpl: fs, store: sanitizeStore(null), loaded: false };
}

module.exports = {
  WEIGHTS_VERSION,
  BUCKETS,
  WEIGHT_KEYS,
  DEFAULT_BUCKET,
  defaultBuckets,
  sanitizeBucket,
  sanitizeStore,
  configure,
  loadWeights,
  getStore,
  getWeights,
  bucketOf,
  saveWeightsWithBackup,
  rollbackWeights,
  reset,
};
