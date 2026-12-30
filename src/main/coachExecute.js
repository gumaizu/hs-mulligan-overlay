"use strict";

/**
 * 出牌建议主执行流程（从 `coachController` 拆出，纯结构重构，零行为变更）。
 */

const { buildBoardSignature, shouldSkipAiCoach } = require("../core/aiCoach");
const { maybeLookahead } = require("./mulliganCoach");
const { maybeRunFreePlan } = require("./freePlanCoach");
const { buildLineComparison } = require("../core/lineComparator");
const { simulateFromTactical } = require("../core/turnSimulator");
const {
  MODE_SHORT,
  planCoachRequest,
  judgeRequestOptions,
  buildCoachSignals,
} = require("./coachDispatch");
const { ENGINE_LOCAL, ENGINE_GEMINI, applyCoachResult } = require("./coachResult");
const { oppIncomingThreat } = require("../core/oppCounterSim");
const { buildFallbackSteps } = require("../core/fallbackSteps");
const { comparePlans } = require("../core/planDiff");
const { rememberPlan, checkPlanReuse } = require("../core/planStepReuser");
const { findGuaranteedLethal } = require("../core/lethalFinder");

function safeNum(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** D96：叫杀且墙挡不住时的一条本地防守提示；无额外网络请求，纯盘面算术。 */
function buildDefenseHint(boardSnapshot) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const myHp = safeNum(me.hp) + safeNum(me.armor);
  const th = oppIncomingThreat({
    myMinions: me.minions || [],
    oppMinions: opp.minions || [],
    myHp,
    oppWeaponAtk: safeNum(opp.weapon && opp.weapon.atk),
    oppHandCount: safeNum(opp.handCount),
    oppSpeed: "",
  });
  if (!th.lethal || th.wallHolds) return "";
  return `敌方明面${th.boardAtk}伤(潜在${th.incoming})/我血甲${myHp}，墙${th.tauntCount}面挡不住${th.attackFreq}次，优先解场或回血`;
}

async function executeCoach(ctrl, { force = false, silent = false } = {}) {
  const ctx = ctrl._latestCtx;
  const cfg = ctrl._readConfig();
  if (!cfg.enabled || !ctx) return ctrl.getState();

  const guard = shouldSkipAiCoach(ctx.boardSnapshot, ctx.tactical);
  if (guard.skip) {
    ctrl._cancelInFlight();
    ctrl._emitState({ status: "skipped", reason: guard.reason, signature: "" });
    return ctrl.getState();
  }

  const signature = buildBoardSignature(ctx.boardSnapshot, ctx.tactical);
  if (!force) {
    const reuse = checkPlanReuse(ctrl, ctx);
    if (reuse.hit) {
      ctrl._cancelInFlight();
      const reusedState = {
        status: "ready",
        signature,
        pick: "A",
        steps: reuse.remainingSteps,
        reason: "沿用回合计划",
        tradeoff: "",
        source: reuse.source || "local_baseline",
        engine: ENGINE_LOCAL,
        refreshing: false,
        planReused: true,
        latencyMs: 0,
        model: cfg.model,
      };
      if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
      ctrl._cache.set(signature, reusedState);
      ctrl._emitState(reusedState);
      return ctrl.getState();
    }
  }
  const lethal = findGuaranteedLethal(ctx.boardSnapshot);
  if (lethal && lethal.lethal) {
    ctrl._cancelInFlight();
    const lethalState = {
      status: "ready",
      signature,
      pick: "A",
      steps: lethal.steps,
      reason: `确定性斩杀·${lethal.totalDamage}伤`,
      tradeoff: "",
      source: "lethal_precheck",
      engine: ENGINE_LOCAL,
      refreshing: false,
      lethal: true,
      totalDamage: lethal.totalDamage,
      remainingMana: lethal.remainingMana,
      latencyMs: 0,
      model: cfg.model,
    };
    if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
    ctrl._cache.set(signature, lethalState);
    ctrl._emitState(lethalState);
    rememberPlan(ctrl, ctx, lethal.steps, "lethal_precheck", signature);
    return ctrl.getState();
  }
  if (!force && ctrl._cache.has(signature)) {
    ctrl._emitState({ ...ctrl._cache.get(signature) });
    return ctrl.getState();
  }

  // 每次真正发请求才推进令牌：缓存命中 / 跳过都不算，免得把在飞的请求误判成「已被接管」
  const runToken = ++ctrl._runToken;
  const { beatdown, handRead, beatdownLine, handReadLine, oppContext } = buildCoachSignals(ctx);
  // D77：推演只跑一次——【最优推演】与【备选对比】读同一份结果，绝不各算一遍。
  // D78：顺带把卡组画像（核心牌 / 配合锁）与卡表文本传下去，出牌顺序与保留扣重要用。
  let turnSim = ctx.turnSim || null;
  if (!turnSim) {
    try {
      turnSim = simulateFromTactical(ctx.boardSnapshot, ctx.tactical, {
        deckProfile: ctx.deckProfile || null,
        cardTextIndex: ctx.cardTextIndex || null,
        weights: ctrl._weights.getWeights((ctx.deckProfile && ctx.deckProfile.speed) || ""),
        oppContext,
      });
    } catch {
      turnSim = null;
    }
  }
  const lineCompare = buildLineComparison({
    boardSnapshot: ctx.boardSnapshot,
    tactical: ctx.tactical,
    turnSim,
    beatdown,
    handRead,
  });
  // D80：必杀 / 无实质分歧 / 手牌无牌可出 → 0 模型调用，直接硬算具体线。
  // D86：锚点与前瞻随请求一起进 Prompt（空串时一个字都不加）。
  const anchorLines = ctrl.gamePlan.promptText();
  const plan = planCoachRequest({
    ctx,
    turnSim,
    lineCompare,
    beatdownLine,
    handReadLine,
    anchorLines,
    prefs: ctrl._prefs,
  });
  const localSteps = buildFallbackSteps(turnSim, ctx.tactical);
  const turn = Number(ctx.boardSnapshot && (ctx.boardSnapshot.displayTurn || ctx.boardSnapshot.turn)) || 0;
  // D87：只有「非本地短路 + 命中关键条件」才升级决胜档；失败原路交回 D83（超时除外）。
  let defenseHint = "";
  if (plan.mode !== MODE_SHORT) {
    if (
      localSteps.length > 0 &&
      (ctrl._state.status !== "ready" || ctrl._state.signature !== signature || !ctrl._state.refreshing)
    ) {
      ctrl._emitState({
        status: "ready",
        signature,
        pick: "A",
        steps: localSteps,
        reason: "本地保底",
        tradeoff: (lineCompare && lineCompare.fallbackTradeoff) || "",
        source: "local_baseline",
        engine: ENGINE_LOCAL,
        refreshing: true,
        latencyMs: 0,
        model: cfg.model,
      });
      rememberPlan(ctrl, ctx, localSteps, "local_baseline", signature);
    }
    const handled = await maybeRunFreePlan({
      ctrl,
      ctx,
      cfg,
      signature,
      runToken,
      plan,
      handRead,
      lineCompare,
      anchorLines,
      silent,
      localSteps,
      turnSim,
    });
    if (handled || runToken !== ctrl._runToken) return ctrl.getState();
    const isCurrentFreePlanFail = Boolean(runToken) && ctrl._lastFreePlanFailToken === runToken;
    const freePlanFailReason = isCurrentFreePlanFail ? ctrl._lastFreePlanFailReason : "";
    const freePlanFailLatencyMs = isCurrentFreePlanFail ? ctrl._lastFreePlanLatencyMs || 0 : 0;
    if (isCurrentFreePlanFail) {
      ctrl._lastFreePlanFailReason = "";
      ctrl._lastFreePlanLatencyMs = 0;
      ctrl._lastFreePlanFailToken = 0;
    }
    const snap = ctx.boardSnapshot || {};
    const t = Number(snap.displayTurn || snap.turn) || 0;
    if (t && ctrl._freePlanTurn === t) {
      defenseHint = buildDefenseHint(snap);
    }
    // 路线B：free_plan 已超时时严禁再串行发 6s D83 请求，直接收敛为本地保底 · 云端超时。
    if (freePlanFailReason === "timeout") {
      if (localSteps.length > 0) {
        const timeoutState = {
          status: "ready",
          signature,
          pick: "A",
          steps: localSteps,
          reason: "本地保底 · 云端超时",
          tradeoff: [lineCompare && lineCompare.fallbackTradeoff, defenseHint].filter(Boolean).join("；"),
          fallback: true,
          source: "local_baseline",
          verdict: "timeout",
          refreshing: false,
          engine: ENGINE_LOCAL,
          latencyMs: freePlanFailLatencyMs,
          model: cfg.model,
        };
        if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
        ctrl._cache.set(signature, timeoutState);
        ctrl._emitState(timeoutState);
        rememberPlan(ctrl, ctx, localSteps, "local_baseline", signature);
      } else {
        ctrl._emitState({
          status: "offline",
          reason: defenseHint || "timeout",
          signature,
          latencyMs: freePlanFailLatencyMs,
          model: cfg.model,
        });
      }
      return ctrl.getState();
    }
  }

  if (plan.mode === MODE_SHORT) {
    ctrl._cancelInFlight();
    const shortState = {
      status: "ready",
      signature,
      pick: "A",
      steps: plan.steps,
      reason: "本地硬算",
      tradeoff: lineCompare.fallbackTradeoff || "",
      shortCircuit: true,
      shortReason: plan.shortReason,
      refreshing: false,
      source: "local_short",
      engine: ENGINE_LOCAL,
      latencyMs: 0,
      model: cfg.model,
    };
    if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
    ctrl._cache.set(signature, shortState);
    ctrl._emitState(shortState);
    rememberPlan(ctrl, ctx, plan.steps, "local_short", signature);
    // D86：简单回合是本局唯一的空闲窗口——后台想下一步，结果只进 gamePlan。
    // 不 await、不改状态、失败静默：当前建议已经发出去了，谁也不能动它。
    maybeLookahead(ctrl, ctx);
    return ctrl.getState();
  }
  const judge = plan.judge;
  const prompt = plan.prompt;
  const parseContext = {
    boardSnapshot: ctx.boardSnapshot,
    alternatives:
      (ctx.tactical &&
        ctx.tactical.playSuggestion &&
        ctx.tactical.playSuggestion.alternatives) ||
      null,
  };
  // D61/路线B 无感刷新：已有 ready steps 时始终保留旧步骤并标 refreshing，不切回 loading 空壳。
  if (ctrl._state.status === "ready" && Array.isArray(ctrl._state.steps) && ctrl._state.steps.length > 0) {
    ctrl._emitState({ ...ctrl._state, refreshing: true });
  } else if (!silent) {
    const activeEngine = ctrl._activeEngine();
    const activeModel =
      activeEngine === "gemini" && cfg.provider && cfg.provider.model
        ? cfg.provider.model
        : cfg.model;
    ctrl._emitState({ status: "loading", signature, model: activeModel, engine: activeEngine });
  }

  // D83：云端优先（已配密钥时），超时 / 报错一律走下面的本地兜底，绝不卡住悬浮窗。
  const client = ctrl._activeClient();
  const engine = ctrl._activeEngine();
  const d83Start = Date.now();
  const res = judge
    ? await client.generateCoachAdvice(prompt, null, judgeRequestOptions())
    : await client.generateCoachAdvice(prompt, parseContext);
  // 竞态修复4：D83 晚到且令牌已过期 → 直接静默丢弃，绝不覆写新状态。
  if (runToken !== ctrl._runToken) {
    return ctrl.getState();
  }
  if (res.status === "cancelled") {
    if (ctrl._state.status === "loading" && ctrl._state.signature === signature) {
      const cached = ctrl._cache.get(signature);
      ctrl._emitState(cached ? { ...cached } : { status: "idle" });
    } else if (ctrl._state.status === "ready" && ctrl._state.refreshing) {
      ctrl._emitState({ ...ctrl._state, refreshing: false });
    }
    return ctrl.getState();
  }

  // D83：结果统一进 coachResult —— 含 D82 逐步行费硬闸门（模型超费即拦截回 Top-1 合法线）。
  let resultState = applyCoachResult({
    res,
    judge: Boolean(judge),
    lineCompare,
    turnSim,
    tactical: ctx.tactical,
    boardSnapshot: ctx.boardSnapshot,
    cardTextIndex: ctx.cardTextIndex || null,
    signature,
    engine,
  });
  const gateHallucination = Boolean(
    resultState && resultState.gateBlocked && resultState.gateReason === "full_hallucination"
  );
  const okCloud = Boolean(
    res && res.ok && resultState && !resultState.fallback && !gateHallucination
  );
  const diff = resultState ? comparePlans(localSteps, resultState.steps) : { agreed: null, localSig: "", cloudSig: "" };
  const pickUpper = String((resultState && resultState.pick) || "").toUpperCase();
  const agreed = okCloud && localSteps.length
    ? pickUpper === "A"
      ? true
      : Boolean(diff.agreed)
    : null;
  const fallbackReason = gateHallucination
    ? "full_hallucination"
    : resultState && resultState.gateBlocked
      ? resultState.gateReason || ""
      : "";
  try {
    if (ctrl.telemetry && typeof ctrl.telemetry.logCoach === "function") {
      ctrl.telemetry.logCoach({
        mode: judge ? "judge" : "full",
        turn,
        ok: okCloud,
        engine,
        status: (res && res.status) || "",
        pick: (resultState && resultState.pick) || "",
        agreed,
        localSig: diff.localSig,
        cloudSig: diff.cloudSig,
        fallbackReason,
        latencyMs: (res && res.latencyMs) || Date.now() - d83Start,
        usage: (res && res.usage) || null,
      });
    }
  } catch {
    // 诊断日志绝不阻塞主流程
  }
  if (resultState && defenseHint) {
    resultState = {
      ...resultState,
      tradeoff: [resultState.tradeoff, defenseHint].filter(Boolean).join("；"),
    };
  }
  if (resultState) {
    const isTimeout = Boolean(res && res.status === "timeout");
    resultState = {
      ...resultState,
      refreshing: false,
      ...(okCloud
        ? {
            source: engine === ENGINE_GEMINI ? "cloud" : engine,
            agreed,
            verdict: localSteps.length ? (agreed ? "confirmed" : "revised") : "",
          }
        : gateHallucination
          ? {
              source: "local_baseline",
              reason: "本地保底",
              fallback: true,
              verdict: "",
            }
          : isTimeout
            ? {
                source: "local_baseline",
                verdict: "timeout",
                reason: "本地保底 · 云端超时",
              }
            : { source: resultState.fallback ? "local_baseline" : engine }),
    };
    if (ctrl._cache.size >= 16) ctrl._cache.delete(ctrl._cache.keys().next().value);
    ctrl._cache.set(signature, resultState);
    ctrl._emitState(resultState);
    rememberPlan(ctrl, ctx, resultState.steps, resultState.source || engine, signature);
    return ctrl.getState();
  }

  const mappedStatus =
    res.status === "offline" || res.status === "timeout" ? "offline" : "error";
  ctrl._emitState({
    status: mappedStatus,
    reason: defenseHint || res.status,
    signature,
    latencyMs: res.latencyMs,
    model: cfg.model,
  });
  return ctrl.getState();
}

module.exports = {
  executeCoach,
  buildDefenseHint,
};
