"use strict";

const { assert } = require("../helpers");
const {
  MAX_DECK_NAMES,
  MAX_LINE_CHARS,
  MAX_PLAYED_NAMES,
  createCardLedger,
  emptyLedgerLines,
  isKeyCard,
  buildDeckLine,
  buildPlayedLine,
  buildLedgerLines,
} = require("../../../src/core/cardLedger");

/**
 * 51. D85 对局台账（上）：我方已出牌状态机 + 剩余牌库 / 双方已交牌两行摘要。
 *
 * 钉死四件事：
 *   ① 只认 HAND → PLAY / SECRET，同落点不重复、回手再打算两次、硬币与对手不计；
 *   ② 回溯（回合倒退）重置，绝不把同一张牌算第二遍；
 *   ③ 牌库行关键牌优先、剩余 0 剔除、无完整牌库降级成「已知牌」；
 *   ④ 已交行只认五类关键牌、衍生牌不算（发现来的解牌不消耗牌库那一张）。
 *
 * 接线与 Prompt 注入在 51b（文件体积红线，拆两节）。
 */

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const CARD_IDX = new Map([
  ["T_AOE", { name: "横扫", cost: 4, type: "S" }],
  ["T_FIRE", { name: "火球术", cost: 4, type: "S" }],
  ["T_HEAL", { name: "治疗之触", cost: 3, type: "S" }],
  ["T_BIG", { name: "炎爆术", cost: 10, type: "S" }],
  ["T_MINION", { name: "冰风雪人", cost: 2, type: "M" }],
  ["O_AOE", { name: "烈焰风暴", cost: 7, type: "S" }],
]);

const TEXT_IDX = new Map([
  ["T_AOE", "对所有敌方随从造成4点伤害。"],
  ["T_FIRE", "造成6点伤害。"],
  ["T_HEAL", "恢复8点生命。"],
  ["T_BIG", "造成10点伤害。"],
  ["T_MINION", ""],
  ["O_AOE", "对所有敌方随从造成4点伤害。"],
]);

function putEntity(entities, id, cardId, zone, extra = {}) {
  entities.set(id, {
    id,
    cardId,
    cardType: extra.cardType || "SPELL",
    controller: extra.controller == null ? 1 : extra.controller,
    initialController: extra.controller == null ? 1 : extra.controller,
    zone,
    zonePos: extra.zonePos || id,
    entityName: extra.name || "",
    isCoinCard: Boolean(extra.isCoinCard),
    isCreated: Boolean(extra.isCreated),
  });
  return entities;
}

const DECK_LINE = (cards, extra = {}) =>
  buildDeckLine({
    mode: "deck",
    playerCards: cards,
    deckTotal: cards.reduce((a, c) => a + (Number(c.remaining) || 0), 0),
    cardIdIndex: CARD_IDX,
    cardTextIndex: TEXT_IDX,
    ...extra,
  });

module.exports = async function runSection51() {
  console.log("\n=== 51. D85 对局台账（已出牌状态机 / 牌库摘要）===");

  // -------------------------------------------------------------------------
  // 1) 状态机：HAND → PLAY 计一次，同落点不重复，回手再打算两次
  // -------------------------------------------------------------------------
  {
    const ledger = createCardLedger();
    const entities = new Map();
    putEntity(entities, 1, "T_FIRE", "HAND");

    // 首帧只记落点，不结算（没有上一帧可比）
    assert(ledger.sync({ entities, localId: 1, turn: 3 }).myPlayedTotal === 0, "首帧不该结算出牌");

    putEntity(entities, 1, "T_FIRE", "HAND");
    ledger.sync({ entities, localId: 1, turn: 3 });
    putEntity(entities, 1, "T_FIRE", "PLAY");
    const played = ledger.sync({ entities, localId: 1, turn: 3 });
    assert(played.myPlayedTotal === 1, `HAND→PLAY 应记 1 次，实际 ${played.myPlayedTotal}`);
    assert(played.myPlayed[0].cardId === "T_FIRE", "应记到火球术");
    assert(played.myPlayed[0].count === 1, "同一张牌次数应为 1");

    // 同落点再来一帧：不重复计数
    assert(ledger.sync({ entities, localId: 1, turn: 4 }).myPlayedTotal === 1, "同落点不得重复计数");

    // 回手再打出：同一张牌算两次（真的打了两遍）
    putEntity(entities, 1, "T_FIRE", "HAND");
    ledger.sync({ entities, localId: 1, turn: 4 });
    putEntity(entities, 1, "T_FIRE", "PLAY");
    const twice = ledger.sync({ entities, localId: 1, turn: 5 });
    assert(twice.myPlayedTotal === 2, `回手再打应累计 2 次，实际 ${twice.myPlayedTotal}`);
    assert(twice.myPlayed[0].count === 2, "同名牌合并成 count=2");
    console.log("  [PASS] 状态机：首帧不结算 / 同落点不重复 / 回手再打算两次");
  }

  // -------------------------------------------------------------------------
  // 2) 状态机：硬币 / 对手 / 换牌面 / 回合倒退
  // -------------------------------------------------------------------------
  {
    const ledger = createCardLedger();
    const entities = new Map();
    putEntity(entities, 1, "GAME_005", "HAND", { isCoinCard: true });
    putEntity(entities, 2, "T_AOE", "HAND", { controller: 2 });
    putEntity(entities, 3, "", "HAND");
    ledger.sync({ entities, localId: 1, turn: 3 });

    putEntity(entities, 1, "GAME_005", "PLAY", { isCoinCard: true });
    putEntity(entities, 2, "T_AOE", "PLAY", { controller: 2 });
    // 身份未知的牌打出时才揭名：换牌面按新实体处理，宁可不记也不猜
    putEntity(entities, 3, "T_FIRE", "PLAY");
    const snap = ledger.sync({ entities, localId: 1, turn: 3 });
    assert(snap.myPlayedTotal === 0, `硬币 / 对手 / 换牌面都不该记，实际 ${snap.myPlayedTotal}`);

    // 回合倒退 = 回溯重放：清空，绝不把同一张牌算第二遍
    putEntity(entities, 4, "T_AOE", "HAND");
    ledger.sync({ entities, localId: 1, turn: 6 });
    putEntity(entities, 4, "T_AOE", "PLAY");
    assert(ledger.sync({ entities, localId: 1, turn: 6 }).myPlayedTotal === 1, "正常打出的牌应记 1 次");
    const rewind = ledger.sync({ entities, localId: 1, turn: 2 });
    assert(rewind.myPlayedTotal === 0, `回合倒退必须重置，实际 ${rewind.myPlayedTotal}`);

    // 非对局：直接清空
    putEntity(entities, 4, "T_AOE", "PLAY");
    ledger.sync({ entities, localId: 1, turn: 7 });
    assert(ledger.sync({ entities, localId: 1, active: false }).myPlayedTotal === 0, "非对局必须清空台账");
    assert(createCardLedger().sync({}).myPlayedTotal === 0, "空入参不得抛错");
    console.log("  [PASS] 状态机：硬币 / 对手 / 换牌面不计 + 回溯与非对局清空");
  }

  // -------------------------------------------------------------------------
  // 3) 牌库行：关键牌优先 / 剩余 0 剔除 / 空库 / 明细缺失 / 降级
  // -------------------------------------------------------------------------
  {
    const cards = [
      { cardId: "T_MINION", name: "冰风雪人", remaining: 1, numericCost: 2 },
      { cardId: "T_BIG", name: "炎爆术", remaining: 1, numericCost: 10 },
      { cardId: "T_FIRE", name: "火球术", remaining: 2, numericCost: 4 },
      { cardId: "T_HEAL", name: "治疗之触", remaining: 1, numericCost: 3 },
      { cardId: "T_AOE", name: "横扫", remaining: 1, numericCost: 4 },
      { cardId: "T_ZERO", name: "已抽干", remaining: 0, numericCost: 1 },
    ];
    const line = DECK_LINE(cards);
    assert(line.startsWith("【牌库】剩6："), `牌库行前缀不符：${line}`);
    assert(!line.includes("已抽干"), "剩余 0 的牌不得出现在牌库行");
    assert(line.includes("火球术x2"), `同名牌应压成 x2：${line}`);
    assert(
      line.indexOf("横扫") < line.indexOf("冰风雪人"),
      `关键牌必须排在前、白板随从在后：${line}`
    );
    assert(
      line.indexOf("治疗之触") < line.indexOf("横扫"),
      `同为关键牌按费用升序：${line}`
    );

    // 超过上限只点前 N 张，其余折成「另N种」
    const many = [];
    for (let i = 0; i < MAX_DECK_NAMES + 3; i++) {
      many.push({ cardId: `BULK_${i}`, name: `牌${i}`, remaining: 1, numericCost: i });
    }
    const capped = DECK_LINE(many);
    assert(capped.includes("…另3种"), `超上限应折叠：${capped}`);
    assert(capped.split("：")[1].split(" ").length === MAX_DECK_NAMES + 1, "折叠后只应保留上限张数 + 尾巴");

    assert(
      DECK_LINE([{ cardId: "T_AOE", name: "横扫", remaining: 0, numericCost: 4 }]) === "【牌库】已空",
      "整副牌都抽干时应报「已空」"
    );
    assert(
      buildDeckLine({ mode: "deck", playerCards: [], deckTotal: 5 }) === "【牌库】剩5张（明细缺失）",
      "只剩张数没有明细时必须如实说"
    );
    assert(
      buildDeckLine({ mode: "deck", playerCards: [], deckTotal: 0 }) === "",
      "既没明细也没张数时说不清是空库还是没数据，必须闭嘴"
    );

    // 无初始卡组：降级成「已知牌」，绝不冒充完整牌库
    const seen = buildDeckLine({
      mode: "seen",
      playerCards: [
        { cardId: "T_AOE", name: "横扫", remaining: 2, inDeckCount: 1 },
        { cardId: "T_FIRE", name: "火球术", remaining: 1, inDeckCount: 0 },
      ],
      deckTotal: 1,
      cardIdIndex: CARD_IDX,
      cardTextIndex: TEXT_IDX,
    });
    assert(seen.startsWith("【已知牌】"), `降级行前缀不符：${seen}`);
    assert(seen.includes("横扫x1") && !seen.includes("火球术"), `降级只报还在牌库里的：${seen}`);
    assert(seen.includes("无完整牌库"), "降级必须明说没有完整牌库");
    assert(
      buildDeckLine({ mode: "seen", playerCards: [{ cardId: "T_AOE", inDeckCount: 0 }] }) === "",
      "降级模式没有任何在库牌时整行省略"
    );
    console.log("  [PASS] 牌库行：关键牌优先 / 剩余 0 剔除 / 已空 / 明细缺失 / 降级已知牌");
  }

  // -------------------------------------------------------------------------
  // 4) 已交行：五类关键牌 / 衍生排除 / 无词库静默 / 两侧顺序
  // -------------------------------------------------------------------------
  {
    const line = buildPlayedLine({
      myPlayed: [
        { cardId: "T_FIRE", name: "火球术", count: 2 },
        { cardId: "T_MINION", name: "冰风雪人", count: 1 },
        { cardId: "T_CREATED", name: "发现来的解", count: 1, isCreated: true },
      ],
      oppPlayed: [
        { cardId: "T_HEAL", name: "治疗之触", count: 1, isCreated: false },
        { cardId: "O_AOE", name: "烈焰风暴", count: 2, isCreated: false },
        { cardId: "O_CREATED", name: "衍生火球", count: 1, isCreated: true },
      ],
      cardIdIndex: CARD_IDX,
      cardTextIndex: TEXT_IDX,
    });
    assert(line.startsWith("【已交】我 "), `已交行前缀不符：${line}`);
    assert(line.includes("火球术x2"), `我方关键牌应带次数：${line}`);
    assert(!line.includes("冰风雪人"), "白板随从不算关键牌");
    assert(!line.includes("发现来的解") && !line.includes("衍生火球"), "衍生牌不消耗牌库，不得计入已交");
    assert(line.includes("烈焰风暴x2"), `对手关键牌应带次数：${line}`);
    assert(line.indexOf("｜敌 ") > line.indexOf("我 "), "先我后敌");

    assert(
      buildPlayedLine({ myPlayed: [{ cardId: "T_FIRE", count: 1 }], cardIdIndex: CARD_IDX }) === "",
      "没有词库就认不出关键牌，必须整行省略"
    );
    assert(
      buildPlayedLine({
        myPlayed: [{ cardId: "T_MINION", count: 1 }],
        oppPlayed: [],
        cardIdIndex: CARD_IDX,
        cardTextIndex: TEXT_IDX,
      }) === "",
      "两侧都没有关键牌时整行省略"
    );

    // 每侧上限
    const many = [];
    for (let i = 0; i < MAX_PLAYED_NAMES + 3; i++) {
      many.push({ cardId: `K_${i}`, name: `解${i}`, count: 1, numericCost: i + 3 });
    }
    const idx = new Map(many.map((c) => [c.cardId, { name: c.name, cost: c.numericCost, type: "S" }]));
    const txt = new Map(many.map((c) => [c.cardId, "造成3点伤害。"]));
    const capped = buildPlayedLine({ myPlayed: many, oppPlayed: [], cardIdIndex: idx, cardTextIndex: txt });
    assert(
      capped.split(" ").length === MAX_PLAYED_NAMES + 1,
      `每侧最多 ${MAX_PLAYED_NAMES} 张，实际 ${capped}`
    );
    console.log("  [PASS] 已交行：五类关键牌 / 衍生排除 / 无词库静默 / 两侧上限");
  }

  // -------------------------------------------------------------------------
  // 5) 组合与长度：单行 ≤ 95 字，空数据一个字都不加
  // -------------------------------------------------------------------------
  {
    const text = buildLedgerLines({
      mode: "deck",
      playerCards: [
        { cardId: "T_AOE", name: "横扫", remaining: 2, numericCost: 4 },
        { cardId: "T_FIRE", name: "火球术", remaining: 1, numericCost: 4 },
      ],
      deckTotal: 3,
      myPlayed: [{ cardId: "T_FIRE", name: "火球术", count: 1 }],
      oppPlayed: [{ cardId: "O_AOE", name: "烈焰风暴", count: 1 }],
      cardIdIndex: CARD_IDX,
      cardTextIndex: TEXT_IDX,
    });
    assert(text.text.split("\n").length === 2, "有数据时应是两行");
    assert(text.deck.length <= MAX_LINE_CHARS && text.played.length <= MAX_LINE_CHARS, "单行不得超 95 字");

    const longNames = new Map(
      Array.from({ length: 12 }, (_, i) => [`LONG_${i}`, { name: `名字特别特别长的卡牌${i}`, cost: 3, type: "S" }])
    );
    const longText = new Map(Array.from({ length: 12 }, (_, i) => [`LONG_${i}`, "造成3点伤害。"]));
    const long = buildLedgerLines({
      mode: "deck",
      playerCards: Array.from({ length: 12 }, (_, i) => ({
        cardId: `LONG_${i}`,
        name: `名字特别特别长的卡牌${i}`,
        remaining: 1,
        numericCost: 3,
      })),
      deckTotal: 12,
      cardIdIndex: longNames,
      cardTextIndex: longText,
    });
    assert(long.deck.length <= MAX_LINE_CHARS, `长牌名必须截断，实际 ${long.deck.length} 字`);

    assert(buildLedgerLines({}).text === "", "无数据必须返回空串");
    assert(emptyLedgerLines().text === "" && emptyLedgerLines().deck === "", "空形状应稳定");
    assert(isKeyCard("T_AOE", CARD_IDX, TEXT_IDX) === true, "横扫应判为关键牌");
    assert(isKeyCard("T_MINION", CARD_IDX, TEXT_IDX) === false, "白板随从不该判为关键牌");
    assert(isKeyCard("T_AOE", CARD_IDX, null) === false, "没有词库时一律不认关键牌");
    console.log("  [PASS] 组合与长度：单行 ≤ 95 字 / 空数据零字数 / 关键牌判据");
  }
};
