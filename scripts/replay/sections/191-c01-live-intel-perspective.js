"use strict";

/**
 * 191. C01 回归：后手玩家实时情报敌我视角修复。
 *
 * 覆盖：
 *   1) 真实后手日志 sample_coin_mulligan.log（local=2, opp=1）：
 *      通过 PowerLogParser -> liveIntelAdapter -> attachLiveIntelToTracker -> intelStrip
 *      与 TrackerEngine 对齐，不把本地硬币/手牌误算进对手手牌；
 *   2) 后手完整对局（local=2, opp=1）：验证手牌、硬币、手牌标记（减费/增益/偷牌/锻造）、
 *      奥秘挂出与反向排除（我方下怪/打法术/打脸/揭晓）、以及墓地敌我归属；
 *   3) 先手真实日志 sample_tracker_game.log（local=1, opp=2）：
 *      验证与 TrackerEngine 一致、对手硬币与手牌及墓地归属不退化；
 *   4) 玩家身份尚未确定阶段（CREATE_GAME 后、MULLIGAN 选牌块前）不误读任一方硬币/手牌；
 *      同一解析器连续两局切换 后手(2,1) -> 先手(1,2) -> 后手(2,1)，不沿用上一局身份；
 *   5) overlayIntelBridge 显式 localPlayerId / oppPlayerId 墓地与手牌归属。
 */

const fs = require("fs");
const path = require("path");
const { assert, FIXTURES_DIR, PowerLogParser, TrackerEngine } = require("../helpers");
const { createOverlayIntelBridge } = require("../../../src/core/overlayIntelBridge");
const { attachLiveIntelToTracker } = require("../../../src/main/mainHelpers");
const { buildIntelHtml } = require("../../../src/renderer/intelStrip");

const P = (body, ts = "12:00:00.0000000") => `D ${ts} GameState.DebugPrintPower() -     ${body}`;
const G = (body, ts = "12:00:00.0000000") => `D ${ts} GameState.DebugPrintGame() - ${body}`;
const C = (body, ts = "12:00:00.0000000") => `D ${ts} GameState.DebugPrintEntityChoices() - ${body}`;
const SC = (body, ts = "12:00:00.0000000") => `D ${ts} GameState.SendChoices() - ${body}`;

const F = (lines, id, cid, ctrl, type, zone, pos, tags = []) => {
  lines.push(P(`FULL_ENTITY - Creating ID=${id} CardID=${cid}`));
  const kv = [["CONTROLLER", ctrl], ["CARDTYPE", type], ["ZONE", zone], ["ZONE_POSITION", pos], ...tags];
  for (const [k, v] of kv) {
    if (v != null) lines.push(P(`    tag=${k} value=${v}`));
  }
};
const TC = (lines, id, z, pos, cid, pl, tag, val, name = "UNKNOWN ENTITY [cardType=INVALID]") => {
  lines.push(
    P(`TAG_CHANGE Entity=[entityName=${name} id=${id} zone=${z} zonePos=${pos} cardId=${cid} player=${pl}] tag=${tag} value=${val}`)
  );
};

function feedFixtureUntilBeforeComplete(parser, filename) {
  const raw = fs.readFileSync(path.join(FIXTURES_DIR, filename), "utf8").split(/\r?\n/);
  const lines = raw.filter((l) => l && !l.includes("STATE value=COMPLETE"));
  parser.feedLines(lines);
  parser.flush();
}

function testRealSecondPlayerFixture() {
  const parser = new PowerLogParser();
  const tracker = new TrackerEngine();

  let pushed = null;
  const fakeWindowManager = {
    sendTracker(channel, payload) {
      pushed = { channel, payload };
    },
  };
  attachLiveIntelToTracker(fakeWindowManager, parser.liveIntelAdapter);

  feedFixtureUntilBeforeComplete(parser, "sample_coin_mulligan.log");

  assert.strictEqual(parser.localPlayerId, 2, "sample_coin_mulligan 本地应为 PlayerID=2");
  assert.strictEqual(parser.opponentPlayerId, 1, "sample_coin_mulligan 对手应为 PlayerID=1");
  assert.strictEqual(parser.isCoin, true, "sample_coin_mulligan 本地应为后手");

  const trackerSnap = tracker.buildSnapshot({
    parserState: parser.getTrackerInput(),
    boardState: parser.getBoardState(),
  });
  const intel = parser.liveIntelAdapter.getSnapshot();

  assert.strictEqual(trackerSnap.active, true, "对局应处于 active");
  assert.strictEqual(trackerSnap.player.handCount, 1, "TrackerEngine 我方手牌含本地硬币 ID=68");
  assert.strictEqual(trackerSnap.opponent.handCount, 0, "TrackerEngine 对手手牌应为 0");
  assert.strictEqual(intel.oppHand.handCount, 0, "后手实时情报不得把本地硬币算作对手手牌");
  assert.strictEqual(intel.oppHand.hasCoin, false, "后手实时情报不得判定对手有硬币");
  assert.deepStrictEqual(intel.oppHand.slots, [], "对手手牌槽位应为空");

  fakeWindowManager.sendTracker("tracker:state", trackerSnap);
  assert(pushed && pushed.payload.overlayIntel, "active=true 时应挂载 overlayIntel");
  assert.strictEqual(pushed.payload.overlayIntel.oppHand.hasCoin, false, "推送快照不得误报对手有硬币");
  assert.strictEqual(buildIntelHtml(pushed.payload.overlayIntel).visible, false, "无对手情报时 intelStrip 应隐藏");

  fakeWindowManager.sendTracker("tracker:state", { active: false });
  assert.strictEqual(pushed.payload.overlayIntel, null, "active=false 时应清空 overlayIntel");

  console.log("  [PASS] C01-1：sample_coin_mulligan.log 后手真实链路不再误读本地硬币/手牌");
}

function testSecondPlayerFullOwnership() {
  const parser = new PowerLogParser();
  const tracker = new TrackerEngine();
  const lines = [];

  // 本地 PlayerID=2（战士、后手），对手 PlayerID=1（法师、先手）
  lines.push(P("CREATE_GAME"), P("    GameEntity EntityID=1"), P("        tag=CARDTYPE value=GAME"));
  lines.push(
    P("    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]"),
    P("        tag=CONTROLLER value=1"),
    P("        tag=HERO_ENTITY value=64"),
    P("        tag=FIRST_PLAYER value=1")
  );
  lines.push(
    P("    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]"),
    P("        tag=CONTROLLER value=2"),
    P("        tag=HERO_ENTITY value=66")
  );
  lines.push(G("PlayerID=1, PlayerName=OppMage#1001"), G("PlayerID=2, PlayerName=LocalWar#2002"));
  F(lines, 64, "HERO_08a", 1, "HERO", "PLAY", null, [["CLASS", "MAGE"]]);
  F(lines, 66, "HERO_01", 2, "HERO", "PLAY", null, [["CLASS", "WARRIOR"]]);

  // 开局换牌前：对手(1)抽 3 张，本地(2)抽 4 张 + 硬币(68)
  lines.push(P("TAG_CHANGE Entity=GameEntity tag=STEP value=BEGIN_MULLIGAN"));
  for (let i = 1; i <= 3; i++) F(lines, 10 + i, "", 1, null, "DECK", 0);
  for (let i = 1; i <= 3; i++) {
    TC(lines, 10 + i, "DECK", 0, "", 1, "ZONE", "HAND");
    TC(lines, 10 + i, "HAND", i, "", 1, "ZONE_POSITION", i);
  }
  for (let i = 1; i <= 4; i++) {
    F(lines, 40 + i, `BE_55${i}`, 2, "MINION", "HAND", i, [["COST", 3]]);
  }
  F(lines, 68, "GAME_005", 2, "SPELL", "HAND", 5, [["COIN_CARD", 1]]);

  // MULLIGAN 选牌块确认本地=2、对手=1
  lines.push(
    C("id=1 Player=LocalWar#2002 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=4"),
    C("  Source=[entityName=LocalWar#2002 id=3 zone=PLAY zonePos=0 cardId= player=2]"),
    C("  Entities[0]=[entityName=甲 id=41 zone=HAND zonePos=1 cardId=BE_551 player=2]"),
    C("  Entities[1]=[entityName=乙 id=42 zone=HAND zonePos=2 cardId=BE_552 player=2]"),
    C("  Entities[2]=[entityName=丙 id=43 zone=HAND zonePos=3 cardId=BE_553 player=2]"),
    C("  Entities[3]=[entityName=丁 id=44 zone=HAND zonePos=4 cardId=BE_554 player=2]"),
    SC("id=1 ChoiceType=MULLIGAN")
  );

  // 对手(1)换掉 12 补进 14 -> 2 留 1 换
  TC(lines, 12, "HAND", 2, "", 1, "ZONE", "DECK");
  F(lines, 14, "", 1, null, "DECK", 0);
  TC(lines, 14, "DECK", 0, "", 1, "ZONE", "HAND");
  TC(lines, 14, "HAND", 2, "", 1, "ZONE_POSITION", 2);

  lines.push(P("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY"));
  lines.push(P("TAG_CHANGE Entity=GameEntity tag=TURN value=1"));

  // 手牌标记：对手(1)手牌 11 减费 + 增益 + 锻造；本地(2)手牌 41 减费 + 增益不该混入对手手牌
  TC(lines, 11, "HAND", 1, "", 1, "COST", 4);
  TC(lines, 11, "HAND", 1, "", 1, "COST", 2);
  F(lines, 199, "BUFF_E", 1, "ENCHANTMENT", "PLAY", null, [["ATTACHED", 11]]);
  TC(lines, 11, "HAND", 1, "", 1, "FORGED", 1);
  TC(lines, 41, "HAND", 1, "BE_551", 2, "COST", 1);
  F(lines, 299, "BUFF_E2", 2, "ENCHANTMENT", "PLAY", null, [["ATTACHED", 41]]);

  // 偷牌：对手(1)从本地(2)手牌偷走 42（CONTROLLER 2 -> 1）
  TC(lines, 42, "HAND", 2, "BE_552", 2, "CONTROLLER", 1, "乙");

  // 奥秘：对手(1, MAGE)挂奥秘 201；本地(2)挂奥秘 202 不得进 oppSecrets
  F(lines, 201, "", 1, null, "HAND", 5);
  TC(lines, 201, "HAND", 5, "", 1, "COST", 3);
  TC(lines, 201, "HAND", 5, "", 1, "ZONE", "SECRET");
  F(lines, 202, "CORE_EX1_287", 2, "SPELL", "HAND", 6);
  TC(lines, 202, "HAND", 6, "CORE_EX1_287", 2, "ZONE", "SECRET", "法术反制");

  // 墓地 + 奥秘排除：本地(2)打出随从 43 并打对手脸，触发 PLAY_MINION 排除镜像实体等
  TC(lines, 43, "HAND", 3, "BE_553", 2, "ZONE", "PLAY", "丙");
  lines.push(
    P("BLOCK_START BlockType=ATTACK Entity=[entityName=丙 id=43 zone=PLAY zonePos=1 cardId=BE_553 player=2] EffectCardId=0 EffectIndex=0 Target=[entityName=HERO_08a id=64 zone=PLAY zonePos=0 cardId=HERO_08a player=1] SubOption=-1"),
    P("BLOCK_END")
  );
  // 墓地归属：对手(1)随从 301 阵亡进 opp 墓地；本地(2)法术 302 与随从 43 进 local 墓地
  F(lines, 301, "CS2_182", 1, "MINION", "PLAY", 1);
  TC(lines, 301, "PLAY", 1, "CS2_182", 1, "ZONE", "GRAVEYARD", "冰风雪人");
  F(lines, 302, "CORE_CS2_029", 2, "SPELL", "HAND", 6);
  TC(lines, 302, "HAND", 6, "CORE_CS2_029", 2, "ZONE", "GRAVEYARD", "火球术");
  TC(lines, 43, "PLAY", 1, "BE_553", 2, "ZONE", "GRAVEYARD", "丙");

  parser.feedLines(lines);
  parser.flush();

  const trackerSnap = tracker.buildSnapshot({
    parserState: parser.getTrackerInput(),
    boardState: parser.getBoardState(),
  });
  const intel = parser.liveIntelAdapter.getSnapshot();

  // 手牌与硬币归属 + 与 TrackerEngine 一致
  assert.strictEqual(intel.oppHand.hasCoin, false, "后手对局对手(先手)不应有硬币");
  assert.strictEqual(intel.oppHand.handCount, 4, "对手手牌应为 3 起手 + 1 偷牌 = 4");
  assert.strictEqual(trackerSnap.opponent.handCount, intel.oppHand.handCount, "后手对手手牌数应与 TrackerEngine 一致");
  assert.strictEqual(intel.oppHand.keptCount, 2, "对手留牌应为 2 张");
  assert.strictEqual(intel.oppHand.returnedCount, 0);

  // 手牌标记归属
  const s11 = intel.oppHand.slots.find((s) => s.entityId === 11);
  const s14 = intel.oppHand.slots.find((s) => s.entityId === 14);
  const s42 = intel.oppHand.slots.find((s) => s.entityId === 42);
  assert(s11 && s11.badge.includes("减费") && s11.badge.includes("增益") && s11.badge.includes("锻"), `对手11号手牌标记异常: ${s11 && s11.badge}`);
  assert(s14 && s14.origin === "MULLIGAN_REDRAW", `对手14号应为换入牌: ${s14 && s14.origin}`);
  assert(s42 && s42.origin === "STOLEN", `对手42号应为偷牌: ${s42 && s42.origin}`);
  assert(!intel.oppHand.slots.some((s) => s.entityId === 41 || s.entityId === 68), "本地手牌 41 与硬币 68 不得进入对手手牌");

  // 奥秘归属与反向排除
  assert.strictEqual(intel.oppSecrets.length, 1, "只应记录对手(1)奥秘 201，不记录本地(2)奥秘 202");
  assert.strictEqual(String(intel.oppSecrets[0].entityId), "201");
  assert.strictEqual(intel.oppSecrets[0].secretClass, "MAGE");
  const candIds = intel.oppSecrets[0].candidates.map((c) => c.cardId);
  assert(!candIds.includes("CORE_EX1_294"), "本地(2)下随从未触发应排除对手镜像实体");
  assert(!candIds.includes("CORE_EX1_287"), "本地(2)挂法术/奥秘未触发应排除对手法术反制");

  // 墓地归属
  assert.strictEqual(intel.graveyard.opp.minionCount, 1, "对手(1)阵亡随从 301 应计入 graveyard.opp");
  assert.strictEqual(intel.graveyard.opp.resurrectPool[0].cardId, "CS2_182");
  assert.strictEqual(intel.graveyard.opp.spellCount, 0, "本地(2)法术 302 不得计入 graveyard.opp");
  assert.strictEqual(intel.graveyard.local.minionCount, 1, "本地(2)随从 43 应计入 graveyard.local");
  assert.strictEqual(intel.graveyard.local.spellCount, 1, "本地(2)法术 302 应计入 graveyard.local");

  console.log("  [PASS] C01-2：后手完整对局手牌/硬币/手牌标记/奥秘与排除/墓地归属全部正确");
}

function testFirstPlayerConsistency() {
  const parser = new PowerLogParser();
  const tracker = new TrackerEngine();
  feedFixtureUntilBeforeComplete(parser, "sample_tracker_game.log");

  assert.strictEqual(parser.localPlayerId, 1, "sample_tracker_game 本地应为 PlayerID=1");
  assert.strictEqual(parser.opponentPlayerId, 2, "sample_tracker_game 对手应为 PlayerID=2");

  const trackerSnap = tracker.buildSnapshot({
    parserState: parser.getTrackerInput(),
    boardState: parser.getBoardState(),
  });
  const intel = parser.liveIntelAdapter.getSnapshot();

  assert.strictEqual(intel.oppHand.hasCoin, true, "先手局对手(2)硬币 ID=68 应正确识别");
  assert.strictEqual(intel.oppHand.handCount, trackerSnap.opponent.handCount, "先手局对手手牌数应与 TrackerEngine 一致");
  assert.strictEqual(intel.graveyard.opp.spellCount, 1, "对手(2)火球术应计入 graveyard.opp");
  assert.strictEqual(intel.graveyard.local.spellCount, 0, "我方无已用法术进墓地");

  console.log("  [PASS] C01-3：先手 sample_tracker_game.log 与 TrackerEngine 一致且无退化");
}

function testUndeterminedIdentityAndConsecutiveGames() {
  const parser = new PowerLogParser();

  // 第 1 局（后手 local=2, opp=1）：选牌块到来前身份未确定
  const g1Pre = [
    P("CREATE_GAME"),
    P("    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]"),
    P("        tag=FIRST_PLAYER value=1"),
    P("    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]"),
  ];
  F(g1Pre, 64, "HERO_08a", 1, "HERO", "PLAY", null, [["CLASS", "MAGE"]]);
  F(g1Pre, 66, "HERO_01", 2, "HERO", "PLAY", null, [["CLASS", "WARRIOR"]]);
  g1Pre.push(P("TAG_CHANGE Entity=GameEntity tag=STEP value=BEGIN_MULLIGAN"));
  for (let i = 1; i <= 3; i++) {
    F(g1Pre, 10 + i, "", 1, null, "DECK", 0);
    TC(g1Pre, 10 + i, "DECK", 0, "", 1, "ZONE", "HAND");
    TC(g1Pre, 10 + i, "HAND", i, "", 1, "ZONE_POSITION", i);
  }
  F(g1Pre, 68, "GAME_005", 2, "SPELL", "HAND", 5, [["COIN_CARD", 1]]);

  parser.feedLines(g1Pre);
  parser.flush();
  assert.strictEqual(parser.localPlayerId, null, "选牌前本地身份尚未确定");
  let snap = parser.liveIntelAdapter.getSnapshot();
  assert.strictEqual(snap.oppHand.handCount, 0, "身份未确定前不得误报手牌");
  assert.strictEqual(snap.oppHand.hasCoin, false, "身份未确定前不得误报本地硬币");

  // 第 1 局选牌块到达：确认为后手(2,1) -> 回放开局日志得到对手 3 张手牌且无硬币
  parser.feedLines([
    G("PlayerID=1, PlayerName=Opp1#1"),
    G("PlayerID=2, PlayerName=Me2#2"),
    C("id=1 Player=Me2#2 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=4"),
    C("  Source=[entityName=Me2#2 id=3 zone=PLAY zonePos=0 cardId= player=2]"),
    C("  Entities[0]=[entityName=A id=41 zone=HAND zonePos=1 cardId=BE_551 player=2]"),
    C("  Entities[1]=[entityName=B id=42 zone=HAND zonePos=2 cardId=BE_552 player=2]"),
    C("  Entities[2]=[entityName=C id=43 zone=HAND zonePos=3 cardId=BE_553 player=2]"),
    C("  Entities[3]=[entityName=D id=44 zone=HAND zonePos=4 cardId=BE_554 player=2]"),
  ]);
  parser.flush();
  snap = parser.liveIntelAdapter.getSnapshot();
  assert.strictEqual(parser.localPlayerId, 2);
  assert.strictEqual(snap.oppHand.handCount, 3, "确认为后手后应回放还原对手(1)的 3 张起手");
  assert.strictEqual(snap.oppHand.hasCoin, false, "确认为后手后不得包含本地(2)硬币");

  // 第 2 局（切到先手 local=1, opp=2）：CREATE_GAME 后选牌前不得沿用第 1 局 (2,1)
  const g2Pre = [
    P("CREATE_GAME"),
    P("    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]"),
    P("        tag=FIRST_PLAYER value=1"),
    P("    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]"),
  ];
  F(g2Pre, 64, "HERO_01", 1, "HERO", "PLAY", null, [["CLASS", "WARRIOR"]]);
  F(g2Pre, 66, "HERO_08a", 2, "HERO", "PLAY", null, [["CLASS", "MAGE"]]);
  g2Pre.push(P("TAG_CHANGE Entity=GameEntity tag=STEP value=BEGIN_MULLIGAN"));
  // 本地(1)起手 3 张，对手(2)起手 4 张 + 硬币(68)
  for (let i = 1; i <= 3; i++) F(g2Pre, 10 + i, `BE_55${i}`, 1, "MINION", "HAND", i);
  for (let i = 1; i <= 4; i++) {
    F(g2Pre, 20 + i, "", 2, null, "DECK", 0);
    TC(g2Pre, 20 + i, "DECK", 0, "", 2, "ZONE", "HAND");
    TC(g2Pre, 20 + i, "HAND", i, "", 2, "ZONE_POSITION", i);
  }
  F(g2Pre, 68, "GAME_005", 2, "SPELL", "HAND", 5, [["COIN_CARD", 1]]);

  parser.feedLines(g2Pre);
  parser.flush();
  assert.strictEqual(parser.localPlayerId, null, "第 2 局选牌前身份应重新归零");
  snap = parser.liveIntelAdapter.getSnapshot();
  assert.strictEqual(snap.oppHand.handCount, 0, "第 2 局身份未确定前不得沿用第 1 局(2,1)把本地 1 号牌当对手");
  assert.strictEqual(snap.oppHand.hasCoin, false);

  // 第 2 局选牌块到达：确认为先手(1,2) -> 正确识别对手(2)的 4 张手牌 + 硬币
  parser.feedLines([
    G("PlayerID=1, PlayerName=Me1#1"),
    G("PlayerID=2, PlayerName=Opp2#2"),
    C("id=1 Player=Me1#1 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3"),
    C("  Source=[entityName=Me1#1 id=2 zone=PLAY zonePos=0 cardId= player=1]"),
    C("  Entities[0]=[entityName=A id=11 zone=HAND zonePos=1 cardId=BE_551 player=1]"),
    C("  Entities[1]=[entityName=B id=12 zone=HAND zonePos=2 cardId=BE_552 player=1]"),
    C("  Entities[2]=[entityName=C id=13 zone=HAND zonePos=3 cardId=BE_553 player=1]"),
  ]);
  parser.flush();
  snap = parser.liveIntelAdapter.getSnapshot();
  assert.strictEqual(parser.localPlayerId, 1);
  assert.strictEqual(snap.oppHand.handCount, 5, "第 2 局切回先手后对手(2)应有 4 起手 + 硬币 = 5");
  assert.strictEqual(snap.oppHand.hasCoin, true, "第 2 局对手(2)应有硬币");

  // 第 3 局再切回后手(2,1)
  feedFixtureUntilBeforeComplete(parser, "sample_coin_mulligan.log");
  snap = parser.liveIntelAdapter.getSnapshot();
  assert.strictEqual(parser.localPlayerId, 2);
  assert.strictEqual(snap.oppHand.handCount, 0, "第 3 局再切回后手不得沿用第 2 局(1,2)");
  assert.strictEqual(snap.oppHand.hasCoin, false);

  console.log("  [PASS] C01-4：身份未确定保护与连续多局先后手切换(后手->先手->后手)全部通过");
}

function testBridgeExplicitPlayers() {
  const b = createOverlayIntelBridge({ localPlayerId: 2, oppPlayerId: 1, oppGoingSecond: false });
  b.feedEvent({ type: "TURN", payload: { turn: 2 } });
  b.feedEvent({
    type: "ZONE_CHANGE",
    payload: { entityId: 11, controller: 1, fromZone: "DECK", toZone: "HAND", zonePosition: 1 },
  });
  b.feedEvent({
    type: "ZONE_CHANGE",
    payload: { entityId: 68, controller: 2, fromZone: "GAME", toZone: "HAND", zonePosition: 5, cardId: "GAME_005", isCoin: true },
  });
  b.feedEvent({
    type: "GRAVEYARD_ADD",
    payload: { entityId: 301, controller: 1, cardId: "CS2_182", cardType: "MINION", fromZone: "PLAY" },
  });
  b.feedEvent({
    type: "GRAVEYARD_ADD",
    payload: { entityId: 302, controller: 2, cardId: "CORE_CS2_029", cardType: "SPELL", fromZone: "HAND" },
  });
  const s = b.getIntelSnapshot();
  assert.strictEqual(s.oppHand.handCount, 1);
  assert.strictEqual(s.oppHand.hasCoin, false);
  assert.strictEqual(s.graveyard.opp.minionCount, 1);
  assert.strictEqual(s.graveyard.local.spellCount, 1);
  console.log("  [PASS] C01-5：overlayIntelBridge 显式 localPlayerId=2 / oppPlayerId=1 归属正确");
}

module.exports = async function section191() {
  console.log("\n=== 191. C01 后手玩家实时情报敌我视角回归 ===");
  testRealSecondPlayerFixture();
  testSecondPlayerFullOwnership();
  testFirstPlayerConsistency();
  testUndeterminedIdentityAndConsecutiveGames();
  testBridgeExplicitPlayers();
};
