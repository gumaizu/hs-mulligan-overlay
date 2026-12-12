"use strict";

/**
 * D65：纯本地单回合局部推演（零 Electron、零网络）。
 *
 * 作用：在内存副本里把 3~5 条候选「出牌 + 攻击/交换」路线各跑一遍单回合结算，
 * 按回合末最终场面打分，挑出最优终局路线，给 3B/7B 一句可直接采纳的结论。
 *
 * 复用优先：
 *   - 直伤表 / 默认费用 / 法强加成口径来自 lethalSolver.DIRECT_DAMAGE_BY_NAME；
 *   - AOE 规格来自 aoeSpec.getAoeSpec；
 *   - 斩杀压倒一切由内存结算后敌方血甲<=0 自然触发 LETHAL_SCORE（不自建第二套斩杀表）；
 *     aiCoach 注入时若已有 D63【必杀线】，本行让位不重复。
 * 本模块只做「轻量顺序结算 + 打分」，不做全新搜路，避免与 D63 战斗行 / D64 排序打架。
 */
const { DIRECT_DAMAGE_BY_NAME } = require("./lethalSolver");
const { getAoeSpec } = require("./aoeSpec");
const { buildOrderContext, orderPlays, retentionPenalty, heroOnlyPenalty } = require("./turnOrderRules");

const MAX_SUMMARY_CHARS = 55;
const MAX_LINES = 5;
const LETHAL_SCORE = 100000;

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function clip(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function effHp(u) {
  if (!u) return 0;
  if (u.hp != null) return Math.max(0, num(u.hp));
  return Math.max(0, num(u.health) - num(u.damage));
}

/** 快照单位 -> 内存副本单位（只保留本回合结算要用的字段）。 */
function simUnit(u, mine) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name || u.entityName || "随从",
    atk: num(u.atk),
    hp: effHp(u),
    taunt: Boolean(u.taunt),
    shield: Boolean(u.shield || u.divineShield),
    poisonous: Boolean(u.poisonous),
    charge: Boolean(u.charge),
    spellPower: num(u.sp) != null ? num(u.sp) : num(u.spellPower),
    rem: mine ? Math.max(0, num(u.rem, num(u.atk) > 0 ? 1 : 0)) : 0,
    canHitFace: mine ? u.canHitFace !== false : false,
  };
}

/** boardSnapshot -> 可结算的内存副本（深拷贝，绝不改调用方的快照）。 */
function cloneState(snap) {
  const s = snap || {};
  const me = s.me || {};
  const opp = s.opp || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const mineUnits = (Array.isArray(me.minions) ? me.minions : []).map((m) => simUnit(m, true));
  // 在场法强随从的 sp 要计入本回合法强（快照 me.spellPower 只含英雄/光环，不含随从自带）。
  const fieldSpellPower = mineUnits.reduce((sum, u) => sum + (u && u.hp > 0 ? num(u.spellPower) : 0), 0);
  return {
    mana: Math.max(0, num(s.mana && s.mana.avail)),
    spellPower: num(me.spellPower) + fieldSpellPower,
    me: {
      hp: Math.max(0, num(me.hp, 30) - num(me.damage)),
      armor: num(me.armor),
      minions: mineUnits,
    },
    opp: {
      hp: Math.max(0, num(opp.hp, 30) - num(opp.damage)),
      armor: num(opp.armor),
      minions: (Array.isArray(opp.minions) ? opp.minions : []).map((m) => simUnit(m, false)),
    },
    hand: hand.map((c) => ({
      // D79：实体 ID 是逐张扣牌的唯一锚点；同名牌靠它区分，绝不按牌名合并。
      entityId: String(c.id || c.entityId || ""),
      name: c.name || c.entityName || "",
      cardId: c.cardId || "",
      cost: num(c.cost),
      type: c.type || (c.cardType === "MINION" ? "M" : c.cardType === "SPELL" ? "S" : ""),
      damage: c.damage != null ? num(c.damage) : null,
      aoe: Boolean(c.aoe),
      spellPower: num(c.spellPower),
    })),
  };
}

/** 打出的牌从手牌副本里扣掉一张（D77 要算「留牌 / 交资源」差值）。 */
function consumeHand(state, play) {
  const name = String(play.name || "").trim();
  const cardId = String(play.cardId || "").trim();
  const entityId = String(play.entityId || "").trim();
  let idx = -1;
  // D79：先按实体实例扣（双愤怒 / 双横扫是两张牌），没有实体 ID 才退回牌名 / cardId。
  if (entityId) idx = state.hand.findIndex((c) => c.entityId && c.entityId === entityId);
  if (idx < 0) {
    idx = state.hand.findIndex(
      (c) => (cardId && c.cardId === cardId) || (name && c.name === name)
    );
  }
  if (idx >= 0) state.hand.splice(idx, 1);
}

/** 回合末量化结果（D77 双路线对比用）：血线 / 场攻 / 随从数 / 剩余手牌与法力。 */
function lineMetrics(state) {
  const alive = (list) => (Array.isArray(list) ? list : []).filter((m) => m && m.hp > 0);
  const oppMinions = alive(state.opp.minions);
  const meMinions = alive(state.me.minions);
  return {
    oppHp: heroEffectiveHp(state.opp),
    meHp: heroEffectiveHp(state.me),
    oppBoardAtk: oppMinions.reduce((sum, m) => sum + num(m.atk), 0),
    meBoardAtk: meMinions.reduce((sum, m) => sum + num(m.atk), 0),
    oppMinions: oppMinions.length,
    meMinions: meMinions.length,
    handLeft: (state.hand || []).length,
    manaLeft: num(state.mana),
    lethal: heroEffectiveHp(state.opp) <= 0,
  };
}

function heroEffectiveHp(side) {
  return Math.max(0, num(side.hp) + num(side.armor));
}

function damageSpec(name, cardId, explicitDamage) {
  if (explicitDamage != null && Number.isFinite(Number(explicitDamage))) {
    return { damage: num(explicitDamage), kind: "spell" };
  }
  const key = String(name || "").trim();
  const direct = DIRECT_DAMAGE_BY_NAME[key];
  if (direct && direct.type === "spell") return { damage: num(direct.damage), kind: "spell" };
  return null;
}

/** 结算一张出牌：扣法力；随从进场（带法强）；直伤/AOE 打敌方。 */
function applyPlay(state, play) {
  if (!play) return null;
  const name = play.name || "";
  const cost = num(play.cost);
  if (cost > state.mana) return null; // 法力不够，这条动作不生效
  state.mana -= cost;
  consumeHand(state, play);

  const type = String(play.type || "").toUpperCase();
  if (type === "M" || type === "MINION") {
    const atk = num(play.atk, 1);
    const hp = num(play.hp, 1);
    const unit = {
      id: play.cardId || `new-${name}`,
      name,
      atk,
      hp,
      taunt: Boolean(play.taunt),
      shield: Boolean(play.shield),
      poisonous: Boolean(play.poisonous),
      charge: Boolean(play.charge),
      spellPower: num(play.spellPower),
      rem: play.charge ? Math.max(0, num(play.rem, 1)) : 0,
      canHitFace: true,
    };
    state.me.minions.push(unit);
    if (unit.spellPower > 0) state.spellPower += unit.spellPower;
    return { text: `出场 ${name}`, unit };
  }

  // AOE：按 aoeSpec 结算打全场（本回合在场随从才吃），法强对 damage 类加成。
  const aoe = getAoeSpec(play.cardId);
  if (aoe && (aoe.kind === "damage" || aoe.kind === "destroy")) {
    const dmg = aoe.kind === "destroy" ? 999 : num(aoe.damage) + state.spellPower;
    let killed = 0;
    for (const e of state.opp.minions) {
      if (!e || e.hp <= 0) continue;
      if (e.shield) {
        e.shield = false;
        continue;
      }
      e.hp -= dmg * num(aoe.hits, 1);
      killed += e.hp <= 0 ? 1 : 0;
    }
    state.opp.minions = state.opp.minions.filter((e) => e && e.hp > 0);
    return { text: `${name} 清场${killed ? `×${killed}` : ""}`, aoe: true };
  }

  // 直伤：优先打脸（走脸路线）；若指定 target 则打该敌方随从。
  const spec = damageSpec(name, play.cardId, play.damage);
  if (spec) {
    const dmg = spec.damage + state.spellPower;
    if (play.targetId != null) {
      const target = state.opp.minions.find((e) => e && String(e.id) === String(play.targetId));
      if (target) {
        if (target.shield) target.shield = false;
        else target.hp -= dmg;
        if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
        return { text: `${name} 解 ${target.name}`, damageToBoard: dmg };
      }
    }
    let left = dmg;
    const taunt = state.opp.minions.find((e) => e && e.taunt && e.hp > 0);
    if (taunt && !spec.bypassTaunt) {
      if (taunt.shield) taunt.shield = false;
      else taunt.hp -= left;
      if (taunt.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== taunt);
      return { text: `${name} 破墙`, damageToBoard: dmg };
    }
    if (state.opp.armor > 0) {
      const absorbed = Math.min(state.opp.armor, left);
      state.opp.armor -= absorbed;
      left -= absorbed;
    }
    state.opp.hp -= left;
    return { text: `${name} 打脸 ${dmg}`, damageToFace: dmg };
  }
  return null;
}

/**
 * 战斗阶段：按 attack 策略结算。
 *  - "trade"：每个能动的我方随从先过墙（嘲讽），吃得起就换掉，否则打脸；
 *  - "face" ：无视墙直接打脸（实际规则不允许，但作为「盲目走脸」的对照分支，
 *             只在无嘲讽时才真正计入伤害，有墙时该分支会明显吃亏）。
 */
function applyAttack(state, strategy) {
  const notes = [];
  for (const m of state.me.minions) {
    if (!m || m.hp <= 0 || num(m.rem) <= 0 || num(m.atk) <= 0) continue;
    let swings = Math.max(1, num(m.rem, 1));
    while (swings-- > 0) {
      const taunts = state.opp.minions.filter((e) => e && e.taunt && e.hp > 0);
      if (strategy === "trade") {
        // 优先过墙（嘲讽）；墙清掉后，若存在「能吃掉且高威胁」的非嘲讽怪，换掉它保场面。
        const pool = taunts.length
          ? taunts
          : state.opp.minions.filter(
              (e) =>
                e &&
                e.hp > 0 &&
                !e.shield &&
                e.hp <= m.atk &&
                num(e.atk) >= Math.max(2, Math.ceil(num(m.hp) / 2))
            );
        if (pool.length) {
          const target = pool.slice().sort((a, b) => num(b.atk) - num(a.atk))[0];
          if (target.shield) {
            target.shield = false;
            notes.push(`${m.name} 破盾`);
          } else {
            const targetAtk = num(target.atk);
            const kills = m.atk >= target.hp;
            target.hp -= m.atk;
            // 反击：无圣盾的攻方吃到目标攻击力；双方可同时死亡。
            if (!m.shield && targetAtk > 0) m.hp -= targetAtk;
            notes.push(`${m.name} ${kills ? "吃掉" : "撞"} ${target.name}`);
            if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
            if (m.hp <= 0) {
              notes.push(`${m.name} 阵亡`);
              break; // 这张随从已死，不再继续挥
            }
          }
          continue;
        }
      }
      // 走脸：有墙按实际规则只能撞墙，不能越过；无墙才真正打脸
      if (taunts.length) {
        const target = taunts[0];
        if (target.shield) target.shield = false;
        else target.hp -= m.atk;
        if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
        notes.push(`${m.name} 被迫撞墙`);
        continue;
      }
      let left = m.atk;
      if (state.opp.armor > 0) {
        const a = Math.min(state.opp.armor, left);
        state.opp.armor -= a;
        left -= a;
      }
      state.opp.hp -= left;
      notes.push(`${m.name} 走脸 ${m.atk}`);
    }
    m.rem = 0;
  }
  return notes;
}

/**
 * 回合末打分：
 *   敌方死亡(必杀) +100000 压倒一切
 *   > 双方存活场面攻血差（嘲讽/高攻加权）
 *   > 压低敌方血线
 *   > 法力利用率
 */
function scoreEndOfTurn(state) {
  const oppDead = heroEffectiveHp(state.opp) <= 0;
  const meDead = heroEffectiveHp(state.me) <= 0;
  if (oppDead) return LETHAL_SCORE + (meDead ? 0 : 1000);
  if (meDead) return -LETHAL_SCORE;

  const sidePower = (minions, mine) =>
    minions.reduce((sum, u) => {
      if (!u || u.hp <= 0 || num(u.atk) <= 0) return sum;
      const threat = num(u.atk) + Math.min(num(u.hp), 6) * 0.25 + num(u.spellPower) * 1.5;
      return sum + threat + (u.taunt ? 1.5 : 0);
    }, 0);
  const minePower = sidePower(state.me.minions, true);
  const oppPower = sidePower(state.opp.minions, false);
  const boardDiff = (minePower - oppPower) * 12;

  const oppHpLeft = heroEffectiveHp(state.opp);
  const facePressure = (30 - Math.min(30, oppHpLeft)) * 1.5;
  const manaUsed = num(state._manaStart) - num(state.mana);
  const manaEff = num(state._manaStart) > 0 ? (manaUsed / state._manaStart) * 4 : 0;

  return Math.round(boardDiff + facePressure + manaEff);
}

function lineFromCandidate(c, idx) {
  const candidate = c || {};
  const plays = Array.isArray(candidate.plays)
    ? candidate.plays.map((p) => ({ ...p }))
    : candidate.name
      ? [{ name: candidate.name, cardId: candidate.cardId, entityId: candidate.entityId, cost: candidate.cost, type: candidate.type, damage: candidate.damage, aoe: candidate.aoe }]
      : [];
  return {
    id: candidate.id != null ? candidate.id : `L${idx + 1}`,
    label: candidate.label || candidate.summary || candidate.name || `路线${idx + 1}`,
    plays,
    attack: candidate.attack || "trade",
  };
}

function buildSummary(line, state, score) {
  const acts = [];
  for (const p of line._applied || []) if (p.text) acts.push(p.text);
  for (const n of line._attacks || []) acts.push(n);
  const oppHp = heroEffectiveHp(state.opp);
  const tail = oppHp <= 0 ? "回合末斩杀" : `回合末敌${oppHp}血/我方${state.me.minions.filter((m) => m && m.hp > 0).length}随从`;
  const body = acts.length ? acts.slice(0, 3).join("→") : "空过";
  return clip(`${body}；${tail}（评分${score}）`, MAX_SUMMARY_CHARS);
}

/**
 * 主入口：在内存里推演 3~5 条候选，选出得分最高的终局路线。
 * 返回 null 表示无有效路线（空候选 / 异常），调用方必须容忍。
 *
 * @param {object} boardSnapshot boardSnapshot 形态
 * @param {Array} candidates 候选路线（结构化 {plays,attack} 或简化 {name,cost,...}）
 * @param {object} opts { cardIdIndex, tactical, strategies, deckProfile, cardTextIndex }
 */
function simulateTurnLines(boardSnapshot, candidates, opts = {}) {
  if (!boardSnapshot || !Array.isArray(candidates) || candidates.length === 0) return null;
  // 斩杀判定只用于结果标注：是否注入 Prompt 由 aiCoach 依据 D63【必杀线】决定。
  // 这里不提前 return，因为测试要看「斩杀路线得分压倒非斩杀路线」——那是打出来的，不是判出来的。
  const lines = candidates.slice(0, MAX_LINES).map(lineFromCandidate).filter((l) => l.plays.length > 0);
  if (!lines.length) return null;

  const strategies = Array.isArray(opts.strategies) && opts.strategies.length
    ? opts.strategies
    : ["trade", "face"];
  // D78：排序上下文（手牌数 / 危急判定 / 核心牌与配合锁）整回合只算一次，
  // 每条路线共享；`deckProfile` 缺省时规则表为空 → 不排序、不扣分。
  const orderCtx = buildOrderContext(boardSnapshot, opts);
  const scoredList = [];
  try {
    for (const line of lines) {
      // 出牌顺序在结算前统一整理（0 费跳费 / 信息牌前置），后续 summary 与输出都用这份。
      line.plays = orderPlays(line.plays, orderCtx);
      for (const strategy of strategies) {
        const state = cloneState(boardSnapshot);
        state._manaStart = state.mana;
        const oppMinionsBefore = state.opp.minions.filter((m) => m && m.hp > 0).length;
        const applied = [];
        for (const play of line.plays) {
          const r = applyPlay(state, play);
          if (r) applied.push(r);
          // 法力不够的动作直接跳过，不把整条路线判废（保留其余已生效动作）
        }
        const attacks = applyAttack(state, strategy);
        const lethal = heroEffectiveHp(state.opp) <= 0;
        const boardKill = Math.max(
          0,
          oppMinionsBefore - state.opp.minions.filter((m) => m && m.hp > 0).length
        );
        const penalty = retentionPenalty(line.plays, orderCtx, { lethal, boardKill });
        const heroPenalty = heroOnlyPenalty(line.plays, boardSnapshot);
        const score = scoreEndOfTurn(state) - penalty - heroPenalty;
        scoredList.push({ line, strategy, score, state, applied, attacks });
      }
    }
  } catch {
    return null;
  }
  if (!scoredList.length) return null;
  // 稳定排序：同分保留「先被枚举到的」那条，与旧版「严格大于才替换」的结果一致。
  scoredList.sort((a, b) => b.score - a.score);
  const best = scoredList[0];

  const outLine = { ...best.line, attack: best.strategy };
  outLine._applied = best.applied;
  outLine._attacks = best.attacks;
  return {
    bestLine: {
      id: outLine.id,
      label: outLine.label,
      plays: outLine.plays,
      attack: best.strategy,
    },
    score: best.score,
    summary: buildSummary(outLine, best.state, best.score),
    oppEffectiveHp: heroEffectiveHp(best.state.opp),
    // D77：全部已结算路线（按分数降序），双路线对比器只读这里，不重复推演。
    lines: scoredList.map((item, idx) => ({
      id: item.line.id || `L${idx + 1}`,
      label: item.line.label,
      attack: item.strategy,
      score: item.score,
      plays: item.line.plays.map((p) => ({
        name: p.name || "",
        cardId: p.cardId || "",
        cost: num(p.cost),
      })),
      metrics: lineMetrics(item.state),
    })),
  };
}

/**
 * 便捷入口：从 tactical.playSuggestion（A/B/C）构造候选并推演。
 * aiCoach 只调这一句，不在 Prompt 拼装里堆推演细节。
 * @param {object} snap boardSnapshot
 * @param {object} tactical tacticalEngine 结果
 * @param {object} opts { cardIdIndex, strategies, deckProfile, cardTextIndex }
 */
function simulateFromTactical(snap, tactical, opts = {}) {
  const tac = tactical || (snap && snap.tactical) || null;
  const sug = tac && tac.playSuggestion;
  if (!sug) return null;
  const base = sug.plan && Array.isArray(sug.plan.plays) ? sug.plan.plays : [];
  if (!base.length) return null;

  const plays = base.map((p) => ({
    name: p.name || p.shortName || "",
    cardId: p.cardId || "",
    entityId: p.id || p.entityId || "",
    cost: p.cost,
    type: p.type || (p.isHeroPower ? "HP" : ""),
    damage: p.damage != null ? p.damage : null,
    aoe: Boolean(p.aoe),
    atk: p.atk,
    hp: p.hp,
    spellPower: p.spellPower,
    taunt: p.taunt,
    charge: p.charge,
  }));
  // 主路线 + 解场/走脸两种收尾，共 2 条；再加备选 A/B 的简化路线凑到 3~5 条。
  const candidates = [
    { id: "trade", label: trimLabel(sug.summary, "优先交换"), plays, attack: "trade" },
    { id: "face", label: trimLabel(sug.summary, "优先走脸"), plays, attack: "face" },
  ];
  const alts = Array.isArray(sug.alternatives) ? sug.alternatives : [];
  for (const alt of alts.slice(0, 3)) {
    const altPlays = (alt.plan && Array.isArray(alt.plan.plays) ? alt.plan.plays : []).map((p) => ({
      name: p.name || p.shortName || "",
      cardId: p.cardId || "",
      entityId: p.id || p.entityId || "",
      cost: p.cost,
      type: p.type || "",
      damage: p.damage,
      aoe: Boolean(p.aoe),
      atk: p.atk,
      hp: p.hp,
    }));
    if (altPlays.length) {
      candidates.push({ id: alt.label || "alt", label: trimLabel(alt.summary, "备选"), plays: altPlays, attack: "trade" });
    }
  }
  return simulateTurnLines(snap, candidates, opts);
}

function trimLabel(text, fallback) {
  const s = String(text || "").trim();
  return s ? clip(s, 20) : fallback;
}

module.exports = {
  simulateTurnLines,
  simulateFromTactical,
  scoreEndOfTurn,
  cloneState,
  lineMetrics,
  MAX_SUMMARY_CHARS,
  LETHAL_SCORE,
};
