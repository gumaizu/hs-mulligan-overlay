"use strict";

/** 圣光罗盘局末记录器：立即入库基础对局 + 异步复盘按 id 原位 upsert（零 Electron 依赖）。 */

const {
	MATCH_MODE_ARENA,
	MATCH_MODE_STANDARD,
	isEffectiveArenaMatch,
	modeToNullableArena,
} = require("../core/matchIdentity");

function normResult(r) {
	const s = String(r || "").toLowerCase();
	return s === "win" || s === "loss" || s === "tie" ? s : s === "concede" || s === "conceded" ? "loss" : "unknown";
}
function resolveIsArena(state, isArena) {
	if (state && state.matchIdentity && typeof state.matchIdentity.hasValidMatchIdentity === "function" && state.matchIdentity.hasValidMatchIdentity()) {
		return isEffectiveArenaMatch(state);
	}
	if (typeof isArena === "boolean") return isArena;
	if (state && typeof state.isArenaMatch === "boolean") return state.isArenaMatch;
	return isEffectiveArenaMatch(state, isArena);
}
const ARENA_DECK = Object.freeze({ mode: "arena", myName: "地下竞技场", mySlug: "arena" });

function resolveNames(state, my, opp, arena, settlement) {
	if (settlement) {
		if (settlement.matchMode === MATCH_MODE_ARENA) {
			return { ...ARENA_DECK, oppName: settlement.oppSlug === "unknown" ? "" : settlement.oppSlug || "" };
		}
		if (settlement.matchMode === MATCH_MODE_STANDARD) {
			return { myName: settlement.myDeckName || my, oppName: settlement.oppArchetype || opp };
		}
		return { myName: settlement.myDeckName || "未知卡组", oppName: "" };
	}
	if (arena === true) return { ...ARENA_DECK, oppName: opp || "" };
	if (arena === null && state && state.sceneSync) return { myName: "未知卡组", oppName: "" };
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
function recordGameStart({ state, payload, result, turns, mySlug, oppSlug, status, lastTurn, isArena, settlement } = {}) {
	const store = state && state.reviewHistory;
	if (!store || typeof store.upsert !== "function") return null;
	const res = normResult(settlement ? settlement.result : result);
	const id = String((settlement && settlement.fingerprint) || (payload && payload.fingerprint) || `game:${Number(lastTurn) || 0}:${res}`).trim();
	if (!id) return null;
	const arena = settlement ? modeToNullableArena(settlement.matchMode) : resolveIsArena(state, isArena);
	const my = (settlement && settlement.mySlug) || mySlug || "unknown";
	const opp = (settlement && settlement.oppSlug) || oppSlug || "unknown";
	const names = resolveNames(state, my, opp, arena, settlement);
	let e = null;
	try {
		e = store.upsert({
			id, endedAt: endedAtOf(settlement || payload), result: res,
			turns: Number(settlement ? settlement.turns : turns) || 0,
			mySlug: my, oppSlug: opp, ...names,
			status: status || "recorded", reviewReason: "", review: null,
		});
	} catch {
		return null;
	}
	return notifyHub(state, e);
}
function recordGameReview({ state, rv, game, payload, mySlug, oppSlug, isArena, settlement } = {}) {
	const store = state && state.reviewHistory;
	if (!store || typeof store.upsert !== "function" || !rv) return null;
	const arena = settlement ? modeToNullableArena(settlement.matchMode) : resolveIsArena(state, isArena);
	const my = (settlement && settlement.mySlug) || mySlug || "unknown";
	const opp = (settlement && settlement.oppSlug) || oppSlug || (arena === false && state && state.lastOppRadarSlug) || "unknown";
	const names = resolveNames(state, my, arena === true ? oppSlug : opp, arena, settlement);
	if (!settlement && arena !== true && !(arena === null && state && state.sceneSync)) {
		names.oppName = (state && state.lastOppArchetype) || rv.oppArchetype || game?.oppArchetype || names.oppName;
	}
	const id = String((settlement && settlement.fingerprint) || rv.gameKey || (game && game.key) || (rv.ts ? `ts:${rv.ts}` : "")).trim();
	if (!id) return null;
	let e = null;
	try {
		e = store.upsert({
			id, endedAt: endedAtOf(settlement || payload, rv.ts), result: normResult(rv.result || (game && game.result)),
			turns: Number((settlement && settlement.turns) || (game && game.finalTurn) || rv.finalTurn) || 0,
			mySlug: my, oppSlug: opp, ...names,
			status: rv.status || "", reviewReason: rv.reviewReason || "",
			review: arena === true ? { ...rv, myDeckName: ARENA_DECK.myName, oppArchetype: "" } : rv,
		});
	} catch {
		return null;
	}
	return notifyHub(state, e);
}

module.exports = { ARENA_DECK, resolveIsArena, normResult, recordGameStart, recordGameReview };
