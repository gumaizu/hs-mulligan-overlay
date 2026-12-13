"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const { assert, PowerLogParser } = require("../helpers");
const {
  sanitizeCoachOrder,
  formatCardDynamicState,
  stripCardText,
  MAX_DYNAMIC_STATE_CHARS,
  MAX_HAND_EFFECT_CHARS,
} = require("../../../src/core/coachContext");
const {
  buildCoachPrompt,
  buildHandText,
  MAX_PROMPT_CHARS,
  MAX_PROMPT_CHARS_EXTREME,
} = require("../../../src/core/aiCoach");
const { loadCardTextIndex } = require("../../../src/core/cardTextIndex");
const { buildBoardSnapshot } = require("../../../src/core/tacticalEngine");

/**
 * 18c. D38 三件事的离线断言：
 *   1) 带逗号卡名不得被拆步（拆步前用完整牌名做逗号占位保护）
 *   2) 效果文本上限 22 → 58 字、全手牌注入、`.preview/cards.latest.json` 兜底补全
 *   3) 手牌动态状态（减费 / 身材 / 词条 / 附魔）差量输出与离场清理
 * 从 18b 拆出，守住单文件 <= 20KB 红线。
 */
module.exports = async function runSection18c({ snap, tac, cardIdIndex }) {
  const dragon = "伊瑟拉，翡翠守护巨龙";
  const alts = [{ label: "A", summary: "激活后上伊瑟拉", steps: ["激活", dragon] }];
  const dragonSnap = {
    ...snap,
    me: {
      ...snap.me,
      hand: [
        { id: 901, cardId: "TEST_ACT", name: "激活", cost: 0 },
        { id: 902, cardId: "TEST_DRG", name: dragon, cost: 9 },
      ],
    },
  };
  const stepsOf = (text) => String(text || "").split(" → ");

  // 1) 箭头协议：牌名里的逗号绝不切开
  const arrowed = sanitizeCoachOrder(`激活 → ${dragon}`, {
    boardSnapshot: dragonSnap,
    alternatives: alts,
    pick: "A",
  });
  assert(
    stepsOf(arrowed).length === 2 && arrowed === `激活 → ${dragon}`,
    `带逗号卡名应严格 2 步，实际 ${JSON.stringify(arrowed)}`
  );

  // 2) 逗号兜底仍可用：模型用「，」连步骤时照样拆，但牌名内的逗号受保护
  const commaJoined = sanitizeCoachOrder(`激活，${dragon}`, {
    boardSnapshot: dragonSnap,
    alternatives: alts,
    pick: "A",
  });
  assert(
    stepsOf(commaJoined).length === 2 && commaJoined === `激活 → ${dragon}`,
    `逗号兜底应拆成 2 步且不切碎牌名，实际 ${JSON.stringify(commaJoined)}`
  );

  // 3) 逗号牌名在第一步 / 单牌手牌时都不得被切
  const nameFirst = sanitizeCoachOrder(`${dragon} → 激活`, {
    boardSnapshot: dragonSnap,
    alternatives: alts,
    pick: "A",
  });
  assert(
    stepsOf(nameFirst).length === 2 && stepsOf(nameFirst)[0] === dragon,
    `牌名在首步时不得被逗号切开，实际 ${JSON.stringify(nameFirst)}`
  );
  const soloName = sanitizeCoachOrder(dragon, {
    boardSnapshot: dragonSnap,
    alternatives: alts,
    pick: "A",
  });
  assert(soloName === dragon, `单步逗号牌名应原样保留，实际 ${JSON.stringify(soloName)}`);

  // 4) 牌名里没有逗号时，逗号兜底照旧生效（不能因为保护逻辑把兜底废掉）
  const plainSnap = {
    ...snap,
    me: {
      ...snap.me,
      hand: [
        { id: 903, cardId: "CS2_024", name: "寒冰箭", cost: 2 },
        { id: 904, cardId: "CS2_029", name: "火球术", cost: 4 },
      ],
    },
  };
  const plainComma = sanitizeCoachOrder("寒冰箭，火球术", {
    boardSnapshot: plainSnap,
    alternatives: [{ steps: ["寒冰箭"] }],
    pick: "A",
  });
  assert(
    plainComma === "寒冰箭 → 火球术",
    `无逗号牌名时逗号兜底应正常拆步，实际 ${JSON.stringify(plainComma)}`
  );

  // 5) 效果文本上限放宽到 100 字：长文本触发条件不许被腰斩
  const longRaw =
    "战吼：获得一个临时的法力水晶。如果你在本牌在你手中时消耗过4点法力值，该法力水晶变为永久获得。";
  assert(
    MAX_HAND_EFFECT_CHARS >= 90 && MAX_HAND_EFFECT_CHARS <= 120,
    `效果上限应在 90~120 之间，实际 ${MAX_HAND_EFFECT_CHARS}`
  );
  assert(
    stripCardText(longRaw) === longRaw,
    `50 字左右的效果不得被截断，实际 ${stripCardText(longRaw)}`
  );
  assert(
    stripCardText("字".repeat(200)).length === MAX_HAND_EFFECT_CHARS,
    "超长效果仍应压到上限（含省略号）"
  );
  assert(
    stripCardText("<b>战吼：</b>获得一个法力水晶。<i>（还剩{0}点！）</i>") === "战吼：获得一个法力水晶。",
    "动态计数占位（还剩{0}点）应整段剥掉，别留半截括号"
  );

  // 6) 全手牌注入：0 费回合里 9 费牌也要带效果（「先减费再打」的配合才想得出来）
  const allHand = [
    { id: 905, cardId: "TEST_LONG", name: "费伍德树人", cost: 2 },
    { id: 906, cardId: "TEST_BIG", name: "山岭巨人", cost: 9 },
  ];
  const allIdx = new Map([
    ["TEST_LONG", longRaw],
    ["TEST_BIG", "你每有一张其他手牌，本牌的法力值消耗便减少1点。"],
  ]);
  const allSnap = { ...snap, mana: { ...snap.mana, avail: 0 }, me: { ...snap.me, hand: allHand } };
  const allPrompt = buildCoachPrompt({
    boardSnapshot: allSnap,
    tactical: tac,
    cardTextIndex: allIdx,
  });
  assert(
    allPrompt.includes("费伍德树人：战吼：获得一个临时的法力水晶。"),
    `可打手牌应带完整效果，实际 ${allPrompt.split("\n").find((l) => l.includes("【手牌】"))}`
  );
  assert(
    allPrompt.includes("山岭巨人：你每有一张其他手牌"),
    `0 费回合 9 费手牌也应注入效果（D38 放宽），实际 ${allPrompt.split("\n").find((l) => l.includes("【手牌】"))}`
  );

  // 7) Prompt 超长时才按「先砍高费不可打牌的效果」逐级压缩
  //    真实牌池里 10 张手牌 × 58 字效果约 1500 字，还没到 1600；这里把索引里的效果
  //    故意写长（模拟以后放宽字数上限），专门验证阶梯本身：能砍、只砍该砍的、砍完达标。
  const manyHand = [];
  const manyIdx = new Map();
  for (let i = 0; i < 10; i++) {
    const cost = i === 0 ? 1 : 9;
    const cardId = `TEST_MANY_${i}`;
    manyHand.push({ id: 910 + i, cardId, name: `测试牌${i}号`, cost });
    manyIdx.set(cardId, `第${i}张测试牌的超长效果文本，`.repeat(24));
  }
  const manySnap = { ...snap, mana: { ...snap.mana, avail: 1 }, me: { ...snap.me, hand: manyHand } };
  const manyPrompt = buildCoachPrompt({ boardSnapshot: manySnap, tactical: tac, cardTextIndex: manyIdx });
  assert(MAX_PROMPT_CHARS < MAX_PROMPT_CHARS_EXTREME, "常规上限必须低于极端上限");
  assert(
    manyPrompt.length <= MAX_PROMPT_CHARS_EXTREME,
    `压缩后 Prompt 不得超过极端上限 ${MAX_PROMPT_CHARS_EXTREME}，实际 ${manyPrompt.length}`
  );
  const manyHandLine = manyPrompt.split("\n").find((l) => l.includes("【手牌】")) || "";
  assert(
    manyHandLine.includes("测试牌0号："),
    `压缩必须先砍高费不可打牌的效果，1 费可打的牌要保住效果，实际 ${manyHandLine.slice(0, 120)}`
  );
  assert(
    !manyHandLine.includes("测试牌9号："),
    `压缩后 9 费打不起的牌效果应被砍掉，实际 ${manyHandLine.slice(0, 120)}`
  );

  // 效果降级三档的行为本身（all / playable / none）
  const modeHand = [
    { id: 920, cardId: "TEST_MANY_0", name: "测试牌0号", cost: 1 },
    { id: 921, cardId: "TEST_MANY_9", name: "测试牌9号", cost: 9 },
  ];
  const modeAll = buildHandText(modeHand, manyIdx, 1, "all");
  const modePlayable = buildHandText(modeHand, manyIdx, 1, "playable");
  const modeNone = buildHandText(modeHand, manyIdx, 1, "none");
  assert(modeAll.includes("测试牌0号：") && modeAll.includes("测试牌9号："), "all 档两张都要有效果");
  assert(
    modePlayable.includes("测试牌0号：") && !modePlayable.includes("测试牌9号："),
    `playable 档只留打得起的效果，实际 ${modePlayable}`
  );
  assert(!modeNone.includes("："), `none 档不得留任何效果，实际 ${modeNone}`);

  // 8) `.preview/cards.latest.json` 兜底补全：主源没有的卡（新版本）也能拿到效果与身材
  //    D58 反转了优先级：官方 .preview 压过旧 payload card_texts.js，这里同步改口径。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-mulligan-d38-"));
  try {
    fs.writeFileSync(
      path.join(dir, "card_texts.js"),
      'window.CARD_TEXTS = {"CS2_024":["寒冰箭",2,"旧 payload 文本。"],"LEGACY_ONLY":["仅旧源",1,"旧源独有。"]};',
      "utf8"
    );
    fs.mkdirSync(path.join(dir, ".preview"));
    fs.writeFileSync(
      path.join(dir, ".preview", "cards.latest.json"),
      JSON.stringify([
        { id: "CS2_024", name: "寒冰箭", cost: 2, text: "对一个角色造成$3点伤害。" },
        {
          id: "CATA_131",
          name: "费伍德树人",
          cost: 2,
          attack: 2,
          health: 2,
          text: "<b>战吼：</b>获得一个临时的法力水晶。<i>（还剩{0}点！）</i>@第二段状态",
        },
      ]),
      "utf8"
    );
    const idx = loadCardTextIndex({ dirs: [dir] });
    assert(idx.map.get("CS2_024") === "对一个角色造成3点伤害。", "官方 .preview 必须压过旧 payload");
    assert(idx.map.get("LEGACY_ONLY") === "旧源独有。", "旧 payload 仍要补官方没有的卡");
    assert(
      idx.map.get("CATA_131") === "战吼：获得一个临时的法力水晶。",
      `兜底源应补全新卡效果，实际 ${idx.map.get("CATA_131")}`
    );
    assert(idx.previewPath && idx.previewPath.includes("cards.latest.json"), "应记录兜底源路径");
    const stat = idx.baseStats.get("CATA_131");
    assert(stat && stat.atk === 2 && stat.hp === 2, `兜底源应给出印刷身材，实际 ${JSON.stringify(stat)}`);

    // 注意：目录探测会往父级找 `.preview`（真实布局是 deploy/output → 仓库根），
    // 所以「两源都缺」必须用一个连父级都没有 .preview 的独立路径。
    const missing = loadCardTextIndex({ dirs: [path.join(os.tmpdir(), "hs-mulligan-d38-missing")] });
    assert(
      missing.size === 0 && missing.previewPath === null && missing.baseStats.size === 0,
      `两源都缺时必须静默降级成空索引，实际 size=${missing.size} preview=${missing.previewPath}`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 9) 动态状态差量：减费 / 身材 / 词条 / 附魔，无变化零额外字符
  assert(
    formatCardDynamicState({ cost: 2 }, { cost: 4 }) === "2费(原4费)",
    `减费应只报差量，实际 ${JSON.stringify(formatCardDynamicState({ cost: 2 }, { cost: 4 }))}`
  );
  assert(
    formatCardDynamicState({ atk: 5, hp: 6 }, { atk: 3, hp: 4 }) === "5/6(原3/4)",
    "身材被 Buff 时应报差量"
  );
  assert(
    formatCardDynamicState({ taunt: true, divineShield: true }, {}) === "[嘲讽/圣盾]",
    "词条应按展示顺序输出"
  );
  assert(formatCardDynamicState({ cost: 2 }, { cost: 2 }) === "", "无变化必须零额外字符");
  assert(formatCardDynamicState({}, null) === "", "没有基础值时不输出任何东西");
  const enchTxt = formatCardDynamicState(
    { cost: 3, enchantments: [{ cardId: "X", name: "黑暗之赐" }] },
    { cost: 3 },
    () => "使一个随从获得+2/+2"
  );
  assert(enchTxt.startsWith("[强化:黑暗之赐"), `附魔应显示名字，实际 ${JSON.stringify(enchTxt)}`);
  assert(
    enchTxt.length <= MAX_DYNAMIC_STATE_CHARS,
    `动态状态整体不得超过 ${MAX_DYNAMIC_STATE_CHARS} 字，实际 ${enchTxt.length}`
  );
  // 附魔解析不出中文名（附魔 cardId 通常不在卡池里）时只留「强化」，别把牌号塞进 Prompt
  assert(
    formatCardDynamicState({ enchantments: [{ cardId: "END_007e1", name: "END_007e1" }] }, {}) === "[强化]",
    "无中文名的附魔应退化成「[强化]」"
  );

  // 10) 日志级：附魔挂到手牌、附魔不被当成手牌、离场后不留残影
  {
    const parser = new PowerLogParser();
    const P = "D 12:00:00.0000000 GameState.DebugPrintPower() - ";
    const lines = [
      `${P}CREATE_GAME`,
      `${P}    GameEntity EntityID=1`,
      `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
      `${P}        tag=HERO_ENTITY value=4`,
      `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]`,
      `${P}        tag=HERO_ENTITY value=5`,
      `${P}FULL_ENTITY - Creating ID=4 CardID=HERO_08`,
      `${P}    tag=CONTROLLER value=1`,
      `${P}    tag=CARDTYPE value=HERO`,
      `${P}    tag=HEALTH value=30`,
      `${P}    tag=ZONE value=PLAY`,
      `${P}FULL_ENTITY - Creating ID=5 CardID=HERO_05`,
      `${P}    tag=CONTROLLER value=2`,
      `${P}    tag=CARDTYPE value=HERO`,
      `${P}    tag=HEALTH value=30`,
      `${P}    tag=ZONE value=PLAY`,
      `${P}FULL_ENTITY - Creating ID=20 CardID=CS2_124`,
      `${P}    tag=CONTROLLER value=1`,
      `${P}    tag=CARDTYPE value=MINION`,
      `${P}    tag=COST value=3`,
      `${P}    tag=ATK value=5`,
      `${P}    tag=HEALTH value=2`,
      `${P}    tag=ZONE value=HAND`,
      `${P}    tag=ZONE_POSITION value=1`,
      `${P}FULL_ENTITY - Creating ID=100 CardID=END_007e1`,
      `${P}    tag=CONTROLLER value=1`,
      `${P}    tag=CARDTYPE value=ENCHANTMENT`,
      `${P}    tag=ATTACHED value=20`,
      `${P}    tag=ZONE value=HAND`,
      `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY`,
      `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=3`,
      `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1`,
    ];
    for (const line of lines) parser.feedLine(line);
    parser.localPlayerId = 1;
    // 这份夹具只关心手牌附魔，不走完整换牌流程，直接把阶段钉在 IN_GAME
    parser.phase = "IN_GAME";

    const bs = parser.getBoardState();
    assert(bs.active === true, "夹具应处于激活盘面");
    assert(bs.friendlyHand.length === 1, `附魔不得被当成手牌，实际 ${bs.friendlyHand.length} 张`);
    const handEntity = bs.friendlyHand[0];
    assert(
      Array.isArray(handEntity.enchantments) &&
        handEntity.enchantments.length === 1 &&
        handEntity.enchantments[0].cardId === "END_007e1",
      `手牌应挂上附魔，实际 ${JSON.stringify(handEntity.enchantments)}`
    );

    const idx = new Map(cardIdIndex || []);
    idx.set("CS2_124", { cardId: "CS2_124", name: "狼骑兵", cost: 3, type: "MINION", atk: 3, hp: 1 });
    idx.set("END_007e1", { cardId: "END_007e1", name: "黑暗之赐", cost: 0, type: "ENCHANTMENT" });
    const card = buildBoardSnapshot(bs, { cardIdIndex: idx }).me.hand[0];
    assert(card.atk === 5 && card.hp === 2, `手牌应带实时身材，实际 ${card.atk}/${card.hp}`);
    assert(
      card.base && card.base.atk === 3 && card.base.hp === 1 && card.base.cost === 3,
      `手牌应带印刷基础值，实际 ${JSON.stringify(card.base)}`
    );
    assert(
      card.enchantments && card.enchantments[0].name === "黑暗之赐",
      `附魔应解析出中文名，实际 ${JSON.stringify(card.enchantments)}`
    );
    assert(
      formatCardDynamicState(card, card.base) === "5/2(原3/1) [强化:黑暗之赐]",
      `快照差量应完整，实际 ${JSON.stringify(formatCardDynamicState(card, card.base))}`
    );

    // 打出后离场：快照重建，附魔不留残影
    parser.feedLine(`${P}TAG_CHANGE Entity=[entityName=狼骑兵 id=20 zone=HAND zonePos=1 cardId=CS2_124 player=1] tag=ZONE value=PLAY`);
    const after = parser.getBoardState();
    assert(
      after.friendlyHand.length === 0,
      `牌打出后手牌应为空，实际 ${after.friendlyHand.length} 张`
    );
    assert(
      JSON.stringify(after).indexOf("END_007e1") === -1,
      "牌离场后附魔不得残留在手牌快照里"
    );
  }

  console.log("[18c] 通过!");
};
