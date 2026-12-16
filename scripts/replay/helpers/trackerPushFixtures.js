"use strict";

// 79 节夹具：trackerPush 奥秘帧差分端到端状态与逐帧快照构造器。

const { createTrackerPush } = require("../../../src/main/trackerPush");

function createSecretPushHarness() {
  let frame = null;
  const sent = [];
  const updates = [];
  const state = {
    gameSeq: 1,
    parser: { getTrackerInput: () => ({ phase: "IN_GAME" }), getBoardState: () => ({}) },
    trackerEngine: { buildSnapshot: () => frame },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [] },
    configStore: { getAll: () => ({}) },
    selectedDeckFull: null,
    autoMatch: null,
    cardTextIndex: new Map(),
    _trackerPushTimer: null,
    coachController: { onBoardUpdate: (p) => updates.push(p), getState: () => ({ status: "idle" }) },
    windowManager: { sendTracker: (ch, s) => { if (ch === "tracker:state") sent.push(s); }, sendTrackerSide: () => {} },
  };
  const push = createTrackerPush({ state, CLASS_COLORS: {}, buildTacticalState: () => ({ active: true }), withPosture: (t) => t });
  const H1 = { id: "h1", cardId: "CS2_182", name: "小兵", type: "M", atk: 1, hp: 2, cost: 1 };
  const H2 = { id: "h2", cardId: "CS2_029", name: "火球术", type: "S", cost: 4 };
  const M1 = { id: "m1", cardId: "CS2_182", name: "小兵", atk: 1, hp: 2, rem: 1, exhausted: false };
  const M1x = { ...M1, rem: 0, exhausted: true };
  const M2 = { id: "m2", cardId: "CS2_182", name: "小兵", atk: 1, hp: 2, rem: 0, exhausted: true };
  const mkFrame = ({ secrets = [], hand = [], minions = [], oppHp = 30, active = true } = {}) => ({
    active, isMyTurn: true, turn: 3, displayTurn: 3,
    mana: { avail: 2, max: 2, oppMax: 2 },
    opponent: { classZh: "猎人", playedCards: [], secretCount: secrets.length, secrets: { active: secrets, triggered: [] }, handCount: 4, minions: [] },
    boardSnapshot: {
      active, isMyTurn: true, turn: 3, mana: { avail: 2, max: 2, oppMax: 2 },
      me: { hp: 30, armor: 0, rem: 2, hand, minions },
      opp: { hp: oppHp, armor: 0, minions: [], weapon: null },
    },
  });
  const sec = { entityId: "s1", classEnum: "HUNTER", classZh: "猎人", cost: 2 };
  const poolNames = (st) => (st.secrets[0].pool || []).map((c) => c.name);
  const setFrame = (f) => { frame = f; };
  return { state, push, sent, updates, mkFrame, setFrame, H1, H2, M1, M1x, M2, sec, poolNames };
}

module.exports = { createSecretPushHarness };
