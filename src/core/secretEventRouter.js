"use strict";

// 奥秘事件路由与块级 triggeredInBlock 护盾（对齐 HDT）：
// 1. 块内 GAME_EVENT 缓存，并捕捉事件发生瞬间的棋盘/手牌 ctx；
// 2. 若同一顶层块内已有奥秘揭晓/触发（markTriggered），BLOCK_END 刷出时附带 triggeredInBlock=true，防止连锁或目标变更误杀其余候选；
// 3. 补齐 HERO_POWER、TURN_END（我方 MAIN_CLEANUP/MAIN_NEXT）与 OPP_TURN_START（敌方 MAIN_START/MAIN_ACTION）事件发射。
function createSecretEventRouter(emit) {
  let depth = 0;
  let triggered = false;
  let pending = [];
  let activePlayer = null;
  let turnEndTurn = -1;
  let oppStartTurn = -1;

  function queue(eventType, ctx) {
    if (!eventType) return;
    if (depth > 0) pending.push({ eventType, ctx });
    else emit("GAME_EVENT", { eventType, ctx });
  }

  function markTriggered() {
    if (depth > 0) triggered = true;
  }

  function onBlockStart(type, entity, rawBlock, tyFn, ctxFn, es, localId) {
    depth += 1;
    if (!entity || entity.controller !== localId) return;
    if (type === "ATTACK") {
      const tm = /Target=.*?\bid=(\d+)/.exec(rawBlock || "");
      const tt = tm && es ? es.get(+tm[1]) : null;
      const tc = /Target=.*?\bcardId=(\w*)/.exec(rawBlock || "");
      const hero = (tt && tyFn(tt, tt.cardId) === "HERO") || /^HERO_/.test(tc ? tc[1] : "");
      queue(hero ? (tyFn(entity, entity.cardId) === "MINION" ? "ATTACK_HERO_BY_MINION" : "ATTACK_HERO_BY_HERO") : "ATTACK_MINION", ctxFn());
    } else if ((type === "PLAY" || type === "POWER") && tyFn(entity, entity.cardId) === "HERO_POWER") {
      queue("HERO_POWER", ctxFn());
    }
  }

  function onBlockEnd() {
    if (depth > 0) depth -= 1;
    if (depth === 0) {
      const list = pending;
      const trig = triggered;
      pending = [];
      triggered = false;
      for (const item of list) {
        const ctx = trig ? Object.assign({}, item.ctx, { triggeredInBlock: true }) : item.ctx;
        emit("GAME_EVENT", { eventType: item.eventType, ctx });
      }
    }
  }

  function onCurrentPlayer(pid) {
    if (pid) activePlayer = pid;
  }

  function onStep(step, turn, firstPlayerId, localId, oppId, ctxFn) {
    if (!turn || turn <= 0) return;
    const cur =
      activePlayer ||
      (firstPlayerId ? (turn % 2 === 1 ? firstPlayerId : firstPlayerId === localId ? oppId : localId) : null);
    if ((step === "MAIN_CLEANUP" || step === "MAIN_NEXT") && cur === localId && turnEndTurn !== turn) {
      turnEndTurn = turn;
      queue("TURN_END", ctxFn());
    } else if ((step === "MAIN_START" || step === "MAIN_ACTION") && cur === oppId && oppStartTurn !== turn) {
      oppStartTurn = turn;
      queue("OPP_TURN_START", ctxFn());
    }
  }

  function reset() {
    depth = 0;
    triggered = false;
    pending = [];
    activePlayer = null;
    turnEndTurn = -1;
    oppStartTurn = -1;
  }

  return { queue, markTriggered, onBlockStart, onBlockEnd, onCurrentPlayer, onStep, reset };
}

function buildSecretCtx(es, tyFn, oppId) {
  let m = 0, h = 0;
  for (const e of es.values()) {
    if (e.controller !== oppId) continue;
    if (e.zone === "PLAY" && tyFn(e, e.cardId) === "MINION") m++;
    else if (e.zone === "HAND") h++;
  }
  return { oppBoardNotFull: m < 7, oppHandNotFull: h < 10, otherOppMinionAlive: m > 0 };
}

module.exports = { createSecretEventRouter, buildSecretCtx };
