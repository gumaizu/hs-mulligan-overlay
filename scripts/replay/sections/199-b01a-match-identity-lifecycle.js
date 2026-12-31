"use strict";

const { assert, fs, os, path } = require("../helpers");
const { createHarness, feedScene, mkSnap, playTurns, wait } = require("../b01aHarness");

function startGame(tmp, from) {
  const h = createHarness(tmp);
  feedScene(h.sceneSync, from, "GAMEPLAY");
  h.parser.phase = "IN_GAME";
  h.parser.emit("game:create");
  return h;
}

function endGame(h, result, turns, fingerprint) {
  h.parser.emit("game:end", { result, turns, fingerprint, friendlyClassZh: "法师", oppClassZh: "猎人" });
}

async function runA01toA12() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-b01a-199-"));
  try {
    // A01: Arena COMPLETE before PreUnload
    {
      const h = startGame(tmp, "DRAFT");
      playTurns(h.loop, true);
      endGame(h, "loss", 6, "seed:a01");
      feedScene(h.sceneSync, "GAMEPLAY", "DRAFT", "PreUnload");
      feedScene(h.sceneSync, "GAMEPLAY", "DRAFT", "Loaded");
      h.releaseCloud();
      await wait();
      const jm = h.matchHistory.matches[0];
      const jl = h.reviewHistory.get("seed:a01");
      assert.strictEqual(jm.mode, "arena", "A01 JSON mode=arena");
      assert.strictEqual(jm.deckName, "地下竞技场", "A01 JSON deckName");
      assert.strictEqual(jl.mode, "arena", "A01 JSONL mode=arena");
      assert.strictEqual(jl.myName, "地下竞技场", "A01 JSONL myName");
      assert.strictEqual(jl.review.source, "gemini", "A01 async review saved");
      assert(!JSON.stringify([jm, jl]).includes("直伤法"), "A01 no standard deck leak");
    }

    // A02: Arena PreUnload before COMPLETE (B01-P0① + B01-P0②)
    {
      const h = startGame(tmp, "DRAFT");
      h.parser.emit("mulligan:start", { mulliganCards: [{ entityId: 1, cardId: "K1" }] });
      playTurns(h.loop, true);
      feedScene(h.sceneSync, "GAMEPLAY", "DRAFT", "PreUnload");
      assert.strictEqual(h.sceneSync.getEntryFromScene(), "DRAFT", "A02 PreUnload does not overwrite entryFromScene");
      assert.strictEqual(h.sceneSync.isArenaMatch(), true, "A02 PreUnload keeps sceneSync.isArenaMatch=true");
      feedScene(h.sceneSync, "GAMEPLAY", "DRAFT", "Loaded");
      assert.strictEqual(h.state.matchIdentity.getState().lifecycle, "leaving_pending_complete", "A02 leaving_pending_complete");
      assert.strictEqual(h.spy.count("hideTrackers"), 1, "A02 UI hidden immediately");
      assert.strictEqual(h.parser.resetCalls || 0, 0, "A02 parser not prematurely reset");
      h.parser.phase = "IDLE";
      endGame(h, "loss", 6, "seed:a02");
      h.releaseCloud();
      await wait();
      const jm = h.matchHistory.matches[0];
      const jl = h.reviewHistory.get("seed:a02");
      assert.strictEqual(jm.mode, "arena", "A02 JSON preserved arena");
      assert.strictEqual(jm.deckName, "地下竞技场", "A02 JSON deckName");
      assert.strictEqual(jl.mode, "arena", "A02 JSONL preserved arena");
      assert.strictEqual(jl.review.source, "gemini", "A02 async review preserved after early PreUnload");
      assert.strictEqual(h.parser.resetCalls, 1, "A02 deferred parser reset executed after COMPLETE");
    }

    // A03: Arena PreUnload + Loaded(HUB) before COMPLETE
    {
      const h = startGame(tmp, "DRAFT");
      playTurns(h.loop, true);
      feedScene(h.sceneSync, "GAMEPLAY", "HUB", "PreUnload");
      feedScene(h.sceneSync, "GAMEPLAY", "HUB", "Loaded");
      assert.strictEqual(h.state.matchIdentity.getState().matchMode, "arena", "A03 mode locked arena");
      endGame(h, "win", 7, "seed:a03");
      assert.strictEqual(h.matchHistory.matches[0].mode, "arena", "A03 JSON arena");
      assert.strictEqual(h.reviewHistory.get("seed:a03").mode, "arena", "A03 JSONL arena");
    }

    // A04: Standard leave before COMPLETE preserves standard deck & oppArchetype
    {
      const h = startGame(tmp, "TOURNAMENT");
      h.state.lastOppArchetype = "快攻猎";
      playTurns(h.loop, false);
      feedScene(h.sceneSync, "GAMEPLAY", "HUB", "PreUnload");
      feedScene(h.sceneSync, "GAMEPLAY", "HUB", "Loaded");
      h.state.selectedDeckFull = null;
      h.state.lastOppArchetype = null;
      endGame(h, "win", 7, "seed:a04");
      const jm = h.matchHistory.matches[0];
      const jl = h.reviewHistory.get("seed:a04");
      assert.strictEqual(jm.mode, undefined, "A04 standard JSON no arena mode");
      assert.strictEqual(jm.deckName, "直伤法", "A04 frozen standard deckName");
      assert.strictEqual(jm.oppArchetype, "快攻猎", "A04 frozen oppArchetype");
      assert.strictEqual(jl.myName, "直伤法", "A04 JSONL standard deckName");
    }

    // A05: Tracker push after PreUnload with isArena=false cannot downgrade locked arena
    {
      const h = startGame(tmp, "DRAFT");
      playTurns(h.loop, true);
      feedScene(h.sceneSync, "GAMEPLAY", "HUB", "PreUnload");
      h.loop.onTrackerSnapshot(mkSnap(6, false), { hasLethal: false, lethalSteps: [] });
      endGame(h, "loss", 6, "seed:a05");
      assert.strictEqual(h.matchHistory.matches[0].mode, "arena", "A05 JSON no downgrade");
      assert.strictEqual(h.reviewHistory.get("seed:a05").mode, "arena", "A05 JSONL no downgrade");
    }

    // A06: Unclosed previous match + next CREATE_GAME cleanly switches identity
    {
      const h = startGame(tmp, "DRAFT");
      const firstId = h.state.matchIdentity.getState().matchId;
      feedScene(h.sceneSync, "GAMEPLAY", "TOURNAMENT", "PreUnload");
      feedScene(h.sceneSync, "GAMEPLAY", "TOURNAMENT", "Loaded");
      feedScene(h.sceneSync, "TOURNAMENT", "GAMEPLAY", "Loaded");
      h.parser.emit("game:create");
      const second = h.state.matchIdentity.getState();
      assert.strictEqual(second.matchId, firstId + 1, "A06 new matchId");
      assert.strictEqual(second.matchMode, "standard", "A06 new matchMode=standard");
      assert.strictEqual(second.lifecycle, "active", "A06 lifecycle=active");
    }

    // A07: Duplicate COMPLETE / duplicate leave / stale leave ignored
    {
      const h = startGame(tmp, "DRAFT");
      const staleInfo = { from: "GAMEPLAY", to: "HUB", entrySeq: 0 };
      h.state.onSceneLeaveGameplay(staleInfo);
      assert.strictEqual(h.state.matchIdentity.getState().lifecycle, "active", "A07 stale leave ignored");
      endGame(h, "win", 5, "seed:a07");
      endGame(h, "win", 5, "seed:a07");
      assert.strictEqual(h.matchHistory.matches.length, 1, "A07 duplicate COMPLETE ignored");
    }

    // A08: Dual-store consistency across Arena & Standard
    {
      const h = createHarness(tmp);
      feedScene(h.sceneSync, "DRAFT", "GAMEPLAY", "Loaded");
      h.parser.emit("game:create");
      endGame(h, "win", 8, "seed:a08-a");
      feedScene(h.sceneSync, "GAMEPLAY", "TOURNAMENT", "Loaded");
      feedScene(h.sceneSync, "TOURNAMENT", "GAMEPLAY", "Loaded");
      h.parser.emit("game:create");
      endGame(h, "loss", 6, "seed:a08-s");
      assert.strictEqual(h.matchHistory.matches.length, 2, "A08 JSON count=2");
      assert.strictEqual(h.reviewHistory.list().length, 2, "A08 JSONL count=2");
      assert.strictEqual(h.matchHistory.matches[0].mode, "arena");
      assert.strictEqual(h.reviewHistory.get("seed:a08-a").mode, "arena");
      assert.strictEqual(h.matchHistory.matches[1].mode, undefined);
      assert.strictEqual(h.reviewHistory.get("seed:a08-s").mode, undefined);
    }

    // A09: Persistence failure still runs finally cleanup & next match recovers
    {
      let failOnce = true;
      const badJson = { recordMatch() { if (failOnce) { failOnce = false; throw new Error("DISK_FAIL"); } } };
      const h = createHarness(tmp, { matchHistory: badJson });
      feedScene(h.sceneSync, "DRAFT", "GAMEPLAY", "Loaded");
      h.parser.emit("game:create");
      endGame(h, "win", 5, "seed:a09-1");
      assert.strictEqual(h.state.matchIdentity.getState().lifecycle, "settled", "A09 settled even on JSON error");
      assert.strictEqual(h.state.matchIdentity.getState().cleanupDone, true, "A09 cleanupDone=true");
      assert.strictEqual(h.state.lastOppArchetype, null, "A09 state cleaned");
      h.parser.emit("game:create");
      assert.strictEqual(h.state.matchIdentity.getState().lifecycle, "active", "A09 next game recovers");
    }

    // A10: Async review valid while settled, invalidated on next game:create
    {
      const h = createHarness(tmp);
      feedScene(h.sceneSync, "TOURNAMENT", "GAMEPLAY", "Loaded");
      h.parser.emit("game:create");
      playTurns(h.loop, false);
      endGame(h, "loss", 6, "seed:a10-1");
      const sid = h.state.matchIdentity.getState().lastSettledId;
      assert.strictEqual(h.state.matchIdentity.isReviewStillValid(sid), true, "A10 valid while settled");
      h.parser.emit("game:create");
      assert.strictEqual(h.state.matchIdentity.isReviewStillValid(sid), false, "A10 invalid after next game:create");
      h.releaseCloud();
      await wait();
      assert(!h.state.lastPostGameReview, "A10 late review discarded after new game");
    }

    // A11: unknown mode with sceneSync is NEVER coerced to standard
    {
      const h = createHarness(tmp);
      h.parser.emit("game:create");
      assert.strictEqual(h.state.matchIdentity.getState().matchMode, "unknown", "A11 matchMode=unknown");
      playTurns(h.loop, null);
      endGame(h, "loss", 6, "seed:a11");
      const jm = h.matchHistory.matches[0];
      const jl = h.reviewHistory.get("seed:a11");
      assert.strictEqual(jm.mode, undefined, "A11 JSON no arena");
      assert.strictEqual(jm.deckName, "未知法师", "A11 unknown does not inherit standard deck");
      assert.strictEqual(jm.oppArchetype, "", "A11 unknown does not inherit oppArchetype");
      assert.strictEqual(jl.myName, "未知法师", "A11 JSONL unknown deckName");
      assert.strictEqual(jl.oppSlug, "unknown", "A11 JSONL unknown oppSlug");
    }

    // A12: A02 catchup + live continuity (catchup does not consume entrySeq)
    {
      const h = createHarness(tmp);
      feedScene(h.sceneSync, "DRAFT", "GAMEPLAY", "Loaded");
      h.state.watcher.isCatchup = true;
      h.parser.emit("game:create");
      endGame(h, "win", 5, "seed:a12-old");
      h.state.watcher.isCatchup = false;
      h.parser.emit("game:create");
      assert.strictEqual(h.state.matchIdentity.getState().matchMode, "arena", "A12 live game inherits active GAMEPLAY arena scene");
      endGame(h, "win", 6, "seed:a12-live");
      assert.strictEqual(h.matchHistory.matches.length, 1, "A12 only live game persisted");
      assert.strictEqual(h.matchHistory.matches[0].mode, "arena", "A12 live game arena");
    }

    console.log("  [PASS] 199 B01-A A01-A12 生命周期/竞技场离场结算/双库一致/未知隔离/追赶连续性");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = runA01toA12;
