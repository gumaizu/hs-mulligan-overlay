"use strict";

const fs = require("fs"), path = require("path");
const R = path.join(__dirname, "../../..");
const IDS = [...fs.readFileSync(path.join(R, "src/hub/hub.html"), "utf8").matchAll(/id="([^"]+)"/g)].map((m) => m[1]);

function E(tag) {
	let t = "";
	const L = {}, C = new Set();
	return {
		tagName: tag || "div", className: "", hidden: false, children: [], value: "",
		get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join("\n") : t; },
		set textContent(v) { t = v == null ? "" : String(v); this.children = []; },
		classList: { toggle(c, o) { const w = o === undefined ? !C.has(c) : !!o; w ? C.add(c) : C.delete(c); return w; }, contains: (c) => C.has(c) },
		appendChild(c) { this.children.push(c); return c; },
		addEventListener(e, f) { (L[e] = L[e] || []).push(f); },
		click() { (L.click || []).forEach((f) => f({ target: this })); }, focus() {},
	};
}
function D() {
	const m = {};
	for (const id of IDS) m[id] = E("div");
	m.reviewDetail.hidden = m.drawer.hidden = m.drawerMask.hidden = true;
	return { m, doc: { getElementById: (id) => m[id] || null, createElement: (t) => E(t) } };
}
function fixtures() {
	const endedAt = new Date(2026, 11, 17, 1, 39, 0).toISOString();
	const base = {
		id: "m1", endedAt, result: "loss", turns: 9, myName: "直伤法", oppName: "任务牧",
		review: {
			source: "gemini", result: "loss", finalTurn: 9, card: "本局定位：中期被抢血\n核心问题：T6 未解场\n改进建议：先保血",
			turningPoints: [{ turn: 5, myHp: 18, myAtk: 5, oppHp: 12, oppAtk: 3, myPlays: ["火球术"], oppPlays: ["血沼迅猛龙"] }],
			review: { summary: "中期被抢血", points: [{ turn: 5, verdict: "关键伏笔", reason: "T5 没解场", lesson: "先解场保血" }, { turn: 9, verdict: "败因", reason: "资源耗尽", lesson: "留解牌" }] },
		},
	};
	return {
		base,
		win: { id: "m2", result: "win", turns: 6, review: null },
		loc: { id: "m3", result: "loss", turns: 7, myName: "快攻猎", oppName: "任务牧", review: { source: "local", card: "本局定位：x" } },
	};
}
function mkBridge(C) {
	return {
		getStatus: async () => ({ logs: { listening: true }, api: { configured: true, masked: "AIza...1234", model: "gemini-x" } }),
		listHistory: async () => ({ ok: true, entries: C.data.slice() }),
		getHistory: async (id) => ({ ok: true, entry: C.details[id] || null }),
		deleteHistory: async (id) => { C.calls.push(["del", id]); C.data = C.data.filter((e) => e.id !== id); return { ok: true, deleted: true, entries: C.data.slice() }; },
		onHistoryUpdated: (fn) => { C.ls.updated = fn; },
		onFocusMatch: (fn) => { C.ls.focus = fn; },
	};
}
module.exports = { E, D, fixtures, mkBridge };
