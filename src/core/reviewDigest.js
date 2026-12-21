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

const BURST_TEXT_RE =
  /(?:被|遭|吃|挨|对手|对面|敌方|空场|隐藏|突然|意外)[^。；]{0,12}(?:斩杀|直伤|空场|爆发|连招)|(?:斩杀|直伤|空场|爆发|连招)[^。；]{0,8}(?:输|带走|秒|击杀|打穿|死)/;

const isLossEntry = (e) => {
  const r = resOf(e);
  if (r === "loss") return true;
  if (r === "win" || r === "tie") return false;
  return String((reviewOf(e) || {}).result || "").toLowerCase() === "loss";
};

const traceOf = (e) => {
  const rev = reviewOf(e) || {};
  const raw =
    rev.oppLethalTrace ||
    (rev.review && rev.review.oppLethalTrace) ||
    (e && e.oppLethalTrace) ||
    null;
  if (Array.isArray(raw)) return raw.filter((x) => x && typeof x === "object");
  if (raw && typeof raw === "object") return [raw];
  return [];
};

/**
 * 捕获「对手意想不到的斩杀」：输局里单回合掉血远超上回合明面场攻。
 * 优先读全量 oppLethalTrace；旧记录缺失时退化到 turningPoints + review.points 文本。
 */
function detectUnexpectedLethal(entry) {
  try {
    if (!entry || typeof entry !== "object" || !isLossEntry(entry)) return null;
    const rev = reviewOf(entry) || {};
    const trace = traceOf(entry);
    let best = null;
    if (trace.length) {
      const sorted = trace
        .map((t, i) => ({ ...t, turn: num(t.turn, i + 1) }))
        .sort((a, b) => a.turn - b.turn);
      for (const t of sorted) {
        const before = num(t.myHpBefore, 30);
        const after = num(t.myHpAfter, before);
        const drop = before - after;
        if (drop < 4) continue;
        const vis = Math.max(0, num(t.oppVisibleAtk));
        if (drop <= vis) continue;
        const finalBlow = after <= 0;
        if (!finalBlow && drop < 8) continue;
        const plays = Array.isArray(t.oppPlays) ? t.oppPlays.map(clean).filter(Boolean) : [];
        const cand = {
          turn: num(t.turn),
          drop,
          visibleAtk: vis,
          cards: plays.slice(0, 3),
          kind: vis === 0 ? "空场直伤" : "隐藏爆发",
        };
        if (!best || (finalBlow && best.drop <= 0) || drop > best.drop) best = cand;
      }
      if (best) return best;
    }

    const pts = [];
    for (const src of [rev.turningPoints, rev.turns, rev.review && rev.review.turningPoints]) {
      if (Array.isArray(src)) for (const p of src) if (p && typeof p === "object") pts.push(p);
    }
    pts.sort((a, b) => num(a.turn) - num(b.turn));
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const before = num(prev.myHp, 30);
      const after = num(cur.myHp, before);
      const drop = before - after;
      if (drop < 4) continue;
      const vis = Math.max(0, num(prev.oppAtk));
      if (drop <= vis) continue;
      const finalBlow = after <= 0;
      if (!finalBlow && drop < 8) continue;
      const plays = Array.isArray(cur.oppPlays) ? cur.oppPlays.map(clean).filter(Boolean) : [];
      const cand = {
        turn: num(cur.turn, i + 1),
        drop,
        visibleAtk: vis,
        cards: plays.slice(0, 3),
        kind: vis === 0 ? "空场直伤" : "隐藏爆发",
      };
      if (!best || (finalBlow && best.drop <= 0) || drop > best.drop) best = cand;
    }
    if (best) return best;

    for (const p of pointsOf(rev)) {
      const verdict = clean(p.verdict);
      if (/合理/.test(verdict)) continue;
      const text = `${clean(p.reason)} ${clean(p.lesson)}`.trim();
      if (!BURST_TEXT_RE.test(text)) continue;
      return {
        turn: num(p.turn),
        drop: 0,
        visibleAtk: 0,
        cards: [],
        kind: /空场/.test(text) ? "空场直伤" : "隐藏爆发",
        text: text.slice(0, 60),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** 按对手职业/原型（可选我方卡组）聚合近期「意外斩杀」样本。 */
function collectUnexpectedLethals(entries, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const limit = Math.max(1, Math.floor(num(o.limit, 20)));
  const list = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && typeof e === "object")
    .slice(0, limit);
  const oppKeys = [clean(o.oppArchetype), clean(o.oppClassZh)]
    .map((s) => s.toLowerCase())
    .filter(Boolean);
  const wantDeck = clean(o.myDeckName || o.deckName || "").toLowerCase();
  const oppLabels = (e) => {
    const rev = reviewOf(e) || {};
    return [rev.oppArchetype, rev.oppClassZh, e.oppArchetype, e.oppClassZh, e.oppName, e.oppSlug]
      .map((s) => clean(s).toLowerCase())
      .filter(Boolean)
      .join("|");
  };
  const deckLabels = (e) => {
    const rev = reviewOf(e) || {};
    return [e.deckName, e.myDeckName, e.myName, rev.deckName, rev.myDeckName]
      .map((s) => clean(s).toLowerCase())
      .filter(Boolean)
      .join("|");
  };

  let pool = list;
  if (oppKeys.length) {
    pool = list.filter((e) => {
      const lab = oppLabels(e);
      return oppKeys.some((k) => lab.includes(k));
    });
  }
  if (wantDeck) {
    const byDeck = (oppKeys.length ? pool : list).filter((e) => deckLabels(e).includes(wantDeck));
    if (byDeck.length) pool = byDeck;
    else if (!oppKeys.length) pool = [];
  }

  let hits = 0,
    maxDrop = 0,
    turnSum = 0,
    turnN = 0;
  const cardCounts = new Map();
  const kindCounts = new Map();
  for (const e of pool) {
    const r = detectUnexpectedLethal(e);
    if (!r) continue;
    hits += 1;
    if (r.drop > maxDrop) maxDrop = r.drop;
    if (r.turn > 0) {
      turnSum += r.turn;
      turnN += 1;
    }
    if (r.kind) kindCounts.set(r.kind, (kindCounts.get(r.kind) || 0) + 1);
    for (const c of r.cards || []) {
      const n = clean(c);
      if (n) cardCounts.set(n, (cardCounts.get(n) || 0) + 1);
    }
  }
  const cards = Array.from(cardCounts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 2)
    .map((x) => x.name);
  const kind =
    Array.from(kindCounts, ([k, count]) => ({ k, count })).sort((a, b) => b.count - a.count)[0]?.k ||
    "";
  return {
    games: pool.length,
    hits,
    cards,
    turn: turnN ? Math.round(turnSum / turnN) : 0,
    drop: maxDrop,
    kind,
  };
}

/** 一行回流提醒：同对手历史上多次被意外斩杀时，指示模型优先写入 watch_out。 */
function buildOppLethalWatchLine(entries, opts) {
  try {
    const o = opts && typeof opts === "object" ? opts : {};
    const max = Math.max(1, Math.floor(num(o.maxChars, 64)));
    const agg = collectUnexpectedLethals(entries, o);
    if (!agg || agg.hits <= 0) return "";
    const opp = clean(o.oppLabel || o.oppArchetype || o.oppClassZh || "该对手");
    const floor = Math.max(4, Math.min(12, agg.drop > 0 ? Math.ceil(agg.drop) : 8));
    const cards = agg.cards.length ? `(${agg.cards.join("/")})` : "";
    const turn = agg.turn > 0 ? `T${agg.turn}` : "";
    const line = `【防意外斩杀】对${opp}${agg.games}局${agg.hits}次被${turn}${agg.kind}${cards}，watch_out优先写防直伤/留${floor}血`;
    return line.length > max ? `${line.slice(0, Math.max(1, max - 1))}…` : line;
  } catch {
    return "";
  }
}

module.exports = {
  buildReviewDigest,
  buildCoachLessonLine,
  detectUnexpectedLethal,
  collectUnexpectedLethals,
  buildOppLethalWatchLine,
};
