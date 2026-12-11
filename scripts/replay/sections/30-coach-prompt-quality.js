"use strict";

const { assert } = require("../helpers");

const {
  NORMAL_PROMPT_BUDGET,
  MAX_PROMPT_CHARS,
  buildCoachPrompt,
  formatMinionTags,
} = require("../../../src/core/aiCoach");
const {
  MAX_EFFECT_CHARS,
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
} = require("../../../src/core/discoverCoach");
const { buildMacroContextLine } = require("../../../src/core/coachContext");
const { MINION_EFFECT_CHARS, UNKNOWN_EFFECT_LABEL } = require("../../../src/core/cardLineFormat");
const { ANCHOR_TEXTS } = require("../../../src/core/habitMemory");

/**
 * 30. D57 教练 Prompt 质量：把「已有的卡牌效果」真正喂进去 + 拆掉模板复读。
 *
 * 真机症状：模型按牌名瞎编效果（「皎洁月光」硬套保命防横扫）。
 * 根因不是模型不听话，是三处喂料断了：
 *   ① 发现三选一的 `enrichDiscoverCandidates` 根本没接 `cardTextIndex`，
 *      `c.text`（choice:start 无此字段）与 `meta.text`（线上 dbf-map 无此字段）都取不到
 *      → 每个候选都退化成「通用牌」；
 *   ② 场上随从只有身材 + 词条，战吼/光环/亡语全丢；
 *   ③ 三选一 Prompt 里还复读一次「留意横扫」，示例里预置「拿寒冰箭保命」。
 * 这一节钉的就是这三条 —— 只测「喂料与去噪」，不测模型本身。
 */

// 夹具：一份小号文本索引（不读真实文件，保持可重复）
const TEXT_INDEX = new Map([
  [
    "CATA_131",
    "战吼：获得一个临时的法力水晶。如果你在本牌在你手中时消耗过4点法力值，该法力水晶变为永久获得。",
  ],
  ["DED_002", "发现你牌库中一张牌的复制。如果你在本回合中使用这张复制，则抽取本体。"],
  ["CS2_024", "对一个角色造成3点伤害，并使其冻结。"],
  ["CS2_063", "战吼：消灭一个随从。"],
]);

const CARD_INDEX = new Map([
  ["CATA_131", { name: "费伍德树人", cost: 2, type: "M" }],
  ["DED_002", { name: "月光指引", cost: 2, type: "S" }],
  ["CS2_024", { name: "寒冰箭", cost: 2, type: "S" }],
  ["CS2_063", { name: "利爪德鲁伊", cost: 3, type: "M" }],
  ["NEW_SPELL_1", { name: "皎洁月光", cost: 3, type: "S" }],
  ["NEW_MINION_1", { name: "无名新兵", cost: 2, type: "M" }],
]);

function makeSnap(overrides = {}) {
  return Object.assign(
    {
      active: true,
      isMyTurn: true,
      turn: 5,
      displayTurn: 5,
      mana: { avail: 4, max: 4, oppMax: 3 },
      me: {
        hp: 26,
        armor: 0,
        hand: [],
        minions: [],
        locations: [],
        handCount: 0,
      },
      opp: {
        classZh: "德鲁伊",
        hp: 22,
        armor: 0,
        handCount: 4,
        minions: [],
      },
    },
    overrides
  );
}

const TACTICAL = {
  hasLethal: false,
  playSuggestion: {
    summary: "寒冰箭解 3/2",
    steps: ["寒冰箭 解 3/2 利爪德鲁伊"],
    alternatives: [{ label: "A", summary: "寒冰箭解场", steps: ["寒冰箭 解 3/2"] }],
  },
};

// ---------- ① 发现候选必须拿到真实文本 ----------

function testDiscoverEffects() {
  const raw = [
    { cardId: "CATA_131", name: "费伍德树人" },
    { cardId: "DED_002", name: "月光指引" },
    { cardId: "NEW_SPELL_1", name: "皎洁月光" },
  ];
  const cands = enrichDiscoverCandidates(raw, { cardIdIndex: CARD_INDEX, cardTextIndex: TEXT_INDEX });

  assert(cands.length === 3, "三个候选都要保留");
  assert(
    cands[0].effect.startsWith("战吼：获得一个临时的法力水晶"),
    `命中索引的牌必须带真实效果，实际 ${cands[0].effect}`
  );
  assert(cands[0].effect !== "通用牌", "不许再退化成「通用牌」");
  assert(
    cands[1].effect.includes("发现你牌库中一张牌的复制"),
    `第二张也要命中，实际 ${cands[1].effect}`
  );
  for (const c of cands) {
    assert(c.effect.length <= MAX_EFFECT_CHARS, `${c.name} 效果不得超过 ${MAX_EFFECT_CHARS} 字`);
  }

  // 索引里没有 + 类型是法术（必然有效果）→ 显式标注，别让模型自由发挥
  assert(
    cands[2].effect.startsWith(UNKNOWN_EFFECT_LABEL),
    `缺文本的法术要标 ${UNKNOWN_EFFECT_LABEL}，实际 ${cands[2].effect}`
  );

  // 索引里没有 + 类型是随从（可能是白板）→ 不标注，走身材/词条兜底
  const minionCand = enrichDiscoverCandidates(
    [{ cardId: "NEW_MINION_1", name: "无名新兵" }],
    { cardIdIndex: CARD_INDEX, cardTextIndex: TEXT_INDEX }
  )[0];
  assert(
    !minionCand.effect.startsWith(UNKNOWN_EFFECT_LABEL),
    `随从缺文本不许标未知（分不清白板与新卡），实际 ${minionCand.effect}`
  );

  // 不传索引 = 退回旧行为，证明「接上 cardTextIndex」才是关键那一步
  const noIdx = enrichDiscoverCandidates(raw, { cardIdIndex: CARD_INDEX });
  assert(noIdx[0].effect === "通用牌", "不传索引时应退化为「通用牌」（旧行为可复现）");
}

// ---------- ② 发现 Prompt：无预警、示例中性、带硬规则 ----------

function testDiscoverPromptNoise() {
  const cands = enrichDiscoverCandidates(
    [
      { cardId: "CATA_131", name: "费伍德树人" },
      { cardId: "DED_002", name: "月光指引" },
      { cardId: "NEW_SPELL_1", name: "皎洁月光" },
    ],
    { cardIdIndex: CARD_INDEX, cardTextIndex: TEXT_INDEX }
  );
  const prompt = buildDiscoverPrompt({
    boardSnapshot: makeSnap(),
    candidates: cands,
    deckName: "德鲁伊",
    oppArchetype: "节奏",
    oppKeyCards: [],
    tactical: TACTICAL,
    cardTextIndex: TEXT_INDEX,
  });

  assert(prompt.includes("战吼：获得一个临时的法力水晶"), "候选效果要进 Prompt");
  assert(prompt.includes(UNKNOWN_EFFECT_LABEL), "未知效果标注要进 Prompt");
  assert(!prompt.includes("预警:"), "三选一里不许再带职业预警（否则必复读防横扫）");
  assert(!prompt.includes("横扫"), "发现侧不许出现「横扫」");
  assert(prompt.includes("这张能补伤害") && prompt.includes("这张太卡手"), "示例要中性");
  assert(!prompt.includes("保命"), "示例里不许预置「保命」");
  assert(prompt.includes("严禁自己编效果"), "必须有防编造硬规则");
  assert(prompt.length <= 1000, `发现 Prompt 仍要 <= 1000 字，实际 ${prompt.length}`);
}

// ---------- ③ 出牌 Prompt：场上随从带效果 + 预警去重 + 预算 ----------

function testCoachPromptEffects() {
  const snap = makeSnap({
    me: {
      hp: 26,
      armor: 0,
      hand: [
        { cardId: "CATA_131", name: "费伍德树人", cost: 2, type: "M" },
        { cardId: "NEW_SPELL_1", name: "皎洁月光", cost: 3, type: "S" },
        { cardId: "NEW_MINION_1", name: "无名新兵", cost: 2, type: "M" },
      ],
      handCount: 3,
      minions: [{ cardId: "CATA_131", name: "费伍德树人", atk: 3, hp: 3, taunt: true, rem: 1 }],
      locations: [],
    },
    opp: {
      classZh: "德鲁伊",
      hp: 22,
      armor: 0,
      handCount: 4,
      minions: [{ cardId: "CS2_063", name: "利爪德鲁伊", atk: 3, hp: 2 }],
    },
  });
  const prompt = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: TACTICAL,
    deckName: "德鲁伊",
    oppArchetype: "节奏",
    oppKeyCards: [],
    cardTextIndex: TEXT_INDEX,
  });
  const line = (tag) => prompt.split("\n").find((l) => l.startsWith(tag)) || "";

  // 场上随从：身材 + 词条 + 效果
  const myBoard = line("【我方场】");
  assert(myBoard.includes("费伍德树人"), "我方场要有人名");
  assert(myBoard.includes("战吼：获得一个临时的法力水晶"), `我方场要带效果，实际 ${myBoard}`);
  const oppBoard = line("【敌方场】");
  assert(oppBoard.includes("战吼：消灭一个随从"), `敌方场也要带效果，实际 ${oppBoard}`);

  // 单条随从效果 <= 30 字（不能把整段牌面塞进场面行）
  const oneMinion = formatMinionTags(
    { cardId: "CATA_131", name: "费伍德树人", atk: 3, hp: 3 },
    false,
    TEXT_INDEX
  );
  const effPart = oneMinion.slice(oneMinion.indexOf("：") + 1);
  assert(effPart.length <= MINION_EFFECT_CHARS, `随从效果要 <= ${MINION_EFFECT_CHARS} 字，实际 ${effPart.length}`);

  // 手牌：缺文本的法术标未知，随从不标
  const hand = line("【手牌】");
  assert(hand.includes("3费皎洁月光：[效果未知]"), `手牌缺卡要标未知，实际 ${hand}`);
  assert(!hand.includes("2费无名新兵：[效果未知]"), "随从缺文本不许标未知");
  assert(hand.includes("2费费伍德树人：战吼："), "手牌命中索引要带效果");

  // 预警去重：德鲁伊 4 费横扫只许出现一次
  const sweep = (prompt.match(/横扫/g) || []).length;
  assert(sweep === 1, `「横扫」只许出现 1 次（大局观让位给防关键回合），实际 ${sweep} 次`);
  assert(prompt.includes("防关键回合："), "保留更具体的防关键回合预警");
  assert(!line("【大局观】").includes("预警:"), "有防关键回合时大局观只留定位");

  // 预算
  assert(NORMAL_PROMPT_BUDGET === 1200, "D57：常规预算必须是 1200");
  assert(NORMAL_PROMPT_BUDGET < MAX_PROMPT_CHARS, "预算必须低于压缩阶梯起点");
  assert(prompt.length <= NORMAL_PROMPT_BUDGET, `常规 Prompt 要 <= ${NORMAL_PROMPT_BUDGET}，实际 ${prompt.length}`);
  assert(prompt.includes("严禁自己编效果"), "出牌侧也要有防编造硬规则");
}

// ---------- ④ 1200 预算下 D55 锚点能正常注入 ----------

function testAnchorFitsUnderNewBudget() {
  const snap = makeSnap({
    me: {
      hp: 26,
      armor: 0,
      hand: [
        { cardId: "CATA_131", name: "费伍德树人", cost: 2, type: "M" },
        { cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
      ],
      handCount: 2,
      minions: [],
      locations: [],
    },
    opp: { classZh: "德鲁伊", hp: 22, armor: 0, handCount: 4, minions: [] },
  });
  const base = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: TACTICAL,
    deckName: "德鲁伊",
    oppArchetype: "节奏",
    oppKeyCards: [],
    cardTextIndex: TEXT_INDEX,
  });
  const withAnchor = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: TACTICAL,
    deckName: "德鲁伊",
    oppArchetype: "节奏",
    oppKeyCards: [],
    cardTextIndex: TEXT_INDEX,
    habitAnchor: ANCHOR_TEXTS.DISCIPLINED_DEFEND,
  });
  assert(base.length <= NORMAL_PROMPT_BUDGET, "常规局面 base 不许超预算");
  assert(withAnchor.includes("【习惯】"), "1200 预算下锚点必须能真的注入");
  assert(withAnchor.length <= NORMAL_PROMPT_BUDGET, "注入锚点后仍不许超预算");
}

// ---------- ⑤ 大局观可单独关掉预警 ----------

function testMacroLineToggle() {
  const snap = makeSnap();
  const withWarn = buildMacroContextLine({ boardSnapshot: snap, deckName: "德鲁伊", oppArchetype: "节奏" });
  const noWarn = buildMacroContextLine({
    boardSnapshot: snap,
    deckName: "德鲁伊",
    oppArchetype: "节奏",
    includeWarning: false,
  });
  assert(withWarn.includes("预警:"), "默认要带预警");
  assert(!noWarn.includes("预警:"), "关掉后不许带预警");
  assert(noWarn.includes("定位:"), "关掉预警仍要保留定位");
}

module.exports = async function testCoachPromptQuality() {
  console.log("\n=== 30. D57 Prompt 质量（效果喂料 / 未知标注 / 预警去重 / 预算）断言 ===");
  testDiscoverEffects();
  testDiscoverPromptNoise();
  testCoachPromptEffects();
  testAnchorFitsUnderNewBudget();
  testMacroLineToggle();
  console.log("  [PASS] 发现候选带真实效果 + 缺卡标未知 + 场上随从带效果 + 发现侧无横扫 + 预警只一处 + 1200 预算可注入锚点");
};
