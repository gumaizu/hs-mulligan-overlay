"use strict";

const H = require("../helpers");
const { MatchHistoryStore, PowerLogParser, assert, formatLocalDateKey, fs, os, path } = H;

module.exports = async function (ctx) {
  console.log("\n=== 7. 胜负解析与个人战绩聚合断言 (Plan C) ===");
  // Test 7A: PowerLogParser PLAYSTATE -> game:end (WON, CONCEDED+LOST, TIED, opponent fallback, duplicate COMPLETE)
  const runOutcomeCase = ({ gameSeed, extraTailLines }) => {
    const op = new PowerLogParser();
    const ended = [];
    op.on("game:end", (payload) => ended.push(payload));
    op.feedText([
      "D 13:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=1",
      `D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=GAME_SEED value=${gameSeed}`,
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
      "D 13:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_08aj",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 13:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_01",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 13:00:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
      "D 13:00:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
      "D 13:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=TLC_460",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 13:00:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=PlayerOne#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
      "D 13:00:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
      "D 13:00:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=禁忌序列 id=80 zone=HAND zonePos=1 cardId=TLC_460 player=1]",
      "D 13:00:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
      "D 13:00:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=TURN value=7",
      ...extraTailLines,
      "D 13:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE",
      "D 13:05:00.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE",
    ].join("\n"));
    return ended;
  };

  const wonEnd = runOutcomeCase({
    gameSeed: "111001",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=WON",
      "D 13:04:59.1000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=LOST",
    ],
  });
  assert.strictEqual(wonEnd.length, 1, "重复 STATE=COMPLETE 只应触发一次 game:end");
  assert.strictEqual(wonEnd[0].result, "win");
  assert.strictEqual(wonEnd[0].turns, 4, "TURN=7 应换算为第 4 回合");
  assert.strictEqual(wonEnd[0].isCoin, false);
  assert.strictEqual(wonEnd[0].friendlyClassZh, "法师");
  assert.strictEqual(wonEnd[0].oppClassZh, "战士");
  assert.strictEqual(wonEnd[0].gameSeed, "111001");
  assert.strictEqual(wonEnd[0].fingerprint, "seed:111001");

  const concedeEnd = runOutcomeCase({
    gameSeed: "111002",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=CONCEDED",
      "D 13:04:59.1000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=LOST",
      "D 13:04:59.2000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=WON",
    ],
  });
  assert.strictEqual(concedeEnd[0].result, "loss");

  const tieEnd = runOutcomeCase({
    gameSeed: "111003",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=TIED",
    ],
  });
  assert.strictEqual(tieEnd[0].result, "tie");

  const oppFallbackEnd = runOutcomeCase({
    gameSeed: "111004",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=CONCEDED",
    ],
  });
  assert.strictEqual(oppFallbackEnd[0].result, "win", "仅对手有 PLAYSTATE=CONCEDED/LOST 时也应反推我方胜利");

  // Test 7B: MatchHistoryStore persistence, deduplication, deletion, corrupt recovery & aggregation
  const statsTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-overlay-stats-"));
  try {
    const historyPath = path.join(statsTmpDir, "nested", "match-history.json");
    const store = new MatchHistoryStore(historyPath);
    const now = new Date();
    const todayTs = now.getTime();
    const yesterdayTs = todayTs - 25 * 3600 * 1000;
    const yesterdayKey = formatLocalDateKey(new Date(yesterdayTs));

    const r1 = store.recordMatch({
      fingerprint: "seed:111001",
      timestamp: todayTs - 3000,
      deckName: "任务法",
      playerClassZh: "法师",
      oppClassZh: "战士",
      oppArchetype: "尤格战",
      isCoin: false,
      result: "win",
      turns: 7,
      durationSec: 180,
    });
    assert.strictEqual(r1.added, true);

    // Duplicate fingerprint ignored
    const rDup = store.recordMatch({
      fingerprint: "seed:111001",
      timestamp: todayTs,
      deckName: "任务法",
      result: "win",
    });
    assert.strictEqual(rDup.added, false);
    assert.strictEqual(rDup.duplicate, true);

    store.recordMatch({
      fingerprint: "seed:111002",
      timestamp: todayTs - 2000,
      deckName: "任务法",
      playerClassZh: "法师",
      oppClassZh: "萨满祭司",
      isCoin: true,
      result: "loss",
      turns: 6,
    });
    store.recordMatch({
      fingerprint: "seed:111003",
      timestamp: todayTs - 1000,
      deckName: "尤格战",
      playerClassZh: "战士",
      oppClassZh: "战士",
      isCoin: false,
      result: "win",
      turns: 9,
    });
    store.recordMatch({
      fingerprint: "seed:111000",
      timestamp: yesterdayTs,
      dateKey: yesterdayKey,
      deckName: "尤格战",
      playerClassZh: "战士",
      oppClassZh: "法师",
      isCoin: true,
      result: "tie",
      turns: 12,
    });

    // Reload from disk and assert atomic persistence + getStats()
    const reloaded = new MatchHistoryStore(historyPath);
    const st = reloaded.getStats(now);
    assert.strictEqual(st.today.wins, 2);
    assert.strictEqual(st.today.losses, 1);
    assert.strictEqual(st.today.total, 3);
    assert.strictEqual(st.today.winrate, 66.7);
    assert.strictEqual(st.overall.wins, 2);
    assert.strictEqual(st.overall.losses, 1);
    assert.strictEqual(st.overall.ties, 1);
    assert.strictEqual(st.overall.total, 4);
    assert.strictEqual(st.bySide.first.wins, 2);
    assert.strictEqual(st.bySide.first.winrate, 100);
    assert.strictEqual(st.bySide.coin.losses, 1);
    assert.strictEqual(st.bySide.coin.winrate, 0);

    const questDeckStat = st.byDeck.find((d) => d.deckName === "任务法");
    assert.ok(questDeckStat && questDeckStat.wins === 1 && questDeckStat.losses === 1 && questDeckStat.winrate === 50);
    const vsWarriorStat = st.byOpponentClass.find((o) => o.oppClassZh === "战士");
    assert.ok(vsWarriorStat && vsWarriorStat.wins === 2 && vsWarriorStat.winrate === 100);
    assert.strictEqual(st.recent.length, 4);

    // Single delete
    const delRes = reloaded.deleteMatch(r1.match.id);
    assert.strictEqual(delRes.deleted, true);
    assert.strictEqual(reloaded.getStats(now).today.wins, 1);

    // clearToday preserves yesterday's record
    const clearTodayRes = reloaded.clearToday(now);
    assert.strictEqual(clearTodayRes.removedCount, 2);
    const afterClearToday = reloaded.getStats(now);
    assert.strictEqual(afterClearToday.today.total, 0);
    assert.strictEqual(afterClearToday.overall.total, 1);
    assert.strictEqual(afterClearToday.overall.ties, 1);

    // clearAll empties everything
    assert.strictEqual(reloaded.clearAll().removedCount, 1);
    assert.strictEqual(reloaded.getStats(now).overall.total, 0);

    // Corrupt JSON fallback recovery
    fs.writeFileSync(historyPath, "{broken-json", "utf8");
    const recovered = new MatchHistoryStore(historyPath);
    assert.strictEqual(recovered.getStats(now).overall.total, 0);
  } finally {
    fs.rmSync(statsTmpDir, { recursive: true, force: true });
  }
  console.log("  [PASS] PLAYSTATE 胜负解析 + 战绩原子读写/去重/删除 + 今日/总计/先后手/卡组/对阵胜率聚合");

};
