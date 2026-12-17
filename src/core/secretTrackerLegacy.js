"use strict";

// D98 奥秘排除：按职业建池，未触发动作即排除。
const { CLASS_ENUM_TO_ZH } = require("./constants");
const { listSecretCandidates } = require("./secretSpec");
const { stripCorePrefix } = require("./cardNormalize");

// 奥秘名→动作码 A/B/M/S/E=攻脸/撞怪/出怪/出法术/回合末；键序=优先级。
// 额外前提的不收录。
const TRIGGER_CODES = {
  爆炸陷阱: "A", 冰冻陷阱: "AB", 游荡怪物: "A", 狙击: "M", 毒蛇陷阱: "B", 眼镜蛇陷阱: "B",
  法术反制: "S", 爆炸符文: "M", 镜像实体: "M", 寒冰护体: "A", 异议: "M", 复仇之像: "A",
  寒冰克隆: "M", 绿洲盟军: "B", 秘法误导: "AB", 崇高牺牲: "AB", 伏击: "M", 绑架: "M",
  缠人处境: "S", 抄袭: "E", 豹子戏法: "S", 冰霜陷阱: "S", 压感陷阱: "S", 集群战术: "B",
  僵尸蜂群: "M", 军备宝箱: "M", 折价篓: "MS", 诱骗诡计: "B", 捕熊陷阱: "A", 误导: "A",
  无穷烈焰: "E",
};
const CODE_TO_TYPE = { A: "attack_hero", B: "attack_minion", M: "play_minion", S: "play_spell", E: "end_turn" };
const SECRET_TRIGGERS = {};
for (const [n, c] of Object.entries(TRIGGER_CODES)) SECRET_TRIGGERS[n] = c.split("").map((k) => CODE_TO_TYPE[k]);
const ORDER = new Map(Object.keys(SECRET_TRIGGERS).map((n, i) => [n, i]));
const ZH_TO_CLASS = Object.create(null);
for (const [en, zh] of Object.entries(CLASS_ENUM_TO_ZH)) ZH_TO_CLASS[zh] = en;

function normalizeClass(info) {
  const raw = String((info && (info.classEnum || info.sourceClass || info.discoveredFrom || info.classZh)) || "").trim();
  if (!raw) return "";
  const up = raw.toUpperCase();
  return CLASS_ENUM_TO_ZH[up] ? up : ZH_TO_CLASS[raw] || "";
}

function buildPool(cls, cost) {
  const classes = cls ? [cls] : Object.keys(CLASS_ENUM_TO_ZH).filter((c) => listSecretCandidates(c).length);
  const seen = new Set(), all = [];
  for (const c of classes) for (const [name, fee, , cardId] of listSecretCandidates(c)) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    all.push({ name, cost: fee, cardId, triggers: SECRET_TRIGGERS[name] || [] });
  }
  const rank = (n) => (ORDER.has(n) ? ORDER.get(n) : 999);
  all.sort((a, b) => rank(a.name) - rank(b.name) || a.cost - b.cost || a.name.localeCompare(b.name, "zh-Hans-CN"));
  if (cost == null || !Number.isFinite(Number(cost))) return all;
  const hit = all.filter((c) => c.cost === Number(cost));
  return hit.length ? hit : all;
}

const createSecretTracker = () => ({ secrets: [] });

// 挂出奥秘：按职业/发现来源建池（同 entityId 不重复建）。
function addEnemySecret(state, info = {}) {
  if (!state || typeof state !== "object") return null;
  if (!Array.isArray(state.secrets)) state.secrets = [];
  const src = info && typeof info === "object" ? info : {};
  const id = String(src.entityId != null ? src.entityId : src.id != null ? src.id : `s${state.secrets.length + 1}`);
  const classEnum = normalizeClass(src);
  const cost = src.cost != null && Number.isFinite(Number(src.cost)) ? Number(src.cost) : null;
  const old = state.secrets.find((s) => s && s.entityId === id);
  if (old) {
    if (classEnum) old.classEnum = classEnum;
    if (CLASS_ENUM_TO_ZH[classEnum]) old.classZh = CLASS_ENUM_TO_ZH[classEnum];
    if (!(old.pool || []).length && !(old.excluded || []).length) old.pool = buildPool(old.classEnum || classEnum, cost);
    return old;
  }
  const item = { entityId: id, classEnum, classZh: CLASS_ENUM_TO_ZH[classEnum] || String(src.classZh || ""), cost, pool: buildPool(classEnum, cost), excluded: [] };
  state.secrets.push(item);
  return item;
}

// 奥秘触发或离场：移除追踪（优先 entityId，其次揭示名）。
function triggerEnemySecret(state, target) {
  const list = state && Array.isArray(state.secrets) ? state.secrets : null;
  if (!list || !list.length) return false;
  const raw = target && typeof target === "object" ? target.entityId || target.name || target.cardId : target;
  const key = String(raw == null ? "" : raw).trim();
  if (!key) return false;
  const idKey = stripCorePrefix(key);
  let i = list.findIndex((s) => s && String(s.entityId) === key);
  if (i < 0) i = list.findIndex((s) => s && ((s.pool || []).some((c) => c.name === key || stripCorePrefix(c.cardId) === idKey) || (s.excluded || []).includes(key)));
  if (i < 0) return false;
  list.splice(i, 1);
  return true;
}

// 记录我方动作：默认「已执行且未触发」→ 排除会被该动作触发的候选；
// 确实触发了某个奥秘则传 triggeredEntityId / triggeredName 先移除该实体。
function recordPlayerAction(state, action) {
  const list = state && Array.isArray(state.secrets) ? state.secrets : null;
  const act = typeof action === "string" ? { type: action } : action && typeof action === "object" ? action : {};
  const type = String(act.type || "").trim();
  if (act.triggeredEntityId != null) triggerEnemySecret(state, act.triggeredEntityId);
  else if (act.triggeredName) triggerEnemySecret(state, act.triggeredName);
  const eliminated = [];
  if (!list || !list.length || !type) return { type, eliminated };
  for (const s of list) {
    if (!s || !Array.isArray(s.pool)) continue;
    const hit = [];
    s.pool = s.pool.filter((c) => {
      const bad = Array.isArray(c.triggers) && c.triggers.includes(type);
      if (bad) hit.push(c.name);
      return !bad;
    });
    if (hit.length) {
      s.excluded = (s.excluded || []).concat(hit);
      eliminated.push({ entityId: s.entityId, names: hit });
    }
  }
  return { type, eliminated };
}

function adviceFor(triggers, names) {
  const parts = [];
  if (triggers.has("play_spell")) parts.push(names.includes("法术反制") ? "先用低费法术探反制" : "先用低费法术探法术陷阱");
  if (triggers.has("attack_hero")) parts.push("斩杀/大怪打脸前先用小怪探奥秘");
  else if (triggers.has("attack_minion")) parts.push("先小怪撞随从探陷阱");
  if (!triggers.has("attack_hero") && triggers.has("play_minion")) parts.push("先下低费随从探随从陷阱");
  if (triggers.has("end_turn")) parts.push("回合结束前留解牌");
  return parts.slice(0, 2).join("；");
}

function buildSummary(count, pools) {
  const n = Math.max(0, Number(count) || 0);
  if (!n) return "";
  const names = [], triggers = new Set();
  for (const pool of pools || []) for (const c of Array.isArray(pool) ? pool : []) {
    if (!c || !c.name) continue;
    if (!names.includes(c.name)) names.push(c.name);
    for (const t of c.triggers || []) triggers.add(t);
  }
  const cand = !names.length ? "候选已排空·仍挂场上别当没有"
    : names.length <= 2 ? `仅剩:${names.join("/")}` : `疑:${names.slice(0, 2).join("/")}等${names.length}种`;
  const advice = adviceFor(triggers, names);
  return `敌有${n}奥秘(${cand})${advice ? "·" + advice : ""}`;
}

function hintsOf(opp) {
  return (Array.isArray(opp && opp.secretHints) ? opp.secretHints : []).map((h) => String(h || "").trim()).filter(Boolean);
}

function summarizeEnemySecrets(secretState) {
  const list = secretState && Array.isArray(secretState.secrets) ? secretState.secrets : [];
  return list.length ? buildSummary(list.length, list.map((s) => (s && s.pool) || [])) : "";
}

function summarizeOppSecrets(opp) {
  if (!opp || typeof opp !== "object") return "";
  const count = Math.max(0, Number(opp.secretCount) || 0), hints = hintsOf(opp);
  if (count <= 0 && !hints.length) return "";
  return buildSummary(count || 1, [hints.map((name) => ({ name, triggers: SECRET_TRIGGERS[name] || [] }))]);
}

function secretProbeHint(opp) {
  if (!opp || typeof opp !== "object") return "";
  const count = Math.max(0, Number(opp.secretCount) || 0), hints = hintsOf(opp);
  if (count <= 0 && !hints.length) return "";
  const trigs = new Set();
  for (const h of hints) for (const t of SECRET_TRIGGERS[h] || []) trigs.add(t);
  const head = `敌有${count || 1}未破奥秘${hints.length ? `(疑:${hints.slice(0, 2).join("/")})` : ""}`;
  const tip = trigs.has("attack_hero") || trigs.has("play_minion") ? "先用小怪/低费牌探陷阱再打脸"
    : trigs.has("play_spell") ? "先用低费法术探反制" : "先用小怪探陷阱再打脸";
  return `${head}·${tip}`;
}

module.exports = {
  SECRET_TRIGGERS, createSecretTracker, addEnemySecret, triggerEnemySecret,
  removeEnemySecret: triggerEnemySecret, recordPlayerAction,
  summarizeEnemySecrets, summarizeOppSecrets, secretProbeHint,
};
