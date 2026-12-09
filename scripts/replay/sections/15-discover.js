"use strict";

const H = require("../helpers");
const { assert, PowerLogParser, buildCardIdIndex } = H;

/**
 * 15. 发现选牌解析 + 贴牌条槽位数据（D25）。
 *
 * 发现选牌此前在代码里完全不存在（powerParser 只认 ChoiceType=MULLIGAN），
 * 所以这一节既要覆盖「日志怎么认」，也要覆盖「认出来之后条上写什么」。
 *
 * 夹具取自 2026-12-10 00:17 那局真实 Power.log（只替换了玩家名）。合成日志曾经骗过
 * 测试：枚举写成 GENERIC、块后用 GameState 行收尾，两条都错，合成用例却全绿——
 * 所以这里坚持用真实行，并且逐行 feedLine（运行时就是这条路，flush 不参与）。
 */

const TS = "D 00:19:37.0796845";
const POWER_NOOP = `${TS} GameState.DebugPrintPower() -     tag=TURN value=5`;

/** 真实块：淹没的地图 触发的三选一（截图里那三张鱼人），00:19:37。 */
const REAL_DISCOVER = [
  `${TS} GameState.DebugPrintEntityChoices() - id=6 Player=PlayerOne#1234 TaskList=152 ChoiceType=GENERAL CountMin=1 CountMax=1`,
  `${TS} GameState.DebugPrintEntityChoices() -   Source=[entityName=淹没的地图 id=96 zone=PLAY zonePos=0 cardId=TLC_442 player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=鱼人木乃伊 id=116 zone=SETASIDE zonePos=0 cardId=CORE_ULD_723 player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=啮齿绿鳍鱼人 id=115 zone=SETASIDE zonePos=0 cardId=EDR_999 player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=鱼人猎潮者 id=114 zone=SETASIDE zonePos=0 cardId=CORE_EX1_506 player=2]`,
];

/**
 * 真实收尾：块后面跟的是这两条**非 GameState** 行，下一条 GameState 行要等玩家点完
 * （实测隔了 16 秒）——只认 GameState 行的话，条永远不显示。
 */
const REAL_DISCOVER_TAIL = [
  `${TS} ChoiceCardMgr.WaitThenShowChoices() - id=6 WAIT for taskList 152`,
  `${TS} PowerProcessor.EndCurrentTaskList() - m_currentTaskList=149`,
];

/** 真实块：亢祖 的二选一「抉择」，不是发现。 */
const REAL_CHOOSE_ONE = [
  `${TS} GameState.DebugPrintEntityChoices() - id=9 Player=PlayerOne#1234 TaskList=217 ChoiceType=GENERAL CountMin=1 CountMax=1`,
  `${TS} GameState.DebugPrintEntityChoices() -   Source=[entityName=亢祖 id=43 zone=PLAY zonePos=1 cardId=EDR_517 player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=轻柔微风 id=133 zone=SETASIDE zonePos=0 cardId=EDR_517A player=2]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=变迁之风 id=134 zone=SETASIDE zonePos=0 cardId=EDR_517B player=2]`,
  `${TS} ChoiceCardMgr.WaitThenShowChoices() - id=9 WAIT for taskList 217`,
];

/** 真实块：对手的选牌，3 个选项但一个 cardId 都没有（客户端看不到对手的选项）。 */
const REAL_OPPONENT_CHOICES = [
  `${TS} GameState.DebugPrintEntityChoices() - id=10 Player=OpponentAI TaskList=262 ChoiceType=GENERAL CountMin=1 CountMax=1`,
  `${TS} GameState.DebugPrintEntityChoices() -   Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=139 zone=SETASIDE zonePos=0 cardId= player=1]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=140 zone=SETASIDE zonePos=0 cardId= player=1]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=141 zone=SETASIDE zonePos=0 cardId= player=1]`,
  `${TS} GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=142 zone=SETASIDE zonePos=0 cardId= player=1]`,
  `${TS} ChoiceCardMgr.WaitThenShowChoices() - id=10 WAIT for taskList 262`,
];

const DISCOVER_CARDS = [
  { name: "烈焰风暴", cardId: "CS2_032" },
  { name: "火球术", cardId: "CS2_029" },
  { name: "光明之泉", cardId: "EX1_001" },
];

function newParser() {
  const parser = new PowerLogParser();
  const events = [];
  parser.on("discover:start", (s) => events.push({ type: "discover:start", state: s }));
  parser.on("discover:end", (s) => events.push({ type: "discover:end", state: s }));
  return { parser, events };
}

function feedLines(parser, lines) {
  for (const line of lines) parser.feedLine(line);
}

function headerLine(id, type, countMin, countMax) {
  return `${TS} GameState.DebugPrintEntityChoices() - id=${id} Player=PlayerOne#1234 TaskList= ChoiceType=${type} CountMin=${countMin} CountMax=${countMax}`;
}
function sourceLine(pid = 1) {
  return `${TS} GameState.DebugPrintEntityChoices() - Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=68 zone=SETASIDE zonePos=0 cardId= player=${pid}]`;
}
function entityLine(index, name, entityId, cardId, pid = 1) {
  return `${TS} GameState.DebugPrintEntityChoices() -   Entities[${index}]=[entityName=${name} id=${entityId} zone=SETASIDE zonePos=${index + 1} cardId=${cardId} player=${pid}]`;
}

/** 合成一个完整发现块（收尾用无关 GameState 行）。 */
function feedDiscover(parser, { id = 5, cards = DISCOVER_CARDS, countMin = 1, countMax = 1 } = {}) {
  parser.feedLine(headerLine(id, "GENERAL", countMin, countMax));
  parser.feedLine(sourceLine());
  cards.forEach((c, i) => parser.feedLine(entityLine(i, c.name, 200 + i, c.cardId)));
  parser.feedLine(POWER_NOOP);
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
    DISCOVER_WINRATE_MIN_N,
    DISCOVER_LOW_SAMPLE_MIN_N,
    DISCOVER_IMPACT_MIN_N,
  } = require("../../../src/core/slotAdvisor");

  // 15A: 真实脱敏日志 → 出条，三张按日志顺序（和屏幕上从左到右一致）
  {
    const { parser, events } = newParser();
    feedLines(parser, [...REAL_DISCOVER, ...REAL_DISCOVER_TAIL]);
    assert.strictEqual(events.length, 1, "应恰好触发一次 discover:start");
    assert.strictEqual(events[0].type, "discover:start");
    assert.deepStrictEqual(
      events[0].state.discoverCards.map((c) => c.cardId),
      ["CORE_ULD_723", "EDR_999", "CORE_EX1_506"]
    );
    assert.strictEqual(events[0].state.discoverChoiceId, 6);
    // getState 也要带出去，主进程靠它取数据
    assert.strictEqual(parser.getState().discoverCards.length, 3);
    assert.strictEqual(parser.getState().discoverCards[0].entityName, "鱼人木乃伊");
  }

  // 15B: 块后第一条非 GameState 行就要定稿 —— 这是真机上「条压根不出现」的根因
  {
    const { parser, events } = newParser();
    feedLines(parser, REAL_DISCOVER);
    assert.strictEqual(events.length, 0, "块内还没有收尾信号，不该提前出条");
    parser.feedLine(REAL_DISCOVER_TAIL[0]); // ChoiceCardMgr 行
    assert.strictEqual(events.length, 1, "非 GameState 行到达即定稿");
    assert.strictEqual(parser.getState().discoverCards.length, 3);
  }

  // 15C: 选完之后 SendChoices(GENERAL) 收尾，状态清空
  {
    const { parser, events } = newParser();
    feedLines(parser, [...REAL_DISCOVER, ...REAL_DISCOVER_TAIL]);
    parser.feedLine("D 00:19:53.1551968 GameState.SendChoices() - id=6 ChoiceType=GENERAL");
    const ends = events.filter((e) => e.type === "discover:end");
    assert.strictEqual(ends.length, 1, "SendChoices 应收尾一次");
    assert.strictEqual(ends[0].state.reason, "SendChoices");
    assert.strictEqual(parser.getState().discoverCards.length, 0);
    // 已经收尾后再来一条 SendChoices 不能再发事件
    parser.feedLine("D 00:19:53.1551968 GameState.SendChoices() - id=6 ChoiceType=GENERAL");
    assert.strictEqual(events.filter((e) => e.type === "discover:end").length, 1);
  }

  // 15D: 真实「抉择」是二选一，不是发现 —— 槽位坐标只量过三选一
  {
    const { parser, events } = newParser();
    feedLines(parser, REAL_CHOOSE_ONE);
    assert.strictEqual(events.length, 0, "二选一抉择不应出条");
    assert.strictEqual(parser.getState().discoverCards.length, 0);
  }

  // 15E: 真实「对手选牌」3 个选项但全无 cardId —— 既贴不了也不该贴
  {
    const { parser, events } = newParser();
    feedLines(parser, REAL_OPPONENT_CHOICES);
    assert.strictEqual(events.length, 0, "没有 cardId 的选项不能出条");
  }

  // 15F: 四选一 / CountMax=2 都不是发现
  {
    for (const opts of [
      { cards: [...DISCOVER_CARDS, { name: "寒冰箭", cardId: "CS2_024" }] },
      { countMax: 2 },
    ]) {
      const { parser, events } = newParser();
      feedDiscover(parser, opts);
      assert.strictEqual(events.length, 0, `${JSON.stringify(opts)} 不应出条`);
      assert.strictEqual(parser.getState().discoverCards.length, 0);
    }
  }

  // 15G: 日志按块追加，正好断在第 3 个选项之前也要能接上
  {
    const { parser, events } = newParser();
    parser.feedText(REAL_DISCOVER.slice(0, 4).join("\n")); // header + source + 2 选项
    assert.strictEqual(events.length, 0, "只收到 2 个选项时不得提前定稿");
    assert.strictEqual(parser.getState().discoverCards.length, 0);
    parser.feedText([REAL_DISCOVER[4], POWER_NOOP].join("\n")); // 补齐第 3 个
    assert.strictEqual(events.filter((e) => e.type === "discover:start").length, 1, "补齐后应出条");
    assert.strictEqual(parser.getState().discoverCards.length, 3);
  }

  // 15H: 起手槽位 —— 徽章 + 增益 + 一行参考（优先级 对位 > 留牌率 > 胜率）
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

  // 15I: 发现槽位 —— 费用 + AOE/类型标签 + 关键牌星标，不给结论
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

  // 15J: 统一入口的路由与「张数对不上就不贴」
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

  // 15K: 数值格式化边界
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

  // 15L: 发现牌胜率接入（D28）—— 数据来自卡组 shard 的 `发现牌胜率` 表，按样本门槛显示
  {
    assert.strictEqual(DISCOVER_WINRATE_MIN_N, 100);
    assert.strictEqual(DISCOVER_LOW_SAMPLE_MIN_N, 30);
    assert.strictEqual(DISCOVER_IMPACT_MIN_N, 300);

    const cardIdIndex = buildCardIdIndex({
      9001: ["CS2_032", "烈焰风暴", 7, "S", 0, 0, 0],
      9002: ["CS2_029", "火球术", 4, "S", 0, 1, 0],
      9003: ["EX1_001", "光明之泉", 1, "M", 0, 0, 0],
    });
    // 三张牌分别覆盖：样本充足 / 胜率够但增益不够 / 完全不在表里
    const deck = {
      发现牌胜率: [
        { 卡牌ID: "CS2_032", 卡牌名称: "烈焰风暴", 费用: 7, 发现次数: 1500, "发现胜率(%)": 56.4, "胜率增益(%)": 2.24 },
        { 卡牌ID: "CS2_029", 卡牌名称: "火球术", 费用: 4, 发现次数: 180, "发现胜率(%)": 48.6, "胜率增益(%)": -5.27 },
      ],
    };
    const slots = buildDiscoverSlots(DISCOVER_CARDS, { cardIdIndex, deck });

    assert.strictEqual(slots[0].discoverWinrate, "56%", "胜率取整，不带小数");
    assert.strictEqual(slots[0].discoverImpact, "+2.2%");
    assert.strictEqual(slots[0].discoverTone, "up");
    assert.strictEqual(slots[0].discoverGames, 1500);

    assert.strictEqual(slots[1].discoverWinrate, "49%", "180 次样本够出胜率");
    assert.strictEqual(slots[1].discoverImpact, "", "样本 <300 不出增益，避免噪声");
    assert.strictEqual(slots[1].discoverTone, "flat");

    assert.strictEqual(slots[2].discoverWinrate, "", "不在表里就留空");
    assert.strictEqual(slots[2].discoverImpact, "");
    assert.strictEqual(slots[2].discoverGames, 0);

    // 样本 <30 连胜率也不出；30~99 小样本边界详测见 16-discover-rewind.js
    const thin = buildDiscoverSlots([{ cardId: "CS2_032" }], {
      cardIdIndex,
      deck: { 发现牌胜率: [{ 卡牌ID: "CS2_032", 发现次数: 29, "发现胜率(%)": 70, "胜率增益(%)": 9 }] },
    });
    assert.strictEqual(thin[0].discoverWinrate, "");
    assert.strictEqual(thin[0].discoverImpact, "");
    assert.strictEqual(thin[0].discoverGames, 29, "样本量仍如实带上，便于排查");

    // 没有卡组 / 表里字段缺失：一律留空，不能编
    const noDeck = buildDiscoverSlots(DISCOVER_CARDS, { cardIdIndex });
    assert.ok(noDeck.every((s) => s.discoverWinrate === "" && s.discoverImpact === ""));
    const brokenRow = buildDiscoverSlots([{ cardId: "CS2_032" }], {
      deck: { 发现牌胜率: [{ 卡牌ID: "CS2_032", 发现次数: 500 }] },
    });
    assert.strictEqual(brokenRow[0].discoverWinrate, "", "胜率字段缺失时不能当 0%");
    assert.strictEqual(brokenRow[0].discoverImpact, "");

    // buildStripData 要把 deck 透传下去，否则主进程传了也白传
    const viaStrip = buildStripData({
      kind: "discover",
      discoverCards: DISCOVER_CARDS,
      cardIdIndex,
      deck,
    });
    assert.strictEqual(viaStrip.slots[0].discoverWinrate, "56%");

    // CORE_ 前缀归一化：表和日志可能用不同的印刷版本（任务法实测 14/80 行有同名不同 id）
    const coreDeck = {
      发现牌胜率: [
        { 卡牌ID: "CORE_CS2_032", 发现次数: 800, "发现胜率(%)": 52, "胜率增益(%)": 1.5 },
      ],
    };
    // 表里带 CORE_、日志不带
    const logPlain = buildDiscoverSlots([{ cardId: "CS2_032" }], { deck: coreDeck });
    assert.strictEqual(logPlain[0].discoverWinrate, "52%", "表内 CORE_ 前缀要能匹配无前缀 id");
    // 表里不带、日志带 CORE_
    const logCore = buildDiscoverSlots([{ cardId: "CORE_CS2_029" }], {
      deck: { 发现牌胜率: [{ 卡牌ID: "CS2_029", 发现次数: 500, "发现胜率(%)": 47, "胜率增益(%)": -1 }] },
    });
    assert.strictEqual(logCore[0].discoverWinrate, "47%", "日志 CORE_ 前缀要能匹配表内无前缀 id");

    // 同一张牌两种前缀都在表里：取样本大的那条，不能被小样本先入为主盖掉
    const bothForms = buildDiscoverSlots([{ cardId: "CS2_032" }], {
      deck: {
        发现牌胜率: [
          { 卡牌ID: "CORE_CS2_032", 发现次数: 120, "发现胜率(%)": 30, "胜率增益(%)": -9 },
          { 卡牌ID: "CS2_032", 发现次数: 900, "发现胜率(%)": 55, "胜率增益(%)": 3 },
        ],
      },
    });
    assert.strictEqual(bothForms[0].discoverGames, 900, "同牌双形态应取样本大的");
    assert.strictEqual(bothForms[0].discoverWinrate, "55%");

    // 归一化只剥 CORE_，不能把别的段也吃掉（否则 CS2_029 会误配 CS2_029t 之类）
    const sibling = buildDiscoverSlots([{ cardId: "CS2_029t" }], {
      deck: { 发现牌胜率: [{ 卡牌ID: "CS2_029", 发现次数: 900, "发现胜率(%)": 55, "胜率增益(%)": 3 }] },
    });
    assert.strictEqual(sibling[0].discoverWinrate, "", "不同 id 不能因为前缀相近就命中");
  }

  console.log(
    "  [PASS] 发现选牌解析（真实日志 GENERAL 块 / 非 GameState 行即时定稿 / 二选一抉择与对手块不出条 / 块拆分续接 / SendChoices 收尾）+ 贴牌条数据（起手徽章与参考优先级 / 发现费用与标签与星标 / 发现牌胜率与样本门槛 / CORE_ 前缀归一化 / 张数不匹配不贴）"
  );
};
