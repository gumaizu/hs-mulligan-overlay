"use strict";

const H = require("../helpers");
const { DecksLogParser, FIXTURES_DIR, OFFLINE_SAMPLE_DECK, assert, decodeDeckstring, encodeSyntheticDeck, fs, matchDeckByClassAndHand, matchDeckByCode, path } = H;

module.exports = async function (ctx) {
  const { offlineCardIdx, deckToUse } = ctx;
  console.log("\n=== 4. Decks.log 自动识别与重合度匹配断言 ===");
  const decksParser = new DecksLogParser();
  const selectedDecks = [];
  decksParser.on("deck:selected", (d) => selectedDecks.push(d));
  decksParser.feedText(fs.readFileSync(path.join(FIXTURES_DIR, "sample_decks.log"), "utf8"));

  assert.strictEqual(selectedDecks.length, 1, "Deck Contents Received 不应触发选卡事件");
  assert.strictEqual(selectedDecks[0].name, "自定义 德鲁伊");
  assert.strictEqual(
    selectedDecks[0].code,
    "AAECAY7eBQLd2Aen9wcO9YEH15cHyK4Hqq8HrK8H1sAH38AHqdgH/dkHyucH5fYHqfgHoIEInIIIAAA="
  );

  const decodedUserDruid = decodeDeckstring(selectedDecks[0].code);
  assert.ok(decodedUserDruid && decodedUserDruid.totalCards === 30, "应正确解码 30 张主牌");

  // Helper to encode a modified deckstring for deterministic 28/30 and tie-break assertions

  // Build synthetic 28/30 deck (replace 2 cards from decodedUserDruid)
  const variant28Map = new Map(decodedUserDruid.cards);
  let removed = 0;
  for (const [id, cnt] of Array.from(variant28Map.entries())) {
    if (cnt === 2 && removed === 0) {
      variant28Map.delete(id);
      removed = 2;
      break;
    }
  }
  variant28Map.set(999001, 1);
  variant28Map.set(999002, 1);
  const code28 = encodeSyntheticDeck({ format: decodedUserDruid.format, cardsMap: variant28Map });

  // Build low-overlap (2 cards) deck
  const lowOverlapMap = new Map([[999101, 2], [999102, 2]]);
  for (let i = 0; i < 13; i++) lowOverlapMap.set(999200 + i, 2);
  const codeLow = encodeSyntheticDeck({ format: 2, cardsMap: lowOverlapMap });

  const syntheticCandidates = [
    { 职业: "德鲁伊", 卡组原型: "高场次微调德", 卡组代码: code28, 总场次: 12000 },
    { 职业: "德鲁伊", 卡组原型: "低场次同重合德", 卡组代码: code28, 总场次: 3000 },
    { 职业: "战士", 卡组原型: "尤格战", 卡组代码: OFFLINE_SAMPLE_DECK["卡组代码"], 总场次: 58450 },
    { 职业: "德鲁伊", 卡组原型: "完全不同德", 卡组代码: codeLow, 总场次: 99999 },
  ];

  // Test 28/30 overlap + tie-break by 总场次 desc
  const match28 = matchDeckByCode(selectedDecks[0].code, syntheticCandidates);
  assert.ok(match28, "应匹配到 28/30 候选卡组");
  assert.strictEqual(match28.overlap, 28);
  assert.strictEqual(match28.total, 30);
  assert.strictEqual(match28.deck["卡组原型"], "高场次微调德", "同重合度应按总场次降序选择");

  // Test exact 30/30 beats 28/30
  const match30 = matchDeckByCode(selectedDecks[0].code, [
    ...syntheticCandidates,
    { 职业: "德鲁伊", 卡组原型: "完全一致德", 卡组代码: selectedDecks[0].code, 总场次: 1500 },
  ]);
  assert.strictEqual(match30.overlap, 30);
  assert.strictEqual(match30.deck["卡组原型"], "完全一致德");

  // Test low overlap returns null
  const noMatch = matchDeckByCode(codeLow, [
    { 职业: "德鲁伊", 卡组原型: "无关德", 卡组代码: selectedDecks[0].code, 总场次: 5000 },
  ]);
  assert.strictEqual(noMatch, null, "重合度过低 (<12) 时不应误匹配");

  // Test Power.log fallback: friendlyClassZh + handCardIds + total games
  const fallbackMapA = new Map([[100001, 2], [100002, 2]]); // BE_558 + BE_561
  const fallbackMapB = new Map([[100001, 2], [100003, 2]]); // BE_558 + BE_572
  const fallbackCodeA = encodeSyntheticDeck({ format: 2, cardsMap: fallbackMapA });
  const fallbackCodeB = encodeSyntheticDeck({ format: 2, cardsMap: fallbackMapB });
  const fbMatch = matchDeckByClassAndHand(
    "战士",
    ["BE_558", "BE_561", "BE_561"],
    [
      { 职业: "德鲁伊", 卡组原型: "无关德", 卡组代码: selectedDecks[0].code, 总场次: 99999 },
      { 职业: "战士", 卡组原型: "高场次缺核心战", 卡组代码: fallbackCodeB, 总场次: 50000 },
      { 职业: "战士", 卡组原型: "高起手命中战", 卡组代码: fallbackCodeA, 总场次: 8000 },
    ],
    offlineCardIdx
  );
  assert.ok(fbMatch);
  assert.strictEqual(fbMatch.deck["卡组原型"], "高起手命中战", "兜底匹配应优先选择起手牌命中数最高的同职业卡组");
  assert.strictEqual(fbMatch.handHits, 3);

  // Also test decoding live index decks if online fetch succeeded
  if (deckToUse !== OFFLINE_SAMPLE_DECK) {
    const liveWarriorMatch = matchDeckByCode(deckToUse["卡组代码"], [deckToUse]);
    assert.ok(liveWarriorMatch && liveWarriorMatch.overlap >= 28, "线上真实卡组代码应可正常解码与自匹配");
  }
  console.log("  [PASS] Decks.log 提取（忽略全收藏）+ 卡组解码 + 重合度匹配 + Power.log 兜底匹配");

};
