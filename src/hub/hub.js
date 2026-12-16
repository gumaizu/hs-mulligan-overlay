"use strict";
(function (root, factory) {
	const x = factory();
	if (typeof module === "object" && module.exports) module.exports = x;
	else root.HsLightCompassHub = x;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
	const EMPTY_TEXT = "暂无对局记录 — 启动炉石传说对局后将自动记录并生成复盘";
	const TABS = ["all", "loss", "reviewed"];
	const pad2=(n)=> String(Math.max(0, Number(n) || 0)).padStart(2, "0");
	const num=(v,d=0)=> { const n = Number(v); return Number.isFinite(n) ? n : d; };
	const arr=(v)=> (Array.isArray(v) ? v.filter(Boolean) : []);
	const nres = (r) => { const s = String(r || "").toLowerCase(); return s === "win" || s === "loss" || s === "tie" ? s : "unknown"; };
	const rzh=(r)=> (r === "win" ? "胜" : r === "loss" ? "负" : r === "tie" ? "平" : "未知");
	function formatTime(t) {
		if (t == null || t === "") return "--";
		const d = new Date(t);
		if (!Number.isFinite(d.getTime())) return "--";
		return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	}
	function parseCardSections(card) {
		const out = {};
		for (const raw of String(card || "").split(/\r?\n/)) {
			const line = raw.trim();
			if (!line) continue;
			const m = /^(本局定位|核心问题|改进建议|云端状态)[:：]\s*(.*)$/.exec(line);
			if (m) out[m[1]] = m[2].trim();
		}
		return out;
	}
	function buildHistoryRow(entry) {
		const e = entry || {};
		const rev = e.review && typeof e.review === "object" ? e.review : null;
		const result = nres(e.result || (rev && rev.result));
		const turns = Math.max(0, num(e.turns != null ? e.turns : rev && rev.finalTurn));
		const my = e.myName || (rev && rev.myDeckName) || e.mySlug || "我方";
		const opp = e.oppName || (rev && rev.oppArchetype) || e.oppSlug || "对手";
		const has = e.hasReview != null ? Boolean(e.hasReview) : Boolean(rev);
		return {
			id: String(e.id || ""),
			result,
			title: `${my} vs ${opp}`,
			meta: `T${pad2(turns)} · ${formatTime(e.endedAt || (rev && rev.ts))} · ${has ? "已复盘" : "无复盘"}`,
			hasReview: has,
		};
	}
	function filterHistory(ents, tab) {
		const list = Array.isArray(ents) ? ents : [];
		if (tab === "loss") return list.filter((e) => nres(e && e.result) === "loss");
		if (tab === "reviewed") return list.filter((e) => Boolean(e && (e.hasReview != null ? e.hasReview : e.review && typeof e.review === "object")));
		return list.slice();
	}
	function buildReviewView(entry) {
		const e = entry || {};
		const rev = e.review && typeof e.review === "object" ? e.review : {};
		const parsed = parseCardSections(rev.card);
		const st = rev.review && typeof rev.review === "object" ? rev.review : null;
		const summary = st && st.summary ? String(st.summary) : "";
		const points = arr(st && st.points);
		const localIssues = arr(rev.localIssues);
		const tps = arr(rev.turningPoints);
		const result = nres(e.result || rev.result);
		const turns = Math.max(0, num(e.turns != null ? e.turns : rev.finalTurn));
		const my = e.myName || rev.myDeckName || rev.myClassZh || e.mySlug || "我方";
		const opp = e.oppName || rev.oppArchetype || rev.oppClassZh || e.oppSlug || "对手";
		const title = `${my} vs ${opp}`;
		const position = [];
		if (summary) position.push(summary);
		position.push(parsed["本局定位"] || `${rzh(result)} · T${pad2(turns)} · ${title}`);
		const lastTp = tps.length ? tps[tps.length - 1] : null;
		if (lastTp && lastTp.myHp != null) position.push(`终局血量 我${num(lastTp.myHp)} / 敌${num(lastTp.oppHp)}`);
		const issues = [];
		if (localIssues.length) for (const it of localIssues) issues.push(`T${pad2(it.turn)} ${it.detail || it.type || ""}`.trim());
		else if (points.length) for (const p of points) issues.push(`T${pad2(p.turn)} ${p.reason || p.verdict || ""}`.trim());
		else if (parsed["核心问题"]) issues.push(parsed["核心问题"]);
		if (!issues.length) issues.push("本局未记录到可分析的回合数据");
		const advice = [];
		for (const p of points) if (p.lesson && !advice.includes(String(p.lesson))) advice.push(String(p.lesson));
		if (!advice.length && parsed["改进建议"]) advice.push(parsed["改进建议"]);
		if (!advice.length) advice.push("结合关键回合复盘出牌与留牌顺序");
		const map = new Map();
		const ensure = (t) => (map.has(t) ? map.get(t) : (map.set(t, { turn: t, local: "", cloud: "" }), map.get(t)));
		for (const t of tps) {
			ensure(num(t.turn)).local = `我${num(t.myHp)}血/攻${num(t.myAtk)} vs 敌${num(t.oppHp)}血/攻${num(t.oppAtk)}；我出:${(t.myPlays || []).join("、") || "无"}；敌出:${(t.oppPlays || []).join("、") || "无"}`;
		}
		for (const p of points) {
			ensure(num(p.turn)).cloud = `${p.verdict ? `[${p.verdict}] ` : ""}${p.reason || ""}${p.lesson ? ` -> ${p.lesson}` : ""}`.trim();
		}
		const rows = Array.from(map.values()).sort((a, b) => a.turn - b.turn).map((r, i) => ({
			no: pad2(i + 1),
			turnText: `T${pad2(r.turn)}`,
			local: r.local || "本地无该回合快照",
			cloud: r.cloud || "云端未点评",
		}));
		return {
			id: String(e.id || ""),
			result,
			resultText: rzh(result),
			title,
			turnsText: `T${pad2(turns)}`,
			timeText: formatTime(e.endedAt || rev.ts),
			sourceTag: rev.source === "gemini" ? "Gemini" : rev.source === "history_telemetry" ? "历史遥测" : "本地摘要",
			sections: { position, issues, advice },
			rows,
		};
	}
	function createHubApp({ doc = null, bridge = null } = {}) {
		if (!doc) return null;
		const $ = (id) => (doc.getElementById ? doc.getElementById(id) : null);
		const E = {};
		for (const k of "statusLogsDot statusLogsText statusApiDot statusApiText deckBtn overlayBtn settingsBtn tabAll tabLoss tabReviewed historyList emptyState reviewDetail reviewHeader reviewSections reviewTurns drawerMask drawer drawerTitle closeDrawerBtn deckPanel settingsPanel deckCodeInput deckImportBtn deckStatus apiKeyInput apiKeySaveBtn apiKeyMasked apiStatus".split(" ")) E[k] = $(k);
		let ents = [], filter = "all", sel = "", st = {};
		const mk=(tag,cls,text)=> {
			const n = doc.createElement(tag);
			if (cls) n.className = cls;
			if (text != null) n.textContent = String(text);
			return n;
		};
		const add = (p, c) => (p.appendChild(c), c);
		const call = (name, ...a) => {
			if (!bridge || typeof bridge[name] !== "function") return Promise.resolve(null);
			try { return Promise.resolve(bridge[name](...a)); } catch { return Promise.resolve(null); }
		};
		const on = (el, evt, fn) => { if (el && typeof el.addEventListener === "function") el.addEventListener(evt, fn); };
		const tog = (el, cls, flag) => { if (el && el.classList && typeof el.classList.toggle === "function") el.classList.toggle(cls, Boolean(flag)); };
		const hide = (el, h) => { if (el) el.hidden = h; };
		function setTabs() {
			tog(E.tabAll, "active", filter === "all");
			tog(E.tabLoss, "active", filter === "loss");
			tog(E.tabReviewed, "active", filter === "reviewed");
		}
		function setFilter(n) { filter = TABS.includes(n) ? n : "all"; setTabs(); }
		function setStatus(s) {
			st = s && typeof s === "object" ? s : {};
			const li = Boolean((st.logs && (st.logs.listening || st.logs.watching)) || st.logWatching);
			const api = Boolean((st.api && (st.api.configured || st.api.ready)) || st.apiReady);
			tog(E.statusLogsDot, "on", li);
			tog(E.statusApiDot, "on", api);
			if (E.statusLogsText) E.statusLogsText.textContent = "日志监听";
			if (E.statusApiText) E.statusApiText.textContent = "云端模型";
			if (E.apiKeyMasked) E.apiKeyMasked.textContent = api && st.api && st.api.masked ? `当前密钥：${st.api.masked}` : "尚未配置密钥";
			if (E.apiStatus) E.apiStatus.textContent = api ? `云端已就绪${st.api && st.api.model ? ` · ${st.api.model}` : ""}` : "云端未启用，复盘将回退本地摘要";
		}
		function renderList() {
			if (!E.historyList) return;
			E.historyList.textContent = "";
			for (const e of filterHistory(ents, filter)) {
				const r = buildHistoryRow(e);
				const b = mk("button", `history-row${String(e.id) === sel ? " selected" : ""}`);
				b.type = "button";
				add(b, mk("span", `row-result ${r.result}`));
				const body = add(b, mk("div", "history-row-body"));
				add(body, mk("div", "row-title", r.title));
				add(body, mk("div", "row-meta", r.meta));
				on(b, "click", () => select(r.id));
				add(E.historyList, b);
			}
		}
		function showEmpty() {
			hide(E.emptyState, false);
			hide(E.reviewDetail, true);
			for (const k of ["reviewHeader", "reviewSections", "reviewTurns"]) if (E[k]) E[k].textContent = "";
		}
		function section(title, lines) {
			const s = mk("div", "section");
			add(s, mk("div", "section-head", title));
			const body = add(s, mk("div", "section-body"));
			for (const l of lines) add(body, mk("div", "section-line", l));
			return s;
		}
		function renderDetail(entry) {
			const v = buildReviewView(entry);
			hide(E.emptyState, true);
			hide(E.reviewDetail, false);
			if (E.reviewHeader) {
				E.reviewHeader.textContent = "";
				add(E.reviewHeader, mk("span", `result-mark ${v.result}`, v.resultText));
				add(E.reviewHeader, mk("span", "header-title", v.title));
				add(E.reviewHeader, mk("span", "header-meta", `${v.turnsText} · ${v.timeText}`));
				add(E.reviewHeader, mk("span", "source-tag", v.sourceTag));
				const del = mk("button", "header-delete", "删除");
				del.type = "button";
				on(del, "click", () => deleteEntry(entry.id));
				add(E.reviewHeader, del);
			}
			if (E.reviewSections) {
				E.reviewSections.textContent = "";
				add(E.reviewSections, section("本局定位", v.sections.position));
				add(E.reviewSections, section("核心问题", v.sections.issues));
				add(E.reviewSections, section("改进建议", v.sections.advice));
			}
			if (E.reviewTurns) {
				E.reviewTurns.textContent = "";
				const s = mk("div", "section");
				add(s, mk("div", "section-head", "关键回合 · 本地 / 云端"));
				const body = add(s, mk("div", "section-body"));
				if (!v.rows.length) add(body, mk("div", "section-line dim", "暂无关键回合数据"));
				for (const r of v.rows) {
					const w = mk("div", "turn-row");
					add(w, mk("span", "turn-no", r.no));
					const main = add(w, mk("div", "turn-main"));
					add(main, mk("div", "turn-head", r.turnText));
					const cols = add(main, mk("div", "turn-cols"));
					const lc = add(cols, mk("div", "turn-col"));
					add(lc, mk("div", "turn-col-label", "本地"));
					add(lc, mk("div", "turn-col-text", r.local));
					const cc = add(cols, mk("div", "turn-col"));
					add(cc, mk("div", "turn-col-label", "云端"));
					const empty = r.cloud === "云端未点评";
					add(cc, mk("div", `turn-col-text${empty ? " empty" : " cloud"}`, r.cloud));
					add(body, w);
				}
				add(E.reviewTurns, s);
			}
		}
		function select(id) {
			const key = String(id == null ? "" : id);
			sel = key;
			renderList();
			if (!key) { showEmpty(); return Promise.resolve(); }
			return call("getHistory", key).then((res) => {
				if (sel !== key) return;
				const e = res && res.entry;
				if (!e) showEmpty(); else renderDetail(e);
			});
		}
		function refresh(pref) {
			return call("listHistory").then((res) => {
				ents = res && Array.isArray(res.entries) ? res.entries : [];
				const p = pref == null ? "" : String(pref);
				const vis0 = filterHistory(ents, filter);
				if (p && ents.some((e) => String(e.id) === p) && !vis0.some((e) => String(e.id) === p)) setFilter("all");
				renderList();
				const vis = filterHistory(ents, filter);
				let pick = "";
				if (p && vis.some((e) => String(e.id) === p)) pick = p;
				else if (sel && vis.some((e) => String(e.id) === sel)) pick = sel;
				else if (vis.length) pick = String(vis[0].id);
				if (!pick) { sel = ""; renderList(); showEmpty(); return; }
				return select(pick);
			});
		}
		function deleteEntry(id) {
			return call("deleteHistory", id).then(() => { sel = ""; return refresh(""); });
		}
		function refreshStatus() { return call("getStatus").then((res) => setStatus(res || {})); }
		function openDrawer(mode) {
			const deck = mode === "deck";
			hide(E.drawer, false);
			hide(E.drawerMask, false);
			hide(E.deckPanel, !deck);
			hide(E.settingsPanel, deck);
			if (E.drawerTitle) E.drawerTitle.textContent = deck ? "导入卡组" : "设置";
			if (E.deckStatus) E.deckStatus.textContent = "";
			if (deck && E.deckCodeInput && E.deckCodeInput.focus) E.deckCodeInput.focus();
		}
		function closeDrawer() { hide(E.drawer, true); hide(E.drawerMask, true); }
		function bind() {
			on(E.tabAll, "click", () => { setFilter("all"); refresh(sel); });
			on(E.tabLoss, "click", () => { setFilter("loss"); refresh(""); });
			on(E.tabReviewed, "click", () => { setFilter("reviewed"); refresh(""); });
			on(E.deckBtn, "click", () => openDrawer("deck"));
			on(E.settingsBtn, "click", () => openDrawer("settings"));
			on(E.closeDrawerBtn, "click", closeDrawer);
			on(E.drawerMask, "click", closeDrawer);
			on(E.overlayBtn, "click", () => { call("toggleOverlay").then((r) => { if (r && r.ok) refreshStatus(); }); });
			on(E.deckImportBtn, "click", () => {
				const code = E.deckCodeInput ? String(E.deckCodeInput.value || "").trim() : "";
				if (!code) { if (E.deckStatus) E.deckStatus.textContent = "请输入卡组代码"; return; }
				call("importDeck", code).then((r) => {
					if (E.deckStatus) E.deckStatus.textContent = (r && r.message) || (r && r.ok ? "已导入" : "导入失败");
					if (r && r.ok) { if (E.deckCodeInput) E.deckCodeInput.value = ""; refreshStatus(); }
				});
			});
			on(E.apiKeySaveBtn, "click", () => {
				const key = E.apiKeyInput ? String(E.apiKeyInput.value || "").trim() : "";
				if (!key) { if (E.apiKeyMasked) E.apiKeyMasked.textContent = "请输入 Gemini API Key"; return; }
				call("saveApiKey", key).then((r) => {
					if (E.apiKeyMasked) E.apiKeyMasked.textContent = (r && r.masked ? `当前密钥：${r.masked}` : "") || (r && r.message) || "";
					if (E.apiKeyInput) E.apiKeyInput.value = "";
					if (r && r.ok) refreshStatus();
				});
			});
		}
		bind();
		if (bridge && typeof bridge.onHistoryUpdated === "function") bridge.onHistoryUpdated((p) => refresh(p && p.id));
		if (bridge && typeof bridge.onFocusMatch === "function") {
			bridge.onFocusMatch((p) => { const id = p && p.id; if (id) select(id); else refresh(""); });
		}
		if (bridge && typeof bridge.onStatusUpdated === "function") bridge.onStatusUpdated((p) => { if (p && typeof p === "object") setStatus(p); else refreshStatus(); });
		if (bridge && typeof bridge.onRefresh === "function") bridge.onRefresh(() => { refreshStatus(); refresh(sel); });
		refreshStatus();
		refresh("");
		return { refresh, select, refreshStatus, getState: () => ({ entries: ents.slice(), filter, selectedId: sel, status: st }) };
	}
	if (typeof document !== "undefined" && typeof window !== "undefined") {
		const boot = () => {
			if (window.__hsLightCompassApp) return;
			try { window.__hsLightCompassApp = createHubApp({ doc: document, bridge: window.lightCompass || null }); } catch { /* ignore */ }
		};
		if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
		else boot();
	}
	return { EMPTY_TEXT, TABS, formatTime, parseCardSections, buildHistoryRow, filterHistory, buildReviewView, createHubApp };
});
