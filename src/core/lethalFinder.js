"use strict";
const { DIRECT_DAMAGE_BY_NAME: DN, DIRECT_DAMAGE_BY_CARDID: DC, resolveHeroPowerAction, solveTauntClear, optimizeSpendableDamage } = require("./lethalSolver");
const { stripCorePrefix, extractSpellDamage, extractDirectSpellDamage, isFissionCopyCard } = require("./cardNormalize");
const { secretProbeHint } = require("./secretTracker");
const num = (v,d=0) => {const n = Number(v);return Number.isFinite(n) ? n : d;};
const hpOf = (m) => (m && m.hp != null ? num(m.hp) : num(m && m.health) - num(m && m.damage));
const oppHpOf = (o) => (o ? Math.max(0, o.hp != null ? num(o.hp) : num(o.health) - num(o.damage)) + num(o.armor) : 0);
const isSpellType = (c) => { const t = String((c && c.type) || "").toUpperCase(); return !t || /^(S|SPELL)$/.test(t); };
const minionsOf = (me) => (Array.isArray(me.minions) && me.minions.length ? me.minions : Array.isArray(me.board) ? me.board : Array.isArray(me.minions) ? me.minions : []);

/** 场上基础法强：快照汇总值与场上存活随从法强之和取最大，避免未汇总时漏算/重复算。 */
function spOf(s, cardTextIndex = null) {
	const me = s.me || s.self || {};
	const snapSp = Math.max(num(me.spellPower), num(me.spellDamage), num(me.sp), num(s.self && s.self.spellDamage));
	let boardSp = 0;
	for (const m of minionsOf(me)) {
		if (!m || m.dormant || hpOf(m) <= 0) continue;
		boardSp += extractSpellDamage(m, cardTextIndex);
	}
	return Math.max(0, snapSp, boardSp);
}

function attackersOf(s) {
	const me = s.me || s.self || {};
	const out = [];
	for (const m of minionsOf(me)) {
		if (!m) continue;
		const atk = num(m.atk), hp = hpOf(m), rem = num(m.rem);
		if (atk <= 0 || hp <= 0 || rem <= 0) continue;
		if (m.dormant || m.frozen || m.cantAttack || m.exhausted) continue;
		if (m.canAttack === false || m.canHitFace === false) continue;
		if (m.rush && m.canHitFace !== true) continue;
		out.push({ id: m.id != null ? m.id : `m${out.length}`, name: m.name || m.entityName || "随从", atk, hp, rem, shield: Boolean(m.divineShield || m.shield), poisonous: Boolean(m.poisonous), reborn: Boolean(m.reborn), canHitFace: true, isHero: false });
	}
	let heroAtk = num(me.atk);
	const w = me.weapon;
	if (w && num(w.durability) > 0) heroAtk = Math.max(heroAtk, num(w.atk));
	const rem = num(me.rem);
	if (rem > 0 && heroAtk > 0 && me.canAttack !== false && !me.frozen && !me.dormant && !me.cantAttack && !me.cantAttackHeroes && !me.exhausted) {
		out.push({ id: "hero", name: "英雄", atk: heroAtk, hp: 999, rem, shield: false, poisonous: false, reborn: false, canHitFace: true, isHero: true });
	}
	return out;
}

function tauntsOf(s) {
	const out = [];
	for (const m of ((s.opp || s.enemy || {}).minions) || []) {
		if (!m || !m.taunt || m.dormant || m.stealth) continue;
		const hp = hpOf(m);
		if (hp <= 0) continue;
		out.push({ name: m.name || m.entityName || "嘲讽", atk: num(m.atk), hp, shield: Boolean(m.divineShield || m.shield), poisonous: Boolean(m.poisonous), reborn: Boolean(m.reborn) });
	}
	return out;
}

function specOf(c) {
	const raw = String((c && c.cardId) || "").trim();
	const base = stripCorePrefix(raw);
	const key = DC[raw] || DC[base] || (c && c.name && DN[c.name] ? c.name : "");
	return key && DN[key] ? { spec: DN[key], key } : null;
}

function mkAction(sp, name, cost, power) {
	const act = { name, cost, damage: sp.damage + (sp.type === "spell" ? power : 0), step: `打出 ${name}` };
	if (sp.type === "spell") {
		act.kind = "spell";
		act.bypassTaunt = true;
		act.needsBoardSlot = false;
	} else if (sp.type === "charge") {
		act.kind = "charge";
		act.bypassTaunt = false;
		act.needsBoardSlot = true;
		act.attack = `${name} 打脸`;
	} else {
		act.kind = "hero_buff";
		act.bypassTaunt = false;
		act.needsBoardSlot = false;
	}
	return act;
}

/** 直伤法术：基础/保证伤害；预备已就绪时把追加伤害计入（未就绪只算基础，避免虚报）。 */
function faceDamageOf(c, cardTextIndex = null) {
	const dd = extractDirectSpellDamage(c, cardTextIndex);
	if (!dd || !(dd.damage > 0)) return dd;
	const ready = c && (c.prepareReady === true || c.ready === true || c.prepared === true || /已经就绪/.test(String(c.text || "")));
	if (dd.bonusDamage > 0 && ready) return { ...dd, damage: dd.damage + dd.bonusDamage };
	return dd;
}

function handActions(s, power, cardTextIndex = null) {
	const out = [];
	const hand = ((s.me || s.self || {}).hand) || [];
	const oppHasMinions = ((s.opp || s.enemy || {}).minions || []).some((m) => m && hpOf(m) > 0);
	const copyBase = new Set();
	for (const c of hand) if (c && isFissionCopyCard(c, cardTextIndex)) copyBase.add(stripCorePrefix(String(c.cardId || "").replace(/t\d*$/i, "")));
	const room = Math.max(0, 11 - hand.length);
	for (const c of hand) {
		if (!c || c.cantPlay || c.quest || c.isCoin) continue;
		const name = c.name || c.entityName || c.cardId || "";
		if (/幸运币|硬币/.test(String(name))) continue;
		const hit = specOf(c);
		if (hit) {
			const cost = c.cost != null && Number.isFinite(Number(c.cost)) && Number(c.cost) >= 0 ? Number(c.cost) : num(hit.spec.defaultCost);
			out.push(mkAction(hit.spec, name || hit.key, cost, power));
			continue;
		}
		if (!isSpellType(c)) continue;
		const dd = faceDamageOf(c, cardTextIndex);
		if (!(dd.damage > 0) || !dd.canFace) continue;
		if (dd.randomSplit && oppHasMinions) continue;
		const cost = c.cost != null && Number.isFinite(Number(c.cost)) && Number(c.cost) >= 0 ? Number(c.cost) : null;
		if (cost == null) continue;
		const isCopy = isFissionCopyCard(c, cardTextIndex);
		out.push({ kind: "spell", name, cost, damage: dd.damage + power, bypassTaunt: true, needsBoardSlot: false, step: `打出 ${name}${isCopy ? "(已裂变)" : ""}`, fissionCopy: isCopy });
		if (dd.fission && !isCopy && dd.fissionCopyDamages && room > 0 && !copyBase.has(stripCorePrefix(c.cardId || c.id || ""))) {
			const sc = dd.splitCost != null ? dd.splitCost : cost;
			for (const part of dd.fissionCopyDamages.filter((x) => x > 0).slice(0, room)) {
				out.push({ kind: "spell", name, cost: sc, damage: part + power, bypassTaunt: true, needsBoardSlot: false, step: `打出 ${name}(已裂变)`, fissionCopy: true });
			}
		}
	}
	return out;
}

function handSpMinions(s, cardTextIndex = null) {
	const out = [];
	for (const c of ((s.me || s.self || {}).hand) || []) {
		if (!c || c.cantPlay || c.quest || c.isCoin) continue;
		const name = String(c.name || c.entityName || "");
		if (/幸运币|硬币/.test(name)) continue;
		const sp = extractSpellDamage(c, cardTextIndex);
		if (!(sp > 0)) continue;
		const type = String(c.type || "").toUpperCase();
		if (/^(S|SPELL)$/.test(type)) continue;
		const cost = c.cost != null && Number.isFinite(Number(c.cost)) && Number(c.cost) >= 0 ? Number(c.cost) : 99;
		out.push({ name: name || c.cardId || "法强随从", cost, sp });
	}
	return out;
}

/** 手牌法强随从子集：受当前法力与场上空位限制，按费用升序优先尝试最少投入。 */
function spSubsets(minions, avail, slots) {
	const out = [{ cost: 0, sp: 0, slots: 0, items: [] }];
	const max = Math.min(minions.length, 5);
	for (let mask = 1; mask < (1 << max); mask++) {
		let cost = 0, sp = 0, cnt = 0;
		const items = [];
		for (let i = 0; i < max; i++) if (mask & (1 << i)) {
			cost += minions[i].cost;
			sp += minions[i].sp;
			cnt++;
			items.push(minions[i]);
		}
		if (cost <= avail && cnt <= slots) out.push({ cost, sp, slots: cnt, items });
	}
	return out.sort((a, b) => b.sp - a.sp || a.cost - b.cost || a.slots - b.slots);
}

function hpActionOf(s) {
	const me = s.me || s.self || {};
	const hp = me.heroPower;
	if (!hp || hp.ready === false || hp.passive || hp.cantPlay) return null;
	const act = resolveHeroPowerAction({ ...hp, exhausted: false }, { atk: num(me.atk) }, null);
	if (!act) return null;
	const cost = num(act.cost, 2);
	const buff = act.kind === "hero_buff" || act.kind === "dagger_mastery";
	return { kind: buff ? "hero_buff" : "spell", name: "英雄技能", cost, damage: num(act.damage), bypassTaunt: !buff, needsBoardSlot: false, step: "点英雄技能" };
}

function buildSteps(trade, remaining, chosen, bypass) {
	const steps = [];
	const add = (s) => { if (s && !steps.includes(s)) steps.push(s); };
	for (const s of trade || []) add(s);
	const arr = chosen || [];
	const fired = new Set();
	for (let i = 0; i < arr.length; i++) {
		const it = arr[i];
		if (it.fissionCopy && !arr.slice(0, i).some((x) => !x.fissionCopy && x.name === it.name) && !fired.has(it.name)) {
			fired.add(it.name);
			add(`触发 裂变：${it.name}`);
		}
		add(it.step);
		if (it.attack) add(it.attack);
		if (it.kind === "hero_buff") add("英雄 打脸");
	}
	if (!bypass) for (const a of remaining || []) if (a.atk > 0 && a.rem > 0 && a.canHitFace) add(`${a.isHero ? "英雄" : a.name} 打脸`);
	return steps;
}

function evaluate(s, req, cardTextIndex = null) {
	const opp = s.opp || s.enemy || {};
	const oppHp = oppHpOf(opp);
	if (!(oppHp > 0)) return null;
	if (Array.isArray(opp.secretHints) && opp.secretHints.some((n) => /寒冰屏障|寒冰护体/.test(String(n || "")))) return null;
	const avail = Math.max(0, num(s.mana && s.mana.avail));
	const me = s.me || s.self || {};
	const minions = minionsOf(me);
	const slots = Math.max(0, 7 - (minions.length + (me.locations || []).length));
	const boardSp = spOf(s, cardTextIndex);
	const attackers = attackersOf(s);
	const taunts = tauntsOf(s);
	const clear = taunts.length ? solveTauntClear(attackers, taunts) : { cleared: true, faceDamage: attackers.reduce((t, a) => t + (a.canHitFace ? a.atk * a.rem : 0), 0), tradeSteps: [], remainingAttackers: attackers.map((a) => ({ ...a })) };
	const hpAct = hpActionOf(s);
	const hero = (clear.remainingAttackers || []).find((a) => a.isHero);
	const swings = hero ? hero.rem : 0;

	if (req) {
		if (req.cost > avail) return null;
		const pool = handActions(s, boardSp, cardTextIndex);
		if (hpAct) pool.push(hpAct);
		const runReq = (bypass) => {
			if (bypass && !req.bypassTaunt) return null;
			if (req.kind === "hero_buff" && swings <= 0) return null;
			if (req.needsBoardSlot && slots <= 0) return null;
			const rest = pool.filter((x) => x !== req);
			const sub = optimizeSpendableDamage(rest, { manaBudget: avail - req.cost, freeBoardSlots: Math.max(0, slots - (req.needsBoardSlot ? 1 : 0)), heroFaceSwings: swings });
			const gain = req.kind === "hero_buff" ? req.damage * Math.max(1, swings) : req.damage;
			const total = (bypass ? 0 : clear.faceDamage || 0) + gain + sub.damage;
			if (total < oppHp) return null;
			return { lethal: true, steps: buildSteps(bypass ? [] : clear.tradeSteps, bypass ? [] : clear.remainingAttackers, [req, ...sub.chosen], bypass), totalDamage: total, remainingMana: Math.max(0, avail - req.cost - sub.spentMana) };
		};
		if (clear.cleared) return runReq(false);
		return req.bypassTaunt ? runReq(true) : null;
	}

	const subsets = spSubsets(handSpMinions(s, cardTextIndex), avail, slots);
	for (const sub of subsets) {
		const mana = avail - sub.cost;
		const freeSlots = Math.max(0, slots - sub.slots);
		const power = boardSp + sub.sp;
		const preSteps = sub.items.map((x) => `打出 ${x.name}`);
		const pool = handActions(s, power, cardTextIndex);
		if (hpAct) pool.push(hpAct);
		const tryBranch = (bypass) => {
			const acts = bypass ? pool.filter((a) => a.bypassTaunt && a.kind !== "hero_buff") : pool;
			const opt = optimizeSpendableDamage(acts, { manaBudget: mana, freeBoardSlots: freeSlots, heroFaceSwings: bypass ? 0 : swings });
			const total = (bypass ? 0 : clear.faceDamage || 0) + opt.damage;
			if (total < oppHp) return null;
			return {
				lethal: true,
				steps: [...preSteps, ...buildSteps(bypass ? [] : clear.tradeSteps, bypass ? [] : clear.remainingAttackers, opt.chosen, bypass)],
				totalDamage: total,
				remainingMana: Math.max(0, mana - opt.spentMana),
				spellPower: power,
				spellMinions: sub.items.map((x) => x.name),
			};
		};
		const hit = clear.cleared ? tryBranch(false) : tryBranch(true);
		if (hit) return hit;
	}
	return null;
}

// 敌有未破奥秘时，斩杀线附带探测提醒，避免盲目按固定顺序打脸吃陷阱。
function attachSecretWarning(res, s) {
	if (!res) return res;
	const opp = (s && (s.opp || s.enemy)) || {};
	const count = Math.max(0, num(opp.secretCount));
	const hints = Array.isArray(opp.secretHints) ? opp.secretHints.filter(Boolean) : [];
	if (count <= 0 && hints.length === 0) return res;
	return { ...res, hasEnemySecret: true, secretProbeHint: secretProbeHint(opp) };
}

function findGuaranteedLethal(snap, context = {}) {
	const s = snap || {};
	if (!s.active || !s.isMyTurn) return null;
	const textIndex = (context && context.cardTextIndex) || s.cardTextIndex || null;
	return attachSecretWarning(evaluate(s, null, textIndex), s);
}

function candidateAction(s, card, cardTextIndex = null) {
	if (!card) return null;
	const power = spOf(s, cardTextIndex);
	const cost = card.cost != null && Number.isFinite(Number(card.cost)) && Number(card.cost) >= 0 ? Number(card.cost) : null;
	const hit = specOf(card);
	if (hit) return mkAction(hit.spec, card.name || card.cardId || hit.key, cost == null ? num(hit.spec.defaultCost) : cost, power);
	const type = String(card.type || "").toUpperCase();
	const text = String(card.text || "");
	if (type === "M" || type === "MINION") {
		const atk = num(card.atk);
		if (!(Boolean(card.charge) || /冲锋/.test(text)) || atk <= 0 || cost == null) return null;
		const name = card.name || "冲锋随从";
		return { kind: "charge", name, cost, damage: atk, bypassTaunt: false, needsBoardSlot: true, step: `打出 ${name}`, attack: `${name} 打脸` };
	}
	if (cost == null) return null;
	const dd = faceDamageOf(card, cardTextIndex);
	if (!(dd.damage > 0) || !dd.canFace || !isSpellType(card)) return null;
	if (dd.randomSplit && ((s.opp || s.enemy || {}).minions || []).some((m) => m && hpOf(m) > 0)) return null;
	const name = card.name || "发现牌";
	return { kind: "spell", name, cost, damage: dd.damage + power, bypassTaunt: true, needsBoardSlot: false, step: `打出 ${name}` };
}

function checkDiscoverCardLethal(snap, candidateCard, context = {}) {
	const s = snap || {};
	if (!s.active || !s.isMyTurn) return null;
	const textIndex = (context && context.cardTextIndex) || s.cardTextIndex || null;
	const act = candidateAction(s, candidateCard, textIndex);
	return act ? attachSecretWarning(evaluate(s, act, textIndex), s) : null;
}

module.exports={findGuaranteedLethal,checkDiscoverCardLethal};
