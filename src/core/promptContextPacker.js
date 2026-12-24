"use strict";
const { normalizeCardId, isCoinCardId } = require("./constants");
const { isKeyCard } = require("./cardLedger");
const { annotateSimCandidates } = require("./turnSimCandidates");
const { summarizeEnemySecrets, summarizeOppSecrets } = require("./secretTracker");
const { sanitizeText, summarizePrepareCards, summarizeFissionCards } = require("./cardNormalize");
const { computeNextTurnDanger } = require("./oppDeckInferencer");
const CTHUN = "BE_013", ZEE = "JAIL_800HP2";
const ABS = [["愤怒", ["BE_013T1"]], ["领域", ["BE_013T2", "BE_013T2E1", "BE_013T2E2"]], ["凝视", ["BE_013T3", "BE_013T6"]], ["仆从", ["BE_013T4"]]];
const BY_ID = new Map();
for (const [n, ids] of ABS) for (const id of ids) BY_ID.set(id, n);

const sanitizePromptText = sanitizeText;
const num = (v, d = 0) => { if (v == null || v === "") return d; const n = Number(v); return Number.isFinite(n) ? n : d; };
const clip = (s, m) => { const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return t.length <= m ? t : `${t.slice(0, m - 1)}…`; };
const clipName = (s, m = 7) => { const t = String(s || "").trim(); return t.length > m ? `${t.slice(0, m - 1)}…` : t; };
const abilityName = (raw) => { const s = String(raw || "").trim(); return BY_ID.get(s.toUpperCase()) || (ABS.some(([n]) => n === s) ? s : ""); };
const playedLine = (raw) => String(raw || "").split(/\r?\n/).find((l) => /^\s*【已交】/.test(l)) || "";
const playedParts = (line) => line.replace(/^\s*【已交】\s*/, "").split(/\s*[｜|]\s*/);

function cthunUsed(ctx) {
	const used = new Set();
	const add = (raw) => {
		if (String(raw || "").trim().toUpperCase() === CTHUN) ABS.forEach(([n]) => used.add(n));
		else { const n = abilityName(raw); if (n) used.add(n); }
	};
	const lists = [ctx.cthunUsed, ctx.cthunUsedAbilities, ctx.cthun && ctx.cthun.used, ctx.playedCardIds];
	const history = lists.some(Array.isArray) || Array.isArray(ctx.myPlayed) || Boolean(ctx.entities && ctx.entities.values);
	for (const list of lists) if (Array.isArray(list)) for (const it of list) if (it != null) add(typeof it === "string" ? it : it.cardId || it.id || it.name);
	if (Array.isArray(ctx.myPlayed)) for (const it of ctx.myPlayed) if (it && !it.isCoin) add(it.cardId || it.name);
	const ents = ctx.entities;
	if (ents && ents.values) for (const e of ents.values()) {
		if (!e || !e.cardId) continue;
		if (ctx.localPlayerId != null && e.controller != null && +e.controller !== +ctx.localPlayerId) continue;
		if (/^(PLAY|GRAVEYARD|REMOVEDFROMGAME)$/.test(e.zone || "")) add(e.cardId);
	}
	return { used, history };
}

function mechanism(snap, ctx) {
	const me = snap.me || {}, hp = me.heroPower || {}, out = [];
	const isZee = normalizeCardId(hp.cardId).toUpperCase() === ZEE || hp.name === "兹伊的力量";
	const zz = isZee ? num(hp.scriptDataNum1) : 0;
	let zee = Math.max(0, Math.min(5, Math.round(zz || num(ctx.zeeProgress))));
	if (zee > 0) out.push(zee >= 5 ? "兆示进度:5/5(满层·双倍战吼)" : `兆示进度:${zee}/5`);
	const hc = num(me.heraldCount), hb = num(me.heraldAtkBonus);
	if (hc > 0 || hb > 1) out.push(`兆示加攻:+${Math.max(1, hb, hc >= 4 ? 4 : hc >= 2 ? 2 : 0)}攻${hc > 0 ? `(${hc}次)` : ""}`);
	const { used, history } = cthunUsed(ctx);
	const isC = (c) => c && normalizeCardId(c.cardId).toUpperCase() === CTHUN;
	const hand = me.hand || [], mins = me.minions || [];
	const cIn = hand.find(isC);
	let cost = null, disc = 0;
	if (cIn) {
		const cur = Number(cIn.cost), b = Number(cIn.base && cIn.base.cost), orig = b > 0 ? b : 10;
		if (cur >= 0) { cost = cur; if (cur < orig) disc = orig - cur; }
	}
	const ex = num(ctx.cthunDiscount != null ? ctx.cthunDiscount : ctx.cthun && ctx.cthun.discount);
	if (ex > disc) disc = Math.min(10, ex);
	if (used.size || (history && (cIn || mins.some(isC)))) {
		const names = ABS.map(([n]) => n).filter((n) => used.has(n));
		out.push(`克苏恩组件:${names.length}/4${names.length >= 4 ? "(已满·4倍)" : names.length ? `(${names.join("、")})` : ""}`);
	}
	if (disc > 0) out.push(`克苏恩减费:${disc}费${cost != null ? `(现${cost}费)` : ""}`);
	return out.length ? sanitizePromptText(clip(`【机制】${out.join(" | ")}`, 200)) : "";
}

function candidates(sim, ctx, snap) {
	const intel = ctx.turnIntelligence;
	const pre = intel && Array.isArray(intel.candidates) ? intel.candidates : null;
	const list = pre && pre.length ? pre : Array.isArray(ctx.candidates) && ctx.candidates.length ? ctx.candidates : annotateSimCandidates(sim, { limit: 3, snapshot: snap || null, context: ctx });
	if (!list.length) return "";
	const items = list.slice(0, 3).map((c, i) => {
		const s = Math.round(num(c.score)), d = Math.round(num(c.scoreDelta));
		return `${String.fromCharCode(65 + i)}(${s}分${i === 0 || d === 0 ? "" : `,Δ${d}`}):${clip(c.summary || c.label || "空过", 18)}`;
	});
	return sanitizePromptText(clip(`【候选分差】${items.join(" | ")}`, 200));
}

function isKeyEnemy(card, ctx) {
	if (!card) return false;
	const id = String(card.cardId || "").trim(), name = String(card.name || "").trim();
	if ((!id && !name) || card.isCoin || card.isCoinCard || isCoinCardId(id) || /幸运币|硬币/.test(name)) return false;
	if (card.key || card.isKey) return true;
	const ti = ctx.cardTextIndex;
	if (id && ti && ti.get && (ti.get(id) || ti.get(normalizeCardId(id)))) {
		if (isKeyCard(id, ctx.cardIdIndex || null, ti)) return true;
	}
	const cost = num(card.numericCost != null ? card.numericCost : card.cost, NaN);
	return Number.isFinite(cost) && cost >= 5;
}

function enemyText(ctx) {
	const picked = [];
	for (const it of Array.isArray(ctx.oppPlayed) ? ctx.oppPlayed : []) {
		const name = isKeyEnemy(it, ctx) && clipName(it.name || "");
		if (name) picked.push({ name, count: Math.max(1, num(it.count, 1)), cost: num(it.numericCost != null ? it.numericCost : it.cost) });
	}
	if (picked.length) {
		picked.sort((a, b) => b.cost - a.cost || b.count - a.count);
		const seen = new Set(), out = [];
		for (const p of picked) {
			if (seen.has(p.name)) continue;
			seen.add(p.name);
			out.push(p.count > 1 ? `${p.name}x${p.count}` : p.name);
			if (out.length >= 5) break;
		}
		if (out.length) return out.join(" ");
	}
	const line = playedLine(ctx.ledgerLines);
	const enemy = line ? playedParts(line).find((p) => /^敌[\s:：]/.test(p)) || "" : "";
	return enemy ? clip(enemy.replace(/^敌[\s:：]+/, "").trim(), 60) : "";
}

function stripEnemyFromLedger(raw) {
	const out = [];
	for (const line of String(raw || "").split(/\r?\n/)) {
		if (!/^\s*【已交】/.test(line)) { if (line.trim()) out.push(line); continue; }
		const mine = playedParts(line).filter((p) => /^我[\s:：]/.test(p));
		if (mine.length) out.push(`【已交】${mine.join("｜")}`);
	}
	return out.join("\n");
}

function actionNames(list) {
	const out = [];
	for (const item of list || []) {
		const s = String((typeof item === "string" ? item : item && (item.name || item.cardId)) || "").trim();
		if (!s) continue;
		const n = item && typeof item === "object" ? Math.max(1, num(item.count, 1)) : 1;
		const label = n > 1 ? `${clipName(s)}x${n}` : clipName(s);
		if (!out.includes(label)) out.push(label);
		if (out.length >= 4) break;
	}
	return out;
}

function lastTurnText(snap, ctx) {
	if (ctx.myLastTurn) {
		const raw = typeof ctx.myLastTurn === "string" ? ctx.myLastTurn.trim() : actionNames(ctx.myLastTurn.plays || ctx.myLastTurn).join("、");
		if (raw) return clip(raw, 40);
	}
	const list = Array.isArray(ctx.myPlayed) ? ctx.myPlayed : [];
	if (!list.length) return "";
	const cur = num(snap.displayTurn || snap.turn);
	let best = -1;
	for (const it of list) { const t = num(it && it.turn); if ((cur <= 0 || t < cur) && t > best) best = t; }
	return best < 0 ? "" : clip(actionNames(list.filter((i) => i && num(i.turn) === best && !i.isCoin)).join("、"), 40);
}

function warnings(snap, ctx = {}) {
	const me = snap.me || {}, opp = snap.opp || {}, mana = snap.mana || {}, out = [];
	const myHp = Math.max(0, num(me.hp) + num(me.armor));
	const om = (Array.isArray(opp.minions) ? opp.minions : []).filter((m) => m && (m.hp == null || num(m.hp) > 0));
	const oa = om.reduce((s, m) => s + num(m.atk), 0) + num(opp.weapon && opp.weapon.atk);
	if (myHp > 0 && oa >= myHp) out.push(`敌明面${oa}≥我血甲${myHp}(下回合斩杀窗口)`);
	const hc = num(me.handCount != null ? me.handCount : (me.hand || []).length);
	if (hc >= 9) out.push(`手牌${hc}/10防爆牌预警`);
	const dorm = [];
	for (const m of [...(me.minions || []), ...om]) {
		const n = m ? Math.max(num(m.dormantTurns), num(m.dormantEnchantTurns)) : 0;
		if (n > 0) { const t = `${clipName(m.name || "随从", 6)}${n}回合后唤醒`; if (!dorm.includes(t)) dorm.push(t); }
		if (dorm.length >= 2) break;
	}
	if (dorm.length) out.push(`休眠唤醒:${dorm.join("、")}`);
	const omx = num(mana.oppMax != null ? mana.oppMax : opp.max);
	const nm = Math.min(10, omx + 1);
	if (nm >= 6) {
		const inf = (ctx.turnIntelligence && ctx.turnIntelligence.oppDeck) || ctx.oppDeckInference, head = `敌下回合${nm}费·`;
		const ok = inf && typeof inf === "object" && (num(inf.confidence) >= 0.4 || inf.nearTwin === true);
		const hit = ok ? computeNextTurnDanger(inf.remainingKeyCards, { nextMana: nm, opp, cardTextIndex: ctx.cardTextIndex }).find((d) => Number.isFinite(d.chancePct) && d.name) : null;
		out.push(hit ? `${head}防${clipName(sanitizePromptText(hit.name), 8)}余${hit.remain}/约${hit.chancePct}%` : `${head}高危清场/直伤窗口`);
	}
	return out.slice(0, 3);
}

function memory(snap, ctx) {
	const enemy = enemyText(ctx), last = lastTurnText(snap, ctx), warns = warnings(snap, ctx), parts = [];
	if (enemy) parts.push(`敌已交:${enemy}`);
	if (last) parts.push(`上回我方:${last}`);
	if (warns.length) parts.push(`预警:${warns.join("；")}`);
	const line = parts.length ? sanitizePromptText(clip(`【战局记忆】${parts.join(" | ")}`, 200)) : "";
	return { line, warns, enemy: Boolean(enemy) };
}

function oppDeck(ctx) {
	const inf = (ctx.turnIntelligence && ctx.turnIntelligence.oppDeck) || ctx.oppDeckInference;
	if (!inf || typeof inf !== "object") return "";
	const summary = String(inf.summary || "").trim();
	const conf = num(inf.confidence);
	if (!summary) return "";
	if (conf < 0.4 && inf.nearTwin !== true) return "";
	return sanitizePromptText(clip(`【敌方构筑】${summary}`, 120));
}

/** 我方牌库关键抽牌（无卡表省略）。 */
function myDeck(ctx) {
	const info = (ctx.turnIntelligence && ctx.turnIntelligence.myDeck) || ctx.myDeck;
	if (!info || !Array.isArray(info.keyOuts) || !info.keyOuts.length) return "";
	const items = info.keyOuts.slice(0, 3).map((c) => {
		const per = num(c.nextDrawPct), two = num(c.draw2Pct);
		const name = clipName(c.name || c.cardId, 7);
		return `${name}×${num(c.remainCopies, 1)}(${per}%${two > 0 ? `/过2牌${two}%` : ""})`;
	});
	return sanitizePromptText(clip(`【我方牌库】余${num(info.remainingTotal)}张｜关键抽牌: ${items.join("、")}`, 120));
}

function burnClock(ctx) {
	const bc = (ctx.turnIntelligence && ctx.turnIntelligence.burnClock) || ctx.burnClock;
	if (!bc || !bc.active) return "";
	return sanitizePromptText(clip(`【抢脸时钟】两回合${num(bc.twoTurnTotalDamage)}/敌${num(bc.enemyEffectiveHp)}｜本回合可打${num(bc.thisTurnMaxFace)}｜敌场攻${num(bc.oppBoardAttack)}·${num(bc.turnsToDie)}回合后阵亡`, 120));
}

function keywordLine(snap, ctx) {
	const idx = ctx.cardTextIndex || null;
	const prep = summarizePrepareCards(snap, idx), fis = summarizeFissionCards(snap, idx);
	const parts = [];
	if (prep && prep.count) {
		const items = prep.hand.concat(prep.board).slice(0, 3).map((c) => `${clipName(c.name, 7)}${c.ready ? "(已就绪)" : "(未就绪)"}`);
		parts.push(`预备：将带预备的牌拖向牌库可消耗剩余法力并减费(等量+1)；当前${prep.count}张：${items.join("、")}`);
	}
	if (fis && fis.count) {
		const items = fis.hand.concat(fis.board).slice(0, 3).map((c) => `${clipName(c.name, 7)}${c.copy ? "(已裂变)" : ""}`);
		parts.push(`裂变：进手分裂成复制体(各付原费，相邻合回)，先触发裂变/法强再打复制体；当前${fis.count}张：${items.join("、")}`);
	}
	return parts.length ? sanitizePromptText(clip(`【新词条】${parts.join("｜")}`, 180)) : "";
}

function enemySecrets(snap, ctx) {
	const state = (ctx.turnIntelligence && ctx.turnIntelligence.secrets) || ctx.secretState;
	const raw = (state ? summarizeEnemySecrets(state) : "") || summarizeOppSecrets(snap && snap.opp);
	return raw ? sanitizePromptText(clip(`【敌方奥秘】${raw}`, 120)) : "";
}

function packEnrichedPromptBlocks(snapshot, simResult = null, extraContext = null) {
	const snap = snapshot || {};
	const ctx = extraContext && typeof extraContext === "object" ? extraContext : {};
	const mech = mechanism(snap, ctx), cand = candidates(simResult, ctx, snap), mem = memory(snap, ctx);
	const deck = oppDeck(ctx);
	const mine = myDeck(ctx);
	const clock = burnClock(ctx);
	const prep = keywordLine(snap, ctx);
	const secret = enemySecrets(snap, ctx);
	const lines = [mech, cand, mem.line, deck, mine, clock, prep, secret].filter(Boolean);
	const raw = ctx.ledgerLines != null ? String(ctx.ledgerLines) : "";
	return { mechanism: mech, candidates: cand, memory: mem.line, oppDeck: deck, myDeck: mine, burnClock: clock, prepare: prep, enemySecrets: secret, warnings: mem.warns, lines, text: lines.join("\n"), ledger: sanitizePromptText(mem.enemy ? stripEnemyFromLedger(raw) : raw) };
}

module.exports = { sanitizePromptText, packEnrichedPromptBlocks };
