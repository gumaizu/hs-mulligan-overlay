"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { assert } = require("../helpers");

const {
  loadPlaybooks,
  resolvePlaybookHints,
  MAX_HINTS_CHARS,
  MAX_DISCOVER_CHARS,
} = require("../../../src/core/deckPlaybook");
const { buildCoachPrompt, NORMAL_PROMPT_BUDGET } = require("../../../src/core/aiCoach");
const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../../src/core/discoverCoach");
const { createPlaybookHint } = require("../../../src/main/playbookHint");

/**
 * 32. D59 卡组高手攻略卡（Playbook）按需注入。
 *
 * 核心是「少而准」：按卡组名/原型 + 职业命中后，最多取 2 条
 * （配合锁 > 对阵 > 核心赢法），整行 <= 90 字；发现三选一只吃一句 <= 35 字的赢法。
 * 这一段钉的是匹配与预算，不评价攻略内容本身写得好不好。
 */

const PB = {
  id: "test-druid",
  class: "DRUID",
  keywords: ["月光", "超凡"],
  winCondition: "用法术伤害与皎洁月光滚雪球，靠高质量随从收场",
  comboLocks: [
    { cards: ["皎洁月光", "TLC_100t12"], tip: "留给伤害或解场法术，不空打" },
    { cards: ["激活"], tip: "激活只留给跳费，别空打" },
  ],
  matchups: {
    DRUID: "内战先清对面场面再展开",
    HUNTER: "前期挡住抢血，优先解场与站场",
    DEFAULT: "按费用曲线站场，胜负手留给核心法术",
  },
};

function ctx(overrides = {}) {
  return Object.assign(
    {
      deckName: "月光德",
      deckArchetype: "超凡德",
      deckClass: "德鲁伊",
      hand: [],
      oppClass: "",
      oppArchetype: "萨满",
      mode: "play",
    },
    overrides
  );
}

// ---------- ① 文件加载：缺文件 / 坏 JSON 都安全回退 ----------

function withTemp(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-mulligan-d59-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testLoad() {
  withTemp(
    {
      "ok.json": JSON.stringify({ playbooks: [PB, null, 7] }),
      "bad.json": "{ this is not json",
      "array.json": JSON.stringify([PB]),
    },
    (dir) => {
      const ok = loadPlaybooks(path.join(dir, "ok.json"));
      assert(ok.length === 1 && ok[0].id === "test-druid", "playbooks 数组要过滤非对象项");
      assert(loadPlaybooks(path.join(dir, "array.json")).length === 1, "顶层直接是数组也能读");
      assert(loadPlaybooks(path.join(dir, "missing.json")).length === 0, "文件缺失必须回退空数组");
      assert(loadPlaybooks(path.join(dir, "bad.json")).length === 0, "JSON 损坏必须回退空数组");
      assert(loadPlaybooks("").length === 0, "空路径不能抛");
    }
  );
  assert(
    resolvePlaybookHints([], ctx()) === "" && resolvePlaybookHints(null, ctx()) === "",
    "空列表不该出任何提示"
  );
}

// ---------- ② 卡组匹配 / 未命中 ----------

function testMatch() {
  assert(resolvePlaybookHints([PB], ctx()).length > 0, "卡组名命中关键词");
  assert(
    resolvePlaybookHints([PB], ctx({ deckName: "随便", deckArchetype: "超凡德" })).length > 0,
    "原型名同样能命中"
  );
  assert(
    resolvePlaybookHints([PB], ctx({ deckName: "控制法", deckArchetype: "冰法" })) === "",
    "卡组与原型都不沾边必须回退空串"
  );
  assert(
    resolvePlaybookHints([PB], ctx({ deckName: "月光德", deckClass: "法师" })) === "",
    "关键词命中但职业不符仍不算命中"
  );
  const noKw = { ...PB, keywords: [], id: "class-only", class: "DRUID" };
  assert(resolvePlaybookHints([noKw], ctx()).length > 0, "没写关键词时允许职业唯一命中");
  assert(
    resolvePlaybookHints([{ ...noKw, keywords: [] }], ctx({ deckClass: "" })) === "",
    "职业未知且无关键词时不猜"
  );
  assert(
    resolvePlaybookHints([PB], ctx({ deckName: "德", deckArchetype: "" })) === "",
    "短名不许反向命中长关键词（避免一个字误命中整卡组）"
  );
}

// ---------- ③ 配合锁：手牌命中才触发 ----------

function testComboLock() {
  const withHand = (hand) => resolvePlaybookHints([PB], ctx({ hand }));
  const hit = withHand([{ name: "皎洁月光", cardId: "TLC_100t12" }]);
  assert(hit.startsWith("留给伤害或解场法术，不空打"), "配合锁优先级最高");
  assert(!hit.includes("激活只留给跳费"), "同一回合只取第一条配合锁");
  const miss = withHand([{ name: "寒冰箭", cardId: "CS2_024" }]);
  assert(!miss.includes("不空打"), "手里没有那张牌就不许触发配合锁");
  const prefixed = withHand([{ name: "皎洁月光", cardId: "CORE_TLC_100t12" }]);
  assert(prefixed.startsWith("留给伤害"), "CORE_ 前缀的 cardId 也要认");
  const onlyWin = { ...PB, comboLocks: [], matchups: {} };
  assert(
    resolvePlaybookHints([onlyWin], ctx({ hand: [{ name: "皎洁月光" }] })) === PB.winCondition,
    "没有配合/对阵时只剩核心赢法"
  );
}

// ---------- ④ 对阵策略：按对手职业键 ----------

function testMatchups() {
  const byEnum = resolvePlaybookHints([PB], ctx({ hand: [], oppClass: "DRUID" }));
  assert(byEnum.startsWith("内战先清对面场面再展开"), "DRUID 键命中且排第一");
  const byZh = resolvePlaybookHints([PB], ctx({ hand: [], oppClass: "猎人" }));
  assert(byZh.startsWith("前期挡住抢血，优先解场与站场"), "中文职业名也能命中 ENUM 键");
  const byArchetype = resolvePlaybookHints([PB], ctx({ hand: [], oppArchetype: "猎人-快攻" }));
  assert(byArchetype.includes("前期挡住抢血"), "没有显式职业时从原型名里找职业");
  const fallback = resolvePlaybookHints([PB], ctx({ hand: [], oppClass: "MAGE" }));
  assert(fallback.startsWith("按费用曲线站场"), "没专门写的职业落 DEFAULT");
}

// ---------- ⑤ 字数上限与发现模式 ----------

function testCaps() {
  const long = "这是一条非常非常长的攻略提示，故意写得比允许长度还要长得多，用来验证硬上限是否真的生效，不许超";
  const pb = {
    ...PB,
    comboLocks: [{ cards: ["皎洁月光"], tip: long }],
    matchups: { DEFAULT: long, DRUID: long },
    winCondition: long,
  };
  const out = resolvePlaybookHints([pb], ctx({ hand: [{ name: "皎洁月光" }] }));
  assert(out.length <= MAX_HINTS_CHARS, `出牌侧必须 <= ${MAX_HINTS_CHARS}，实际 ${out.length}`);
  assert((out.match(/；/g) || []).length <= 1, "最多两条提示（最多一个分隔符）");

  const discover = resolvePlaybookHints([PB], ctx({ mode: "discover", hand: [{ name: "皎洁月光" }] }));
  assert(discover === PB.winCondition, "发现侧只给核心赢法，不给配合锁与对阵");
  assert(discover.length <= MAX_DISCOVER_CHARS, `发现侧必须 <= ${MAX_DISCOVER_CHARS}`);
  const longDiscover = resolvePlaybookHints([pb], ctx({ mode: "discover" }));
  assert(longDiscover.length <= MAX_DISCOVER_CHARS, "发现侧超长赢法也要截断");
}

// ---------- ⑥ Prompt 注入 ----------

function makeSnap(handCount = 0, texts = null) {
  const hand = Array.from({ length: handCount }, (_, i) => ({
    id: 300 + i,
    cardId: `TEST_PB_${i}`,
    name: `测试牌${i}`,
    cost: 9,
    type: "S",
  }));
  return {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 5,
    mana: { avail: 1, max: 10, oppMax: 8 },
    me: { hp: 26, armor: 0, hand, minions: [], locations: [], handCount: handCount },
    opp: { classZh: "德鲁伊", hp: 22, armor: 0, handCount: 4, minions: [] },
  };
}

const TACTICAL = {
  hasLethal: false,
  playSuggestion: { summary: "空过", steps: ["空过"], alternatives: [] },
};

function testPrompt() {
  const hint = resolvePlaybookHints([PB], ctx({ hand: [{ name: "皎洁月光" }] }));
  const base = buildCoachPrompt({ boardSnapshot: makeSnap(), tactical: TACTICAL, deckName: "法师" });
  const withHint = buildCoachPrompt({
    boardSnapshot: makeSnap(),
    tactical: TACTICAL,
    deckName: "法师",
    playbookHint: hint,
  });
  assert(!base.includes("【卡组思路】"), "没传攻略时不出现那一行");
  assert(withHint.includes(`【卡组思路】${hint}`), "出牌侧要整行注入");
  assert(withHint.length <= NORMAL_PROMPT_BUDGET, "常规局面注入后仍守 1200 预算");
  const postureIdx = withHint.indexOf("【战术");
  const hintIdx = withHint.indexOf("【卡组思路】");
  const stepsIdx = withHint.indexOf("steps 每条一句");
  assert(postureIdx >= 0 && hintIdx > postureIdx && stepsIdx > hintIdx, "攻略行排在姿态之后、steps 规则之前");

  const discBase = buildDiscoverPrompt({
    boardSnapshot: makeSnap(),
    candidates: [{ cost: 2, name: "寒冰箭", typeLabel: "法术", effect: "造成3点伤害" }],
    deckName: "法师",
  });
  const discWith = buildDiscoverPrompt({
    boardSnapshot: makeSnap(),
    candidates: [{ cost: 2, name: "寒冰箭", typeLabel: "法术", effect: "造成3点伤害" }],
    deckName: "法师",
    playbookHint: PB.winCondition,
  });
  assert(!discBase.includes("【卡组思路】"), "发现侧无攻略时不出那一行");
  assert(discWith.includes(`【卡组思路】${PB.winCondition}`), "发现侧注入一句核心赢法");
  assert(!discWith.includes("不空打"), "发现侧不许带配合锁内容");
  assert(discWith.length <= MAX_DISCOVER_PROMPT_CHARS, "发现 Prompt 仍守 1000 字上限");
}

// ---------- ⑦ 预算守卫：超 1200 时先丢攻略，不挤掉姿态与规则 ----------

function testBudgetGuard() {
  const texts = new Map();
  for (let i = 0; i < 10; i++) {
    texts.set(
      `TEST_PB_${i}`,
      `第${i}张测试卡完整效果说明，造成3点伤害并抽一张牌，如果你的手牌里有龙则改为造成6点伤害并抽两张牌且法力值消耗减少1点`
    );
  }
  const fatSnap = makeSnap(7, texts);
  fatSnap.me.minions = Array.from({ length: 4 }, (_, i) => ({
    id: 500 + i,
    cardId: `TEST_PB_${i}`,
    name: `场上怪${i}`,
    atk: 3,
    hp: 4,
    rem: 1,
  }));
  fatSnap.opp.minions = Array.from({ length: 5 }, (_, i) => ({
    id: 600 + i,
    cardId: `TEST_PB_${i}`,
    name: `敌怪${i}`,
    atk: 3,
    hp: 4,
  }));
  const args = {
    boardSnapshot: fatSnap,
    tactical: TACTICAL,
    deckName: "法师",
    oppArchetype: "萨满",
    cardTextIndex: texts,
  };
  const fatBase = buildCoachPrompt(args);
  const hint = "留给伤害或解场法术，不空打；前期挡住抢血，优先解场与站场，别浪费费用与节奏；".repeat(6);
  assert(fatBase.length <= NORMAL_PROMPT_BUDGET, `夹具应在预算内，实际 ${fatBase.length}`);
  assert(fatBase.length + `【卡组思路】${hint}\n`.length > NORMAL_PROMPT_BUDGET, "夹具必须临界，否则测不到让位");
  const fatWith = buildCoachPrompt({ ...args, playbookHint: hint });
  assert(fatWith.length === fatBase.length, "空间不够时整行丢掉，Prompt 回到原样");
  assert(!fatWith.includes("【卡组思路】"), "丢就是真丢，不留空行");
  assert(fatWith.includes("【战术"), "姿态不能被挤掉");
  assert(fatWith.includes("steps 每条一句"), "steps 规则不能被挤掉");
}

// ---------- ⑧ 外层 resolver 装配（出牌 / 发现共用） ----------

function testResolverWiring() {
  const state = { playbooks: [PB] };
  const { resolvePlaybookHint } = createPlaybookHint({ state, resolvePlaybookHints });
  const boardSnapshot = makeSnap();
  boardSnapshot.me.hand = [{ name: "皎洁月光", cardId: "TLC_100t12" }];
  const play = resolvePlaybookHint({
    boardSnapshot,
    deckName: "月光德",
    deckClass: "德鲁伊",
    oppArchetype: "猎人-快攻",
  });
  assert(play.startsWith("留给伤害"), "外层 resolver 要把手牌/职业/对手透传下去");
  const discover = resolvePlaybookHint({
    boardSnapshot,
    deckName: "月光德",
    deckClass: "德鲁伊",
    mode: "discover",
  });
  assert(discover === PB.winCondition, "发现模式只回一句赢法");
  state.playbooks = [];
  assert(resolvePlaybookHint({ boardSnapshot, deckName: "月光德" }) === "", "没有攻略卡时静默为空");
}

module.exports = async function testDeckPlaybook() {
  console.log("\n=== 32. D59 卡组攻略卡（命中 / 配合锁 / 对阵 / 90 字 / 注入与预算）断言 ===");
  testLoad();
  testMatch();
  testComboLock();
  testMatchups();
  testCaps();
  testPrompt();
  testBudgetGuard();
  testResolverWiring();
  console.log("  [PASS] 三源回退 + 卡组命中 + 手牌配合锁 + 对阵职业 + 90/35 字硬顶 + 双 Prompt 注入与让位");
};
