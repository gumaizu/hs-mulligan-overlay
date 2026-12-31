"use strict";

const { assert, fs, os, path } = require("../helpers");
const { createHarness, feedScene, mkSnap, wait } = require("../b01aHarness");
const {
  MATCH_MODE_ARENA, MATCH_MODE_STANDARD, MATCH_MODE_UNKNOWN,
  createMatchIdentity, deepIsolateFrozen, resolveEffectiveMatchMode, isEffectiveArenaMatch, buildSettlementSnapshot,
} = require("../../../src/core/matchIdentity");
const { isArenaMatch: dataSyncIsArena } = require("../../../src/main/dataSync");
const { resolveIsArena, recordGameStart, recordGameReview } = require("../../../src/main/historyRecorder");
const { MatchHistoryStore } = require("../../../src/main/matchHistoryStore");
const { createWindowRestore } = require("../../../src/main/windowRestore");
const { buildStripData } = require("../../../src/core/slotAdvisor");

function mkChain(tmpDir, cloudClient = null) {
  return createHarness(tmpDir, {
    phase: "IN_GAME", cloudClient, autoMatch: null, buildSnapshot: () => ({}),
  });
}

// A16: 业务三态保持 unknown，留牌贴条仍能显示本局建议，模式改变后立即失效。
function checkMulliganStrip(tmp) {
  const { parser, state, sceneSync } = mkChain(tmp);
  parser.emit("game:create");
  const cards = [1, 2, 3].map(slot => ({ slot, entityId: slot, zonePos: slot, cardId: "K" + slot }));
  parser.mulliganChoiceId = 8;
  parser.getState = () => ({ phase: "MULLIGAN", mulliganCards: cards });
  state.mulliganAdvice = { cards };
  state.coachController.onMulliganStart = ({ requestKey, isArena }) => {
    state.mulliganAi = {
      requestKey, cards: [{ ...cards[0], isArena, keep: true, reason: "AI_OK" }],
    };
  };
  parser.emit("mulligan:start", parser.getState());
  const { resolveSlotStripData } = createWindowRestore({ state, buildStripData });
  assert.strictEqual(dataSyncIsArena(state), null, "A16 unknown stays nullable");
  assert.strictEqual(resolveSlotStripData().slots[0].ref, "AI_OK", "A16 current AI advice visible");
  feedScene(sceneSync, "DRAFT", "GAMEPLAY");
  assert.strictEqual(dataSyncIsArena(state), true, "A16 late arena signal");
  assert.notStrictEqual(resolveSlotStripData().slots[0].ref, "AI_OK", "A16 stale AI advice hidden");
}

async function runA13toA18() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-b01a-200-"));
  try {
    // A13: settled late Tracker push with isArena=false does not downgrade arena review
    {
      let release;
      const cloud = {
        configured: true,
        generatePostGameReview: () => new Promise((r) => {
          release = () => r({ ok: true, status: "ready", advice: { summary: "复盘", points: [{ turn: 5, verdict: "关键伏笔", reason: "r", lesson: "l" }] } });
        }),
      };
      const h = mkChain(tmp, cloud);
      feedScene(h.sceneSync, "DRAFT", "GAMEPLAY");
      h.parser.emit("game:create");
      h.loop.onTrackerSnapshot(mkSnap(5, true), { hasLethal: false, lethalSteps: [] });
      h.parser.emit("game:end", { result: "loss", turns: 6, fingerprint: "seed:a13", friendlyClassZh: "法师", oppClassZh: "猎人" });
      assert.strictEqual(h.state.matchIdentity.getState().lifecycle, "settled", "A13 settled");
      h.loop.onTrackerSnapshot(mkSnap(6, false), { hasLethal: false, lethalSteps: [] });
      assert.strictEqual(resolveEffectiveMatchMode(h.state, false), MATCH_MODE_ARENA, "A13 settled mode still arena");
      release();
      await wait();
      const row = h.reviewHistory.get("seed:a13");
      assert.strictEqual(row.mode, "arena", "A13 async review stays arena");
      assert.strictEqual(row.myName, "地下竞技场", "A13 async review myName stays arena");
    }

    // A14: Power.log rotation calls abortToIdle without incrementing gameSeq
    {
      const h = mkChain(tmp);
      feedScene(h.sceneSync, "DRAFT", "GAMEPLAY");
      h.parser.emit("game:create");
      const seqBefore = h.state.gameSeq;
      h.state.onPowerLogRotate();
      const st = h.state.matchIdentity.getState();
      assert.strictEqual(st.lifecycle, "idle", "A14 abortToIdle -> idle");
      assert.strictEqual(st.lastSettledId, null, "A14 clears lastSettledId");
      assert.strictEqual(h.state.gameSeq, seqBefore, "A14 does not increment gameSeq");
    }

    // A15: Settlement snapshot deep immutability
    {
      const payload = { result: "win", turns: 7, fingerprint: "seed:a15", friendlyClassZh: "法师", oppClassZh: "猎人" };
      const mf = { openingKept: ["K1"], openingMulliganed: ["M1"], drawnCards: ["D1"] };
      const snap = buildSettlementSnapshot({
        identityState: { matchId: 3, gameSeq: 3, lifecycle: "active", matchMode: MATCH_MODE_ARENA },
        payload, mulliganFields: mf,
      });
      payload.result = "loss";
      mf.openingKept.push("MUTATED");
      assert.strictEqual(snap.result, "win", "A15 payload mutation isolated");
      assert.deepStrictEqual(snap.mulliganFields.openingKept, ["K1"], "A15 array mutation isolated");
      assert.throws(() => { snap.matchMode = "standard"; }, TypeError, "A15 top-level frozen");
      assert.throws(() => { snap.settlementId.fingerprint = "hack"; }, TypeError, "A15 nested frozen");
      assert.throws(() => { snap.mulliganFields.openingKept.push("X"); }, TypeError, "A15 nested array frozen");
    }

    // A16: Tri-state priority conflict matrix across all 4 APIs + B09 isArena: null
    {
      const cases = [
        { mode: MATCH_MODE_ARENA, explicit: false, expMode: MATCH_MODE_ARENA, expBool: true },
        { mode: MATCH_MODE_STANDARD, explicit: true, expMode: MATCH_MODE_STANDARD, expBool: false },
        { mode: MATCH_MODE_UNKNOWN, explicit: false, expMode: MATCH_MODE_UNKNOWN, expBool: null },
      ];
      for (const c of cases) {
        const id = createMatchIdentity();
        id.beginGame({
          gameSeq: 1,
          sceneEntry: c.mode === MATCH_MODE_UNKNOWN
            ? null
            : { inGameplay: true, from: c.mode === MATCH_MODE_ARENA ? "DRAFT" : "TOURNAMENT", to: "GAMEPLAY", entrySeq: 1, mode: c.mode },
        });
        const st = { matchIdentity: id, isArenaMatch: c.explicit, sceneSync: { getMatchMode: () => (c.explicit ? "arena" : "standard"), isArenaMatch: () => c.explicit } };
        assert.strictEqual(resolveEffectiveMatchMode(st, c.explicit), c.expMode, `A16 resolveEffectiveMatchMode ${c.mode}`);
        assert.strictEqual(isEffectiveArenaMatch(st, c.explicit), c.expBool, `A16 isEffectiveArenaMatch ${c.mode}`);
        assert.strictEqual(dataSyncIsArena(st), c.expBool, `A16 dataSync.isArenaMatch ${c.mode}`);
        assert.strictEqual(resolveIsArena(st, c.explicit), c.expBool, `A16 historyRecorder.resolveIsArena ${c.mode}`);
      }
      checkMulliganStrip(tmp);
      // B09: unknown mode passes isArena: null into hindsight game
      const h = mkChain(tmp);
      h.parser.emit("game:create");
      h.loop.onTrackerSnapshot(mkSnap(5, false), { hasLethal: false, lethalSteps: [] });
      h.parser.emit("game:end", { result: "loss", turns: 6, fingerprint: "seed:a16-u", friendlyClassZh: "法师", oppClassZh: "猎人" });
      assert.strictEqual(h.state.lastHindsightGame.isArena, null, "A16 B09 unknown -> isArena: null");
    }

    // A17: deepIsolateFrozen cycle rejection, DAG reuse, unsupported type rejection
    {
      const objCyc = {}; objCyc.self = objCyc;
      assert.throws(() => deepIsolateFrozen(objCyc, { strict: true }), /circular/i, "A17 Object self cycle");
      const arrCyc = []; arrCyc.push(arrCyc);
      assert.throws(() => deepIsolateFrozen(arrCyc, { strict: true }), /circular/i, "A17 Array self cycle");
      const mapCyc = new Map(); mapCyc.set("self", mapCyc);
      assert.throws(() => deepIsolateFrozen(mapCyc, { strict: true }), /circular/i, "A17 Map self cycle");
      const setCyc = new Set(); setCyc.add(setCyc);
      assert.throws(() => deepIsolateFrozen(setCyc, { strict: true }), /circular/i, "A17 Set self cycle");
      const crossSet = new Set(); const crossMap = new Map();
      crossMap.set("s", crossSet); crossSet.add(crossMap);
      assert.throws(() => deepIsolateFrozen(crossSet, { strict: true }), /circular/i, "A17 Set->Map->Set cycle");

      // DAG shared reference reuse + isolation from original mutation
      const shared = { hp: 10 };
      const dag = deepIsolateFrozen({ a: shared, b: shared, d: new Date("2026-01-01T00:00:00.000Z"), s: new Set(["x"]), m: new Map([["k", 1]]) }, { strict: true });
      shared.hp = 99;
      assert.strictEqual(dag.a, dag.b, "A17 DAG reuses frozen copy");
      assert.strictEqual(dag.a.hp, 10, "A17 DAG isolated from original mutation");
      assert.strictEqual(dag.d, "2026-01-01T00:00:00.000Z", "A17 Date -> ISO");
      assert.deepStrictEqual(dag.s, ["x"], "A17 Set -> frozen Array");
      assert.strictEqual(dag.m.k, 1, "A17 Map -> frozen object");

      // Unsupported types rejected in strict mode
      class CustomBox { constructor() { this.v = 1; } }
      assert.throws(() => deepIsolateFrozen(Buffer.from("abc"), { strict: true }), TypeError, "A17 Buffer rejected");
      assert.throws(() => deepIsolateFrozen(new Uint8Array([1]), { strict: true }), TypeError, "A17 TypedArray rejected");
      assert.throws(() => deepIsolateFrozen(new CustomBox(), { strict: true }), TypeError, "A17 class instance rejected");
      assert.throws(() => deepIsolateFrozen({ fn: () => {} }, { strict: true }), TypeError, "A17 Function rejected");
      assert.throws(() => deepIsolateFrozen(new Map([[123, "v"]]), { strict: true }), TypeError, "A17 non-string Map key rejected");
    }

    // A18: fingerprint lifecycle, 5-way consistency (seed & fallback), empty fp gate, legacy compat
    {
      let release;
      const cloud = {
        configured: true,
        generatePostGameReview: () => new Promise((r) => {
          release = () => r({ ok: true, status: "ready", advice: { summary: "S", points: [{ turn: 5, verdict: "关键伏笔", reason: "r", lesson: "l" }] } });
        }),
      };
      const h = mkChain(tmp, cloud);
      feedScene(h.sceneSync, "TOURNAMENT", "GAMEPLAY");
      h.parser.emit("game:create");
      assert.strictEqual(h.matchHistory.matches.length, 0, "A18 zero JSON write on CREATE_GAME");
      assert.strictEqual(h.reviewHistory.list().length, 0, "A18 zero JSONL write on CREATE_GAME");

      // Fallback fingerprint (no payload.fingerprint) 5-way consistency + in-place JSONL upsert = 1 row
      h.loop.onTrackerSnapshot(mkSnap(5, false), { hasLethal: false, lethalSteps: [] });
      const ts = 1798700000000;
      h.parser.emit("game:end", { result: "loss", turns: 6, gameEndTs: ts, friendlyClassZh: "法师", oppClassZh: "猎人" });
      const expectedFb = `fallback:1:1:loss:6:${ts}`;
      assert.strictEqual(h.state.matchIdentity.getState().lastSettledId.fingerprint, expectedFb, "A18 settlementId fallback fp");
      assert.strictEqual(h.matchHistory.matches[0].fingerprint, expectedFb, "A18 JSON fallback fp");
      assert.strictEqual(h.reviewHistory.list().length, 1, "A18 JSONL base 1 row");
      assert.strictEqual(h.reviewHistory.list()[0].id, expectedFb, "A18 JSONL base fallback fp");
      assert.strictEqual(h.state.lastHindsightGame.key, expectedFb, "A18 hindsight game.key fallback fp");
      release();
      await wait();
      assert.strictEqual(h.reviewHistory.list().length, 1, "A18 JSONL in-place upsert keeps 1 row");
      assert.strictEqual(h.reviewHistory.get(expectedFb).review.source, "gemini", "A18 JSONL review attached to same fp");

      // Empty fingerprint blocks async review
      let cloudCalls = 0;
      const hEmpty = mkChain(tmp, { configured: true, generatePostGameReview: () => { cloudCalls++; return Promise.resolve({ ok: true }); } });
      const emptySettlement = buildSettlementSnapshot({ payload: { result: "loss", turns: 6 }, identityState: { matchId: 0, gameSeq: 0, lifecycle: "idle", matchMode: MATCH_MODE_STANDARD } });
      assert.strictEqual(emptySettlement.fingerprint, "", "A18 empty fp produced when matchId=0");
      hEmpty.loop.onTrackerSnapshot(mkSnap(5, false), { hasLethal: false, lethalSteps: [] });
      hEmpty.loop.onGameEnd({ result: "loss", turns: 6 }, emptySettlement);
      await wait();
      assert.strictEqual(cloudCalls, 0, "A18 empty fp blocks async review");

      // Legacy direct recordGameStart / recordGameReview without settlement still works
      const legacyStore = new MatchHistoryStore(path.join(tmp, "legacy.jsonl"));
      const legacyState = { reviewHistory: legacyStore, selectedDeckFull: { 卡组原型: "旧卡组" } };
      recordGameStart({ state: legacyState, payload: { fingerprint: "legacy:1" }, result: "win", turns: 7 });
      recordGameReview({ state: legacyState, rv: { gameKey: "legacy:1", card: "旧复盘" }, payload: { fingerprint: "legacy:1" } });
      assert.strictEqual(legacyStore.list().length, 1, "A18 legacy direct upsert=1");
      assert.strictEqual(legacyStore.get("legacy:1").review.card, "旧复盘", "A18 legacy direct review");
    }

    console.log("  [PASS] 200 B01-A A13-A18 迟到保护/轮转清理/快照不可变/三态冲突/深拷贝环检/指纹五处一致");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = runA13toA18;
