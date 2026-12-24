"use strict";

/**
 * 赛后胜率曲线与「软崩盘拐点」纯本地工具（零 Electron）。
 * 口径：相邻回合胜率 prev - cur >= 0.15（15 个百分点）记软崩盘，按跌幅选 Top1-2；
 * 输出只含轻量数值字段（不挂 rawBoard / 快照引用）。TCN 用 winrate-review: 独立 gameKey、每序列首帧 reset=true。
 */

const { predictWinRate } = require("./winRateGbdt");
const { buildBoardSnapshot } = require("./boardSnapshot");
const { extractGbdtFeatures } = require("./turnScoring");

const SOFT_CRASH_DROP_MIN = 0.15, SOFT_CRASH_TOP_N = 2, MAX_MERGED = 3;
const REVIEW_TCN_KEY_PREFIX = "winrate-review", EPS = 1e-9;
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const round4 = (v) => Number(num(v).toFixed(4));

function boardSnapshotToFeatures(bs) {
  if (!bs || typeof bs !== "object") return null;
  const me = bs.me || {}, mana = bs.mana || {};
  try {
    return extractGbdtFeatures({ me, opp: bs.opp || {}, hand: Array.isArray(me.hand) ? me.hand : [], mana: num(mana.avail), _manaStart: num(mana.max) });
  } catch { return null; }
}

function defaultPredict(features, stepOpts) {
  return predictWinRate(...[features, ...new Array(10).fill(undefined), stepOpts]);
}

/** 由 [{turn, boardSnapshot?|rawBoard?|features?, game?}] 计算紧凑胜率曲线；非法帧安全跳过。 */
function buildWinRateCurve(entries, opts = {}) {
  if (!Array.isArray(entries) || !entries.length) return [];
  const predict = typeof opts.predictWinRate === "function" ? opts.predictWinRate : defaultPredict;
  const baseKey = `${REVIEW_TCN_KEY_PREFIX}:${String(opts.gameKey || "seq")}`;
  const curve = [], seenGroup = new Set();
  for (const e of entries) {
    if (!e || e.turn == null) continue;
    const hasGame = e.game !== undefined && e.game !== null && e.game !== "", group = hasGame ? String(e.game) : "";
    const firstOfGroup = !seenGroup.has(group);
    try {
      const features = e.features || boardSnapshotToFeatures(e.boardSnapshot) ||
        (e.rawBoard ? boardSnapshotToFeatures(buildBoardSnapshot(e.rawBoard, { cardIdIndex: opts.cardIdIndex || null })) : null);
      if (!features) continue;
      const raw = predict(features, { gameKey: hasGame ? `${baseKey}:g${group}` : baseKey, reset: firstOfGroup });
      if (raw === null || raw === undefined || !Number.isFinite(Number(raw))) continue;
      const p = Number(raw);
      seenGroup.add(group);
      curve.push(hasGame ? { turn: num(e.turn), winRate: round4(p), game: Number.isFinite(Number(e.game)) ? Number(e.game) : String(e.game) } : { turn: num(e.turn), winRate: round4(p) });
    } catch { /* 单帧失败不阻塞整局曲线 */ }
  }
  return curve;
}

/** 筛单回合跌幅 >= minDrop（默认 0.15）的 TopN（默认 2）软崩盘拐点，按回合升序。 */
function selectSoftCrashPoints(curve, opts = {}) {
  if (!Array.isArray(curve) || curve.length < 2) return [];
  const minDrop = Number.isFinite(Number(opts.minDrop)) ? Number(opts.minDrop) : SOFT_CRASH_DROP_MIN;
  const topN = Number.isFinite(Number(opts.topN)) ? Math.max(1, Number(opts.topN)) : SOFT_CRASH_TOP_N;
  const pts = curve.filter((p) => p && Number.isFinite(Number(p.winRate))), out = [];
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1], cur = pts[i];
    if (prev.game != null && cur.game != null && prev.game !== cur.game) continue;
    const drop = num(prev.winRate) - num(cur.winRate);
    if (drop + EPS < minDrop) continue;
    out.push({ turn: num(cur.turn), prevTurn: num(prev.turn), softCrash: true, winRateBefore: round4(prev.winRate), winRateAfter: round4(cur.winRate), winRateDrop: round4(drop) });
  }
  return out.sort((a, b) => b.winRateDrop - a.winRateDrop || a.turn - b.turn).slice(0, topN).sort((a, b) => a.turn - b.turn);
}

/** 软崩盘拐点并入既有转折点：同回合合并标注，新回合填补空位，总数封顶 MAX_MERGED，按回合升序。 */
function mergeSoftCrashTurningPoints(basePoints, game, makePoint, opts = {}) {
  const list = (Array.isArray(basePoints) ? basePoints : []).map((p) => ({ ...p }));
  const soft = Array.isArray(game && game.softCrashPoints) ? game.softCrashPoints.slice(0, SOFT_CRASH_TOP_N) : selectSoftCrashPoints(game && game.winRateCurve, opts);
  if (!soft.length) return list;
  const maxTotal = Number.isFinite(opts.maxTotal) ? opts.maxTotal : MAX_MERGED;
  let added = 0;
  for (const s of soft) {
    if (!s || s.turn == null) continue;
    const fields = { softCrash: true, prevTurn: num(s.prevTurn), winRateBefore: round4(s.winRateBefore), winRateAfter: round4(s.winRateAfter), winRateDrop: round4(s.winRateDrop) };
    const hit = list.find((p) => num(p.turn) === num(s.turn));
    if (hit) { Object.assign(hit, fields); continue; }
    if (added >= SOFT_CRASH_TOP_N || list.length >= maxTotal) continue;
    const base = typeof makePoint === "function" ? makePoint(num(s.turn)) : null;
    list.push({ turn: num(s.turn), swing: 0, myHp: 30, oppHp: 30, myAtk: 0, oppAtk: 0, myPlays: [], oppPlays: [], aiPlays: [], aiSummary: "", divergent: false, nextDraw: [], oppKeyCards: [], ...(base || {}), ...fields });
    added += 1;
  }
  return list.sort((a, b) => num(a.turn) - num(b.turn));
}

/** 供 replayAuditor.auditPowerLog 复用：opts.winRateCurve=true 时附加曲线字段，绝不触碰 issues / issueCounts。 */
function auditWinRateReview(turns, opts = {}) {
  if (!Array.isArray(turns) || opts.winRateCurve !== true) return { winRateCurve: [], softCrashPoints: [] };
  try {
    const winRateCurve = buildWinRateCurve(turns.map((t) => ({ turn: t.turn, rawBoard: t.rawBoard, game: t.game })), {
      cardIdIndex: opts.cardIdIndex, gameKey: opts.winRateGameKey || "audit", predictWinRate: opts.predictWinRate,
    });
    return { winRateCurve, softCrashPoints: selectSoftCrashPoints(winRateCurve) };
  } catch { return { winRateCurve: [], softCrashPoints: [] }; }
}

module.exports = {
  SOFT_CRASH_DROP_MIN, SOFT_CRASH_TOP_N, REVIEW_TCN_KEY_PREFIX,
  boardSnapshotToFeatures, buildWinRateCurve, selectSoftCrashPoints, mergeSoftCrashTurningPoints, auditWinRateReview,
};
