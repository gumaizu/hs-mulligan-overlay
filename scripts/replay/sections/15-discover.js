"use strict";

const H = require("../helpers");
const { assert, PowerLogParser, buildCardIdIndex } = H;

/**
 * 15. 发现选牌解析 + 贴牌条槽位数据（D25）。
 *
 * 发现选牌此前在代码里完全不存在（powerParser 只认 ChoiceType=MULLIGAN），
 * 所以这一节既要覆盖「日志怎么认」，也要覆盖「认出来之后条上写什么」。
 */

const TS = "D 12:00:00.0000000";
const POWER_NOOP = `${TS} GameState.DebugPrintPower() -     tag=TURN value=5`;

function headerLine(id, type, countMin, countMax) {
  return `${TS} GameState.DebugPrintEntityChoices() - id=${id} Player=Alice TaskList= ChoiceType=${type} CountMin=${countMin} CountMax=${countMax}`;
}
function sourceLine(pid = 1) {
  return `${TS} GameState.DebugPrintEntityChoices() - Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=68 zone=SETASIDE zonePos=0 cardId= player=${pid}]`;
}
function entityLine(index, name, entityId, cardId, pid = 1) {
  return `${TS} GameState.DebugPrintEntityChoices() -   Entities[${index}]=[entityName=${name} id=${entityId} zone=SETASIDE zonePos=${index + 1} cardId=${cardId} player=${pid}]`;
}

const DISCOVER_CARDS = [
  { name: "烈焰风暴", cardId: "CS2_032" },
  { name: "火球术", cardId: "CS2_029" },
  { name: "光明之泉", cardId: "EX1_001" },
];

/** 喂一整块发现选牌（含收尾用的无关行）。 */
function feedDiscover(parser, { id = 5, cards = DISCOVER_CARDS, countMin = 1, countMax = 1 } = {}) {
  parser.feedLine(headerLine(id, "GENERIC", countMin, countMax));
  parser.feedLine(sourceLine());
  cards.forEach((c, i) => parser.feedLine(entityLine(i, c.name, 200 + i, c.cardId)));
  parser.feedLine(POWER_NOOP);
}

function newParser() {
  const parser = new PowerLogParser();
  const events = [];
  parser.on("discover:start", (s) => events.push({ type: "discover:start", state: s }));
  parser.on("discover:end", (s) => events.push({ type: "discover:end", state: s }));
  return { parser, events };
}

module.exports = async function () {
  console.log("\n=== 15. 发现选牌解析 + 贴牌条数据断言 ===");

  const {
    buildMulliganSlots,
    buildDiscoverSlots,
    buildStripData,
    formatImpact,
    impactTone,
    DISCOVER_COUNT,
  } = require("../../../src/core/slotAdvisor");

  // 15A: GENERIC + 三选一 + CountMax=1 → 出条，三张按日志顺序
  {
    const { parser, events } = newParser();
    feedDiscover(parser);
    assert.strictEqual(events.length, 1, "应恰好触发一次 discover:start");
    assert.strictEqual(events[0].type, "discover:start");
    assert.deepStrictEqual(
      events[0].state.discoverCards.map((c) => c.cardId),
      ["CS2_032", "CS2_029", "EX1_001"]
    );
    assert.strictEqual(events[0].state.discoverChoiceId, 5);
    // getState 也要带出去，主进程靠它取数据
    assert.strictEqual(parser.getState().discoverCards.length, 3);
    assert.strictEqual(parser.getState().discoverCards[0].entityName, "烈焰风暴");
  }

  // 15B: 选完之后 SendChoices(GENERIC) 收尾，状态清空
  {
    const { parser, events } = newParser();
    feedDiscover(parser);
    parser.feedLine(`${TS} GameState.SendChoices() - id=5 ChoiceType=GENERIC`);
    const ends = events.filter((e) => e.type === "discover:end");
    assert.strictEqual(ends.length, 1, "SendChoices 应收尾一次");
    assert.strictEqual(ends[0].state.reason, "SendChoices");
    assert.strictEqual(parser.getState().discoverCards.length, 0);
    // 已经收尾后再来一条 SendChoices 不能再发事件
    parser.feedLine(`${TS} GameState.SendChoices() - id=5 ChoiceType=GENERIC`);
    assert.strictEqual(events.filter((e) => e.type === "discover:end").length, 1);
  }

  // 15C: 选项数不是 3（二选一 / 四选一）一律不出条 —— 槽位坐标是量出来的固定位置
  {
    for (const cards of [DISCOVER_CARDS.slice(0, 2), [...DISCOVER_CARDS, { name: "寒冰箭", cardId: "CS2_024" }]]) {
      const { parser, events } = newParser();
      feedDiscover(parser, { cards });
      assert.strictEqual(events.length, 0, `${cards.length} 选项不应出条`);
      assert.strictEqual(parser.getState().discoverCards.length, 0);
    }
  }

  // 15D: 有选项读不到 cardId → 有效选项不足 3 张，不出条（宁可不贴也不贴错位）
  {
    const { parser, events } = newParser();
    feedDiscover(parser, {
      cards: [DISCOVER_CARDS[0], DISCOVER_CARDS[1], { name: "UNKNOWN ENTITY", cardId: "" }],
    });
    assert.strictEqual(events.length, 0);
  }

  // 15E: CountMax=2 的多选不是发现，不能误触发
  {
    const { parser, events } = newParser();
    feedDiscover(parser, { countMax: 2 });
    assert.strictEqual(events.length, 0, "CountMax=2 不是三选一");
  }

  // 15F: 日志按块追加，正好断在第 3 个选项之前也要能接上
  {
    const { parser, events } = newParser();
    const head = [headerLine(7, "GENERIC", 1, 1), sourceLine(), entityLine(0, "烈焰风暴", 200, "CS2_032"), entityLine(1, "火球术", 201, "CS2_029")];
    parser.feedText(head.join("\n"));
    assert.strictEqual(events.length, 0, "只收到 2 个选项时不得提前定稿");
    assert.strictEqual(parser.getState().discoverCards.length, 0);
    // 第二批补齐第 3 个选项
    parser.feedText([entityLine(2, "光明之泉", 202, "EX1_001"), POWER_NOOP].join("\n"));
    assert.strictEqual(events.filter((e) => e.type === "discover:start").length, 1, "补齐后应出条");
    assert.strictEqual(parser.getState().discoverCards.length, 3);
  }

  // 15G: 起手槽位 —— 徽章 + 增益 + 一行参考（优先级 对位 > 留牌率 > 胜率）
  {
    const slots = buildMulliganSlots([
      {
        slot: 1,
        name: "石头护手",
        baseImpact: 3.03,
        baseWinrate: 64.91,
        keepRate: 91.2,
        verdict: { code: "strong_keep", label: "强留", tone: "strong-keep" },
        oppOverride: { direction: "keep", impact: 6.61 },
      },
      {
        slot: 2,
        name: "活体烈焰",
        baseImpact: -0.49,
        baseWinrate: 61.39,
        keepRate: 79.42,
        verdict: { code: "flex", label: "酌情", tone: "flex" },
        oppOverride: null,
      },
      { slot: 3, name: "未知牌", baseImpact: null, keepRate: null, baseWinrate: null },
    ]);

    assert.strictEqual(slots.length, 3);
    assert.deepStrictEqual(
      { badge: slots[0].badge, tone: slots[0].tone, delta: slots[0].delta, ref: slots[0].ref },
      { badge: "强留", tone: "strong-keep", delta: "+3.0%", ref: "对位留 +6.6%" }
    );
    assert.strictEqual(slots[0].deltaTone, "up");
    assert.strictEqual(slots[0].kind, "mulligan");
    assert.strictEqual(slots[1].delta, "-0.5%");
    assert.strictEqual(slots[1].deltaTone, "down");
    assert.strictEqual(slots[1].ref, "留率 79%", "没有对位数据时退回留牌率");
    assert.strictEqual(slots[2].badge, "无数据");
    assert.strictEqual(slots[2].tone, "unknown");
    assert.strictEqual(slots[2].delta, "");
    assert.strictEqual(slots[2].ref, "", "三条证据都没有就留空，不猜");
  }

  // 15H: 发现槽位 —— 费用 + AOE/类型标签 + 关键牌星标，不给结论
  {
    const cardIdIndex = buildCardIdIndex({
      9001: ["CS2_032", "烈焰风暴", 7, "S", 0, 0, 0],
      9002: ["CS2_029", "火球术", 4, "S", 0, 1, 0],
      9003: ["EX1_001", "光明之泉", 1, "M", 0, 0, 0],
    });
    const slots = buildDiscoverSlots(DISCOVER_CARDS, { cardIdIndex, focusCards: ["光明之泉"] });

    assert.strictEqual(slots.length, DISCOVER_COUNT);
    assert.deepStrictEqual(
      { cost: slots[0].cost, label: slots[0].label, aoe: slots[0].aoe, key: slots[0].key },
      { cost: "7", label: "群体 5伤", aoe: true, key: true }
    );
    assert.strictEqual(slots[1].label, "法术", "不是 AOE 就退回卡牌类型");
    assert.strictEqual(slots[1].aoe, false);
    assert.strictEqual(slots[1].key, false);
    assert.strictEqual(slots[2].label, "随从");
    assert.strictEqual(slots[2].key, true, "关注名单命中也算关键牌");
    assert.ok(!("verdict" in slots[0]), "发现槽位不得带推荐结论（D25）");

    // 索引里查不到的牌：费用留 "-"，标签留空，名字退回 cardId
    const unknown = buildDiscoverSlots([{ cardId: "ZZZ_999" }], { cardIdIndex });
    assert.strictEqual(unknown[0].cost, "-");
    assert.strictEqual(unknown[0].label, "");
    assert.strictEqual(unknown[0].name, "ZZZ_999");

    // 超过 3 张只取前 3（槽位只有 3 个）
    assert.strictEqual(buildDiscoverSlots([...DISCOVER_CARDS, ...DISCOVER_CARDS], {}).length, 3);
  }

  // 15I: 统一入口的路由与「张数对不上就不贴」
  {
    assert.strictEqual(buildStripData({}), null);
    assert.strictEqual(buildStripData({ kind: "mulligan", mulliganAdvice: { cards: [{}, {}] } }), null);
    assert.strictEqual(buildStripData({ kind: "discover", discoverCards: DISCOVER_CARDS.slice(0, 2) }), null);
    const mull = buildStripData({
      kind: "mulligan",
      mulliganAdvice: { cards: [{ slot: 1 }, { slot: 2 }, { slot: 3 }] },
    });
    assert.strictEqual(mull.kind, "mulligan");
    assert.strictEqual(mull.slots.length, 3);
    const disc = buildStripData({ kind: "discover", discoverCards: DISCOVER_CARDS });
    assert.strictEqual(disc.kind, "discover");
    assert.strictEqual(disc.slots.length, 3);
  }

  // 15J: 数值格式化边界
  {
    assert.strictEqual(formatImpact(1.234), "+1.2%");
    assert.strictEqual(formatImpact(-1.25), "-1.3%");
    assert.strictEqual(formatImpact(0), "0.0%");
    assert.strictEqual(formatImpact(null), "");
    assert.strictEqual(formatImpact("abc"), "");
    assert.strictEqual(impactTone(0.1), "up");
    assert.strictEqual(impactTone(-0.1), "down");
    assert.strictEqual(impactTone(0), "flat");
    assert.strictEqual(impactTone(null), "flat");
  }

  console.log(
    "  [PASS] 发现选牌解析（GENERIC+三选一+CountMax=1 / 块拆分续接 / 二选一与四选一不出条 / SendChoices 收尾）+ 贴牌条数据（起手徽章与参考优先级 / 发现费用与标签与星标 / 张数不匹配不贴）"
  );
};
