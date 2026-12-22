"use strict";

// 144. 坟场与复活池追踪（graveyardTracker）+ overlayIntelBridge / liveIntelAdapter 端到端回归。
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { createGraveyardTracker } = require("../../../src/core/graveyardTracker");
const { createOverlayIntelBridge } = require("../../../src/core/overlayIntelBridge");
const { createLiveIntelAdapter } = require("../../../src/core/liveIntelAdapter");
const runner = require("../index");

const ROOT = path.join(__dirname, "../../..");
const GY_FILE = path.join(ROOT, "src/core/graveyardTracker.js");
const BRIDGE_FILE = path.join(ROOT, "src/core/overlayIntelBridge.js");
const ADAPTER_FILE = path.join(ROOT, "src/core/liveIntelAdapter.js");

const KOB = "CS2_142", YETI = "CS2_182", FIRE = "CORE_CS2_029", AXE = "CS2_106";
const DB = {
  cards: {
    [KOB]: { name: "狗头人地卜师", type: "MINION" },
    [YETI]: { name: "冰风雪人", type: "MINION" },
    [FIRE]: { name: "火球术", type: "SPELL" },
    [AXE]: { name: "炽炎战斧", type: "WEAPON" },
  },
};

const eq = assert.strictEqual;
const deep = assert.deepStrictEqual;
const L = (body, ts = "12:00:00.0000000") => `D ${ts} GameState.DebugPrintPower() -     ${body}`;

function testGuards() {
  assert(runner.listSections().some((f) => f.startsWith("144-")), "第 144 节未发现");
  eq(fs.statSync(GY_FILE).size <= 4500, true, "graveyardTracker.js > 4500B");
  eq(fs.statSync(BRIDGE_FILE).size <= 6500, true, "overlayIntelBridge.js > 6500B");
  eq(fs.statSync(ADAPTER_FILE).size <= 6500, true, "liveIntelAdapter.js > 6500B");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(GY_FILE, "utf8")));
}

function testTracker() {
  const gy = createGraveyardTracker({ db: DB, localPlayerId: 1, oppPlayerId: 2 });
  // 随从阵亡 + 重复 entityId 去重
  eq(gy.onEnteredGraveyard({ entityId: 10, controller: 2, cardId: KOB, cardType: "MINION", fromZone: "PLAY", turn: 2 }), true);
  eq(gy.onEnteredGraveyard({ entityId: 10, controller: 2, cardId: KOB, cardType: "MINION", fromZone: "PLAY", turn: 2 }), false);
  eq(gy.onEnteredGraveyard({ entityId: 11, controller: 2, cardId: KOB, cardType: "MINION", fromZone: "PLAY", turn: 4 }), true);
  eq(gy.onEnteredGraveyard({ entityId: 12, controller: 2, cardId: YETI, cardType: "MINION", fromZone: "PLAY", turn: 5 }), true);
  // 烧牌（DECK -> GRAVEYARD）不得污染复活池
  eq(gy.onEnteredGraveyard({ entityId: 13, controller: 2, cardId: YETI, cardType: "MINION", fromZone: "DECK", turn: 6 }), false);
  // 法术与武器分类统计
  eq(gy.onEnteredGraveyard({ entityId: 14, controller: 2, cardId: FIRE, cardType: "SPELL", fromZone: "HAND", turn: 6 }), true);
  eq(gy.onEnteredGraveyard({ entityId: 15, controller: 1, cardId: AXE, cardType: "WEAPON", fromZone: "PLAY", turn: 3 }), true);
  // 验证双方隔离、计数降序与 recentDeaths 上限 5 条
  for (let i = 0; i < 4; i++) {
    gy.onEnteredGraveyard({ entityId: 20 + i, controller: 2, cardId: YETI, cardType: "MINION", fromZone: "PLAY", turn: 7 + i });
  }
  const s = gy.getSnapshot();
  deep([s.opp.minionCount, s.opp.spellCount, s.opp.weaponCount], [7, 1, 0]);
  deep([s.local.minionCount, s.local.spellCount, s.local.weaponCount], [0, 0, 1]);
  deep(s.opp.resurrectPool.map((x) => [x.cardId, x.name, x.count]), [
    [YETI, "冰风雪人", 5],
    [KOB, "狗头人地卜师", 2],
  ]);
  eq(s.opp.recentDeaths.length, 5);
  eq(s.opp.recentDeaths[0].turn, 10);

  gy.reset();
  const s0 = gy.getSnapshot();
  deep([s0.opp.minionCount, s0.opp.spellCount, s0.local.weaponCount], [0, 0, 0]);
}

function testBridgeAndAdapter() {
  const b = createOverlayIntelBridge({ db: DB });
  b.feedEvent({ type: "TURN", payload: { turn: 4 } });
  b.feedEvent({
    type: "MINION_DIED",
    payload: { entityId: 50, controller: 2, cardId: KOB, cardType: "MINION", fromZone: "PLAY" },
  });
  let snap = b.getIntelSnapshot();
  deep([snap.graveyard.opp.minionCount, snap.graveyard.opp.resurrectPool[0].name], [1, "狗头人地卜师"]);
  eq(snap.graveyard.opp.recentDeaths[0].turn, 4);
  b.reset();
  eq(b.getIntelSnapshot().graveyard.opp.minionCount, 0);

  const ad = createLiveIntelAdapter({ db: DB, standardSets: ["CORE", "EXPERT1"] });
  const lines = [
    L("CREATE_GAME"),
    L("TAG_CHANGE Entity=GameEntity tag=TURN value=3"),
    L(`FULL_ENTITY - Creating ID=70 CardID=${YETI}`),
    L("    tag=CONTROLLER value=2"),
    L("    tag=CARDTYPE value=MINION"),
    L("    tag=ZONE value=PLAY"),
    L(`FULL_ENTITY - Creating ID=71 CardID=${FIRE}`),
    L("    tag=CONTROLLER value=1"),
    L("    tag=CARDTYPE value=SPELL"),
    L("    tag=ZONE value=HAND"),
    L(`TAG_CHANGE Entity=[entityName=冰风雪人 id=70 zone=PLAY zonePos=1 cardId=${YETI} player=2] tag=ZONE value=GRAVEYARD`),
    L(`TAG_CHANGE Entity=[entityName=火球术 id=71 zone=HAND zonePos=1 cardId=${FIRE} player=1] tag=ZONE value=GRAVEYARD`),
  ];
  for (const line of lines) ad.feedLine(line);
  snap = ad.getSnapshot();
  deep([snap.graveyard.opp.minionCount, snap.graveyard.opp.resurrectPool[0].cardId], [1, YETI]);
  eq(snap.graveyard.local.spellCount, 1);

  const { formatCoachIntelSnippet } = require("../../../src/core/decisionIntelFormat");
  const tip = formatCoachIntelSnippet(snap);
  assert(tip.includes("敌复活池:冰风雪人") && tip.length <= 120, `snippet=${tip}`);
  const tipMulti = formatCoachIntelSnippet({
    graveyard: { opp: { resurrectPool: [{ cardId: YETI, name: "冰风雪人", count: 2 }, { cardId: KOB, name: "狗头人地卜师", count: 1 }] } },
  });
  assert(tipMulti.includes("敌复活池:冰风雪人x2/狗头人地卜师"), `multi=${tipMulti}`);
  assert(formatCoachIntelSnippet({ oppHand: { handCount: 1, slots: [{ badge: "[回:火球术]" }] } }).includes("明:火球术"));

  const { buildIntelHtml } = require("../../../src/renderer/intelStrip");
  const gyStrip = buildIntelHtml({
    graveyard: {
      opp: {
        minionCount: 5,
        resurrectPool: [
          { cardId: YETI, name: "冰风雪人", count: 2 },
          { cardId: KOB, name: "狗头人地卜师", count: 1 },
        ],
      },
    },
  });
  eq(gyStrip.visible, false);

  const { renderGraveyardRows } = require("../../../src/renderer/trackerRows");
  const gyEmpty = renderGraveyardRows([]);
  assert(gyEmpty.includes("暂无阵亡随从"), `empty=${gyEmpty}`);
  const gyRows = renderGraveyardRows([
    { cardId: YETI, name: "冰风雪人", count: 2 },
    { cardId: KOB, name: "狗头人地卜师", count: 1 },
  ]);
  assert(gyRows.includes("冰风雪人") && gyRows.includes("×2") && gyRows.includes("狗头人地卜师") && gyRows.includes("tracker-card-row"), `rows=${gyRows}`);

  ad.feedLine(L("CREATE_GAME"));
  eq(ad.getSnapshot().graveyard.opp.minionCount, 0);
}

module.exports = async function section144() {
  testGuards();
  testTracker();
  testBridgeAndAdapter();
  console.log("  [PASS] graveyardTracker + bridge + liveIntelAdapter + decisionIntelFormat + intelStrip 端到端回归通过");
};
