"use strict";

/**
 * D83/D84：发现三选一流程（从 `coachController` 拆出，防 20KB 红线）。
 *
 * D84：按当前通道取客户端——`COACH_PROVIDER=gemini` 且密钥有效时走 `geminiClient`，
 * 云端失败 / 超时 / 非法 JSON 则优雅降级回本地 7B，绝不把悬浮窗卡在「发现中」。
 * 候选富化 → 防抖 → 请求 → 收状态的调度口径不变。
 */

const { enrichDiscoverCandidates, buildDiscoverPrompt } = require("../core/discoverCoach");
const { scoreDiscoverOptions } = require("../core/discoverScorer");
const { buildTurnLockDigest } = require("./coachDispatch");

const LABEL_TO_TYPE = { 法术: "S", 随从: "M", 武器: "W", 英雄: "H", 地标: "L" };

function evalLocalDiscover(active) {
  const t0 = Date.now();
  try {
    const list = Array.isArray(active.candidates) ? active.candidates : [];
    const res = scoreDiscoverOptions({
      candidates: list.map((c) => ({
        cardId: c.cardId,
        name: c.name,
        cost: c.cost === "?" ? null : c.cost,
        type: LABEL_TO_TYPE[c.typeLabel] || c.typeLabel || "",
        text: c.effect,
        atk: c.atk,
        flags: c.flags || null,
        bonuses: c.bonuses,
      })),
      boardSnapshot: active.boardSnapshot,
      cardTextIndex: active.cardTextIndex,
    });
    return {
      localPick: res && res.bestIndex > 0 ? res.bestIndex : 0,
      localSituation: (res && res.situation) || "",
      localMs: Math.max(0, Date.now() - t0),
    };
  } catch {
    return { localPick: 0, localSituation: "", localMs: Math.max(0, Date.now() - t0) };
  }
}

function clientOf(ctrl) {
  return typeof ctrl._activeClient === "function" ? ctrl._activeClient() : ctrl.ollamaClient;
}

function startDiscover(
  ctrl,
  {
    choiceId = null,
    cards = [],
    source = null,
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
    ledgerLines = "",
    anchorLines = "",
    oppInference = null,
    oppPlayed = null,
    db = null,
    isArena = false,
  } = {}
) {
  const cfg = ctrl._readConfig();
  // D56：先判合法性再打断在飞的出牌请求 —— 顺序反过来时，一次「1 张牌的选择」
  // 会把出牌请求打掉、自己又直接 return，界面上就永久停在「思考中...」。
  if (!cfg.enabled || !Array.isArray(cards) || cards.length < 2 || cards.length > 4) {
    return;
  }
  // D57：必须把本地文本索引一起传下去 —— 候选的效果文本只有这一个可靠来源
  const candidates = enrichDiscoverCandidates(cards, { cardIdIndex, entities, deck, cardTextIndex });
  const turn = Number(boardSnapshot && (boardSnapshot.displayTurn || boardSnapshot.turn)) || 0;
  const candIds = candidates.map((c) => (c && (c.cardId || c.name)) || "").sort().join(",");
  const lockKey = `${turn}|${choiceId != null ? String(choiceId) : candIds}|${candIds}|${buildTurnLockDigest(boardSnapshot)}`;
  // 同回合/同组发现且未出现新抽牌、新奥秘、随从死亡时，直接锁定复用上次云端结论或在途请求。
  if (ctrl._discoverLock && ctrl._discoverLock.turn !== turn) ctrl._discoverLock = null;
  if (ctrl._activeDiscover && ctrl._activeDiscover._lockKey === lockKey) return;
  ctrl._clearDebounce();
  ctrl._clearDiscoverDebounce();
  if (ctrl._discoverLock && ctrl._discoverLock.key === lockKey && ctrl._discoverLock.state) {
    if (ctrl._activeDiscover) {
      const prevClient = ctrl._discoverClient || clientOf(ctrl);
      if (prevClient) prevClient.cancelInFlight();
      ctrl._discoverClient = null;
      ctrl._activeDiscover = null;
    }
    ctrl._discoverState = { ...ctrl._discoverLock.state, choiceId, candidates, locked: true };
    ctrl._emitCurrent();
    return;
  }
  // D84：按当前通道取客户端；换通道时把上一条在飞请求取消掉。
  const client = clientOf(ctrl);
  if (ctrl._discoverClient && ctrl._discoverClient !== client) {
    ctrl._discoverClient.cancelInFlight();
  }
  ctrl._discoverClient = client;
  if (client) client.cancelInFlight();

  ctrl._activeDiscover = {
    choiceId,
    _lockKey: lockKey,
    candidates,
    // P2：来源牌（触发本次发现的牌），供 Prompt 注入中文名与效果文本。
    source,
    boardSnapshot,
    deckName,
    oppArchetype,
    oppKeyCards,
    tactical,
    cardTextIndex,
    // D59：发现侧只用核心赢法一句，由外层 resolver 以 mode:"discover" 算好
    playbookHint,
    // D85：剩余牌库 + 双方已交牌；外层没算出来时是空串，Prompt 自动省略
    ledgerLines,
    // D86：本局锚点 / 下回合前瞻，同样空串即省略
    anchorLines,
    // 对手视角闭环：对手剩余牌推断 / 已出牌（含发现牌），供发现侧情报层使用
    oppInference,
    oppPlayed,
    db,
    isArena: Boolean(isArena),
  };
  ctrl._discoverState = {
    mode: "discover",
    status: "loading",
    choiceId,
    candidates,
    model: (client && client.model) || cfg.model,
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
  const opts = {
    candidateCount: active.candidates.length,
    candidates: active.candidates,
    // 空场反幻觉要用：敌方没有随从时，理由里出现「解场」一律清空
    boardSnapshot: active.boardSnapshot,
  };
  let client = ctrl._discoverClient || clientOf(ctrl);
  const usedCloud = client === ctrl.cloudClient && Boolean(client && client.configured);
  let res =
    client && typeof client.generateDiscoverAdvice === "function"
      ? await client.generateDiscoverAdvice(prompt, opts)
      : { ok: false, status: "not_configured", latencyMs: 0, model: "" };
  if (res.status === "cancelled" || ctrl._activeDiscover !== active) {
    return ctrl.getState();
  }
  const primaryRes = res;

  // D84：云端失败 / 超时 / 判废 → 本地 7B 兜底，悬浮窗照常出推荐，不卡在 loading。
  let fellBack = false;
  let localUsed = false;
  if (
    !res.ok &&
    res.status !== "cancelled" &&
    client !== ctrl.ollamaClient &&
    ctrl.ollamaClient &&
    typeof ctrl.ollamaClient.generateDiscoverAdvice === "function"
  ) {
    fellBack = true;
    ctrl._discoverClient = ctrl.ollamaClient;
    const localRes = await ctrl.ollamaClient.generateDiscoverAdvice(prompt, opts);
    if (localRes.status === "cancelled" || ctrl._activeDiscover !== active) {
      return ctrl.getState();
    }
    const totalMs = Number(res.latencyMs || 0) + Number(localRes.latencyMs || 0);
    if (localRes.ok && localRes.advice) {
      localUsed = true;
      res = { ...localRes, latencyMs: totalMs };
    } else if (usedCloud && localRes.status === "offline") {
      // 云端为主通道且本地 7B 未启动时，保留云端真实失败原因（如 timeout/error/代理报错），
      // 避免被本地 7B 的 offline 掩盖成误导性的「AI 发现 · 未连接」。
      res = {
        ...primaryRes,
        latencyMs: totalMs,
        error: primaryRes.error || localRes.error || "",
      };
    } else {
      localUsed = true;
      res = { ...localRes, latencyMs: totalMs, reason: localRes.status || res.status };
    }
  }

  const engine = localUsed || client === ctrl.ollamaClient ? "ollama" : "gemini";
  const localCmp = evalLocalDiscover(active);
  const cands = Array.isArray(active.candidates) ? active.candidates : [];
  const cardIdAt = (idx) => (idx > 0 && cands[idx - 1] && cands[idx - 1].cardId) || "";
  const finalPick = res.ok && res.advice ? Math.max(0, Math.floor(Number(res.advice.pick) || 0)) : 0;
  const cloudPick = engine === "gemini" && finalPick > 0 ? finalPick : 0;
  const agreed = localCmp.localPick > 0 && finalPick > 0 ? localCmp.localPick === finalPick : null;
  try {
    if (ctrl.telemetry && typeof ctrl.telemetry.logDiscover === "function") {
      ctrl.telemetry.logDiscover({
        ok: Boolean(res.ok && res.advice),
        engine,
        status: res.status || "",
        error: res.error || "",
        fellBack,
        latencyMs: res.latencyMs,
        candidateCount: cands.length,
        pick: finalPick,
        localPick: localCmp.localPick,
        cloudPick,
        localCardId: cardIdAt(localCmp.localPick),
        cloudCardId: cardIdAt(cloudPick),
        candidates: cands.slice(0, 4).map((c) => (c && c.cardId) || ""),
        localMs: localCmp.localMs,
        localSituation: localCmp.localSituation,
        agreed,
        usage: res.usage,
      });
    }
  } catch {
    // 诊断日志绝不阻塞主流程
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
      engine,
    };
    if (engine === "gemini" && active._lockKey) {
      const turn = Number(active.boardSnapshot && (active.boardSnapshot.displayTurn || active.boardSnapshot.turn)) || 0;
      ctrl._discoverLock = { key: active._lockKey, turn, state: { ...ctrl._discoverState } };
    }
  } else {
    ctrl._discoverState = {
      mode: "discover",
      status: res.status === "offline" || res.status === "timeout" ? "offline" : "error",
      reason: res.status,
      error: res.error || "",
      choiceId: active.choiceId,
      latencyMs: res.latencyMs,
      model: cfg.model,
      engine,
    };
  }
  ctrl._emitCurrent();
  return ctrl.getState();
}

function endDiscover(ctrl) {
  ctrl._clearDiscoverDebounce();
  if (!ctrl._activeDiscover && !ctrl._discoverState) return;
  const client = ctrl._discoverClient || clientOf(ctrl);
  if (ctrl._activeDiscover && client) {
    client.cancelInFlight();
  }
  ctrl._discoverClient = null;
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
