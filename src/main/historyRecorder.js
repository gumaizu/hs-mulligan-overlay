"use strict";

/** 圣光罗盘局末记录器：立即入库基础对局 + 异步复盘按 id 原位 upsert（零 Electron 依赖）。 */

function normResult(r) {
	const s = String(r || "").toLowerCase();
	return s === "win" || s === "loss" || s === "tie" ? s : s === "concede" || s === "conceded" ? "loss" : "unknown";
}
function resolveIsArena(state, isArena) {
	return Boolean(isArena ?? state?.isArenaMatch ?? state?.sceneSync?.isArenaMatch?.());
}
const ARENA_DECK = Object.freeze({ mode: "arena", myName: "地下竞技场", mySlug: "arena" });

function resolveNames(state, my, opp, arena) {
	if (arena) return { ...ARENA_DECK, oppName: opp || "" };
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
function recordGameStart({ state, payload, result, turns, mySlug, oppSlug, status, lastTurn, isArena } = {}) {
	const store = state && state.reviewHistory;
	if (!store || typeof store.upsert !== "function") return null;
	const res = normResult(result), id = String((payload && payload.fingerprint) || `game:${Number(lastTurn) || 0}:${res}`).trim();
	if (!id) return null;
	const names = resolveNames(state, mySlug, oppSlug, resolveIsArena(state, isArena));
	let e = null;
	try {
		e = store.upsert({
			id, endedAt: endedAtOf(payload), result: res, turns: Number(turns) || 0,
			mySlug: mySlug || "unknown", oppSlug: oppSlug || "unknown", ...names,
			status: status || "recorded", reviewReason: "", review: null,
		});
	} catch {
		return null;
	}
	return notifyHub(state, e);
}
function recordGameReview({ state, rv, game, payload, mySlug, oppSlug, isArena } = {}) {
	const store = state && state.reviewHistory;
	if (!store || typeof store.upsert !== "function" || !rv) return null;
	const arena = resolveIsArena(state, isArena);
	const my = mySlug || "unknown", opp = oppSlug || (!arena && state.lastOppRadarSlug) || "unknown";
	const names = resolveNames(state, my, arena ? oppSlug : opp, arena);
	if (!arena) names.oppName = state.lastOppArchetype || rv.oppArchetype || game?.oppArchetype || names.oppName;
	const id = String(rv.gameKey || (game && game.key) || (rv.ts ? `ts:${rv.ts}` : "")).trim();
	if (!id) return null;
	let e = null;
	try {
		e = store.upsert({
			id, endedAt: endedAtOf(payload, rv.ts), result: normResult(rv.result || (game && game.result)),
			turns: Number((game && game.finalTurn) || rv.finalTurn) || 0,
			mySlug: my, oppSlug: opp, ...names,
			status: rv.status || "", reviewReason: rv.reviewReason || "",
			review: arena ? { ...rv, myDeckName: ARENA_DECK.myName, oppArchetype: "" } : rv,
		});
	} catch {
		return null;
	}
	return notifyHub(state, e);
}

module.exports = { ARENA_DECK, resolveIsArena, normResult, recordGameStart, recordGameReview };
