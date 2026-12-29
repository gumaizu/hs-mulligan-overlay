"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const { MatchHistoryStore, summarizeEntry } = require("../../../src/main/matchHistoryStore");
const { buildHubStatus } = require("../../../src/main/hubIpc");
const { setupHub, disposeHub } = require("../../../src/main/hubBootstrap");
const { backfillHistory, MARKER_FILE } = require("../../../src/main/historyBackfill");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { mkHindsightSnap } = require("../helpers/hindsightFixtures");
const H = require("../helpers/lightcompassHub");
const R = path.join(__dirname, "../../..");
const rd = (p) => fs.readFileSync(path.join(R, p), "utf8");
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => assert(c, m);
const HUB_PATH = require.resolve("../../../src/hub/hub.js");
const hub = require(HUB_PATH);
const GOOD_KEY = "AIzaSyTestKey1234567890";

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

function testStatus() {
	const tmp = tmpDir("hs-lc92-st-");
	try {
		const none1 = path.join(tmp, "none1.env"), none2 = path.join(tmp, "none2.env");
		const env = { COACH_PROVIDER: "gemini", GEMINI_API_KEY: GOOD_KEY, COACH_MODEL: "gemini-x" };
		const state = {
			watcher: { _running: true }, watcherStatus: { status: "watching", logsDir: "C:/logs" },
			windowManager: { isAnyTrackerVisible: () => true }, selectedDeckFull: { "卡组原型": "直伤法" },
		};
		const s1 = buildHubStatus(state, { env, envFilePath: none1, repoEnvPath: none2 });
		ok(s1.apiReady === true && s1.logWatching === true, "aliases true");
		ok(s1.api.configured === true && s1.api.ready === true && s1.api.masked === "AIza...7890" && s1.api.model === "gemini-x", "api env");
		ok(s1.logs.listening === true && s1.logs.watching === true && s1.logs.status === "watching" && s1.overlay.visible === true && s1.deck.name === "直伤法", "logs/overlay/deck");

		const userEnv = path.join(tmp, "user.env");
		fs.writeFileSync(userEnv, `COACH_PROVIDER=gemini\nGEMINI_API_KEY=${GOOD_KEY}\n`, "utf8");
		const s2 = buildHubStatus({ watcher: null }, { env: {}, envFilePath: userEnv, repoEnvPath: none1 });
		ok(s2.apiReady === true && s2.logWatching === false && s2.api.masked === "AIza...7890", "user env only");
		const repoEnv = path.join(tmp, "repo.env");
		fs.writeFileSync(repoEnv, `COACH_PROVIDER=gemini\nGEMINI_API_KEY=${GOOD_KEY}\n`, "utf8");
		const s3 = buildHubStatus({}, { env: {}, envFilePath: none2, repoEnvPath: repoEnv });
		ok(s3.apiReady === true && s3.logWatching === false, "repo env only");
		const s4 = buildHubStatus({}, { env: { COACH_PROVIDER: "gemini", GEMINI_API_KEY: "short" }, envFilePath: none1, repoEnvPath: none2 });
		ok(s4.apiReady === false && s4.api.configured === false && s4.api.masked === "", "invalid key");
		const s5 = buildHubStatus({ cloudClient: { configured: true, apiKey: "AIzaSyABCDEFGH12345678", model: "m" } }, { env: {}, envFilePath: none1, repoEnvPath: none2 });
		ok(s5.apiReady === true && s5.api.masked === "AIza...5678", "cloudClient configured");
		ok(buildHubStatus({ watcher: { _running: false }, watcherStatus: { status: "watching" } }, { env: {}, envFilePath: none1, repoEnvPath: none2 }).logWatching === false, "stopped watcher");
		ok(buildHubStatus({ watcher: { _running: true }, watcherStatus: { status: "error" } }, { env: {}, envFilePath: none1, repoEnvPath: none2 }).logWatching === false, "error watcher");
		ok(buildHubStatus({ watcher: { _running: true }, watcherStatus: { status: "waiting_file" } }, { env: {}, envFilePath: none1, repoEnvPath: none2 }).logWatching === true, "waiting watcher");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function testUpsert() {
	const tmp = tmpDir("hs-lc92-up-");
	try {
		const file = path.join(tmp, "match-history.jsonl"), st = new MatchHistoryStore(file);
		st.upsert({ id: "g1", endedAt: "2026-12-17T01:00:00.000Z", result: "win", turns: 6, mySlug: "burn-mage", myName: "直伤法", oppSlug: "quest-priest", oppName: "任务牧", status: "skip:win_no_blunder", review: null });
		ok(st.list().length === 1 && st.get("g1").review === null && st.get("g1").myName === "直伤法", "base upsert");
		const up = st.upsert({ id: "g1", status: "ready", reviewReason: "win_review", review: { source: "gemini", card: "本局定位：x", review: { summary: "s", points: [] } } });
		const list = st.list();
		ok(list.length === 1 && up.id === "g1" && list[0].myName === "直伤法" && list[0].result === "win" && list[0].status === "ready" && list[0].reviewReason === "win_review", "in-place merge");
		ok(new MatchHistoryStore(file).get("g1").review.source === "gemini" && st.summaries()[0].source === "gemini", "upsert persisted");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function testGameEndFlow() {
	const tmp = tmpDir("hs-lc92-ge-");
	try {
		const file = path.join(tmp, "match-history.jsonl"), st = new MatchHistoryStore(file), notified = [];
		let resolveCloud = null, cloudCalls = 0;
		const state = {
			cloudClient: { configured: true, generatePostGameReview() { cloudCalls += 1; return new Promise((r) => { resolveCloud = () => r({ ok: true, status: "ready", advice: { summary: "胜局复盘", points: [{ turn: 5, verdict: "关键伏笔", reason: "T5 铺场", lesson: "保持节奏" }] } }); }); } },
			selectedDeckFull: { "卡组原型": "直伤法", "卡组原型英文": "burn-mage" }, lastOppArchetype: "任务牧", lastOppRadarSlug: "quest-priest",
			cardTextIndex: new Map(), gameSeq: 1, reviewHistory: st, hub: { onReviewSaved(e) { notified.push(e); } },
		};
		const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: () => {}, telemetry: { logBlunderEnd: () => {} } });
		for (const turn of [5, 6]) {
			loop.onTrackerSnapshot(mkHindsightSnap(turn, { myHp: 20, oppHp: 12, myAtk: 5, oppAtk: 3, myHand: ["火球术"], oppPlayed: ["血沼迅猛龙"] }), { hasLethal: false, lethalSteps: [], playSuggestion: null });
			loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn, isCoinCard: false });
		}
		loop.onGameEnd({ result: "win", turns: 6, fingerprint: "seed:win-1", gameEndTs: Date.UTC(2026, 11, 17, 2, 0) });
		const base = st.list();
		ok(base.length === 1 && base[0].id === "seed:win-1" && base[0].result === "win" && base[0].turns === 6 && base[0].review === null, "win base saved immediately");
		ok(notified.length === 1 && notified[0].id === "seed:win-1" && notified[0].review === null, "base notified");
		ok(typeof resolveCloud === "function", "cloud review requested for win");
		resolveCloud();
		await wait(30);
		const after = st.list();
		ok(after.length === 1 && after[0].id === "seed:win-1" && after[0].review && after[0].review.source === "gemini" && after[0].status === "ready", "async review upserted in place");
		ok(after[0].myName === "直伤法" && after[0].oppSlug === "quest-priest" && notified.length === 2 && notified[1].id === "seed:win-1", "base fields kept + second notify");
		ok(new MatchHistoryStore(file).get("seed:win-1").review.review.summary === "胜局复盘", "review persisted");
		loop.onGameEnd({ result: "loss", turns: 3, fingerprint: "seed:short-1", gameEndTs: Date.UTC(2026, 11, 17, 2, 10) });
		await wait(20);
		const all = st.list();
		ok(all.length === 2 && all.some((e) => e.id === "seed:short-1" && e.result === "loss" && e.turns === 3 && e.review === null), "short loss still saved");
		ok(cloudCalls === 1, "short loss no cloud review");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function testBackfill() {
	const tmp = tmpDir("hs-lc92-bf-");
	try {
		const lines = [
			{ ts: "2026-12-16T09:55:00.000Z", type: "free_plan", turn: 6, localSig: "打出:A>打出:B", cloudSig: "打出:A>打出:C" },
			{ ts: "2026-12-16T09:56:00.000Z", type: "coach", turn: 7, localSig: "打出:X", cloudSig: "打出:Y" },
			{ ts: "2026-12-16T10:00:00.000Z", type: "blunder_end", result: "loss", turns: 8, buf: 8, mySlug: "burn-mage", oppSlug: "quest-priest", status: "hit:major_throw@T7" },
			{ ts: "2026-12-16T10:55:00.000Z", type: "free_plan", turn: 4, localSig: "打出:P", cloudSig: "打出:P" },
			{ ts: "2026-12-16T10:56:00.000Z", type: "coach", turn: 5, localSig: "", cloudSig: "打脸" },
			{ ts: "2026-12-16T11:00:00.000Z", type: "blunder_end", result: "win", turns: 5, buf: 5, mySlug: "burn-mage", oppSlug: "zee-shaman", status: "skip:win_no_blunder" },
		].map((o) => JSON.stringify(o)).join("\n") + "\nnot-json\n";
		fs.writeFileSync(path.join(tmp, "coach-telemetry.jsonl"), lines, "utf8");
		const file = path.join(tmp, "match-history.jsonl"), st = new MatchHistoryStore(file);
		const r1 = backfillHistory({ store: st, userDataDir: tmp });
		ok(r1.scanned === 2 && r1.imported === 2 && r1.skipped === false, "backfill counts");
		const list = st.list();
		ok(list.length === 2 && list[0].id === "hist:2026-12-16T11:00:00.000Z" && list[1].id === "hist:2026-12-16T10:00:00.000Z", "backfill order/ids");
		const e1 = list[1], e2 = list[0];
		ok(e1.result === "loss" && e1.turns === 8 && e1.mySlug === "burn-mage" && e1.oppSlug === "quest-priest" && e1.status === "hit:major_throw@T7", "entry fields");
		ok(e1.review && e1.review.source === "history_telemetry" && e1.review.review.points.length === 2 && e1.review.card.includes("本局定位：历史遥测") && e1.review.card.includes("核心问题") && e1.review.card.includes("改进建议"), "history review summary");
		ok(e1.review.review.points.some((p) => p.reason.includes("本地：打出:A>打出:B") && p.reason.includes("云端：打出:A>打出:C")), "divergence summary");
		ok(e2.review.review.points.length === 1 && e2.review.review.points[0].turn === 5 && e2.review.review.points[0].reason.includes("本地：无"), "same sig filtered");
		const sm = summarizeEntry(e1);
		ok(sm.source === "history_telemetry" && sm.hasReview === true, "summary source");
		const hv = hub.buildReviewView(e1);
		ok(hv.sourceTag === "历史遥测" && hv.rows.length === 2 && hv.sections.issues.length === 2, "hub history view");
		ok(fs.existsSync(path.join(tmp, MARKER_FILE)), "marker written");
		const r2 = backfillHistory({ store: st, userDataDir: tmp });
		ok(r2.skipped === true && r2.imported === 0 && st.list().length === 2, "second run idempotent");
		fs.unlinkSync(path.join(tmp, MARKER_FILE));
		const r3 = backfillHistory({ store: st, userDataDir: tmp });
		ok(r3.imported === 0 && st.list().length === 2, "dedupe by id when marker missing");
		const tel = path.join(tmp, "mixed.jsonl");
		const modes = [{ mode: "arena" }, { mySlug: "arena" }, { isArena: true }, { mode: "standard" }];
		fs.writeFileSync(tel, modes.map((m,i) => JSON.stringify({ type:"blunder_end", result:"win",
			ts:`2026-12-17T10:00:0${i}Z`, mySlug:"old", oppSlug:"old", ...m })).join("\n"));
		backfillHistory({ store: st, telemetryFile: tel, markerFile: tel+".done" });
		const [std,...arena] = st.list().slice(0,4);
		ok(!std.mode && std.oppSlug === "old" && arena.length === 3 && arena.every(e =>
			e.mode === "arena" && e.myName === "地下竞技场" && !JSON.stringify(e).includes("old")), "mixed modes");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function testAutoBoot() {
	const { m, doc } = H.D();
	let onStatus = null, onRefresh = null;
	const bridge = {
		getStatus: async () => ({ ok: true, logs: { listening: true }, api: { configured: true, masked: "AIza...1234", model: "m" } }),
		listHistory: async () => ({ ok: true, entries: [] }), getHistory: async () => ({ ok: true, entry: null }),
		onHistoryUpdated() {}, onFocusMatch() {},
		onStatusUpdated(fn) { onStatus = fn; }, onRefresh(fn) { onRefresh = fn; },
	};
	const oldDoc = global.document, oldWin = global.window;
	try {
		global.document = doc;
		global.window = { lightCompass: bridge };
		delete require.cache[HUB_PATH];
		require(HUB_PATH);
		await wait(20);
		ok(global.window.__hsLightCompassApp && m.statusLogsDot.classList.contains("on") && m.statusApiDot.classList.contains("on"), "auto boot renders status");
		ok(typeof onStatus === "function" && typeof onRefresh === "function", "auto boot subscribes");
		onStatus({ logs: { watching: false }, api: { ready: false } });
		ok(!m.statusLogsDot.classList.contains("on") && !m.statusApiDot.classList.contains("on"), "status push off");
		onStatus({ apiReady: true, logWatching: true });
		ok(m.statusLogsDot.classList.contains("on") && m.statusApiDot.classList.contains("on"), "status push aliases on");
		onRefresh();
		await wait(10);
		ok(m.emptyState.hidden === false, "refresh handler");
	} finally {
		global.document = oldDoc;
		global.window = oldWin;
		delete require.cache[HUB_PATH];
		require(HUB_PATH);
	}
}

async function testBootstrapPush() {
	const tmp = tmpDir("hs-lc92-bp-");
	try {
		fs.writeFileSync(path.join(tmp, "coach-telemetry.jsonl"), JSON.stringify({ ts: "2026-12-16T10:00:00.000Z", type: "blunder_end", result: "win", turns: 5, mySlug: "burn-mage", oppSlug: "quest-priest", status: "skip:win_no_blunder" }) + "\n", "utf8");
		const handles = {}, sends = [], listeners = {};
		const watcher = { _running: true, on(evt, fn) { listeners[evt] = fn; }, stop() { this._running = false; } };
		const fakeWin = {
			createWindow() {}, createTray() {}, notifyHistory() { return true; }, refreshTrayMenu() {}, focusMatch() {}, show() {}, destroy() {},
			send(ch, payload) { sends.push({ ch, payload }); return true; },
		};
		const state = { selectedDeckFull: { "卡组原型": "直伤法" }, coachController: { syncConfig() {} }, cloudClient: { configured: true, apiKey: GOOD_KEY, model: "gemini-x" }, watcherStatus: { status: "init" } };
		const hub = setupHub({
			app: null, ipcMain: { handle: (ch, fn) => { handles[ch] = fn; } }, state, userDataDir: tmp, smokeTest: false,
			windowFactory: () => fakeWin, selectDeckByCode: async () => ({ "卡组原型": "任务牧" }),
		});
		ok(hub.backfill.imported === 1 && state.reviewHistory.list().length === 1, "bootstrap backfill");
		state.watcher = watcher;
		state.watcherStatus = { status: "watching", logsDir: "C:/logs" };
		ok(sends.some((s) => s.ch === "hub:status-updated" && s.payload.logWatching === true && s.payload.apiReady === true && s.payload.logs.status === "watching"), "watcher assignment pushes status");
		const before = sends.length;
		state.watcherStatus = { status: "waiting_file" };
		listeners.status && listeners.status({ status: "waiting_file" });
		ok(sends.length > before && sends[sends.length - 1].ch === "hub:status-updated" && sends[sends.length - 1].payload.logWatching === true && sends[sends.length - 1].payload.logs.status === "waiting_file", "watcher status event pushes");
		const beforeImp = sends.length;
		await handles["hub:import-deck"](null, "AAECAZ8F");
		ok(sends.length > beforeImp && sends[sends.length - 1].ch === "hub:status-updated", "import deck pushes status");
		watcher.stop();
		ok(sends[sends.length - 1].payload.logWatching === false, "watcher stop pushes off");
		disposeHub(state);
		ok(rd("src/main/hubWindow.js").includes('send("hub:refresh"') && rd("src/hub/hubPreload.js").includes("onStatusUpdated") && rd("src/hub/hubPreload.js").includes("onRefresh"), "window/preload refresh wiring");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function testEditionStatus() {
	const tmp = tmpDir("hs-lc92-ed-");
	try {
		const none = path.join(tmp, "none.env");
		const keyFile = path.join(tmp, "key.env");
		fs.writeFileSync(keyFile, `COACH_PROVIDER=gemini\nGEMINI_API_KEY=${GOOD_KEY}\n`, "utf8");
		// 基础版：即使 cloudClient / 环境变量 / .env.local 都带有效 Key，状态也必须是纯本地未配置
		const basicState = {
			cloudClient: { configured: true, apiKey: GOOD_KEY, model: "gemini-x" },
			watcher: { _running: true }, watcherStatus: { status: "watching" },
		};
		const st = buildHubStatus(basicState, { env: { HS_EDITION: "basic", COACH_PROVIDER: "gemini", GEMINI_API_KEY: GOOD_KEY }, envFilePath: keyFile, repoEnvPath: none });
		ok(st.edition === "basic" && st.api.edition === "basic", "basic edition carried");
		ok(st.apiReady === false && st.api.configured === false && st.api.ready === false && st.api.masked === "", "basic hub status locked");
		ok(st.api.provider === "local" && st.api.model === "" && st.api.baseUrl === "", "basic api local/quiet");
		ok(st.logWatching === true && st.logs.listening === true, "basic logs still work");

		const { m, doc } = H.D();
		const bridge = { getStatus: async () => st, listHistory: async () => ({ ok: true, entries: [] }), getHistory: async () => ({ ok: true, entry: null }) };
		hub.createHubApp({ doc, bridge });
		await wait(20);
		ok(m.apiStatus.textContent === "基础版 · 纯本地免费" && m.apiKeyMasked.textContent === "基础版 · 纯本地免费", "basic hub api texts quiet");
		ok(m.cloudGeminiStatus.textContent === "基础版 · 纯本地免费" && m.statusApiText.textContent === "纯本地", "basic cloud status quiet");
		ok(m.statusApiDot.classList.contains("on") && !m.statusApiDot.classList.contains("err") && !m.statusApiDot.classList.contains("warn"), "basic dot healthy");
		ok(m.cloudProbeBtn.disabled === true && m.apiKeySaveBtn.disabled === true && m.apiKeyInput.disabled === true, "basic settings disabled");
		ok(!/未配置|缺|失败|未启用|密钥/.test([m.apiStatus.textContent, m.apiKeyMasked.textContent, m.cloudGeminiStatus.textContent].join("|")), "basic no alarming prompt");

		// 进阶版带 Key：原行为不变（已配置 + 正常密钥回显）
		const proOk = buildHubStatus({}, { env: { HS_EDITION: "pro", COACH_PROVIDER: "gemini", GEMINI_API_KEY: GOOD_KEY }, envFilePath: none, repoEnvPath: none });
		ok(proOk.edition === "pro" && proOk.apiReady === true && proOk.api.configured === true && proOk.api.masked === "AIza...7890", "pro with key unchanged");

		// 进阶版未配 Key：安静纯本地文案，不出现「未配置 / 缺少密钥」，控件仍可用
		const proNoKey = buildHubStatus({}, { env: { HS_EDITION: "pro" }, envFilePath: none, repoEnvPath: none });
		ok(proNoKey.edition === "pro" && proNoKey.apiReady === false && proNoKey.api.configured === false && proNoKey.api.masked === "", "pro no-key local");
		const { m: m2, doc: d2 } = H.D();
		const bridge2 = { getStatus: async () => proNoKey, listHistory: async () => ({ ok: true, entries: [] }), getHistory: async () => ({ ok: true, entry: null }) };
		hub.createHubApp({ doc: d2, bridge: bridge2 });
		await wait(20);
		ok(m2.apiStatus.textContent === "纯本地模式 · 无需配置密钥" && m2.cloudGeminiStatus.textContent === "纯本地 · 未启用云端", "pro no-key quiet texts");
		ok(m2.apiKeyMasked.textContent === "纯本地运行 · 无需配置密钥" && m2.statusApiText.textContent === "纯本地", "pro no-key quiet labels");
		ok(!/未配置|尚未配置|缺少密钥/.test([m2.apiStatus.textContent, m2.apiKeyMasked.textContent, m2.cloudGeminiStatus.textContent].join("|")), "pro no-key no alarming prompt");
		ok(m2.cloudProbeBtn.disabled === false && m2.apiKeySaveBtn.disabled === false && m2.apiKeyInput.disabled === false, "pro settings stay enabled");
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

module.exports = async function testLightCompassStatusBackfill() {
	console.log("\n=== 92. 圣光罗盘状态灯 / 全量入库 / 历史遥测回填断言 ===");
	testStatus();
	await testEditionStatus();
	testUpsert();
	await testGameEndFlow();
	testBackfill();
	await testAutoBoot();
	await testBootstrapPush();
	console.log("  [PASS] apiReady/logWatching 判定 + 双版本安静状态文案 + upsert 原位更新 + 胜局即时入库与异步复盘 + 遥测回填幂等 + 前端自动初始化");
};
