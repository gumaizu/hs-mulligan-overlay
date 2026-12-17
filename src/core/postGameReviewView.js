"use strict";
const { sanitizePromptText } = require("./promptContextPacker");
const MAX_TURNING_POINTS = 3;
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clip = (s, m) => { const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return t.length <= m ? t : t.slice(0, m - 1) + "…"; };
const resultZh = (r) => (r === "win" ? "胜" : r === "loss" ? "负" : r === "tie" ? "平" : "未知");
const STATUS_ZH = { not_configured: "未启用云端", timeout: "云端超时", cancelled: "云端请求被取消", invalid_format: "云端返回校验失败", error: "云端请求失败", offline: "云端离线" };

function buildLocalFallback(res) {
  const rz = resultZh(res.result), ft = num(res.finalTurn), pts = Array.isArray(res.turningPoints) ? res.turningPoints : [];
  if (res.status === "no_divergence") {
    return sanitizePromptText(`赛后复盘（${rz}·T${ft}·无分歧）：AI推荐与玩家操作一致，本局无分歧回合`);
  }
  const issues = Array.isArray(res.localIssues) ? res.localIssues.slice(0, 3) : [];
  const my = res.myClassZh || res.myDeckName || "我方", opp = res.oppArchetype || res.oppClassZh || "对手";
  const last = pts.length ? pts[pts.length - 1] : null;
  const pos = [`${rz} · T${ft}`, `${my} vs ${opp}`];
  if (last) pos.push(`终局血量 我${num(last.myHp, 30)}/敌${num(last.oppHp, 30)}`);
  let core = [];
  if (issues.length) {
    core = issues.map((it) => `T${num(it && it.turn)}${clip((it && (it.detail || it.type)) || "", 80)}`);
  } else if (pts.length) {
    const worst = pts.slice().sort((a, b) => (num(a.oppHp) - num(a.myHp)) - (num(b.oppHp) - num(b.myHp)))[0] || last;
    core.push(`T${num(worst.turn)} 关键回合：我${num(worst.myHp, 30)}血/攻${num(worst.myAtk)} vs 敌${num(worst.oppHp, 30)}血/攻${num(worst.oppAtk)}（我出:${(worst.myPlays || []).join("、") || "无"}；敌出:${(worst.oppPlays || []).join("、") || "无"}）`);
    if (Array.isArray(worst.nextDraw) && worst.nextDraw.length) core.push(`T${num(worst.turn)} 下回合实际抽到 ${worst.nextDraw.join("、")}，可对照是否错过解场/反击窗口`);
  } else {
    core.push(`T${ft} 结束，本局未记录到严苛硬失误（strict_blunder 为空），请结合回放复盘关键回合`);
  }
  const lesson = issues.length ? "复盘上述硬失误回合的出牌顺序，避免同类失误重复出现" : "关键回合优先保血/解场，避免卖血换节奏；复盘关键转折点的出牌与留牌顺序";
  const stZh = STATUS_ZH[res.status] || "云端不可用";
  return sanitizePromptText([
    `赛后复盘（${rz}·T${ft}·本地保底）`,
    `本局定位：${pos.join("｜")}`,
    `云端状态：${stZh}(${res.status || "local"})`,
    `核心问题：${core.join("；")}`,
    `改进建议：${lesson}`,
  ].join("\n"));
}

function buildCard(r) {
  const res = r || {};
  if (res.source === "gemini" && res.review) {
    const pts = (res.review.points || []).map((p) => `T${p.turn}[${p.verdict || "点评"}]${p.reason}${p.lesson ? "→" + p.lesson : ""}`);
    const card = sanitizePromptText([res.review.summary, ...pts].filter(Boolean).join("\n"));
    if (card) return card;
  }
  return buildLocalFallback(res);
}

// 渲染层展示投影：只透出已脱敏的展示字段（原始 prompt / 转折点 / 本地错题明细一律不外传）。
const RESULT_OK = new Set(["win", "loss", "tie"]);
const clipMulti = (s, m) => { const t = String(s == null ? "" : s).replace(/\r/g, "").trim(); return t.length <= m ? t : t.slice(0, m - 1) + "…"; };
function toPostGameReviewView(r) {
  if (!r || typeof r !== "object") return null;
  const hasStructured = r.source === "gemini" && r.review && typeof r.review === "object";
  const points = hasStructured && Array.isArray(r.review.points)
    ? r.review.points.slice(0, MAX_TURNING_POINTS).map((p) => ({
        turn: num(p && p.turn),
        verdict: clip(sanitizePromptText((p && p.verdict) || ""), 24),
        reason: clip(sanitizePromptText((p && p.reason) || ""), 180),
        lesson: clip(sanitizePromptText((p && p.lesson) || ""), 120),
      })).filter((p) => p.verdict || p.reason || p.lesson)
    : [];
  const summary = hasStructured ? clip(sanitizePromptText(r.review.summary || ""), 160) : "";
  const result = String(r.result || "unknown");
  const finalTurn = num(r.finalTurn);
  let card = clipMulti(sanitizePromptText(r.card || ""), 600);
  if (!card && !summary && !points.length) {
    if (!RESULT_OK.has(result) && !r.gameKey && !r.key && !r.ts) return null;
    card = `赛后复盘（${resultZh(result)}·T${finalTurn}·本地）：本局暂无足够数据生成详细复盘`;
  }
  const ts = num(r.ts);
  const key = clip(sanitizePromptText(r.gameKey || r.key || ""), 96) || (ts ? `ts:${ts}` : "");
  return {
    key,
    ts,
    source: hasStructured ? "gemini" : "local_fallback",
    result: RESULT_OK.has(result) ? result : "unknown",
    finalTurn,
    oppArchetype: clip(sanitizePromptText(r.oppArchetype || ""), 40),
    summary,
    points,
    card,
    hardMistakesCount: Array.isArray(r.localIssues) ? r.localIssues.length : 0,
  };
}

module.exports = { clip, resultZh, buildCard, toPostGameReviewView };
