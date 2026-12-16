"use strict";
const { DIRECT_DAMAGE_BY_NAME: DN, DIRECT_DAMAGE_BY_CARDID: DC, resolveHeroPowerAction, solveTauntClear, optimizeSpendableDamage } = require("./lethalSolver");
const { stripCorePrefix } = require("./boardSnapshot");
const { secretProbeHint } = require("./secretTracker");
const num = (v,d=0) => {const n = Number(v);return Number.isFinite(n) ? n : d;};
const hpOf = (m) => (m && m.hp != null ? num(m.hp) : num(m && m.health) - num(m && m.damage));
const oppHpOf = (o) => (o ? Math.max(0, o.hp != null ? num(o.hp) : num(o.health) - num(o.damage)) + num(o.armor) : 0);

function spOf(s) {
	const me = s.me || {};
	let sp = num(me.spellPower);
	for (const m of me.minions || []) if (m && !m.dormant && hpOf(m) > 0) sp += num(m.sp);
	return Math.max(0, sp);
}

function attackersOf(s) {
	const me = s.me || {};
	const out = [];
	for (const m of me.minions || []) {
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
	for (const m of (s.opp && s.opp.minions) || []) {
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

function handActions(s, power) {
	const out = [];
	for (const c of (s.me && s.me.hand) || []) {
		if (!c || c.cantPlay || c.quest || c.isCoin) continue;
		const hit = specOf(c);
		if (!hit) continue;
		const cost = c.cost != null && Number.isFinite(Number(c.cost)) && Number(c.cost) >= 0 ? Number(c.cost) : num(hit.spec.defaultCost);
		out.push(mkAction(hit.spec, c.name || c.entityName || hit.key, cost, power));
	}
	return out;
}

function hpActionOf(s) {
	const me = s.me || {};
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
	for (const it of chosen || []) {
		add(it.step);
		if (it.attack) add(it.attack);
		if (it.kind === "hero_buff") add("英雄 打脸");
	}
	if (!bypass) for (const a of remaining || []) if (a.atk > 0 && a.rem > 0 && a.canHitFace) add(`${a.isHero ? "英雄" : a.name} 打脸`);
	return steps;
}

function evaluate(s, req) {
	const opp = s.opp || {};
	const oppHp = oppHpOf(opp);
	if (!(oppHp > 0)) return null;
	if (Array.isArray(opp.secretHints) && opp.secretHints.some((n) => /寒冰屏障|寒冰护体/.test(String(n || "")))) return null;
	const avail = Math.max(0, num(s.mana && s.mana.avail));
	const me = s.me || {};
	const slots = Math.max(0, 7 - ((me.minions || []).length + (me.locations || []).length));
	const pool = handActions(s, spOf(s));
	const hpAct = hpActionOf(s);
	if (hpAct) pool.push(hpAct);
	const attackers = attackersOf(s);
	const taunts = tauntsOf(s);
	const clear = taunts.length ? solveTauntClear(attackers, taunts) : { cleared: true, faceDamage: attackers.reduce((t, a) => t + (a.canHitFace ? a.atk * a.rem : 0), 0), tradeSteps: [], remainingAttackers: attackers.map((a) => ({ ...a })) };

	const run = (acts, face, swings, remaining, trade, bypass) => {
		let opt;
		if (req) {
			if (!req || req.cost > avail) return null;
			if (bypass && !req.bypassTaunt) return null;
			if (req.kind === "hero_buff" && swings <= 0) return null;
			if (req.needsBoardSlot && slots <= 0) return null;
			const rest = acts.filter((x) => x !== req);
			const sub = optimizeSpendableDamage(rest, { manaBudget: avail - req.cost, freeBoardSlots: Math.max(0, slots - (req.needsBoardSlot ? 1 : 0)), heroFaceSwings: swings });
			const gain = req.kind === "hero_buff" ? req.damage * Math.max(1, swings) : req.damage;
			opt = { damage: gain + sub.damage, spentMana: req.cost + sub.spentMana, chosen: [req, ...sub.chosen] };
		} else {
			opt = optimizeSpendableDamage(acts, { manaBudget: avail, freeBoardSlots: slots, heroFaceSwings: swings });
		}
		const total = face + opt.damage;
		if (total < oppHp) return null;
		return { lethal: true, steps: buildSteps(trade, remaining, opt.chosen, bypass), totalDamage: total, remainingMana: Math.max(0, avail - opt.spentMana) };
	};

	if (clear.cleared) {
		const remaining = clear.remainingAttackers || [];
		const hero = remaining.find((a) => a.isHero);
		const res = run(pool, clear.faceDamage || 0, hero ? hero.rem : 0, remaining, clear.tradeSteps, false);
		if (res) return res;
	} else if (!req || req.bypassTaunt) {
		const bypass = pool.filter((a) => a.bypassTaunt && a.kind !== "hero_buff");
		const res = run(bypass, 0, 0, [], [], true);
		if (res) return res;
	}
	return null;
}

// 敌有未破奥秘时，斩杀线附带探测提醒，避免盲目按固定顺序打脸吃陷阱。
function attachSecretWarning(res, s) {
	if (!res) return res;
	const opp = (s && s.opp) || {};
	const count = Math.max(0, num(opp.secretCount));
	const hints = Array.isArray(opp.secretHints) ? opp.secretHints.filter(Boolean) : [];
	if (count <= 0 && hints.length === 0) return res;
	return { ...res, hasEnemySecret: true, secretProbeHint: secretProbeHint(opp) };
}

function findGuaranteedLethal(snap) {
	const s = snap || {};
	if (!s.active || !s.isMyTurn) return null;
	return attachSecretWarning(evaluate(s, null), s);
}

function candidateAction(s, card) {
	if (!card) return null;
	const power = spOf(s);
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
	if (cost == null || /所有|随机|相邻|每当|亡语|战吼|爆炸|分裂/.test(text)) return null;
	const m = text.match(/造成\s*(\d+)\s*点伤害/);
	if (!m) return null;
	const damage = Number(m[1]) + power;
	if (!(damage > 0)) return null;
	const name = card.name || "发现牌";
	return { kind: "spell", name, cost, damage, bypassTaunt: true, needsBoardSlot: false, step: `打出 ${name}` };
}

function checkDiscoverCardLethal(snap, candidateCard) {
	const s = snap || {};
	if (!s.active || !s.isMyTurn) return null;
	const act = candidateAction(s, candidateCard);
	return act ? attachSecretWarning(evaluate(s, act), s) : null;
}

module.exports={findGuaranteedLethal,checkDiscoverCardLethal};
