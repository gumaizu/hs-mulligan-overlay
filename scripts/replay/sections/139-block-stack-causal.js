"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { createBlockStack } = require("../../../src/core/blockStack");
const { createLiveIntelAdapter } = require("../../../src/core/liveIntelAdapter");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const L = (s) => `D 12:00:00.000000 GameState.DebugPrintPower() - ${s}`;

function testSizeAndDeps() {
  const bsPath = path.join(ROOT, "src/core/blockStack.js");
  const size = fs.statSync(bsPath).size;
  assert(size <= 4096, `blockStack.js 过大: ${size}`);
  const src = fs.readFileSync(bsPath, "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(src), "blockStack 不应依赖 electron");
}

function testBlockStackUnit() {
  const bs = createBlockStack();
  assert.deepStrictEqual(bs.pop(), {}, "空栈 pop 应返回 {}");

  const f1 = bs.push("PLAY", 10, "CARD_ROOT");
  assert.strictEqual(f1.depth, 1);
  assert.strictEqual(f1.rootEntityId, 10);
  assert.strictEqual(f1.parentEntityId, undefined);
  assert.strictEqual(f1.parentCardId, undefined);

  const f2 = bs.push("TRIGGER", 20, "CARD_CHILD");
  assert.strictEqual(f2.depth, 2);
  assert.strictEqual(f2.rootEntityId, 10);
  assert.strictEqual(f2.parentEntityId, 10);
  assert.strictEqual(f2.parentCardId, "CARD_ROOT");

  const f3 = bs.push("POWER", 30, "");
  assert.strictEqual(f3.depth, 3);
  assert.strictEqual(f3.rootEntityId, 10);
  assert.strictEqual(f3.parentEntityId, 20);
  assert.strictEqual(f3.parentCardId, "CARD_CHILD");

  const entities = new Map([[99, { cardId: "CREATOR_FROM_MAP" }]]);
  const mFallback = bs.meta({ entityId: 500 }, entities, 0);
  assert.strictEqual(mFallback.blockType, "POWER");
  assert.strictEqual(mFallback.rootEntityId, 10);
  assert.strictEqual(mFallback.creatorEntityId, 30);
  assert.strictEqual(mFallback.creatorCardId, undefined);

  const mMap = bs.meta({ entityId: 501 }, entities, 99);
  assert.strictEqual(mMap.creatorEntityId, 99);
  assert.strictEqual(mMap.creatorCardId, "CREATOR_FROM_MAP");

  const p3 = bs.pop();
  assert.strictEqual(p3.type, "POWER");
  assert.strictEqual(p3.depth, 2);

  const mParent = bs.meta({ entityId: 502 }, entities, 0);
  assert.strictEqual(mParent.blockType, "TRIGGER");
  assert.strictEqual(mParent.parentCardId, "CARD_CHILD");
  assert.strictEqual(mParent.creatorEntityId, 20);
  assert.strictEqual(mParent.creatorCardId, "CARD_CHILD");

  bs.reset();
  assert.deepStrictEqual(bs.pop(), {}, "reset 后栈应清空");
  assert.deepStrictEqual(bs.meta({ entityId: 1 }), { entityId: 1 }, "空栈 meta 应原样返回副本");
}

function testNestedLogAttribution() {
  const ad = createLiveIntelAdapter({
    db: { cards: { CARD_ROOT: { name: "根牌", type: "MINION" }, CARD_CHILD: { name: "触发牌", type: "SPELL" } } },
    standardSets: ["CORE"],
  });
  const lines = [
    L("CREATE_GAME"),
    L("Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]"),
    L("tag=FIRST_PLAYER value=1"),
    L("Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]"),
    L("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY"),
    L("TAG_CHANGE Entity=GameEntity tag=TURN value=2"),
    L("BLOCK_START BlockType=PLAY Entity=[entityName=根牌 id=10 zone=PLAY zonePos=1 cardId=CARD_ROOT player=2] EffectCardId="),
    L("BLOCK_START BlockType=TRIGGER Entity=[entityName=触发牌 id=20 zone=PLAY zonePos=0 cardId=CARD_CHILD player=2] EffectCardId="),
    L("FULL_ENTITY - Creating ID=300 CardID="),
    L("tag=CONTROLLER value=2"),
    L("tag=ZONE value=HAND"),
    L("tag=ZONE_POSITION value=1"),
    L("BLOCK_END"),
    L("BLOCK_END"),
    L("TAG_CHANGE Entity=GameEntity tag=TURN value=3"),
  ];
  for (const line of lines) ad.feedLine(line);
  const snap = ad.getSnapshot();
  assert.strictEqual(snap.oppHand.handCount, 1, "嵌套块衍生牌应计入对手手牌");
  assert.strictEqual(snap.oppHand.slots[0].entityId, 300);
  assert.strictEqual(snap.oppHand.slots[0].origin, "CREATED", "衍生牌 origin 应为 CREATED");

  ad.feedLine(L("CREATE_GAME"));
  assert.strictEqual(ad.getSnapshot().oppHand.handCount, 0, "CREATE_GAME 后应清空手牌与块栈");
}

function testCardMarkLifecycle() {
  const ad = createLiveIntelAdapter({
    db: { cards: { CS2_029: { name: "火球术", type: "SPELL", cost: 4 }, CS2_024: { name: "寒冰箭", type: "SPELL", cost: 2 } } },
    standardSets: ["CORE"],
  });
  const lines = [
    L("CREATE_GAME"),
    L("Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]"),
    L("tag=FIRST_PLAYER value=1"),
    L("Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]"),
    L("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY"),
    L("TAG_CHANGE Entity=GameEntity tag=TURN value=2"),
    L("FULL_ENTITY - Creating ID=401 CardID=CS2_029"),
    L("tag=CONTROLLER value=2"), L("tag=CARDTYPE value=SPELL"), L("tag=COST value=4"), L("tag=ZONE value=DECK"),
    L("TAG_CHANGE Entity=[entityName=火球术 id=401 zone=DECK zonePos=0 cardId=CS2_029 player=2] tag=ZONE value=HAND"),
    L("TAG_CHANGE Entity=[entityName=火球术 id=401 zone=HAND zonePos=1 cardId=CS2_029 player=2] tag=ZONE_POSITION value=1"),
    L("TAG_CHANGE Entity=[entityName=火球术 id=401 zone=HAND zonePos=1 cardId=CS2_029 player=2] tag=COST value=2"),
    L("FULL_ENTITY - Creating ID=499 CardID=BUFF_E"),
    L("tag=CARDTYPE value=ENCHANTMENT"), L("tag=ATTACHED value=401"), L("tag=ZONE value=PLAY"),
    L("FULL_ENTITY - Creating ID=402 CardID=CS2_029"),
    L("tag=CONTROLLER value=1"), L("tag=CARDTYPE value=SPELL"), L("tag=ZONE value=HAND"), L("tag=ZONE_POSITION value=2"),
    L("TAG_CHANGE Entity=[entityName=火球术 id=402 zone=HAND zonePos=2 cardId=CS2_029 player=1] tag=CONTROLLER value=2"),
  ];
  for (const line of lines) ad.feedLine(line);
  let snap = ad.getSnapshot();
  assert.strictEqual(snap.oppHand.handCount, 2);
  const s1 = snap.oppHand.slots.find((s) => s.entityId === 401);
  const s2 = snap.oppHand.slots.find((s) => s.entityId === 402);
  assert(s1 && s1.badge.includes("减费") && s1.badge.includes("增益"), `应自动标减费与增益，实际 ${s1 && s1.badge}`);
  assert(s2 && s2.origin === "STOLEN" && s2.badge === "[偷:火球术]", `偷牌角标不符：${s2 && s2.badge}`);

  ad.feedLine(L("CHANGE_ENTITY - Updating Entity=401 CardID=CS2_024"));
  ad.feedLine(L("tag=ZONE value=HAND"));
  snap = ad.getSnapshot();
  assert(snap.oppHand.slots.find((s) => s.entityId === 401).badge.includes("明:寒冰箭"), "CHANGE_ENTITY 变身应更新明牌");
}

module.exports = async function section139() {
  console.log("\n=== 139. blockStack 嵌套块栈与因果归属断言 ===");
  testSizeAndDeps();
  testBlockStackUnit();
  testNestedLogAttribution();
  testCardMarkLifecycle();
  console.log("  [PASS] 嵌套 push/pop/root/parent + 实体表/父块回退 + CardMark 减费/增益/偷牌/变身端到端");
};
