"use strict";

/**
 * D83：发现三选一流程（从 `coachController` 拆出，防 20KB 红线）。
 *
 * 纯调度搬运，逻辑逐条不变：候选富化 → 防抖 → 调本地 7B → 收状态。
 * 发现始终走本地模型（云端只做裁判），因此这里固定用 `ctrl.ollamaClient`。
 */

const { enrichDiscoverCandidates, buildDiscoverPrompt } = require("../core/discoverCoach");

function startDiscover(
  ctrl,
  {
    choiceId = null,
    cards = [],
    boardSnapshot = null,
    deckName = "",
    oppArchetype = "",
    oppKeyCards = [],
    cardIdIndex = null,
    entities = null,
    deck = null,
    tactical = null,
    cardTextIndex = null,
    playbookHint = "",
  } = {}
) {
  ctrl._clearDebounce();
  ctrl._clearDiscoverDebounce();

  const cfg = ctrl._readConfig();
  // D56：先判合法性再打断在飞的出牌请求 —— 顺序反过来时，一次「1 张牌的选择」
  // 会把出牌请求打掉、自己又直接 return，界面上就永久停在「思考中...」。
  if (!cfg.enabled || !Array.isArray(cards) || cards.length < 2 || cards.length > 4) {
    return;
  }
  if (ctrl.ollamaClient) ctrl.ollamaClient.cancelInFlight();

  // D57：必须把本地文本索引一起传下去 —— 候选的效果文本只有这一个可靠来源
  const candidates = enrichDiscoverCandidates(cards, { cardIdIndex, entities, deck, cardTextIndex });
  ctrl._activeDiscover = {
    choiceId,
    candidates,
    boardSnapshot,
    deckName,
    oppArchetype,
    oppKeyCards,
    tactical,
    cardTextIndex,
    // D59：发现侧只用核心赢法一句，由外层 resolver 以 mode:"discover" 算好
    playbookHint,
  };
  ctrl._discoverState = {
    mode: "discover",
    status: "loading",
    choiceId,
    candidates,
    model: cfg.model,
  };
  ctrl._emitCurrent();

  ctrl._discoverDebounceTimer = setTimeout(() => {
    ctrl._discoverDebounceTimer = null;
    ctrl._executeDiscover();
  }, ctrl.discoverDelayMs);
}

async function runDiscover(ctrl) {
  const active = ctrl._activeDiscover;
  const cfg = ctrl._readConfig();
  if (!active || !cfg.enabled) return ctrl.getState();

  const prompt = buildDiscoverPrompt(active);
  const res = await ctrl.ollamaClient.generateDiscoverAdvice(prompt, {
    candidateCount: active.candidates.length,
    candidates: active.candidates,
    // 空场反幻觉要用：敌方没有随从时，理由里出现「解场」一律清空
    boardSnapshot: active.boardSnapshot,
  });
  if (res.status === "cancelled" || ctrl._activeDiscover !== active) {
    return ctrl.getState();
  }

  if (res.ok && res.advice) {
    ctrl._discoverState = {
      mode: "discover",
      status: "ready",
      choiceId: active.choiceId,
      pick: res.advice.pick,
      cardName: res.advice.cardName,
      reason: res.advice.reason,
      latencyMs: res.latencyMs,
      model: res.model,
    };
  } else {
    ctrl._discoverState = {
      mode: "discover",
      status: res.status === "offline" || res.status === "timeout" ? "offline" : "error",
      reason: res.status,
      choiceId: active.choiceId,
      latencyMs: res.latencyMs,
      model: cfg.model,
    };
  }
  ctrl._emitCurrent();
  return ctrl.getState();
}

function endDiscover(ctrl) {
  ctrl._clearDiscoverDebounce();
  if (!ctrl._activeDiscover && !ctrl._discoverState) return;
  if (ctrl._activeDiscover && ctrl.ollamaClient) {
    ctrl.ollamaClient.cancelInFlight();
  }
  ctrl._activeDiscover = null;
  ctrl._discoverState = null;
  // D56：发现期间被取消的出牌请求不会再回来，状态若还停在 loading 就地收尾，
  // 否则 getState() 会回落到那条残留的 loading，卡片永久停在「思考中...」。
  const hadPending = ctrl._pendingReplan;
  ctrl._pendingReplan = false;
  if (ctrl._state.status === "loading") {
    ctrl._emitState({ status: "idle" });
  } else {
    ctrl._emitCurrent();
  }
  // D61：发现期间若有新的出牌局面进来，结束后按最新手牌补一次重算（不走整回合锁）。
  if (hadPending && ctrl._latestCtx && ctrl._readConfig().enabled) {
    ctrl._clearDebounce();
    ctrl._debounceTimer = setTimeout(() => {
      ctrl._debounceTimer = null;
      ctrl._execute({ force: false, silent: true });
    }, ctrl.midturnDelayMs);
  }
}

module.exports = { startDiscover, runDiscover, endDiscover };
