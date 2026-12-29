"use strict";
const fs = require("fs"), path = require("path");
const { ARENA_DECK, normResult } = require("./historyRecorder");
const TELEMETRY_FILE = "coach-telemetry.jsonl", MARKER_FILE = "match-history.backfill.json", RESULT_ZH = { win: "胜", loss: "负", tie: "平" };

function clipText(v, m) {
	const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
	return s.length <= m ? s : s.slice(0, Math.max(0, m - 1)) + "…";
}
function readTelemetry(fsImpl, p) {
	const out = [];
	try {
		if (!fsImpl.existsSync(p)) return out;
		for (const line of String(fsImpl.readFileSync(p, "utf8") || "").split(/\r?\n/)) {
			const s = line.trim();
			if (!s) continue;
			try { const o = JSON.parse(s); if (o && typeof o === "object") out.push(o); } catch { /* ignore */ }
		}
	} catch { return []; }
	return out;
}
function divergencesOf(rel) {
	const rows = [];
	for (const o of rel) {
		if (!o || (o.type !== "free_plan" && o.type !== "coach")) continue;
		const local = String(o.localSig || "").trim(), cloud = String(o.cloudSig || "").trim();
		if ((!local && !cloud) || local === cloud) continue;
		rows.push({ ts: String(o.ts || ""), turn: Number(o.turn) || 0, verdict: o.type === "coach" ? "出牌分歧" : "路线分歧", reason: `本地：${clipText(local || "无", 60)} ｜ 云端：${clipText(cloud || "无", 60)}`, lesson: "" });
	}
	rows.sort((a, b) => a.ts.localeCompare(b.ts) || a.turn - b.turn);
	const picked = rows.slice(-3);
	picked.sort((a, b) => a.turn - b.turn || a.ts.localeCompare(b.ts));
	return picked.map(({ turn, verdict, reason, lesson }) => ({ turn, verdict, reason, lesson }));
}
function buildHistoryReview(end, rel) {
	const result = normResult(end.result), turns = Math.max(0, Number(end.turns) || 0);
	const mySlug = String(end.mySlug || "unknown"), oppSlug = String(end.oppSlug || "unknown"), points = divergencesOf(rel), top = points.length ? points[points.length - 1] : null;
	const status = String(end.status || "history");
	const summary = points.length ? `历史遥测：本地/云端分歧 ${points.length} 处，最近 T${top.turn || "?"}` : "历史遥测：本局未记录到本地/云端分歧";
	const core = status.startsWith("hit:") ? `严格失误命中：${clipText(status, 60)}` : points.length ? `T${top.turn || "?"} 本地与云端路线不一致` : "历史遥测未记录到明显失误";
	const advice = points.length ? `回看 T${top.turn || "?"} 本地硬算与云端建议差异` : "结合对局回放复核关键回合出牌与留牌";
	const card = `本局定位：历史遥测 · ${RESULT_ZH[result] || "未知"} · T${turns} · ${mySlug} vs ${oppSlug}\n核心问题：${core}\n改进建议：${advice}`;
	return {
		ok: true, source: "history_telemetry", status, result, finalTurn: turns, myDeckName: mySlug, oppArchetype: oppSlug,
		reviewReason: "history_telemetry", turningPoints: [], localIssues: [], review: { summary, points }, card, ts: Date.parse(end.ts) || Date.now(),
	};
}
function backfillHistory({ store, userDataDir = "", fsImpl = fs, telemetryFile = "", markerFile = "" } = {}) {
	const dir = userDataDir || (store && store.filePath ? path.dirname(store.filePath) : "");
	if (!store || typeof store.upsert !== "function" || !dir) return { scanned: 0, imported: 0, skipped: true, reason: "no_store" };
	const tel = telemetryFile || path.join(dir, TELEMETRY_FILE), mark = markerFile || path.join(dir, MARKER_FILE);
	try { if (!fsImpl.existsSync(tel)) return { scanned: 0, imported: 0, skipped: true, reason: "no_telemetry" }; } catch { return { scanned: 0, imported: 0, skipped: true, reason: "no_telemetry" }; }
	try {
		if (fsImpl.existsSync(mark)) {
			const m = JSON.parse(String(fsImpl.readFileSync(mark, "utf8") || "{}"));
			if (m && m.done) return { scanned: 0, imported: 0, skipped: true, reason: "already_backfilled" };
		}
	} catch { /* ignore */ }
	const events = readTelemetry(fsImpl, tel).filter((o) => o && typeof o.ts === "string");
	events.sort((a, b) => a.ts.localeCompare(b.ts));
	const ends = events.filter((o) => o.type === "blunder_end"), existing = new Set((store.list ? store.list() : []).map((e) => e.id)), seen = new Set(), imported = [];
	let prevTs = 0;
	for (const end of ends) {
		const endTs = Date.parse(end.ts) || 0, result = normResult(end.result), id = `hist:${end.ts}`;
		const rel = events.filter((o) => {
			if (o.type === "blunder_end") return false;
			const t = Date.parse(o.ts) || 0;
			return t > prevTs && t <= endTs;
		});
		prevTs = endTs;
		if (result === "unknown" || existing.has(id) || seen.has(id)) continue;
		seen.add(id);
		// 旧遥测只有 slug，补录时只用这局自己的标记。
		const arena = end.isArena ?? (end.mode ? end.mode === "arena" : end.mySlug === "arena");
		const identity = arena ? { ...ARENA_DECK, oppSlug: "unknown", oppName: "unknown" } : {
			mySlug: String(end.mySlug || "unknown"), myName: String(end.mySlug || "未知卡组"),
			oppSlug: String(end.oppSlug || "unknown"), oppName: String(end.oppSlug || "未知对手"),
		};
		const review = buildHistoryReview({ ...end, ...identity }, rel);
		if (arena) {
			review.myDeckName = identity.myName;
			review.oppArchetype = "";
		}
		const e = store.upsert({
			id, endedAt: new Date(endTs || Date.now()).toISOString(), result, turns: Math.max(0, Number(end.turns) || 0),
			...identity, status: String(end.status || "history"), reviewReason: "history_telemetry", review,
		});
		if (e) imported.push(e.id);
	}
	try {
		fsImpl.mkdirSync(dir, { recursive: true });
		fsImpl.writeFileSync(mark, JSON.stringify({ done: true, at: new Date().toISOString(), scanned: ends.length, imported: imported.length }), "utf8");
	} catch { /* ignore */ }
	return { scanned: ends.length, imported: imported.length, skipped: false, ids: imported };
}
module.exports = { MARKER_FILE,backfillHistory };
