"use strict";

/**
 * 视觉指引步骤自动推进状态机（纯 Node，零 Electron 依赖）。
 *
 * 将 AI 教练方案（优先吃结构化 `actions`，兼容文本 `steps`）绑定到当前盘面实体，
 * 每次仅输出「当前未完成的第 1 步」坐标与简短指令；随 `Power.log` 快照比对动作完成情况
 * 自动推进到下一步，动作耗尽时自动指引点击「结束回合」，偏离计划时随新一轮教练方案刷新。
 */
const { isCoinCardId } = require("./constants");
const {
  HERO_UNIT_RE,
  OPP_FACE_RE,
  normalizeAction,
  matchesRef,
  resolveTargetMinion,
} = require("./planValidatorHelpers");
const { hasPlayableAction } = require("./midturnReplan");
const { DEFAULT_CALIBRATION, resolveBoardLayout } = require("./guideLayout");

const clip = (s, max = 12) => {
  const t = String(s || "").trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(1, max - 1))}…`;
};

function countHandMatching(hand, cardId, name) {
  let n = 0;
  for (const c of hand || []) {
    if (!c) continue;
    if ((cardId && c.cardId === cardId) || (name && matchesRef(c, name))) n += 1;
  }
  return n;
}

function findUnboundHandCard(hand, ref, usedIds) {
  const hits = (hand || []).filter((c) => c && matchesRef(c, ref));
  return hits.find((c) => !usedIds.has(String(c.id))) || hits[0] || null;
}

function findCoinInHand(hand, usedIds) {
  return (hand || []).find(
    (c) => c && !usedIds.has(String(c.id)) && (c.isCoin || isCoinCardId(c.cardId) || c.name === "幸运币")
  ) || null;
}

function normalizeStepList(coachState, snap) {
  if (!coachState || coachState.status !== "ready") return [];
  const hand = (snap && snap.me && snap.me.hand) || [];
  const myBoard = (snap && snap.me && snap.me.minions) || [];
  const rawList = Array.isArray(coachState.actions) && coachState.actions.length
    ? coachState.actions
    : Array.isArray(coachState.steps)
      ? coachState.steps
      : [];
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    const act = normalizeAction(rawList[i], i);
    if (!act || act.kind === "invalid") continue;
    // 字符串「寒冰箭 解 苦痛侍僧」会被 normalizeAction 视作 attack，若手牌有此牌且场上没有则纠回 play。
    if (act.kind === "attack" && act.ref && !HERO_UNIT_RE.test(act.ref)) {
      const onBoard = myBoard.some((m) => matchesRef(m, act.ref));
      const inHand = hand.some((c) => matchesRef(c, act.ref));
      if (!onBoard && inHand) act.kind = "play";
    }
    if (act.useCoin) out.push({ kind: "play", ref: "幸运币", isCoinAuto: true, target: null, name: "幸运币" });
    out.push(act);
  }
  return out;
}

function bindTarget(target, snap) {
  if (!target || !target.ref) return null;
  if (target.face || OPP_FACE_RE.test(target.ref)) return { face: true, name: "敌方英雄" };
  const oppList = (snap && snap.opp && snap.opp.minions) || [];
  const myList = (snap && snap.me && snap.me.minions) || [];
  const oppHit = resolveTargetMinion(oppList, target);
  if (oppHit) return { face: false, side: "opp", entityId: String(oppHit.id), name: oppHit.name || target.ref };
  const myHit = resolveTargetMinion(myList, target);
  if (myHit) return { face: false, side: "me", entityId: String(myHit.id), name: myHit.name || target.ref };
  return { face: false, side: "opp", entityId: "", name: target.ref };
}

function bindStepToSnapshot(act, snap, usedHandIds, usedRemOffset) {
  const me = (snap && snap.me) || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const myBoard = Array.isArray(me.minions) ? me.minions : [];
  const myLocs = Array.isArray(me.locations) ? me.locations : [];
  const target = bindTarget(act.target, snap);

  if (act.kind === "play") {
    const card = act.isCoinAuto
      ? findCoinInHand(hand, usedHandIds)
      : findUnboundHandCard(hand, act.resolvedId || act.ref || act.name, usedHandIds);
    const id = card && card.id != null ? String(card.id) : String(act.resolvedId || "");
    if (id) usedHandIds.add(id);
    const cardId = (card && card.cardId) || "";
    const name = (card && card.name) || act.resolvedName || act.name || act.ref || "手牌";
    return {
      kind: "play",
      entityId: id,
      cardId,
      name,
      initialCount: countHandMatching(hand, cardId, name),
      target,
    };
  }
  if (act.kind === "attack") {
    const isHero = HERO_UNIT_RE.test(act.ref || act.name || "");
    if (isHero) {
      const rem = me.rem != null ? Number(me.rem) : 1;
      const dur = me.weapon ? Number(me.weapon.durability) || 0 : 0;
      return { kind: "attack", isHero: true, entityId: "hero", name: "我方英雄", initialRem: rem, initialDur: dur, target };
    }
    const hits = myBoard.filter((m) => m && matchesRef(m, act.resolvedId || act.ref || act.name));
    const unit = hits.find((m) => (Number(m.rem) || 0) - (usedRemOffset.get(String(m.id)) || 0) > 0) || hits[0] || null;
    const id = unit && unit.id != null ? String(unit.id) : "";
    const usedSoFar = id ? (usedRemOffset.get(id) || 0) : 0;
    const rem = unit && unit.rem != null ? Math.max(0, Number(unit.rem) - usedSoFar) : 1;
    if (id) usedRemOffset.set(id, usedSoFar + 1);
    return {
      kind: "attack",
      isHero: false,
      entityId: id,
      name: (unit && unit.name) || act.name || act.ref || "随从",
      initialRem: rem,
      target,
    };
  }
  if (act.kind === "hero_power") {
    const hp = me.heroPower || {};
    return { kind: "hero_power", name: hp.name || "英雄技能", initialReady: hp.ready !== false, target };
  }
  if (act.kind === "location") {
    const loc = myLocs.find((l) => l && matchesRef(l, act.resolvedId || act.ref || act.name)) || null;
    return {
      kind: "location",
      entityId: loc && loc.id != null ? String(loc.id) : "",
      name: (loc && loc.name) || act.name || act.ref || "地标",
      initialCharges: loc ? Number(loc.charges) || 0 : 0,
      initialReady: loc ? loc.ready !== false : true,
    };
  }
  return null;
}

function isStepCompleted(step, snap) {
  if (!step || !snap) return false;
  const me = snap.me || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const myBoard = Array.isArray(me.minions) ? me.minions : [];
  const myLocs = Array.isArray(me.locations) ? me.locations : [];

  if (step.kind === "play") {
    if (step.entityId) return !hand.some((c) => c && String(c.id) === step.entityId);
    return countHandMatching(hand, step.cardId, step.name) < step.initialCount;
  }
  if (step.kind === "attack") {
    if (step.isHero) {
      const remNow = me.rem != null ? Number(me.rem) : 0;
      const durNow = me.weapon ? Number(me.weapon.durability) || 0 : 0;
      return remNow < step.initialRem || durNow < step.initialDur;
    }
    if (!step.entityId) return false;
    const unit = myBoard.find((m) => m && String(m.id) === step.entityId);
    if (!unit) return true;
    return (Number(unit.rem) || 0) < step.initialRem;
  }
  if (step.kind === "hero_power") {
    return Boolean(me.heroPower && me.heroPower.ready === false);
  }
  if (step.kind === "location") {
    if (!step.entityId) return false;
    const loc = myLocs.find((l) => l && String(l.id) === step.entityId);
    if (!loc) return true;
    return loc.ready === false || (Number(loc.charges) || 0) < step.initialCharges;
  }
  return false;
}

function getActiveOppTaunts(snap) {
  const opp = (snap && snap.opp && snap.opp.minions) || [];
  return opp.filter(
    (m) => m && m.taunt && !m.stealth && !m.immune && !m.dormant && (m.hp == null || m.hp > 0)
  );
}

function isAttackUnexecutable(step, snap) {
  if (!step || step.kind !== "attack" || !snap) return false;
  const me = snap.me || {};
  if (step.isHero) {
    return (
      me.canAttack === false ||
      (me.rem != null && Number(me.rem) <= 0) ||
      me.exhausted === true ||
      me.frozen === true ||
      me.cantAttack === true ||
      me.dormant === true
    );
  }
  if (!step.entityId) return true;
  const unit = (Array.isArray(me.minions) ? me.minions : []).find(
    (m) => m && String(m.id) === step.entityId
  );
  if (!unit) return true;
  return (
    Number(unit.rem) <= 0 ||
    unit.canAttack === false ||
    unit.frozen === true ||
    unit.cantAttack === true ||
    unit.dormant === true ||
    (unit.exhausted === true && !(Number(unit.rem) > 0 && (unit.rush || unit.charge)))
  );
}

function isAttackBlockedByTaunt(step, snap) {
  if (!step || step.kind !== "attack" || !snap) return false;
  const taunts = getActiveOppTaunts(snap);
  if (!taunts.length) return false;
  if (!step.target || step.target.face) return true;
  return !taunts.some(
    (t) =>
      (step.target.entityId && String(t.id) === step.target.entityId) ||
      (!step.target.entityId && matchesRef(t, step.target.name))
  );
}

function buildStepInstruction(step) {
  if (!step) return { instruction: "", hint: "" };
  if (step.kind === "end_turn") return { instruction: "点击 结束回合", hint: "本回合操作已完成" };
  if (step.kind === "hero_power") {
    return step.target
      ? { instruction: `技能 → ${clip(step.target.name, 6)}`, hint: "点技能并指向目标" }
      : { instruction: "点 英雄技能", hint: "点击技能按钮" };
  }
  if (step.kind === "location") {
    return { instruction: `点地标 ${clip(step.name, 7)}`, hint: "点击场上地标" };
  }
  if (step.kind === "attack") {
    const tgt = step.target ? (step.target.face ? "打脸" : clip(step.target.name, 6)) : "敌方";
    return {
      instruction: `${clip(step.name, 6)} → ${tgt}`,
      hint: step.target && step.target.face ? "拖向敌方英雄" : "拖向目标随从",
    };
  }
  if (step.target) {
    return { instruction: `${clip(step.name, 6)} → ${clip(step.target.name, 6)}`, hint: "出牌并指向目标" };
  }
  return { instruction: `打出 ${clip(step.name, 8)}`, hint: "拖到场上" };
}

class VisualGuideEngine {
  constructor({ calibration = null } = {}) {
    this.enabled = false;
    this.choiceActive = false;
    this.calibration = calibration || DEFAULT_CALIBRATION;
    this.planKey = "";
    this.queue = [];
    this.cursor = 0;
    this.lastSnap = null;
    this.lastCoach = null;
    this.lastTurn = 0;
    this._blockedByTaunt = false;
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    return this.getFrame();
  }

  setChoiceActive(flag) {
    this.choiceActive = Boolean(flag);
    return this.getFrame();
  }

  setCalibration(cal) {
    this.calibration = cal || DEFAULT_CALIBRATION;
    return this.getFrame();
  }

  _advanceCursor() {
    while (this.cursor < this.queue.length) {
      const cur = this.queue[this.cursor];
      if (isStepCompleted(cur, this.lastSnap) || isAttackUnexecutable(cur, this.lastSnap)) {
        this.cursor += 1;
        continue;
      }
      if (isAttackBlockedByTaunt(cur, this.lastSnap)) {
        this._blockedByTaunt = true;
        this.cursor += 1;
        continue;
      }
      break;
    }
  }

  _bindQueue() {
    this._blockedByTaunt = false;
    if (!this.lastCoach || !this.lastSnap || !this.lastSnap.active || !this.lastSnap.isMyTurn) {
      this.queue = [];
      this.cursor = 0;
      return;
    }
    const acts = normalizeStepList(this.lastCoach, this.lastSnap);
    const usedHandIds = new Set();
    const usedRemOffset = new Map();
    this.queue = acts.map((a) => bindStepToSnapshot(a, this.lastSnap, usedHandIds, usedRemOffset)).filter(Boolean);
    this.cursor = 0;
    this._advanceCursor();
  }

  onCoachUpdate(coachState) {
    this.lastCoach = coachState || null;
    const key = coachState && coachState.status === "ready"
      ? `${coachState.signature || ""}|${(coachState.steps || []).join("->")}`
      : "";
    if (key && key !== this.planKey) {
      this.planKey = key;
      this._bindQueue();
    } else if (!key) {
      this.planKey = "";
      this.queue = [];
      this.cursor = 0;
    }
    return this.getFrame();
  }

  onBoardUpdate(boardSnapshot) {
    const snap = boardSnapshot || null;
    const turn = Number(snap && snap.turn) || 0;
    if (!snap || !snap.active || !snap.isMyTurn) {
      this.lastSnap = snap;
      this.planKey = "";
      this.queue = [];
      this.cursor = 0;
      this.lastTurn = turn;
      return this.getFrame();
    }
    if (this.lastTurn && turn !== this.lastTurn) {
      this.planKey = "";
      this.queue = [];
      this.cursor = 0;
      this._blockedByTaunt = false;
    }
    this.lastTurn = turn;
    this.lastSnap = snap;

    if (!this.queue.length && this.lastCoach && this.lastCoach.status === "ready" && this.planKey) {
      this._bindQueue();
    }
    this._advanceCursor();
    return this.getFrame();
  }

  _resolveStepBoxes(step, layout) {
    const a = layout.anchors;
    if (step.kind === "end_turn") return { fromBox: a.end_turn, toBox: null, arrowStyle: "highlight" };
    if (step.kind === "hero_power") {
      const toBox = step.target
        ? (step.target.face ? a.opp_hero : (step.target.entityId && layout.oppBoardById.get(step.target.entityId)) || a.board_center)
        : null;
      return { fromBox: a.hero_power, toBox, arrowStyle: toBox ? "play" : "highlight" };
    }
    if (step.kind === "location") {
      const fromBox = (step.entityId && layout.myBoardById.get(step.entityId)) || a.board_center;
      return { fromBox, toBox: null, arrowStyle: "highlight" };
    }
    if (step.kind === "attack") {
      const fromBox = step.isHero ? a.my_hero : (step.entityId && layout.myBoardById.get(step.entityId)) || a.my_hero;
      const toBox = step.target && step.target.face
        ? a.opp_hero
        : (step.target && step.target.entityId && layout.oppBoardById.get(step.target.entityId)) || a.opp_hero;
      return { fromBox, toBox, arrowStyle: "attack" };
    }
    const fromBox = (step.entityId && layout.handById.get(step.entityId)) || a.board_center;
    let toBox = a.board_center;
    if (step.target) {
      toBox = step.target.face
        ? a.opp_hero
        : (step.target.entityId && (step.target.side === "me" ? layout.myBoardById : layout.oppBoardById).get(step.target.entityId)) || a.board_center;
    }
    return { fromBox, toBox, arrowStyle: "play" };
  }

  getFrame() {
    if (!this.enabled || this.choiceActive || !this.lastSnap || !this.lastSnap.active || !this.lastSnap.isMyTurn) {
      return { active: false, enabled: this.enabled };
    }
    const layout = resolveBoardLayout(this.lastSnap, this.calibration);
    let step = this.cursor < this.queue.length ? this.queue[this.cursor] : null;
    if (step && (isAttackUnexecutable(step, this.lastSnap) || isAttackBlockedByTaunt(step, this.lastSnap))) {
      step = null;
    }
    if (!step) {
      if (this._blockedByTaunt && hasPlayableAction(this.lastSnap)) {
        return { active: false, enabled: true };
      }
      if (this.queue.length > 0 || !hasPlayableAction(this.lastSnap)) {
        step = { kind: "end_turn" };
      }
    }
    if (!step) {
      return { active: false, enabled: true };
    }
    const { fromBox, toBox, arrowStyle } = this._resolveStepBoxes(step, layout);
    const { instruction, hint } = buildStepInstruction(step);
    return {
      active: true,
      enabled: true,
      kind: step.kind,
      arrowStyle,
      fromBox,
      toBox,
      instruction,
      hint,
      stepIndex: step.kind === "end_turn" ? this.queue.length + 1 : this.cursor + 1,
      totalSteps: Math.max(1, this.queue.length),
      reason: (this.lastCoach && this.lastCoach.reason) || "",
    };
  }
}

module.exports = {
  VisualGuideEngine,
  normalizeStepList,
  isStepCompleted,
  buildStepInstruction,
};
