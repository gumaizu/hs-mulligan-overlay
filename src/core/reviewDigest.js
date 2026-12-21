"use strict";

/** 近 N 局错题 / 弱点总结：纯计算，零 Electron / IO 依赖。 */

const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const clean = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
const resOf = (e) => {
  const r = String((e && e.result) || "").toLowerCase();
  return r === "win" || r === "loss" || r === "tie" ? r : "unknown";
};
const reviewOf = (e) => (e && e.review && typeof e.review === "object" ? e.review : null);
const pointsOf = (rev) => {
  if (!rev) return [];
  const st = rev.review && typeof rev.review === "object" ? rev.review : null;
  const pts = st && Array.isArray(st.points) ? st.points : Array.isArray(rev.points) ? rev.points : [];
  return pts.filter((p) => p && typeof p === "object");
};
const mistakesOf = (rev) => {
  if (!rev) return 0;
  if (Array.isArray(rev.localIssues)) return rev.localIssues.length;
  const n = rev.hardMistakesCount != null ? rev.hardMistakesCount : rev.review && rev.review.hardMistakesCount;
  return Math.max(0, Math.round(num(n)));
};
const oppOf = (e, rev) =>
  clean(
    (rev && (rev.oppArchetype || rev.oppClassZh)) ||
      (e && (e.oppArchetype || e.oppClassZh || e.oppName || e.oppSlug)) ||
      ""
  );

function buildReviewDigest(entries, { limit = 20 } = {}) {
  const n = Math.max(0, Math.floor(num(limit, 20)));
  const list = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && typeof e === "object")
    .slice(0, n);

  let wins = 0,
    losses = 0,
    ties = 0,
    hardMistakesTotal = 0;
  const verdictCounts = new Map();
  const lessonSet = new Set();
  const recentLessons = [];
  const matchupMap = new Map();

  for (const e of list) {
    const result = resOf(e);
    if (result === "win") wins += 1;
    else if (result === "loss") losses += 1;
    else if (result === "tie") ties += 1;

    const rev = reviewOf(e);
    hardMistakesTotal += mistakesOf(rev);

    for (const p of pointsOf(rev)) {
      const verdict = clean(p.verdict);
      if (verdict) verdictCounts.set(verdict, (verdictCounts.get(verdict) || 0) + 1);
      const lesson = clean(p.lesson);
      if (lesson && !lessonSet.has(lesson) && recentLessons.length < 3) {
        lessonSet.add(lesson);
        recentLessons.push(lesson);
      }
    }

    const opp = oppOf(e, rev);
    if (opp && result !== "unknown") {
      const m = matchupMap.get(opp) || { name: opp, games: 0, wins: 0, losses: 0, ties: 0 };
      m.games += 1;
      if (result === "win") m.wins += 1;
      else if (result === "loss") m.losses += 1;
      else m.ties += 1;
      matchupMap.set(opp, m);
    }
  }

  const total = list.length;
  const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;

  const topVerdicts = Array.from(verdictCounts, ([verdict, count]) => ({ verdict, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  const worstMatchups = Array.from(matchupMap.values())
    .map((m) => ({
      name: m.name,
      games: m.games,
      wins: m.wins,
      losses: m.losses,
      winRate: Math.round((m.wins / m.games) * 100),
    }))
    .filter((m) => m.games >= 2 && m.winRate < 50)
    .sort((a, b) => a.winRate - b.winRate || b.games - a.games || a.name.localeCompare(b.name))
    .slice(0, 3);

  let summaryText = "";
  if (total > 0) {
    const parts = [`近${total}局${wins}胜${losses}负${ties ? `${ties}平` : ""}，胜率${winRate}%`];
    if (hardMistakesTotal > 0) parts.push(`硬失误${hardMistakesTotal}次`);
    if (worstMatchups.length) parts.push(`最怕${worstMatchups[0].name}(${worstMatchups[0].winRate}%)`);
    else if (topVerdicts.length) parts.push(`高频问题：${topVerdicts[0].verdict}`);
    summaryText = parts.join("，");
    if (summaryText.length > 80) summaryText = summaryText.slice(0, 79) + "…";
  }

  return {
    total,
    wins,
    losses,
    ties,
    winRate,
    hardMistakesTotal,
    topVerdicts,
    worstMatchups,
    recentLessons,
    summaryText,
  };
}

/** 把近期复盘浓缩成 1 行教练提醒（空数据 / 无可提炼内容返回 ""）。 */
function buildCoachLessonLine(entries, opts) {
  try {
    const { deckName = "", oppArchetype = "", limit = 20, maxChars = 64 } =
      opts && typeof opts === "object" ? opts : {};
    const n = Math.max(0, Math.floor(num(limit, 20)));
    const max = Math.max(1, Math.floor(num(maxChars, 64)));
    if (!Array.isArray(entries) || n <= 0) return "";
    const valid = entries
      .filter((e) => e && typeof e === "object" && !(!reviewOf(e) && resOf(e) === "unknown"))
      .slice(0, n);
    if (!valid.length) return "";

    const wantOpp = clean(oppArchetype).toLowerCase();
    const wantDeck = clean(deckName).toLowerCase();
    const deckOf = (e) => {
      const rev = reviewOf(e);
      return clean(
        (e && (e.deckName || e.myDeckName || e.myDeck)) ||
          (rev && (rev.deckName || rev.myDeckName || rev.myDeck)) ||
          ""
      ).toLowerCase();
    };

    let picked = null;
    if (wantOpp) {
      const sameOpp = valid.filter((e) => oppOf(e, reviewOf(e)).toLowerCase() === wantOpp);
      if (sameOpp.length >= 2) picked = sameOpp;
    }
    if (!picked && wantDeck) {
      const sameDeck = valid.filter((e) => deckOf(e) === wantDeck);
      if (sameDeck.length >= 2) picked = sameDeck;
    }

    const digest = buildReviewDigest(picked || valid, { limit: n });
    const lesson = clean(digest.recentLessons[0] || "");
    const matchup = digest.worstMatchups[0] || null;
    const verdict = digest.topVerdicts[0] || null;
    if (!lesson && !matchup && !verdict) return "";

    const parts = [];
    if (matchup) {
      parts.push(
        `对${clean(matchup.name)} ${matchup.wins}胜${matchup.losses}负(${matchup.winRate}%)`
      );
    } else if (verdict) {
      parts.push(`高频：${clean(verdict.verdict)}`);
    }
    if (lesson) parts.push(`教训：${lesson}`);
    let line = `【复盘提醒】${parts.join("；")}`;
    if (line.length > max) line = `${line.slice(0, Math.max(1, max - 1))}…`;
    return line;
  } catch {
    return "";
  }
}

module.exports = { buildReviewDigest, buildCoachLessonLine };
