"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const { MatchHistoryStore, DEFAULT_MAX_ENTRIES } = require("../../../src/main/matchHistoryStore");
const R = path.join(__dirname, "../../..");
const rd = (p) => fs.readFileSync(path.join(R, p), "utf8");
const ok = (c, m) => assert(c, m);

function testStore() {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-s-"));
	try {
		const file = path.join(tmp, "match-history.jsonl"), st = new MatchHistoryStore(file);
		const mk = (i) => ({
			id: `m-${String(i).padStart(3, "0")}`, endedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
			result: i % 3 === 0 ? "win" : i % 3 === 1 ? "loss" : "tie", turns: 5 + (i % 10), mySlug: "burn-mage", myName: "直伤法", oppSlug: "quest-priest", oppName: "任务牧",
			status: "ready", reviewReason: "loss_postgame_review", review: { source: i % 2 ? "gemini" : "local", result: "loss", summary: `s${i}`, points: [{ turn: 5, lesson: "先解场" }] },
		});
		for (let i = 1; i <= 205; i++) st.add(mk(i));
		const list = st.list(), sm = st.summaries()[0];
		ok(DEFAULT_MAX_ENTRIES === 200 && list.length === 200 && list[0].id === "m-205" && list[199].id === "m-006", "trim/order");
		ok(sm.hasReview === true && sm.review === undefined && sm.source === "gemini", "summary");
		ok(st.get("m-205").review.points[0].lesson === "先解场" && st.get("nope") === null && new MatchHistoryStore(file).get("m-205").review.summary === "s205", "get/reload");
		ok(st.delete("m-205") === true && st.get("m-205") === null && st.list().length === 199 && st.delete("m-205") === false, "delete");
		fs.appendFileSync(file, "bad-json\n" + JSON.stringify(mk(300)) + "\n", "utf8");
		ok(new MatchHistoryStore(file).get("m-300") && new MatchHistoryStore(file).list()[0].id === "m-300", "skip bad line");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function testVisual() {
	const css = rd("src/hub/hub.css"), html = rd("src/hub/hub.html"), js = rd("src/hub/hub.js");
	const all = css + html + js + rd("src/renderer/hindsightReviewView.js") + rd("src/main/preload.js");
	ok(!/linear-gradient|radial-gradient|backdrop-filter|box-shadow/i.test(css + html + js), "no gradient/glow");
	ok(!/[⚡✨🔥🎯↗🏆]/u.test(all) && !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(css + html + js), "no emoji");
	for (const c of ["#111316", "#16181c", "#1d2026", "rgba(255, 255, 255, 0.08)", "#e6e8ec", "#8a919e", "#c8a256"]) ok(css.includes(c), c);
	const radii = [...css.matchAll(/border-radius:\s*([^;]+);/g)].map((x) => x[1].trim());
	ok(radii.length > 0 && radii.every((r) => r === "50%" || /^[0-4]px$/.test(r)), "radii");
	ok(/\.topbar\s*\{[^}]*height:\s*44px/.test(css) && /\.sidebar\s*\{[^}]*width:\s*296px/.test(css) && css.includes("tabular-nums") && css.includes("border-left: 2px solid") && css.includes("border-left-color: var(--accent)"), "topbar/sidebar/mono");
	for (const s of ["<title>圣光罗盘</title>", "日志监听", "云端模型", "导入卡组", "悬浮窗", "设置", "全部", "败局", "含复盘", "本局定位", "核心问题", "改进建议", "关键回合"]) ok(html.includes(s) || js.includes(s), s);
	ok(html.includes('stroke="#c8a256"') && html.includes("<svg") && rd("src/renderer/hindsightReviewView.js").includes("在主窗口查看") && rd("src/main/preload.js").includes("hub:focus-match"), "compass/overlay link");
	const png = fs.readFileSync(path.join(R, "assets/lightcompass.png")), ico = fs.readFileSync(path.join(R, "assets/lightcompass.ico"));
	ok(png.length <= 20000 && ico.length <= 20000 && png.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && png.readUInt32BE(16) === 256 && png.readUInt32BE(20) === 256, "png 256");
	ok(ico.readUInt16LE(2) === 1 && ico.readUInt16LE(4) === 4, "ico 4 frames");
	const sz = [];
	for (let i = 0; i < 4; i++) { const o = 6 + i * 16; sz.push((ico[o] || 256) + "x" + (ico[o + 1] || 256)); }
	ok(sz.join(",") === "16x16,32x32,48x48,256x256", "ico sizes");
	const lim = [["src/main/matchHistoryStore.js", 9500], ["src/main/hubWindow.js", 12000], ["src/main/hubBootstrap.js", 12000], ["src/main/hubIpc.js", 10500], ["src/hub/hubPreload.js", 8000], ["src/hub/hub.html", 14500], ["src/hub/hub.css", 14500], ["src/hub/hub.js", 15500], ["src/renderer/hindsightReviewView.js", 7500], ["src/main/blunderWiring.js", 15500], ["scripts/replay/sections/91-lightcompass-hub.js", 15500]];
	for (const [f, mx] of lim) { const n = fs.statSync(path.join(R, f)).size; ok(n <= mx, `${f} ${n}>${mx}`); }
}

module.exports = { testStore, testVisual };
