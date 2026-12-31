"use strict";

/**
 * D86：起手留牌（Mulligan）与简单回合后台前瞻的调度（从 `coachController` 拆出）。
 *
 * 两条请求共用一条铁律：**只写状态，绝不碰当前建议**。
 *   · 留牌：换牌阶段没有出牌建议，结果落 `state.mulliganAi` + `gamePlan`；
 *   · 前瞻：本回合已经给出 0.0s 本地硬算，结果只进 `gamePlan`，下一回合才生效。
 *
 * 为什么只走云端：换牌只有 30~60 秒，本地 7B 冷启动实测 25s 起（D56），
 * 一进队列就会撞上倒计时；前瞻同理，等它回来这一回合早打完了。
 * 没配密钥 / 云端失败 / 超时 —— 一律静默，锚点为空不阻塞任何东西。
 */

const { buildMulliganPrompt, buildLookaheadPrompt } = require("../core/planCoach");
const { buildCoachLessonLine, buildOppLethalWatchLine } = require("../core/reviewDigest");

function emitLog(ctrl, method, payload) {
  try {
    if (ctrl && ctrl.telemetry && typeof ctrl.telemetry[method] === "function") {
      ctrl.telemetry[method](payload);
    }
  } catch {
    // 诊断日志绝不阻塞主流程
  }
}

/** 云端是否真的可用（AI 教练未关闭 + 通道与密钥都成立才算）。 */
function cloudReady(ctrl, cfg = ctrl._readConfig()) {
  return Boolean(
    cfg &&
      cfg.enabled !== false &&
      cfg.provider &&
      cfg.provider.provider === "gemini" &&
      cfg.provider.configured
  );
}

// B07：请求和贴牌条共用同一份身份。按提示词的顺序取值，不能用同名牌代替实体。
function mulliganKey(state, game, isArena) {
  const choiceId = state.parser.mulliganChoiceId;
  const cards = game?.mulliganCards;
  if (game?.phase !== "MULLIGAN" || game.ignoredMode || choiceId == null || state.gameSeq == null ||
      !Array.isArray(cards) || !cards.length || cards.some(c => !c?.entityId || !c.cardId)) return null;
  if (new Set(cards.map(c => c.entityId)).size !== cards.length) return null;
  return JSON.stringify([state.gameSeq, choiceId, isArena,
    cards.map(c => [c.zonePos, c.entityId, c.cardId])]);
}

/**
 * 发起一次留牌请求。
 *
 * `token` 由控制器持有：新开一局 / 换牌结束 / `reset()` 都会推进令牌，
 * 晚到的旧响应只能原地作废，绝不覆盖新一局的锚点。
 */
function startMulligan(ctrl, args = {}) {
  const cfg = ctrl._readConfig();
  if (cfg && cfg.enabled === false) return null;
  const { requestKey, currentKey } = args;
  if (currentKey && !requestKey) return null;
  // D91：仅同一次选择的重复事件复用在途请求。
  const inFlight = requestKey ?? true;
  if (ctrl._mulliganInFlight === inFlight) return ctrl._mulliganTask || null;
  ctrl._mulliganInFlight = inFlight;
  ctrl._mulliganToken = (ctrl._mulliganToken || 0) + 1;
  const token = ctrl._mulliganToken;
  const gameToken = ctrl._gameToken;

  const cards = Array.isArray(args.cards) ? args.cards.map(c => ({ ...c })) : [];
  const client = ctrl.mulliganClient || ctrl.cloudClient;
  if (!cards.length || !client || !cloudReady(ctrl, cfg)) {
    ctrl._mulliganInFlight = false;
    return null;
  }

  const startedAt = Date.now();
  let lessonLine = String(args.lessonLine || "").replace(/\s+/g, " ").trim();
  let entries = null;
  if (typeof ctrl.getReviewEntries === "function") {
    try {
      const got = ctrl.getReviewEntries();
      if (Array.isArray(got)) entries = got;
    } catch {
      // 复盘数据读取失败时静默跳过注入
    }
  }
  if (!entries && Array.isArray(args.reviewEntries)) entries = args.reviewEntries;
  if (!lessonLine && entries) {
    lessonLine = buildCoachLessonLine(entries, {
      deckName: args.deckName,
      oppArchetype: args.oppArchetype,
    });
  }
  // 历史意外斩杀回流：只按对手职业/已有原型 + 我方复盘聚合，不假设对手手牌。
  const oppLethalLine = entries
    ? buildOppLethalWatchLine(entries, {
        oppClassZh: args.oppClassZh || args.opponentClassZh || "",
        oppArchetype: args.oppArchetype,
        myDeckName: args.deckName,
      })
    : "";
  const prompt = buildMulliganPrompt({ ...args, cards, lessonLine, oppLethalLine });
  const task = Promise.resolve(
    client.generateMulliganAdvice(prompt, { cardCount: cards.length })
  )
    .then((res) => {
      if (token !== ctrl._mulliganToken || gameToken !== ctrl._gameToken ||
          !cloudReady(ctrl) || (currentKey && currentKey() !== requestKey)) return null;
      const latencyMs = (res && res.latencyMs) || Date.now() - startedAt;
      if (!res || !res.ok || !res.advice) {
        const failReason =
          res && res.status === "offline" && res.error
            ? `offline: ${res.error}`
            : (res && res.status) || "empty";
        emitLog(ctrl, "logMulligan", {
          ok: false,
          latencyMs,
          anchor: "",
          triggers: [],
          reason: failReason,
          usage: res && res.usage,
        });
        return null;
      }
      ctrl.gamePlan.applyMulligan({
        anchor: res.advice.anchor,
        triggers: res.advice.triggers,
        turn: 0,
      });
      emitLog(ctrl, "logMulligan", {
        ok: true,
        latencyMs,
        anchor: res.advice.anchor || "",
        triggers: res.advice.triggers || [],
        reason: "",
        usage: res.usage,
      });
      if (typeof ctrl.onMulliganAdvice === "function") {
        const advice = {
          ...res.advice,
          requestKey,
          cards: (res.advice.cards || []).map(item => {
            const card = cards[item.slot - 1];
            return { ...item, entityId: card?.entityId, cardId: card?.cardId, isArena: !!args.isArena };
          }),
        };
        ctrl.onMulliganAdvice(advice, { latencyMs: res.latencyMs, model: res.model });
      }
      return res;
    })
    .catch(() => {
      if (token === ctrl._mulliganToken) {
        emitLog(ctrl, "logMulligan", {
          ok: false,
          latencyMs: Date.now() - startedAt,
          anchor: "",
          triggers: [],
          reason: "exception",
        });
      }
      return null;
    })
    .finally(() => {
      if (token === ctrl._mulliganToken) ctrl._mulliganInFlight = false;
    });
  ctrl._mulliganTask = task;
  return task;
}

/** 换牌结束：推进令牌，晚到的留牌结果直接作废。 */
function endMulligan(ctrl) {
  ctrl._mulliganToken = (ctrl._mulliganToken || 0) + 1;
  ctrl._mulliganInFlight = false;
}

/**
 * 简单回合的后台前瞻。
 *
 * 四道闸，缺一不可：
 *   ① 后台客户端必须存在且云端可用（`backgroundClient` 与主客户端分开，避免互相 cancel）；
 *   ② 本回合还没发过（`_lookaheadTurn`）——每回合最多 1 次；
 *   ③ 令牌未变（`_lookaheadToken`）——新回合 / `reset()` 会让旧响应作废；
 *   ④ 对局未换（`_gameToken`）——换局后旧前瞻一个字都不许写进新局的锚点。
 *
 * 返回值只给测试用：生产路径不 `await`，也不读结果。
 */
function maybeLookahead(ctrl, ctx) {
  const client = ctrl.backgroundClient;
  const snap = ctx && ctx.boardSnapshot;
  const turn = Number(snap && (snap.displayTurn || snap.turn)) || 0;
  if (!turn) return null;
  if (ctrl._lookaheadTurn === turn) return null;

  if (!client || typeof client.generateLookahead !== "function" || !cloudReady(ctrl)) {
    if (ctrl._lookaheadSkipTurn !== turn) {
      ctrl._lookaheadSkipTurn = turn;
      emitLog(ctrl, "logLookahead", {
        triggered: false,
        ok: false,
        turn,
        reason: !client ? "no_client" : "cloud_not_ready",
      });
    }
    return null;
  }
  ctrl._lookaheadTurn = turn;

  const token = ++ctrl._lookaheadToken;
  const gameToken = ctrl._gameToken;
  const ledger = ctx && ctx.trackerSnapshot && ctx.trackerSnapshot.ledger;
  const prompt = buildLookaheadPrompt({
    boardSnapshot: snap,
    ledgerLines: (ledger && ledger.lines && ledger.lines.text) || "",
    plan: ctrl.gamePlan.snapshot(),
    deckName: ctx.deckName,
    oppArchetype: ctx.oppArchetype,
    metaMatch: ctx.metaMatch || null,
    reviewEntries: ctx.reviewEntries || null,
  });

  const startedAt = Date.now();
  const task = Promise.resolve(client.generateLookahead(prompt))
    .then((res) => {
      const latencyMs = (res && res.latencyMs) || Date.now() - startedAt;
      if (token !== ctrl._lookaheadToken || gameToken !== ctrl._gameToken) {
        emitLog(ctrl, "logLookahead", { triggered: true, ok: false, turn, reason: "stale", latencyMs });
        return null;
      }
      if (!res || !res.ok || !res.advice) {
        emitLog(ctrl, "logLookahead", {
          triggered: true,
          ok: false,
          turn,
          reason: (res && res.status) || "empty",
          latencyMs,
          usage: res && res.usage,
        });
        return null;
      }
      const before = ctrl.gamePlan.snapshot();
      ctrl.gamePlan.applyLookahead(res.advice, { turn });
      const after = ctrl.gamePlan.snapshot();
      emitLog(ctrl, "logLookahead", {
        triggered: true,
        ok: true,
        turn,
        refreshedAnchor: Boolean(after.anchor && after.anchor !== before.anchor),
        refreshedNextTurn: Boolean(after.nextTurnPlan && after.nextTurnPlan !== before.nextTurnPlan),
        refreshedWatchOut: Boolean(after.watchOut && after.watchOut !== before.watchOut),
        refreshedTriggers: JSON.stringify(after.triggers || []) !== JSON.stringify(before.triggers || []),
        reason: "",
        latencyMs,
        usage: res.usage,
      });
      return res;
    })
    .catch(() => {
      emitLog(ctrl, "logLookahead", {
        triggered: true,
        ok: false,
        turn,
        reason: "exception",
        latencyMs: Date.now() - startedAt,
      });
      return null;
    });
  ctrl._lookaheadTask = task;
  return task;
}

module.exports = { startMulligan, endMulligan, maybeLookahead, mulliganKey };
