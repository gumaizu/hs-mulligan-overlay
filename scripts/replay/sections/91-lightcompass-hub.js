"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const { MatchHistoryStore, summarizeEntry, DEFAULT_MAX_ENTRIES } = require("../../../src/main/matchHistoryStore");
const { registerHubIpc } = require("../../../src/main/hubIpc");
const { setupHub, disposeHub } = require("../../../src/main/hubBootstrap");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { mkHindsightSnap } = require("../helpers/hindsightFixtures");
const hub = require("../../../src/hub/hub.js");
const H = require("../helpers/lightcompassHub");
const R = path.join(__dirname, "../../..");
const rd = (p) => fs.readFileSync(path.join(R, p), "utf8");
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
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

async function testWiring() {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-w-"));
	try {
		const file = path.join(tmp, "match-history.jsonl"), st = new MatchHistoryStore(file), notified = [];
		const state = {
			cloudClient: { configured: true, async generatePostGameReview() { return { ok: true, status: "ready", advice: { summary: "T5 未解场", points: [{ turn: 5, verdict: "关键伏笔", reason: "T5 没解场", lesson: "先解场" }] } }; } },
			selectedDeckFull: { "卡组原型": "直伤法", "卡组原型英文": "burn-mage" }, lastOppArchetype: "任务牧", lastOppRadarSlug: "quest-priest",
			cardTextIndex: new Map(), gameSeq: 1, reviewHistory: st, hub: { onReviewSaved(e) { notified.push(e); } },
		};
		const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: () => {}, telemetry: { logBlunderEnd: () => {} } });
		for (const turn of [5, 6]) {
			loop.onTrackerSnapshot(mkHindsightSnap(turn, { myHp: 18, oppHp: 12, myAtk: 5, oppAtk: 3, myHand: ["火球术"], oppPlayed: ["血沼迅猛龙"] }), { hasLethal: false, lethalSteps: [], playSuggestion: null });
			loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn, isCoinCard: false });
		}
		loop.onGameEnd({ result: "loss", turns: 9, fingerprint: "seed:lc-1", gameEndTs: Date.UTC(2026, 11, 17, 1, 39) });
		await wait(40);
		const e = st.list()[0];
		ok(state.lastPostGameReview && state.lastPostGameReview.source === "gemini" && st.list().length === 1 && e.id === "seed:lc-1" && e.result === "loss" && e.turns === 9, "auto save");
		ok(e.mySlug === "burn-mage" && e.myName === "直伤法" && e.oppSlug === "quest-priest" && e.oppName === "任务牧" && e.status === "ready" && e.reviewReason === "loss_postgame_review", "entry meta");
		ok(e.review && Array.isArray(e.review.localIssues) && e.review.card && notified.length === 2 && notified[0].id === "seed:lc-1" && new MatchHistoryStore(file).get("seed:lc-1").turns === 9, "entry review/notify");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function testIpc() {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-i-"));
	try {
		const env = path.join(tmp, ".env.local");
		fs.writeFileSync(env, "FOO=bar\nCOACH_PROVIDER=ollama\n", "utf8");
		const st = new MatchHistoryStore(path.join(tmp, "h.jsonl"));
		st.add({ id: "m1", endedAt: "2026-12-17T01:39:00Z", result: "loss", turns: 9, myName: "直伤法", oppName: "任务牧", review: { source: "gemini", card: "本局定位：x" } });
		const h = {}, c = { f: 0, t: 0, focus: "", sync: 0 };
		const state = {
			watcher: {}, watcherStatus: { status: "watching" }, cloudClient: { configured: true, model: "m", apiKey: "AIzaSyABCDEFGH12345678" },
			windowManager: { isAnyTrackerVisible: () => true, toggleTrackersVisible: () => false }, selectedDeckFull: { "卡组原型": "直伤法" },
			coachController: { syncConfig: () => { c.sync += 1; } }, _refreshTrayMenu: () => { c.t += 1; },
		};
		registerHubIpc({
			ipcMain: { handle: (ch, fn) => { h[ch] = fn; } }, state, store: st, envFilePath: env,
			hubWindow: { refreshTrayMenu: () => { c.t += 1; }, focusMatch: (id) => { c.focus = id; } },
			selectDeckByCode: async () => ({ "卡组原型": "任务牧" }), flushTrackerPush: () => { c.f += 1; },
		});
		const chs = ["hub:status", "hub:history:list", "hub:history:get", "hub:history:delete", "hub:import-deck", "hub:toggle-overlay", "hub:focus-match", "hub:save-api-key"];
		ok(Object.keys(h).length === 13 && chs.every((k) => typeof h[k] === "function"), "8 channels");
		const s = h["hub:status"]();
		ok(s.logs.listening && s.api.configured && s.api.masked === "AIza...5678" && s.overlay.visible && s.deck.name === "直伤法", "status");
		ok(h["hub:history:list"]().entries[0].review === undefined && h["hub:history:get"](null, "m1").entry.review.card.includes("本局定位"), "list/get");
		const imp = await h["hub:import-deck"](null, "AAEC");
		ok(imp.ok && imp.name === "任务牧" && c.f === 1, "import");
		const ov = h["hub:toggle-overlay"]();
		ok(ov.ok && !ov.visible && c.t >= 2 && h["hub:focus-match"](null, "m1").ok && c.focus === "m1", "overlay/focus");
		ok(h["hub:history:delete"](null, "m1").deleted && st.get("m1") === null, "delete");
		const sv = h["hub:save-api-key"](null, "AIzaSyTestKey1234"), txt = fs.readFileSync(env, "utf8");
		ok(sv.ok && sv.masked === "AIza...1234" && sv.configured && c.sync === 1 && txt.includes("FOO=bar") && txt.includes("GEMINI_API_KEY=AIzaSyTestKey1234") && txt.includes("COACH_PROVIDER=gemini"), "save key/env");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function testBoot() {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-b-"));
	try {
		const h = {}, state = { selectedDeckFull: null, coachController: { syncConfig() {} } };
		const hb = setupHub({ app: null, ipcMain: { handle: (ch, fn) => { h[ch] = fn; } }, state, userDataDir: tmp, smokeTest: true });
		ok(hb.window === null && state.hub === hb && state.reviewHistory === hb.store && Object.keys(h).length === 13, "smoke boot");
		disposeHub(state); disposeHub(state); hb.dispose();
		const cr = { w: 0, t: 0, d: 0, n: [] };
		const fw = { createWindow() { cr.w += 1; }, createTray() { cr.t += 1; }, notifyHistory(e) { cr.n.push(e.id); return true; }, refreshTrayMenu() {}, focusMatch() {}, show() {}, destroy() { cr.d += 1; } };
		let cap = null;
		const st2 = { selectedDeckFull: null, coachController: { syncConfig() {} } };
		const hb2 = setupHub({ app: null, ipcMain: { handle() {} }, state: st2, userDataDir: tmp, smokeTest: false, windowFactory: (o) => { cap = o; return fw; } });
		ok(hb.window === null && cap.iconIcoPath.includes("lightcompass.ico") && cap.htmlPath.includes("hub.html") && cap.preloadPath.includes("hubPreload.js"), "paths/dispose");
		ok(cr.w === 1 && cr.t === 1 && hb2.window === fw && hb2.onReviewSaved({ id: "n1" }) === true && cr.n[0] === "n1", "create/notify");
		disposeHub(st2);
		ok(cr.d === 1 && hb2.window === null, "destroy");
		const src = rd("src/main/hubWindow.js"), w = require("../../../src/main/hubWindow");
		ok(w.HUB_TITLE === "圣光罗盘" && w.HUB_WIDTH === 1160 && w.HUB_HEIGHT === 740 && w.HUB_MIN_WIDTH === 920 && w.HUB_MIN_HEIGHT === 600 && w.HUB_BG === "#111316", "window consts");
		for (const s of ["buildHubTrayTemplate", "legacyTrayItems", "彻底退出", "setMenuBarVisibility(false)", "win.hide()", "setToolTip(TITLE)"]) ok(src.includes(s), s);
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function testView() {
	const { base, win, loc } = H.fixtures();
	ok(hub.EMPTY_TEXT === "暂无对局记录 — 启动炉石传说对局后将自动记录并生成复盘" && rd("src/hub/hub.html").includes(`>${hub.EMPTY_TEXT}<`), "empty text");
	const row = hub.buildHistoryRow(base), es = [base, win, loc], v = hub.buildReviewView(base), lv = hub.buildReviewView(loc);
	ok(row.title === "直伤法 vs 任务牧" && row.meta === "T09 · 12-17 01:39 · 已复盘" && row.result === "loss" && row.hasReview === true && hub.buildHistoryRow(win).meta.includes("无复盘"), "row");
	ok(hub.filterHistory(es, "all").length === 3 && hub.filterHistory(es, "loss").length === 2 && hub.filterHistory(es, "reviewed").length === 2, "filters");
	ok(v.title === "直伤法 vs 任务牧" && v.turnsText === "T09" && v.timeText === "12-17 01:39" && v.sourceTag === "Gemini" && v.resultText === "负", "header");
	ok(v.sections.position[0] === "中期被抢血" && v.sections.position[1] === "中期被抢血" && v.sections.position[2].includes("终局血量 我18 / 敌12"), "position");
	ok(v.sections.issues.length === 2 && v.sections.issues[0].includes("T05") && v.sections.advice.includes("先解场保血"), "issues/advice");
	ok(v.rows.length === 2 && v.rows[0].no === "01" && v.rows[0].turnText === "T05" && v.rows[0].local.includes("我出:火球术") && v.rows[0].cloud.includes("关键伏笔") && v.rows[1].no === "02", "turns");
	ok(lv.sourceTag === "本地摘要" && lv.sections.issues[0] === "本局未记录到可分析的回合数据" && lv.rows.length === 0, "local fallback");

	const { m, doc } = H.D(), C = { data: [], details: {}, calls: [], ls: {} }, bridge = H.mkBridge(C);
	const app = hub.createHubApp({ doc, bridge });
	await wait(10);
	ok(m.emptyState.hidden === false && m.reviewDetail.hidden === true && m.historyList.children.length === 0, "empty state");
	C.data = [summarizeEntry(base), summarizeEntry(loc)];
	C.details.m1 = base; C.details.m3 = loc;
	C.ls.updated({ id: "m1" }); await wait(10);
	ok(app.getState().entries.length === 2 && app.getState().selectedId === "m1" && m.emptyState.hidden === true && m.reviewDetail.hidden === false, "init select");
	ok(m.historyList.children.length === 2 && m.historyList.children[0].className.includes("selected") && m.historyList.children[0].children[1].textContent.includes("直伤法 vs 任务牧"), "list render");
	ok(m.statusLogsDot.classList.contains("on") && m.statusApiDot.classList.contains("on") && m.reviewHeader.children.length === 5 && m.reviewHeader.children[3].textContent === "Gemini" && m.reviewSections.children.length === 3, "detail render");
	const tt = m.reviewTurns.children[0].textContent;
	ok(tt.includes("关键回合 · 本地 / 云端") && tt.includes("01") && tt.includes("T05"), "turns render");
	m.reviewHeader.children[4].click(); await wait(10);
	ok(C.calls.some((c) => c[0] === "del" && c[1] === "m1") && app.getState().entries.length === 1 && app.getState().selectedId === "m3", "delete");
	C.data = [summarizeEntry(base), summarizeEntry(win), summarizeEntry(loc)];
	C.details.m2 = win;
	C.ls.updated({ id: "m2" }); await wait(10);
	ok(app.getState().selectedId === "m2", "updated select");
	m.tabLoss.click(); await wait(10);
	ok(app.getState().filter === "loss" && m.historyList.children.length === 2, "loss tab");
	m.tabReviewed.click(); await wait(10);
	ok(app.getState().filter === "reviewed" && m.historyList.children.length === 2, "reviewed tab");
	C.ls.focus({ id: "m3" }); await wait(10);
	ok(app.getState().selectedId === "m3", "focus match");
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
	const lim = [["src/main/matchHistoryStore.js", 9500], ["src/main/hubWindow.js", 12000], ["src/main/hubBootstrap.js", 12000], ["src/main/hubIpc.js", 9500], ["src/hub/hubPreload.js", 8000], ["src/hub/hub.html", 14500], ["src/hub/hub.css", 14500], ["src/hub/hub.js", 15500], ["src/renderer/hindsightReviewView.js", 7500], ["src/main/blunderWiring.js", 15500], ["scripts/replay/sections/91-lightcompass-hub.js", 15500]];
	for (const [f, mx] of lim) { const n = fs.statSync(path.join(R, f)).size; ok(n <= mx, `${f} ${n}>${mx}`); }
}

module.exports = async function testLightCompassHub() {
	console.log("\n=== 91. 圣光罗盘宽屏客户端 / 托盘 / 历史复盘落盘断言 ===");
	testStore();
	await testWiring();
	await testIpc();
	testBoot();
	await testView();
	testVisual();
	console.log("  [PASS] 历史落盘/裁剪/删除 + 自动入库 + 13 通道 IPC + 窗口托盘 + 主界面空态/复盘视图 + 视觉守卫");
};
