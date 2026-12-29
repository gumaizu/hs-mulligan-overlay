"use strict";

/**
 * D80：出牌请求的「短路 / 裁判 / 全量」三态派发（从 `coachController` 拆出）。
 *
 * 控制器只留调度（防抖 / 令牌 / 缓存 / 状态推送），这里决定：
 *   · `short` —— 必杀 / 无分歧 / 手牌无牌可出：0 模型调用，直接给 `fallbackSteps` 硬算线；
 *   · `judge` —— 有 Line A/B 实质分歧：只喂对比块，模型只回 pick/reason/tradeoff；
 *   · `full`  —— 其余：走原 `buildCoachPrompt`。
 *
 * 拆文件的原因和 D51 起其它 main 模块一样：`coachController` 已 19KB+。
 */

const path = require("path");
const weightStore = require("../core/weightStore");
const { createPreferenceCollector } = require("../core/preferenceCollector");
const { buildCoachPrompt, buildMacroContextLine, ARENA_PRINCIPLE } = require("../core/aiCoach");
const { deriveBeatdown, buildBeatdownLine, nextMana } = require("../core/tacticalPosture");
const { buildHandRead, buildHandReadLine } = require("../core/handReadAdvisor");
const { speedFromText } = require("../core/deckProfile");
const { analyzeOpponentThreats } = require("../core/oppThreatProfile");
const { buildFallbackSteps } = require("../core/fallbackSteps");
const { formatCoachIntelSnippet } = require("../core/decisionIntelFormat");
const { buildCoachLessonLine } = require("../core/reviewDigest");
const { buildTutorPromptLine } = require("../core/tutorPredictor");
const { buildTwoTurnLethalLine } = require("../core/twoTurnLethal");
const { buildDrawOddsLine } = require("../core/drawOdds");
const { buildComboGuardLine } = require("../core/comboGuard");
const { buildOppThreatLine } = require("../core/oppThreatGuard");
const { buildOppPerspectiveLine } = require("../core/oppPerspective");
const {
  MAX_JUDGE_PROMPT,
  JUDGE_JSON_SCHEMA,
  buildJudgePrompt,
  parseJudgeResponse,
  shortCircuitReason,
} = require("../core/judgeMode");

const MODE_SHORT = "short";
const MODE_JUDGE = "judge";
const MODE_FULL = "full";

function isArenaNow(ctx) {
  return Boolean(ctx?.isArena || ctx?.trackerSnapshot?.isArena);
}

function opponentInference(ctx) {
  if (isArenaNow(ctx)) return null;
  return ctx.oppDeckInference || ctx.turnIntelligence?.oppDeck ||
    ctx.trackerSnapshot?.oppDeckInference || ctx.trackerSnapshot?.turnIntelligence?.oppDeck || null;
}

/**
 * 多条情报按优先级装入总字数预算：前排高危预警优先保留，后排装不下即止。
 * `sep` 由调用方决定（judge 用 `；`，full 用 `\n`）。
 */
function packIntelLines(lines, maxTotalChars = 280, sep = "\n") {
  const list = (Array.isArray(lines) ? lines : [lines])
    .map((s) => String(s == null ? "" : s).trim())
    .filter(Boolean);
  const rawMax = Number(maxTotalChars);
  const cap = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 280;
  const out = [];
  let used = 0;
  for (const line of list) {
    const add = out.length ? sep.length + line.length : line.length;
    if (used + add <= cap) {
      out.push(line);
      used += add;
      continue;
    }
    if (!out.length) out.push(cap <= 1 ? "…" : `${line.slice(0, cap - 1)}…`);
    break;
  }
  return out.join(sep);
}

/**
 * 决定这次请求怎么发。返回：
 *   `{mode:"short", shortReason, steps}` 或 `{mode:"judge"|"full", prompt, judge}`
 */
function planCoachRequest({ ctx = {}, turnSim = null, lineCompare = null, beatdownLine = "", handReadLine = "", anchorLines = "", prefs = null } = {}) {
  const isArena = isArenaNow(ctx);
  // D80：静默记下本回合候选线（偏好样本来源），失败不影响出建议。
  if (!isArena && prefs && turnSim && Array.isArray(turnSim.lines)) {
    try {
      prefs.recordTurn({
        gameId: ctx.gameId,
        turn: Number(ctx.boardSnapshot && (ctx.boardSnapshot.displayTurn || ctx.boardSnapshot.turn)) || 0,
        archetype: ctx.oppArchetype,
        speed: (ctx.deckProfile && ctx.deckProfile.speed) || "",
        lines: turnSim.lines,
        primaryId: lineCompare && lineCompare.primary && lineCompare.primary.id,
        alternativeId: lineCompare && lineCompare.alternative && lineCompare.alternative.id,
        boardSnapshot: ctx.boardSnapshot || null,
      });
    } catch {
      // 采集是加分项，绝不阻塞出建议
    }
  }
  const shortReason = shortCircuitReason({
    tactical: ctx.tactical,
    lineCompare,
    boardSnapshot: ctx.boardSnapshot,
    turnSim,
    cardTextIndex: ctx.cardTextIndex || null,
  });
  if (shortReason) {
    const steps = buildFallbackSteps(turnSim, ctx.tactical);
    if (steps.length) return { mode: MODE_SHORT, shortReason, steps };
  }

  // D88：full 模式补齐 myDeck 透传（上游把 myDeck 装在 turnIntelligence 里）
  const myDeck = ctx.myDeck || (ctx.turnIntelligence && ctx.turnIntelligence.myDeck) || null;
  const tutorLine = buildTutorPromptLine(ctx.boardSnapshot, {
    myDeck,
    cardTextIndex: ctx.cardTextIndex || null,
  });
  const twoTurnLine = buildTwoTurnLethalLine(ctx.boardSnapshot, {
    myDeck,
    db: ctx.db || ctx.cardDb || ctx.cardDbIndex || null,
    cardTextIndex: ctx.cardTextIndex || null,
    tactical: ctx.tactical || null,
  });
  const drawOddsLine = buildDrawOddsLine(ctx.boardSnapshot, {
    myDeck,
    ...(ctx.db || ctx.cardDb ? { db: ctx.db || ctx.cardDb } : {}),
    cardTextIndex: ctx.cardTextIndex || null,
  });
  const comboLine = isArena ? "" : buildComboGuardLine(ctx.boardSnapshot, {
    myDeck,
    keyCards: ctx.keyCards || (ctx.deckProfile && ctx.deckProfile.keyCards) || [],
    deckProfile: ctx.deckProfile || null,
    oppArchetype: ctx.oppArchetype || "",
    playedCards: ctx.playedCards || (ctx.myPlayedCards || []),
  });
  const oppThreatLine = buildOppThreatLine(ctx.boardSnapshot);
  const snap = ctx.boardSnapshot || {};
  const oppNextMana = nextMana(snap, "opp");
  const oppInference = opponentInference(ctx);
  const oppDb = ctx.db || ctx.cardDb || null;
  const oppThreats = oppInference
    ? analyzeOpponentThreats(oppInference, { nextMana: oppNextMana, cardTextIndex: ctx.cardTextIndex || null, db: oppDb })
    : null;
  const oppPlanLine = (oppThreats && oppThreats.judgeLine) || "";
  const oppPerspLine = isArena ? "" : buildOppPerspectiveLine(ctx.boardSnapshot, {
    oppInference,
    oppNextMana,
    db: oppDb,
    cardTextIndex: ctx.cardTextIndex || null,
  });
  const packedIntelLines = [
    oppThreatLine,
    oppPlanLine,
    oppPerspLine,
    comboLine,
    twoTurnLine,
    tutorLine,
    drawOddsLine,
  ];
  const oppSecrets = (Array.isArray(ctx.oppSecrets) ? (ctx.oppSecrets.length ? ctx.oppSecrets : null) : ctx.oppSecrets) || (ctx.overlayIntel && ctx.overlayIntel.oppSecrets) || (ctx.trackerSnapshot && ctx.trackerSnapshot.overlayIntel && ctx.trackerSnapshot.overlayIntel.oppSecrets) || null;
  const judge = Boolean(lineCompare && lineCompare.alternative);
  let lessonLine = "";
  let prefix = "";
  if (judge && isArena) {
    prefix = `${ARENA_PRINCIPLE}\n${buildMacroContextLine({ boardSnapshot: snap, isArena })}\n`;
    // 复盘摘要也会按历史对手原型分组，只交给它竞技场的职业与教训。
    const entries = Array.isArray(ctx.reviewEntries) ? ctx.reviewEntries : [];
    lessonLine = buildCoachLessonLine(entries.filter((e) => e?.mode === "arena").map((e) => ({
      result: e.result, oppClassZh: e.oppClassZh || e.review?.oppClassZh,
      review: { points: e.review?.review?.points || e.review?.points },
    })));
  } else if (judge) {
    lessonLine = String(ctx.lessonLine || "").replace(/\s+/g, " ").trim();
    if (!lessonLine && Array.isArray(ctx.reviewEntries)) {
      lessonLine = buildCoachLessonLine(ctx.reviewEntries, {
        deckName: ctx.deckName,
        oppArchetype: ctx.oppArchetype,
      });
    }
  }
  let prompt = judge
    ? prefix + buildJudgePrompt({
        maxChars: MAX_JUDGE_PROMPT - prefix.length,
        boardSnapshot: ctx.boardSnapshot,
        beatdownLine,
        handReadLine,
        intelSnippet: [
          formatCoachIntelSnippet(
            ctx.overlayIntel || (ctx.trackerSnapshot && ctx.trackerSnapshot.overlayIntel) || null
          ),
          packIntelLines(packedIntelLines, 280, "；"),
        ]
          .filter(Boolean)
          .join("；"),
        lineCompare,
        lessonLine,
      })
    : buildCoachPrompt({
        ...(isArena ? {
          boardSnapshot: snap, tactical: ctx.tactical, cardTextIndex: ctx.cardTextIndex,
          arenaIntel: [...packedIntelLines, beatdownLine, handReadLine],
        } : ctx),
        isArena,
        myDeck,
        tutorLine: packIntelLines(packedIntelLines, 280, "\n"),
        oppSecrets,
        oppInference,
        turnSim,
        beatdownLine,
        handReadLine,
        // D86：本局锚点 / 下回合前瞻（空串时 Prompt 自动省略）
        anchorLines,
        lineCompareBlock: (lineCompare && lineCompare.promptBlock) || "",
        requireTradeoff: false,
      });
  if (judge && isArena) {
    // 裁判模板自带固定的构筑保组件指令，不能让它与竞技场原则冲突。
    prompt = prompt.replace("组合技/防爆牌多回合防，防破坏缺核心切Plan B；", "");
  }
  return { mode: judge ? MODE_JUDGE : MODE_FULL, prompt, judge };
}

/** 裁判模式专用调用参数：自定义解析器 + 精简 schema。 */
function judgeRequestOptions() {
  return { parseFn: (raw) => parseJudgeResponse(raw), format: JUDGE_JSON_SCHEMA };
}

/**
 * 把模型结果收成最终状态字段。
 * 裁判模式：`steps` 100% 复用选定路线（A 或 B）的精确牌名与交换目标；
 * 该路线取不到步骤时退回 Line A；再取不到返回 `null`，由控制器保留错误态。
 */
const MAX_TRADEOFF_CHARS = 40;

/** 把取舍句里模型漏出的「不选B / 不选方案A」换成人能看懂的对方意图标签。 */
function humanizeTradeoff(text, rejected) {
  const raw = String(text || "");
  if (!raw) return "";
  let replaced = false;
  const label = rejected && rejected.intentLabel ? `不选${rejected.intentLabel}` : "不选另一条线";
  const out = raw.replace(/不选\s*(?:方案|路线|Line\s*)?[ABab](?=$|[，,；;：:。、\s])/g, () => {
    replaced = true;
    return label;
  });
  if (replaced && out.length > MAX_TRADEOFF_CHARS) {
    return `${out.slice(0, MAX_TRADEOFF_CHARS - 1)}…`;
  }
  return out;
}

function resolveAdvice({ mode = MODE_FULL, advice = null, lineCompare = null, turnSim = null, tactical = null, fallbackTradeoff = "" } = {}) {
  const base = advice || {};
  const rawTradeoff = base.tradeoff || fallbackTradeoff || "";
  if (mode !== MODE_JUDGE) {
    return {
      pick: base.pick,
      steps: base.steps,
      reason: base.reason,
      tradeoff: rawTradeoff,
      watchOut: base.watchOut || "",
      judge: false,
    };
  }
  const picked = base.pick === "B" && lineCompare ? lineCompare.alternative : lineCompare && lineCompare.primary;
  const rejected = lineCompare ? (base.pick === "B" ? lineCompare.primary : lineCompare.alternative) : null;
  const tradeoff = humanizeTradeoff(rawTradeoff, rejected);
  const wantB = String(base.pick || "").toUpperCase() === "B";
  const lines = turnSim && Array.isArray(turnSim.lines) ? turnSim.lines : [];
  const pickedId = picked && picked.id;
  // 选了 B 但推演里没有 B 线时，buildFallbackSteps 会退回 bestLine（A），必须同步改回 A 并改口。
  const bMissing = wantB && (!pickedId || !lines.some((l) => l && String(l.id) === String(pickedId)));
  let steps = bMissing ? [] : buildFallbackSteps(turnSim, tactical, pickedId);
  let pick = base.pick || "A";
  let reason = base.reason;
  if (!steps.length) {
    steps = buildFallbackSteps(turnSim, tactical);
    pick = "A";
    if (wantB) reason = "本地兜底 · 方案B无可用步骤，改用A";
  }
  if (!steps.length) return null;
  return { pick, steps, reason, tradeoff, watchOut: base.watchOut || "", judge: true };
}

/** 攻防定位 + 读牌（D75/D76）：纯计算，放在这里让控制器只留调度。 */
function buildCoachSignals(ctx = {}) {
  const isArena = isArenaNow(ctx);
  const oppSpeed = isArena ? "" : speedFromText(ctx.oppArchetype);
  const beatdown = deriveBeatdown({
    boardSnapshot: ctx.boardSnapshot,
    mySpeed: isArena ? "" : ctx.deckProfile?.speed || speedFromText(ctx.deckName),
    oppSpeed,
  });
  const handRead = buildHandRead({
    trackerSnapshot: ctx.trackerSnapshot || null,
    boardSnapshot: ctx.boardSnapshot,
    oppArchetype: isArena ? "" : ctx.oppArchetype,
    oppDeckProfile: isArena ? null : ctx.oppDeckProfile || null,
    cardTextIndex: ctx.cardTextIndex || null,
  });
  // D81：2 层反推要的对手上下文（下回合法力 / 手牌数 / 剩余牌库 / 推断剩余群解与单解张数）。
  const snap = ctx.boardSnapshot || {};
  const oppNextMana = nextMana(snap, "opp");
  const oppInference = opponentInference(ctx);
  const oppThreats = oppInference ? analyzeOpponentThreats(oppInference, { nextMana: oppNextMana, cardTextIndex: ctx.cardTextIndex || null }) : null;
  const sumRemain = (list) => (Array.isArray(list) ? list.reduce((s, c) => s + (Number(c && c.remain) || 0), 0) : 0);
  const aoeCopies = oppThreats ? sumRemain(oppThreats.byType && oppThreats.byType.aoe) : 0;
  const removalCopies = oppThreats ? sumRemain(oppThreats.byType && oppThreats.byType.removal) : 0;
  const oppContext = {
    oppNextMana,
    oppHandCount: Number((snap.opp && snap.opp.handCount) || 0) || 0,
    oppDeckCount: Number((snap.opp && snap.opp.deckCount) || 0) || 0,
    oppSpeed,
    expectAoeThreat: Boolean((handRead && handRead.expectAoeThreat) || aoeCopies > 0),
    ...(aoeCopies > 0 ? { aoeCopies } : {}),
    ...(removalCopies > 0 ? { removalCopies } : {}),
  };
  return {
    beatdown,
    handRead,
    oppContext,
    beatdownLine: buildBeatdownLine(beatdown),
    handReadLine: buildHandReadLine(handRead),
  };
}

/** D80：按 userData 装配权重表与偏好采集器；目录为空则纯内存（测试 / 冒烟）。 */
function createCoachLearning(userDataDir = "") {
  if (userDataDir) {
    weightStore.configure({ filePath: path.join(userDataDir, "coach-weights.json") });
  }
  const collector = createPreferenceCollector({
    filePath: userDataDir ? path.join(userDataDir, "coach-preferences.jsonl") : "",
  });
  // 每个控制器独立切换。云端改判异步返回，按原盘面拦截跨局晚到的样本。
  let arena = false;
  const arenaBoards = new WeakSet();
  return {
    weights: {
      getWeights: (speed) => arena ? { ...weightStore.DEFAULT_BUCKET } : weightStore.getWeights(speed),
    },
    prefs: {
      ...collector,
      setContext(ctx) {
        arena = isArenaNow(ctx);
        if (arena && ctx.boardSnapshot && typeof ctx.boardSnapshot === "object") arenaBoards.add(ctx.boardSnapshot);
      },
      recordRevision: (args) => !arena && !arenaBoards.has(args?.boardSnapshot) && collector.recordRevision(args),
    },
  };
}

/** 回合结束才结算上一回合出牌：observeTurn 比对整回合牌序，不在回合内提前消费。 */
function flushTurnPlays(ctrl, gameId = "") {
  if (!ctrl || !ctrl._prefs || !ctrl._turnPlays || !ctrl._turnPlays.length) return false;
  ctrl._prefs.observeTurn({ gameId, turn: ctrl._turnPlaysTurn, plays: ctrl._turnPlays });
  ctrl._turnPlays = [];
  return true;
}

function recordTurnPlay(ctrl, turn, play) {
  if (isArenaNow(ctrl._latestCtx)) return;
  const t = Number(turn) || 0;
  if (t !== ctrl._turnPlaysTurn) {
    flushTurnPlays(ctrl, ctrl._latestCtx ? ctrl._latestCtx.gameId : "");
    ctrl._turnPlaysTurn = t;
    ctrl._turnPlays = [];
  }
  if (play && play.name) ctrl._turnPlays.push({ name: String(play.name) });
}

function settleTurnPlays(ctrl, ctx) {
  ctrl._prefs?.setContext?.(ctx);
  if (isArenaNow(ctx)) {
    ctrl._turnPlays = [];
    return;
  }
  const bs = (ctx && ctx.boardSnapshot) || null;
  if (bs && bs.active === false) {
    flushTurnPlays(ctrl, ctx.gameId);
    if (typeof ctx.gameWin === "boolean") ctrl._prefs.finishGame({ gameId: ctx.gameId, win: ctx.gameWin });
    else if (ctx.gameResult === "tie" && ctrl._prefs.clearPending) ctrl._prefs.clearPending(ctx.gameId);
    return;
  }
  const curTurn = Number(bs && (bs.displayTurn || bs.turn)) || 0;
  if (curTurn && curTurn !== ctrl._turnPlaysTurn) flushTurnPlays(ctrl, ctx.gameId);
}

/** 模型失败 / 裁判路线取不到步骤时的本地兜底状态；没有具体牌返回 null。 */
function buildFallbackState({ turnSim = null, tactical = null, lineCompare = null, res = null, signature = "" } = {}) {
  const steps = buildFallbackSteps(turnSim, tactical);
  if (!steps.length) return null;
  return {
    status: "ready",
    signature,
    pick: "A",
    steps,
    reason: "本地硬算",
    tradeoff: (lineCompare && lineCompare.fallbackTradeoff) || "",
    fallback: true,
    latencyMs: res ? res.latencyMs : 0,
    model: res ? res.model : "",
  };
}

/** 构造同回合防抖锁指纹：涵盖回合、手牌、牌库、敌方奥秘与场上随从，未出现新抽牌/新奥秘/随从死亡时保持不变。 */
function buildTurnLockDigest(boardSnapshot = null, oppSecrets = null) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const turn = Number(snap.displayTurn || snap.turn) || 0;
  const handCount = Array.isArray(me.hand) ? me.hand.length : Number(me.handCount) || 0;
  const deckCount = Number(me.deckCount) || 0;
  const secSrc = Array.isArray(oppSecrets) ? oppSecrets : Array.isArray(opp.secrets) ? opp.secrets : [];
  const secIds = secSrc.map((s) => (typeof s === "string" ? s : (s && (s.cardId || s.name)) || "1")).sort().join(",");
  const secCount = secSrc.length || Number(opp.secretCount) || 0;
  const minionSig = (list) =>
    (Array.isArray(list) ? list : [])
      .map((m) => (m && (m.cardId || m.name)) || "?")
      .sort()
      .join(",");
  return `${turn}|h${handCount}|d${deckCount}|s${secCount}:${secIds}|m:${minionSig(me.minions)}|o:${minionSig(opp.minions)}`;
}

/** 同回合且锁指纹未变、已有 ready 云端结论时直接锁定复用，避免重复调用 API。 */
function shouldLockCloudAdvice({ turnChanged = false, prevDigest = "", curDigest = "", state = null } = {}) {
  if (turnChanged || !prevDigest || prevDigest !== curDigest) return false;
  if (!state || state.status !== "ready" || !Array.isArray(state.steps) || !state.steps.length) return false;
  return state.engine === "gemini" || state.source === "cloud";
}

function resetTurnGuards(ctrl, clearDiscover = false) {
  ctrl._localBaseline = null;
  ctrl._lastCombatDigest = null;
  ctrl._lastTurnLockDigest = null;
  if (clearDiscover) ctrl._discoverLock = null;
}

function checkTurnLock(ctrl, ctx, turnChanged, curDigest) {
  const d = buildTurnLockDigest(ctx && ctx.boardSnapshot, ctx && ctx.oppSecrets);
  if (shouldLockCloudAdvice({ turnChanged, prevDigest: ctrl._lastTurnLockDigest, curDigest: d, state: ctrl._state })) {
    ctrl._lastCombatDigest = curDigest;
    ctrl._lastTurnLockDigest = d;
    return true;
  }
  ctrl._lastTurnLockDigest = d;
  return false;
}

module.exports = {
  MODE_SHORT,
  MODE_JUDGE,
  MODE_FULL,
  planCoachRequest,
  packIntelLines,
  judgeRequestOptions,
  resolveAdvice,
  buildFallbackState,
  createCoachLearning,
  recordTurnPlay,
  settleTurnPlays,
  buildCoachSignals,
  buildTurnLockDigest,
  shouldLockCloudAdvice,
  resetTurnGuards,
  checkTurnLock,
};
