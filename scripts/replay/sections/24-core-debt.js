"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const { buildDeviationReport, HELD_MANA_MIN_GAMES_PER_SIDE } = require("../../../src/core/deviationReport");
const { buildPlanInputs } = require("../../../src/core/planInputs");
const { planTurnPlay } = require("../../../src/core/playAdvisor");
const { DeviationTracker } = require("../../../src/core/deviationTracker");

/**
 * 24. D52 core 层清债：偏差报表聚合 + 出牌候选池。
 *
 * 两块都是「从大文件里搬出来的纯函数」，所以这一节的重点不是功能，而是
 * **搬完之后语义没变**：报表口径（偏差率不许混进留法力）与候选池分类
 * （币 / 激活 / 任务 / 技能 / 空位）逐条钉住。
 */

const CORE_DIR = path.join(__dirname, "../../../src/core");

function testElectronFree() {
  for (const name of ["deviationReport.js", "planInputs.js"]) {
    const src = fs.readFileSync(path.join(CORE_DIR, name), "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${name} 不应 require electron`);
    assert(!/\bnew\s+BrowserWindow\b/.test(src), `${name} 不应直接构造 BrowserWindow`);
  }
}

/* ---------------------------- 偏差报表聚合 ---------------------------- */

function mkRecord(over = {}) {
  return Object.assign(
    {
      dateKey: "2026-12-11",
      timestamp: 1000,
      deckName: "快攻瞎",
      oppClassZh: "法师",
      result: "win",
      evaluatedTurns: 5,
      deviatedTurns: 1,
      heldManaTurns: [],
      deviations: [{ turn: 3, kinds: ["pass"], missed: ["火球术"] }],
    },
    over
  );
}

function testDeviationReport() {
  // 1) 空样本：一切归零，偏差率为 null（UI 靠 null 显示「无数据」而不是 0%）
  {
    const r = buildDeviationReport([]);
    assert(r.games === 0 && r.evaluatedTurns === 0, "空样本应全零");
    assert(r.deviationRate === null, "没有评估回合时偏差率必须是 null");
    assert(r.byKind.pass === 0 && r.byKind.missed_lethal === 0, "四类计数都要初始化");
    assert(r.winrate.withDev.winrate === null, "无对局时胜率为 null");
    assert(r.topMissed.length === 0 && r.byTurn.length === 0 && r.recent.length === 0, "三张列表都为空");
    assert(r.heldMana.sampleSufficient === false, "样本不足时不许给结论");
  }

  // 2) 偏差率只算客观错：留法力回合数不许进分母，也不许进分子
  {
    const r = buildDeviationReport([
      mkRecord({ evaluatedTurns: 10, deviatedTurns: 2, heldManaTurns: [{}, {}, {}] }),
    ]);
    assert(r.deviationRate === 20, "偏差率 = 2/10 = 20%");
    assert(r.heldMana.turns === 3, "留法力回合数单独统计");
    assert(r.evaluatedTurns === 10, "留法力不改变评估回合数");
  }

  // 3) 胜率分组：按「本局有没有偏差」与「有没有留法力」各自二分
  {
    const r = buildDeviationReport([
      mkRecord({ result: "win", deviatedTurns: 2 }),
      mkRecord({ result: "loss", deviatedTurns: 0 }),
      mkRecord({ result: "loss", deviatedTurns: 0, heldManaTurns: [{}] }),
      mkRecord({ result: "win", deviatedTurns: 0, heldManaTurns: [{}] }),
    ]);
    assert(r.winrate.withDev.wins === 1 && r.winrate.withDev.losses === 0, "有偏差组 1 胜 0 负");
    assert(r.winrate.withoutDev.wins === 1 && r.winrate.withoutDev.losses === 2, "无偏差组 1 胜 2 负");
    assert(r.heldMana.gamesWithHold === 2 && r.heldMana.gamesWithoutHold === 2, "留法力分组各 2 局");
    assert(r.heldMana.winrateWithHold === 50, "留法力组 1/2 = 50%");
  }

  // 4) sampleSufficient：两侧都要够 minGamesPerSide 才给结论
  {
    const many = [];
    for (let i = 0; i < HELD_MANA_MIN_GAMES_PER_SIDE; i++) {
      many.push(mkRecord({ result: "win", heldManaTurns: [{}] }));
      many.push(mkRecord({ result: "loss" }));
    }
    const r = buildDeviationReport(many);
    assert(r.heldMana.sampleSufficient === true, "两侧都够数才允许下结论");
    assert(r.heldMana.minGamesPerSide === HELD_MANA_MIN_GAMES_PER_SIDE, "门槛要透出给 UI");
  }

  // 5) topMissed：按次数降序、同数按名字升序、最多 5 条
  {
    const recs = [];
    const names = ["火球术", "寒冰箭", "奥术飞弹", "暴风雪", "烈焰风暴", "变羊术"];
    names.forEach((n, i) => {
      recs.push(mkRecord({ deviations: [{ turn: 1, kinds: ["missed_lethal"], missed: [n] }] }));
      if (i < 2) {
        recs.push(mkRecord({ deviations: [{ turn: 1, kinds: ["missed_lethal"], missed: [n] }] }));
      }
    });
    const r = buildDeviationReport(recs);
    assert(r.topMissed.length === 5, "最多 5 条");
    assert(r.topMissed[0].count === 2, "次数最多的排最前");
    assert(r.topMissed[0].name === "寒冰箭", "同次数按名字升序（寒 < 火）");
  }

  // 6) byTurn：按回合升序、最多 12 条；turn<=0 的不收
  {
    const recs = [];
    for (let t = 1; t <= 15; t++) {
      recs.push(mkRecord({ deviations: [{ turn: t, kinds: ["pass"] }] }));
    }
    recs.push(mkRecord({ deviations: [{ turn: 0, kinds: ["pass"] }] }));
    const r = buildDeviationReport(recs);
    assert(r.byTurn.length === 12, "最多 12 条");
    assert(r.byTurn[0].turn === 1 && r.byTurn[11].turn === 12, "按回合升序取前 12");
  }

  // 7) recent：按时间倒序、最多 8 条、字段裁剪到位
  {
    const recs = [];
    for (let i = 0; i < 10; i++) recs.push(mkRecord({ timestamp: i * 100 }));
    const r = buildDeviationReport(recs);
    assert(r.recent.length === 8, "最多 8 条");
    assert(r.recent[0].timestamp === 900, "最新的排最前");
    assert(r.recent[0].deviations[0].played.length === 0, "缺字段要给空数组而不是 undefined");
    assert(r.recent[0].deviations[0].heroPowerUsed === false, "heroPowerUsed 缺省为 false");
  }

  // 8) 脏数据不炸：null 记录、缺 deviations、未知 kind
  {
    const r = buildDeviationReport([
      null,
      undefined,
      { result: "win", evaluatedTurns: "x", deviations: [{ turn: 2, kinds: ["unknown_kind"] }] },
    ]);
    assert(r.games === 1, "null / undefined 记录跳过，只计真实那一局");
    assert(r.byKind.pass === 0, "未知 kind 不进四类计数");
    assert(r.deviationRate === null, "非数字评估回合按 0 处理，于是没有分母 → null 而不是 0%");
  }

  // 9) tracker 的 getReport 与纯函数结果一致（搬完不能改口径）
  {
    const tracker = new DeviationTracker({ filePath: null });
    const direct = buildDeviationReport(tracker.records);
    assert(
      JSON.stringify(tracker.getReport()) === JSON.stringify(direct),
      "DeviationTracker.getReport 必须就是 buildDeviationReport(records)"
    );
  }
}

/* ---------------------------- 出牌候选池 ---------------------------- */

function mkIndex(entries) {
  return new Map(Object.entries(entries || {}));
}

function mkBoard(over = {}) {
  return Object.assign(
    {
      availableMana: 4,
      friendlyHand: [],
      friendlyMinions: [],
      friendlyLocations: [],
      activeQuestCardIds: [],
      hasActiveQuest: false,
      opponentHero: { health: 30, damage: 0, armor: 0 },
    },
    over
  );
}

function testPlanInputs() {
  // 1) 幸运币与激活都只当费用来源，不占候选名额
  {
    const out = buildPlanInputs(
      mkBoard({
        friendlyHand: [
          { id: 1, cardId: "GAME_005" }, // 幸运币
          { id: 2, cardId: "EX1_169" }, // 激活
          { id: 3, cardId: "CS2_029" }, // 火球术
        ],
      }),
      { cardIdIndex: mkIndex({ "CS2_029": { name: "火球术", cost: 4, type: "S", isDamage: true } }) }
    );
    assert(out.hasTempMana === true, "有币/激活就算有临时法力");
    assert(out.tempManaName === "幸运币", "有币时优先报币");
    assert(out.allItems.length === 1, "币与激活都不进候选池");
    assert(out.allItems[0].name === "火球术", "剩下的才是候选");
    assert(out.allItems[0].isDamage === true, "直伤标记要带上");
    assert(out.allItems[0].needsBoardSlot === false, "法术不占格子");
  }

  // 2) 没有币、只有激活时 tempManaName 用激活
  //    注意索引要给：费用查不到的牌在「临时法力」判定之前就被跳过了（见第 4 组），
  //    这是原 playAdvisor 的既有顺序，拆分不改行为。
  {
    const out = buildPlanInputs(mkBoard({ friendlyHand: [{ id: 2, cardId: "EX1_169" }] }), {
      cardIdIndex: mkIndex({ EX1_169: { name: "激活", cost: 0, type: "S" } }),
    });
    assert(out.hasTempMana === true && out.tempManaName === "激活", "只有激活时报激活");
    assert(out.allItems.length === 0, "激活不进候选池");
  }

  // 3) 任务牌单独拎出来，不混进候选；已在场上的同类任务跳过
  {
    const idx = mkIndex({
      Q1: { name: "任务甲", cost: 1, type: "S", isQuest: true },
      Q2: { name: "任务乙", cost: 1, type: "S", isQuest: true },
    });
    const out = buildPlanInputs(
      mkBoard({ friendlyHand: [{ id: 1, cardId: "Q1" }, { id: 2, cardId: "Q2" }] }),
      { cardIdIndex: idx }
    );
    assert(out.playableQuest && out.playableQuest.name === "任务甲", "第一张可挂任务胜出");
    assert(out.allItems.length === 1, "第二张同类任务留在候选池等后续过滤");

    const blocked = buildPlanInputs(
      mkBoard({ friendlyHand: [{ id: 1, cardId: "Q1" }], activeQuestCardIds: ["Q1"] }),
      { cardIdIndex: idx }
    );
    assert(blocked.playableQuest === null && blocked.allItems.length === 0, "已在场上的任务要跳过");
  }

  // 4) 费用未知的牌直接跳过（宁可少建议，不猜费用）
  {
    const out = buildPlanInputs(mkBoard({ friendlyHand: [{ id: 9, cardId: "UNKNOWN" }] }), {
      cardIdIndex: mkIndex({}),
    });
    assert(out.allItems.length === 0, "查不到费用的牌不进候选池");
  }

  // 5) 空位 = 7 - 随从 - 地标，且不为负
  {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: i }));
    const out = buildPlanInputs(
      mkBoard({ friendlyMinions: many, friendlyLocations: [{ id: "L1" }, { id: "L2" }] }),
      { cardIdIndex: mkIndex({}) }
    );
    assert(out.freeBoardSlots === 0, "7-5-2 = 0，不许为负");
  }

  // 6) 英雄技能：未 exhausted 才进候选，shortName 固定「技能」
  {
    const ready = buildPlanInputs(
      mkBoard({ friendlyHeroPower: { id: 5, cardId: "CS2_034" } }),
      { cardIdIndex: mkIndex({ CS2_034: { name: "火焰冲击", cost: 2 } }) }
    );
    assert(ready.allItems.length === 1, "技能应进候选池");
    assert(ready.allItems[0].type === "HP" && ready.allItems[0].shortName === "技能", "技能要有固定短名");

    const used = buildPlanInputs(
      mkBoard({ friendlyHeroPower: { id: 5, cardId: "CS2_034", exhausted: true } }),
      { cardIdIndex: mkIndex({ CS2_034: { name: "火焰冲击", cost: 2 } }) }
    );
    assert(used.allItems.length === 0, "已用过的技能不进候选");
  }

  // 7) 敌方存活名单：潜行 / 免疫 / 休眠 / 已死都要剔除
  {
    const opp = [
      { id: "a", health: 3 },
      { id: "b", health: 3, stealth: true },
      { id: "c", health: 3, immune: true },
      { id: "d", health: 3, dormant: true },
      { id: "e", health: 2, damage: 2 },
    ];
    const out = buildPlanInputs(mkBoard({ opponentHero: { health: 30, damage: 4, armor: 5 } }), {
      opponentMinions: opp,
    });
    assert(out.survivingEnemies === 1, "只有 a 算存活");
    assert(out.survivingEnemyList.length === 1 && out.survivingEnemyList[0].id === "a", "名单也要只剩 a");
    assert(out.oppEffectiveHp === 31, "有效血 = 30 - 4 + 5 = 31");
  }

  // 8) 就绪地标：休眠 / 已用 / 冷却 / 耐久归零都不算
  {
    const out = buildPlanInputs(
      mkBoard({
        friendlyLocations: [
          { id: "L1", cardId: "LOC_A", durability: 2 },
          { id: "L2", cardId: "LOC_B", durability: 2, dormant: true },
          { id: "L3", cardId: "LOC_C", durability: 2, locationCooldown: 1 },
          { id: "L4", cardId: "LOC_A", durability: 0 },
        ],
      }),
      { cardIdIndex: mkIndex({ LOC_A: { name: "地标甲" }, LOC_B: { name: "地标乙" }, LOC_C: { name: "地标丙" } }) }
    );
    assert(out.readyLocations.length === 1 && out.readyLocations[0] === "地标甲", "只有 L1 就绪");
    assert(out.locSteps.length === 1 && out.locSteps[0].includes("地标甲"), "步骤要带可激活地标");
  }

  // 9) 拆分不改行为：planTurnPlay 仍能用候选池产出可执行步骤
  {
    const board = mkBoard({
      availableMana: 4,
      friendlyHand: [{ id: 1, cardId: "CS2_029" }],
      opponentHero: { health: 10, damage: 0, armor: 0 },
    });
    const plan = planTurnPlay(board, {
      cardIdIndex: mkIndex({ "CS2_029": { name: "火球术", cost: 4, type: "S", isDamage: true } }),
      attackers: [],
      opponentMinions: [],
    });
    assert(plan && Array.isArray(plan.steps), "planTurnPlay 仍要返回步骤数组");
    assert(plan.steps.some((s) => s.includes("火球术")), "4 费空场应建议打火球术");
    assert(typeof plan.summary === "string" && plan.summary.length > 0, "摘要不能为空");
  }
}

module.exports = async function testCoreDebt() {
  console.log("\n=== 24. D52 core 层清债（偏差报表聚合 / 出牌候选池）断言 ===");
  testElectronFree();
  testDeviationReport();
  testPlanInputs();
  console.log("  [PASS] 零 Electron + 报表口径（偏差率不含留法力）与脏数据容错 + 候选池六类分类与拆分不改行为");
};
