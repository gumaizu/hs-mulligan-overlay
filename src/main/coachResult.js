"use strict";

/**
 * D83：模型返回结果的「收口 + 硬闸门」（从 `coachController` 拆出，防 20KB 红线）。
 *
 * 分工：
 *   · 本地短路（必杀 / 无分歧 / 无牌可出）在 `coachDispatch.planCoachRequest` 就结束了，不花额度；
 *   · 云端或本地 7B 回来的方案统一进这里：先按 D82 的 `validateManaSequence` 逐步行费复核，
 *     超费 / 非法就整条拦掉、退回 Top-1 合法线（`buildFallbackSteps`），绝不把打不出的线给玩家；
 *   · 顺带在状态里标 `engine`，让悬浮窗能区分「本地硬算 / 本地 7B / Gemini 云端」。
 */

const { planCostWithinBudget } = require("../core/aiCoach");
const { buildFallbackSteps } = require("../core/fallbackSteps");
const { validateManaSequence } = require("../core/tempoDiscipline");
const { validateFullSteps } = require("../core/fullPlanGuard");
const { MODE_JUDGE, resolveAdvice, buildFallbackState } = require("./coachDispatch");

const ENGINE_LOCAL = "local";
const ENGINE_OLLAMA = "ollama";
const ENGINE_GEMINI = "gemini";

const ENGINE_LABELS = {
  [ENGINE_LOCAL]: "本地硬算",
  [ENGINE_OLLAMA]: "本地 7B",
  [ENGINE_GEMINI]: "Gemini 云端",
};

function engineLabel(engine) {
  return ENGINE_LABELS[String(engine || "")] || "";
}

const GATE_REASON_LABELS = {
  over_budget: "云端步骤超费",
  unknown_cost: "云端步骤费用未知",
  full_hallucination: "云端步骤无法执行",
};

/** 步骤被闸门换成本地兜底线时，理由同步改口，不再沿用云端原路线的说法。 */
function fallbackReasonOf(gateReason) {
  const key = String(gateReason || "").trim();
  const label = GATE_REASON_LABELS[key];
  return label ? `本地兜底 · ${label}` : "本地兜底 · 已切本地合法线";
}

/**
 * 当前可用法力。两种盘面形态都要认（推演用 `snap.mana.avail`，日志解析用 `me.mana.avail`）；
 * 都取不到时返回 `null` —— 没法验算就别硬拦，本地推演自己已经按预算算过一遍了。
 */
/** 盘面法力字段归一：日志解析侧是 `me.mana.avail`，推演侧是 `mana.avail`。 */
function withManaView(boardSnapshot) {
  const snap = boardSnapshot || null;
  if (!snap) return null;
  if (snap.mana && snap.mana.avail != null) return snap;
  const meMana = snap.me && snap.me.mana;
  if (!meMana) return snap;
  const avail = meMana.avail != null ? meMana.avail : meMana.total;
  return { ...snap, mana: { avail, max: meMana.total != null ? meMana.total : avail } };
}

function startManaOf(boardSnapshot) {
  const snap = boardSnapshot || {};
  const candidates = [snap.mana && snap.mana.avail, snap.me && snap.me.mana && snap.me.mana.avail];
  for (const raw of candidates) {
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * D83 硬闸门：
 *   ① 选定路线的出牌序列必须逐步打得出来（`validateManaSequence`）；
 *   ② 模型自拟的 steps（`mode: full` 且 pick 为 C / 微调）按手牌真实费用累计验算。
 * 任一不过 → 整条拦掉，换成本地 Top-1 合法线，并标 `gateBlocked`。
 */
function guardResolved({
  mode = "full",
  resolved = null,
  lineCompare = null,
  turnSim = null,
  tactical = null,
  boardSnapshot = null,
  cardTextIndex = null,
  enforceCost = true,
} = {}) {
  const base = resolved || {};
  const steps = Array.isArray(base.steps) ? base.steps : [];
  const pick = base.pick || "A";
  const fallbackSteps = buildFallbackSteps(turnSim, tactical);
  // 拦截后只给本地合法线；连合法线都没有就返回空，由调用方保留错误态，
  // 绝不把「打不出来」的步骤留在界面上。
  const blocked = (reason) => ({ pick: "A", steps: fallbackSteps, blocked: true, reason });

  const picked = pick === "B" && lineCompare ? lineCompare.alternative : lineCompare && lineCompare.primary;
  const plays =
    (picked && Array.isArray(picked.plays) && picked.plays) ||
    (turnSim && turnSim.bestLine && Array.isArray(turnSim.bestLine.plays) ? turnSim.bestLine.plays : []);
  const view = withManaView(boardSnapshot);
  const startMana = startManaOf(view);
  if (startMana != null && plays.length) {
    const check = validateManaSequence(plays, startMana);
    if (!check.ok) return blocked(check.reason || "over_budget");
  }

  // 裁判模式 steps 100% 复用本地路线，已经过上面那道；只有模型自拟方案才需要按牌名核费。
  // 本地 7B 的历史行为不动（D79 parser 已管住方案 C），这里只额外收紧云端通道。
  if (enforceCost && mode !== MODE_JUDGE && steps.length) {
    const budget = startMana == null ? { ok: true } : planCostWithinBudget(steps, { boardSnapshot: view });
    if (!budget.ok) return blocked("over_budget");
    const existence = validateFullSteps(steps, view, { cardTextIndex });
    if (!existence.ok) return blocked(existence.reason || "full_hallucination");
  }

  return { pick, steps, blocked: false, reason: "" };
}

/**
 * 把一次模型返回收成最终状态。
 * @returns {object|null} 状态对象；取不到任何具体步骤时返回 null，由调用方保留错误态。
 */
function applyCoachResult({
  res = null,
  judge = false,
  lineCompare = null,
  turnSim = null,
  tactical = null,
  boardSnapshot = null,
  cardTextIndex = null,
  signature = "",
  engine = ENGINE_OLLAMA,
} = {}) {
  const activeEngine = (res && res.engine) || engine;
  if (res && res.ok && res.advice) {
    const resolved = resolveAdvice({
      mode: judge ? "judge" : "full",
      advice: res.advice,
      lineCompare,
      turnSim,
      tactical,
      fallbackTradeoff: (lineCompare && lineCompare.fallbackTradeoff) || "",
    });
    if (!resolved) return null;
    const guard = guardResolved({
      mode: judge ? MODE_JUDGE : "full",
      resolved,
      lineCompare,
      turnSim,
      tactical,
      boardSnapshot,
      cardTextIndex,
      // D83：云端方案一律按手牌真实费用复核；本地 7B 保持原行为。
      enforceCost: activeEngine === ENGINE_GEMINI,
    });
    if (guard.blocked && !guard.steps.length) return null;
    const blocked = Boolean(guard.blocked);
    return {
      status: "ready",
      signature,
      pick: guard.pick,
      steps: guard.steps,
      reason: blocked ? fallbackReasonOf(guard.reason) : resolved.reason,
      tradeoff: blocked ? "" : resolved.tradeoff,
      watchOut: blocked ? "" : String(resolved.watchOut || "").trim(),
      judge: Boolean(resolved.judge),
      gateBlocked: blocked,
      gateReason: guard.reason || "",
      ...(blocked ? { fallback: true } : {}),
      engine: activeEngine,
      latencyMs: res.latencyMs,
      model: res.model,
    };
  }
  const fallback = buildFallbackState({ turnSim, tactical, lineCompare, res, signature });
  if (fallback) return { ...fallback, engine: ENGINE_LOCAL };
  return null;
}

module.exports = {
  ENGINE_LOCAL,
  ENGINE_OLLAMA,
  ENGINE_GEMINI,
  engineLabel,
  applyCoachResult,
};
