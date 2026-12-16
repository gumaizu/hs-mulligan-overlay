"use strict";

/** 圣光罗盘局末记录器：立即入库基础对局 + 异步复盘按 id 原位 upsert（零 Electron 依赖）。 */

function normResult(r) {
	const s = String(r || "").toLowerCase();
	return s === "win" || s === "loss" || s === "tie" ? s : s === "concede" || s === "conceded" ? "loss" : "unknown";
}
function resolveNames(state, my, opp) {
	const s = state || {}, d = s.selectedDeckFull;
	const myName = (d && (d["卡组原型"] || d["卡组名称"])) || (s.autoMatch && (s.autoMatch.userDeckName || s.autoMatch.archetype)) || my;
	return { myName, oppName: s.lastOppArchetype || opp };
}
function endedAtOf(p, fb) {
	return new Date(Number(p && p.gameEndTs) || Number(fb) || Date.now()).toISOString();
}
function notifyHub(state, e) {
	if (e && state && state.hub && typeof state.hub.onReviewSaved === "function") {
		try { state.hub.onReviewSaved(e); } catch { /* ignore */ }
	}
	return e;
}
function recordGameStart({ state, payload, result, turns, mySlug, oppSlug, status, lastTurn } = {}) {
	const store = state && state.reviewHistory;
	if (!store || typeof store.upsert !== "function") return null;
	const res = normResult(result), id = String((payload && payload.fingerprint) || `game:${Number(lastTurn) || 0}:${res}`).trim();
	if (!id) return null;
	const n = resolveNames(state, mySlug, oppSlug);
	const e = store.upsert({
		id, endedAt: endedAtOf(payload), result: res, turns: Number(turns) || 0,
		mySlug: mySlug || "unknown", myName: n.myName, oppSlug: oppSlug || "unknown", oppName: n.oppName,
		status: status || "recorded", reviewReason: "", review: null,
	});
	return notifyHub(state, e);
}
function recordGameReview({ state, rv, game, payload, mySlug, oppSlug } = {}) {
	const store = state && state.reviewHistory;
	if (!store || typeof store.upsert !== "function" || !rv) return null;
	const s = state || {}, my = mySlug || "unknown", opp = oppSlug || s.lastOppRadarSlug || "unknown", n = resolveNames(s, my, opp);
	const id = String(rv.gameKey || (game && game.key) || (rv.ts ? `ts:${rv.ts}` : "")).trim();
	if (!id) return null;
	const e = store.upsert({
		id, endedAt: endedAtOf(payload, rv.ts), result: normResult(rv.result || (game && game.result)),
		turns: Number((game && game.finalTurn) || rv.finalTurn) || 0,
		mySlug: my, myName: n.myName, oppSlug: opp, oppName: s.lastOppArchetype || rv.oppArchetype || (game && game.oppArchetype) || n.oppName,
		status: rv.status || "", reviewReason: rv.reviewReason || "", review: rv,
	});
	return notifyHub(s, e);
}

module.exports = { normResult, resolveNames, recordGameStart, recordGameReview };
