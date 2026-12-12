"use strict";

const { assert, encodeSyntheticDeck } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const {
  SPEED_AGGRO,
  SPEED_COMBO,
  SPEED_CONTROL,
  SPEED_TEMPO,
  speedFromText,
  collectDeckCards,
  buildDeckProfile,
} = require("../../../src/core/deckProfile");
const {
  ROLE_AGGRESSOR,
  ROLE_DEFENDER,
  ROLE_EVEN,
  deriveBeatdown,
  buildBeatdownLine,
  estimateBurn,
} = require("../../../src/core/tacticalPosture");

/**
 * 40. D75 零手写卡组画像 + 攻防定位（Who's the Beatdown）。
 *
 *   ① 曲线优先从卡组代码 + dbf 映射算；缺代码/缺映射退回 `先后手留牌`；
 *   ② 四档速度标签：低费高占比 → 快攻、高费高占比 → 控制、原型信号 → 组合技、其余节奏；
 *   ③ Top 核心牌按「高贡献 > 高费终结 > 引擎」自动排，playbooks 只做可选覆盖；
 *   ④ 攻防定位综合速度矩阵 + 血量/场面/手牌差，分差不到 ±2 一律均势；
 *   ⑤ 顺手钉住 D75 修掉的 `estimateBurn` 字符串词库兼容。
 */

const minion = (id, name, atk, health) => ({ id, entityName: name, atk, health });

function mkBs({
  myHp = 30,
  oppHp = 30,
  minions = [],
  oppMinions = [],
  hand = [],
  mana = 5,
  isMyTurn = true,
  active = true,
} = {}) {
  return {
    active,
    phase: active ? "IN_GAME" : "IDLE",
    turn: 6,
    displayTurn: 6,
    isMyTurn,
    availableMana: mana,
    resources: mana,
    friendlyMinions: minions,
    friendlyHand: hand,
    friendlyHero: { health: myHp, damage: 0, armor: 0, atk: 0 },
    opponentMinions: oppMinions,
    opponentHero: { health: oppHp, damage: 0, armor: 0 },
  };
}

const snapOf = (bs) => buildBoardSnapshot(bs, { cardIdIndex: null });

function mkDbfIndex(rows) {
  const map = new Map();
  for (const [dbfId, cardId, name, cost] of rows) {
    map.set(dbfId, { dbfId, cardId, name, cost, type: cost <= 2 ? "M" : "S" });
  }
  return map;
}

// 30 张：20 张 ≤2 费、8 张 3~4 费、2 张 6 费 → 平均 2.4，快攻曲线。
const AGGRO_ROWS = [
  [1001, "TST_A01", "一费甲", 1, 2],
  [1002, "TST_A02", "一费乙", 1, 2],
  [1003, "TST_A03", "二费甲", 2, 2],
  [1004, "TST_A04", "二费乙", 2, 2],
  [1005, "TST_A05", "二费丙", 2, 2],
  [1006, "TST_A06", "一费丙", 1, 2],
  [1007, "TST_A07", "二费丁", 2, 2],
  [1008, "TST_A08", "一费丁", 1, 2],
  [1009, "TST_A09", "二费戊", 2, 2],
  [1010, "TST_A10", "二费己", 2, 2],
  [1011, "TST_A11", "三费甲", 3, 2],
  [1012, "TST_A12", "三费乙", 3, 2],
  [1013, "TST_A13", "四费甲", 4, 2],
  [1014, "TST_A14", "四费乙", 4, 2],
  [1015, "TST_A15", "六费甲", 6, 2],
];

// 30 张：6 张 ≤2 费、10 张 3~4 费、14 张 ≥6 费 → 平均 4.73，控制曲线。
const CONTROL_ROWS = [
  [2001, "TST_C01", "一费甲", 1, 2],
  [2002, "TST_C02", "二费甲", 2, 4],
  [2003, "TST_C03", "三费甲", 3, 4],
  [2004, "TST_C04", "四费甲", 4, 6],
  [2005, "TST_C05", "六费甲", 6, 8],
  [2006, "TST_C06", "八费甲", 8, 6],
];

function deckOf({ rows, code = true, archetype = "自定义", archetypeEn = "custom", stats = null }) {
  const dbfIndex = mkDbfIndex(rows);
  const cardsMap = new Map(rows.map(([dbfId, , , , count]) => [dbfId, count]));
  const deck = {
    职业: "法师",
    卡组原型: archetype,
    卡组原型英文: archetypeEn,
    "总胜率(%)": 55.5,
    卡组代码: code ? encodeSyntheticDeck({ cardsMap }) : "",
  };
  if (stats) {
    deck["先后手留牌"] = {
      先手: { 卡牌列表: stats },
      后手: { 卡牌列表: stats },
    };
  }
  return { deck, dbfIndex };
}

module.exports = async function runSection40() {
  console.log("\n=== 40. D75 卡组画像 + 攻防定位断言 ===");

  // -------------------------------------------------------------------------
  // 1) 卡组代码 + dbf 映射 → 曲线 → 快攻
  // -------------------------------------------------------------------------
  {
    const { deck, dbfIndex } = deckOf({
      rows: AGGRO_ROWS,
      archetype: "快攻猎",
      archetypeEn: "face-hunter",
    });
    const cards = collectDeckCards(deck, { dbfIdIndex: dbfIndex });
    assert(cards.length === 15, `应解出 15 种牌，实际 ${cards.length}`);
    assert(
      cards.reduce((s, c) => s + c.count, 0) === 30,
      "卡组代码应还原 30 张（含重复张数）"
    );

    const profile = buildDeckProfile({ deck, dbfIdIndex: dbfIndex });
    assert(profile.totalCards === 30, `总张数应为 30，实际 ${profile.totalCards}`);
    assert(profile.avgCost === 2.4, `平均费用应为 2.4，实际 ${profile.avgCost}`);
    assert(profile.cheapRatio === 0.667, `≤2 费占比应为 0.667，实际 ${profile.cheapRatio}`);
    assert(profile.speed === SPEED_AGGRO, `快攻曲线应判 aggro，实际 ${profile.speed}`);
    assert(profile.speedSource === "curve", `速度来源应为 curve，实际 ${profile.speedSource}`);
    assert(profile.speedLabel === "快攻", `标签应为「快攻」，实际 ${profile.speedLabel}`);
    assert(profile.curve[0] === 0, "0 费档应为空");
    assert(profile.curve[1] === 8, `1 费档应为 8，实际 ${profile.curve[1]}`);
    assert(profile.curve[7] === 0, "7+ 档应为空");
  }

  // -------------------------------------------------------------------------
  // 2) 缺卡组代码 → 退回先后手留牌（仍是同一份曲线口径）
  // -------------------------------------------------------------------------
  {
    const stats = [1, 1, 1, 2, 2, 2, 3, 3, 4, 6].map((cost, i) => ({
      卡牌ID: `TST_F0${i}`,
      卡牌名称: `留牌样本${i}`,
      费用: cost,
      留牌率: 60,
      起手胜率增益: 0,
    }));
    const deck = { 职业: "法师", 卡组原型: "样本法", 先后手留牌: { 先手: { 卡牌列表: stats }, 后手: { 卡牌列表: stats } } };
    const profile = buildDeckProfile({ deck });
    assert(profile.totalCards === 10, `去重后应为 10 张，实际 ${profile.totalCards}`);
    assert(profile.avgCost === 2.5, `平均费用应为 2.5，实际 ${profile.avgCost}`);
    assert(profile.speed === SPEED_AGGRO, `留牌回退也应判快攻，实际 ${profile.speed}`);
  }

  // -------------------------------------------------------------------------
  // 3) 高费曲线 → 控制；原型信号 → 组合技
  // -------------------------------------------------------------------------
  {
    const { deck, dbfIndex } = deckOf({ rows: CONTROL_ROWS, archetype: "控制法" });
    const profile = buildDeckProfile({ deck, dbfIdIndex: dbfIndex });
    assert(profile.avgCost === 4.73, `控制平均费用应为 4.73，实际 ${profile.avgCost}`);
    assert(profile.highRatio === 0.467, `6+ 费占比应为 0.467，实际 ${profile.highRatio}`);
    assert(profile.speed === SPEED_CONTROL, `高费曲线应判控制，实际 ${profile.speed}`);
  }
  {
    const stats = [2, 3, 3, 4, 4, 4, 5, 5, 6, 7].map((cost, i) => ({
      卡牌ID: `TST_M0${i}`,
      卡牌名称: `任务样本${i}`,
      费用: cost,
    }));
    const deck = { 职业: "法师", 卡组原型: "任务法", 先后手留牌: { 先手: { 卡牌列表: stats } } };
    const profile = buildDeckProfile({ deck });
    assert(profile.speed === SPEED_COMBO, `任务原型应判组合技，实际 ${profile.speed}`);
    assert(profile.speedSource === "name", `速度来源应为 name，实际 ${profile.speedSource}`);
    assert(speedFromText("快攻猎") === SPEED_AGGRO, "speedFromText 应识别快攻");
    assert(speedFromText("防战") === SPEED_CONTROL, "speedFromText 应识别控制");
    assert(speedFromText("尤格战") === "", "无信号应返回空串，交给调用方兜底");
  }

  // -------------------------------------------------------------------------
  // 4) Top 核心牌：高贡献 > 高费终结 > 引擎；playbook 只做覆盖
  // -------------------------------------------------------------------------
  {
    const stats = [
      { 卡牌ID: "TST_TOP_A", 卡牌名称: "巨型终结者", 费用: 9 },
      { 卡牌ID: "TST_TOP_B", 卡牌名称: "过牌引擎", 费用: 2, "起手胜率增益(%)": 5 },
      { 卡牌ID: "TST_TOP_C", 卡牌名称: "伤害法术", 费用: 5, "起手胜率增益(%)": -1 },
    ];
    const deck = { 职业: "法师", 卡组原型: "样本法", 先后手留牌: { 先手: { 卡牌列表: stats } } };
    const texts = new Map([
      ["TST_TOP_B", "战吼：抽一张牌。"],
      ["TST_TOP_C", "造成6点伤害。"],
    ]);
    const profile = buildDeckProfile({ deck, cardTextIndex: texts });
    assert(profile.topCards.length === 2, `应有 2 张核心牌，实际 ${profile.topCards.length}`);
    assert(profile.topCards[0].name === "过牌引擎", `首位应为高贡献引擎，实际 ${profile.topCards[0].name}`);
    assert(profile.topCards[0].reason === "高贡献", `理由应为高贡献，实际 ${profile.topCards[0].reason}`);
    assert(profile.topCards[1].name === "巨型终结者", "次位应为高费终结");
    assert(profile.topCards[1].reason === "终结", `理由应为终结，实际 ${profile.topCards[1].reason}`);

    const overridden = buildDeckProfile({
      deck,
      cardTextIndex: texts,
      playbook: { speed: "control", coreCards: ["巨型终结者"] },
    });
    assert(overridden.speed === SPEED_CONTROL, "playbook.speed 应覆盖自动判定");
    assert(overridden.speedSource === "playbook", "覆盖时来源应为 playbook");
    assert(overridden.topCards[0].name === "巨型终结者", "coreCards 应顶到首位");
    assert(overridden.topCards[0].reason === "攻略指定", "覆盖牌理由应为攻略指定");
  }

  // -------------------------------------------------------------------------
  // 5) 空卡组 → null；不手写配置也能跑
  // -------------------------------------------------------------------------
  {
    assert(buildDeckProfile({ deck: null }) === null, "空卡组应返回 null");
    const bare = buildDeckProfile({ deck: { 卡组原型: "尤格战" } });
    assert(bare && bare.speed === SPEED_TEMPO, "无数据时兜底节奏");
    assert(bare.speedSource === "default", "无数据且无信号应为 default");
  }

  // -------------------------------------------------------------------------
  // 6) 攻防定位：速度矩阵 + 血量/场面/手牌差
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ minions: [minion(1, "快攻怪", 5, 5)] }));
    const aggro = deriveBeatdown({
      boardSnapshot: snap,
      mySpeed: SPEED_AGGRO,
      oppSpeed: SPEED_CONTROL,
      myHandCount: 4,
      oppHandCount: 4,
    });
    assert(aggro.role === ROLE_AGGRESSOR, `快攻打控制应为进攻方，实际 ${aggro.role}`);
    assert(
      buildBeatdownLine(aggro) === "【定位】我方进攻方，优先抢节奏施压",
      `定调文案不符：${buildBeatdownLine(aggro)}`
    );

    const pressed = snapOf(mkBs({ oppMinions: [minion(2, "大怪", 6, 6)] }));
    const defender = deriveBeatdown({
      boardSnapshot: pressed,
      mySpeed: SPEED_CONTROL,
      oppSpeed: SPEED_AGGRO,
      myHandCount: 4,
      oppHandCount: 4,
    });
    assert(defender.role === ROLE_DEFENDER, `控制打快攻应为防守方，实际 ${defender.role}`);
    assert(
      buildBeatdownLine(defender) === "【定位】我方防守方，优先保血控场",
      `定调文案不符：${buildBeatdownLine(defender)}`
    );

    const even = deriveBeatdown({
      boardSnapshot: snapOf(mkBs()),
      mySpeed: SPEED_TEMPO,
      oppSpeed: SPEED_TEMPO,
      myHandCount: 4,
      oppHandCount: 4,
    });
    assert(even.role === ROLE_EVEN, `同速同场面应为均势，实际 ${even.role}`);
    assert(buildBeatdownLine(even).includes("均势"), "均势文案应含「均势」");

    // 血线见底 + 对面场攻够杀：即使速度占优也要转防守
    const lowHp = deriveBeatdown({
      boardSnapshot: snapOf(mkBs({ myHp: 8, oppMinions: [minion(3, "压场怪", 8, 8)] })),
      mySpeed: SPEED_AGGRO,
      oppSpeed: SPEED_CONTROL,
      myHandCount: 4,
      oppHandCount: 4,
    });
    assert(lowHp.role === ROLE_DEFENDER, `残血被压应判防守，实际 ${lowHp.role}`);

    assert(deriveBeatdown({ boardSnapshot: snapOf(mkBs({ active: false })) }) === null, "非对局应无定位");
    assert(buildBeatdownLine(null) === "", "无定位不出文案");
  }

  // -------------------------------------------------------------------------
  // 7) estimateBurn 兼容字符串词库（D75 修：生产 Map 是 id -> string）
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(
      mkBs({ hand: [{ id: 1, cardId: "CS2_029", entityName: "火球术", cost: 4 }], mana: 4 })
    );
    const burn = estimateBurn(snap, new Map([["CS2_029", "造成6点伤害。"]]));
    assert(burn === 6, `字符串词库应算出 6 点直伤，实际 ${burn}`);
    const objectMap = { get: (id) => (id === "CS2_029" ? { text: "造成6点伤害。" } : null) };
    assert(estimateBurn(snap, objectMap) === 6, "旧 {text} 词库形态必须继续兼容");
  }
};
