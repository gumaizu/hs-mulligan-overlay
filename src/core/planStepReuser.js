"use strict";
const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const norm = (s) => clean(s).replace(/\s+/g, "").toLowerCase();

function stepSubject(step) {
	const s = clean(step)
		.replace(/\s*\(\d+费[^)]*\)(?:\s*[+-]?\d+(?:\.\d+)?%[^\s]*)?$/, "")
		.replace(/\s*[+-]?\d+(?:\.\d+)?%抽到$/, "")
		.trim();
	let m = s.match(/^(?:打出|使用|挂任务)\s*[:：]?\s*(.+)$/);
	if (m) return { kind: "play", name: m[1].trim() };
	if (/^(?:点英雄技能|使用英雄技能)$/.test(s)) return { kind: "hp", name: "英雄技能" };
	m = s.match(/^用\s*(.+?)\s*(?:攻击|打|撞|换|解)/) || s.match(/^(.+?)\s*(?:打脸|走脸|攻击英雄)$/);
	if (m) return { kind: "attack", name: m[1].trim() };
	if (/打脸|攻击|撞|换掉|解掉|过墙|交换/.test(s)) return { kind: "attack", name: s };
	return { kind: "other", name: s };
}

const turnOf = (ctx) => Number(ctx?.boardSnapshot?.displayTurn || ctx?.boardSnapshot?.turn) || 0;
const minionIds = (snap) => (snap?.me?.minions || []).map((m) => String(m?.id ?? m?.name));

function handInfo(ctx) {
	const me = ctx?.boardSnapshot?.me || {};
	const hand = Array.isArray(me.hand) ? me.hand : [];
	const cards = hand.map((c, i) => ({
		id: String((c && (c.id != null ? c.id : c.entityId != null ? c.entityId : `i${i}`)) || `i${i}`),
		name: clean((c && (c.name || c.entityName)) || ""),
	}));
	const handCount = Number.isFinite(Number(me.handCount)) ? Number(me.handCount) : hand.length;
	return { handCount, cards };
}

function playState(ctx, ctrl) {
	const names = [];
	if (ctrl && Array.isArray(ctrl._turnPlays)) for (const p of ctrl._turnPlays) if (p && p.name) names.push(clean(p.name));
	const entries = [];
	const list = ctx?.trackerSnapshot?.ledger?.myPlayed;
	if (Array.isArray(list)) {
		for (const it of list) {
			if (!it || it.isCoin) continue;
			entries.push({ key: String(it.cardId || it.name || ""), name: clean(it.name || ""), count: Math.max(1, Number(it.count) || 1) });
		}
	}
	return { names, entries };
}

function diffLedger(entries, prev) {
	const names = [];
	for (const e of entries) {
		const d = e.count - Number((prev && prev[e.key]) || 0);
		for (let i = 0; i < d; i++) names.push(e.name || e.key);
	}
	return names;
}

function pendingOf(ctx, ctrl) {
	if (ctrl && (ctrl._activeDiscover || ctrl._discoverState)) return true;
	if (!ctx) return false;
	return Boolean(ctx.pendingChoice || ctx.discoverActive || ctx.discover || ctx.boardSnapshot?.pendingChoice || ctx.boardSnapshot?.discoverActive || ctx.trackerSnapshot?.pendingChoice || ctx.trackerSnapshot?.discoverActive);
}

function oppState(snap) {
	const o = snap?.opp || {};
	const raw = o.hp != null ? Number(o.hp) : Number(o.health) - Number(o.damage);
	const hp = Math.max(0, (Number.isFinite(raw) ? raw : 0) + (Number(o.armor) || 0));
	const sig = (o.minions || []).map((m) => `${m && (m.id != null ? m.id : m.name)}:${m && (m.hp != null ? m.hp : m.health)}`).join(",");
	return { hp, sig };
}

function metaOf(ctx, ctrl, snap) {
	const h = handInfo(ctx);
	const p = playState(ctx, ctrl);
	const o = oppState(snap);
	const led = {};
	for (const e of p.entries) led[e.key] = (led[e.key] || 0) + e.count;
	return { hc: h.handCount, hand: h.cards, pl: p.names.length, led, hasLed: p.entries.length > 0, oh: o.hp, os: o.sig, mc: minionIds(snap) };
}

function matchAction(expected, actual) {
	if (!expected || !actual) return false;
	if (expected.kind === "hp" && actual.kind !== "hp") return false;
	if (expected.kind !== "hp" && expected.kind !== "other" && expected.kind !== actual.kind) return false;
	const en = norm(expected.name);
	const an = norm(actual.name);
	return en === an || Boolean(an && en && (en.includes(an) || an.includes(en)));
}

function createPlanReuser() {
	return {
		cache: null,
		clear() { this.cache = null; },
		remember({ turn, signature = "", steps = [], source = "", ctx = null, ctrl = null } = {}) {
			const list = (Array.isArray(steps) ? steps : []).map(clean).filter(Boolean).slice(0, 6);
			if (list.length < 2) { this.cache = null; return null; }
			const snap = ctx?.boardSnapshot || {};
			this.cache = { turn: Number(turn) || turnOf(ctx), signature: String(signature || ""), remainingSteps: list.slice(), source: String(source || ""), meta: metaOf(ctx, ctrl, snap) };
			return this.cache;
		},
		check(ctx, ctrl = null) {
			const c = this.cache;
			if (!c || !c.remainingSteps || !c.remainingSteps.length) return { hit: false, reason: "empty" };
			const snap = ctx?.boardSnapshot || {};
			const fail = (reason) => { this.cache = null; return { hit: false, reason }; };
			if (!snap.active || !snap.isMyTurn) return fail("inactive");
			if (turnOf(ctx) !== c.turn) return fail("turn_changed");
			if (pendingOf(ctx, ctrl)) return fail("pending_choice");
			const m = c.meta || {};
			const h = handInfo(ctx);
			if (h.cards.some((x) => !(m.hand || []).some((o) => o.id === x.id)) || (m.hc != null && h.handCount > m.hc)) return fail("hand_grew");
			const p = playState(ctx, ctrl);
			let newPlays = [];
			if (p.names.length > (m.pl || 0)) newPlays = p.names.slice(m.pl || 0);
			else if (p.names.length < (m.pl || 0)) return fail("reset");
			else if (m.hasLed) newPlays = diffLedger(p.entries, m.led);
			let actual = null;
			const raw = clean(ctx?.lastAction || ctx?.playedCard || ctx?.action || ctx?.trackerSnapshot?.lastAction || "");
			if (raw) {
				const sub = stepSubject(raw);
				actual = sub.kind === "other" ? { kind: "play", name: raw } : sub;
			}
			if (!actual && newPlays.length === 1) actual = { kind: "play", name: newPlays[0] };
			if (!actual && newPlays.length > 1) return fail("deviation");
			const expected = stepSubject(c.remainingSteps[0]);
			const gone = (m.hand || []).filter((o) => !h.cards.some((x) => x.id === o.id));
			if (!actual && gone.length === 1 && expected.kind === "play") actual = { kind: "play", name: gone[0].name || "" };
			const o = oppState(snap);
			const oppChanged = o.hp !== m.oh || o.sig !== m.os;
			if (!actual && expected.kind === "attack" && oppChanged) actual = { kind: "attack", name: expected.name };
			if (!actual) {
				if (gone.length > 1 || (oppChanged && gone.length === 0 && h.handCount === m.hc)) return fail("deviation");
				return { hit: false, reason: "no_action" };
			}
			if (!matchAction(expected, actual)) return fail("deviation");
			if (expected.kind === "play" && m.hc != null && h.handCount >= m.hc) return fail("hand_grew");
			const freshMins = minionIds(snap).filter((x) => !(m.mc || []).includes(x));
			if (freshMins.length > (expected.kind === "play" ? 1 : 0)) return fail("summoned");
			const executedStep = c.remainingSteps.shift();
			if (!c.remainingSteps.length) { this.cache = null; return { hit: false, reason: "exhausted", executedStep }; }
			c.meta = metaOf(ctx, ctrl, snap);
			return { hit: true, planReused: true, executedStep, remainingSteps: c.remainingSteps.slice(), source: c.source };
		},
	};
}

function rememberPlan(ctrl, ctx, steps, source = "", signature = "") {
	if (!ctrl) return null;
	if (!ctrl._planReuser) ctrl._planReuser = createPlanReuser();
	return ctrl._planReuser.remember({ turn: turnOf(ctx), signature, steps, source, ctx, ctrl });
}

function checkPlanReuse(ctrl, ctx) {
	if (!ctrl || !ctrl._planReuser) return { hit: false, reason: "no_cache" };
	return ctrl._planReuser.check(ctx, ctrl);
}

module.exports = { stepSubject, createPlanReuser, rememberPlan, checkPlanReuse };
