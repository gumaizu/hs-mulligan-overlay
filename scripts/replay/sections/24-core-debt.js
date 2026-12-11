"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const { buildPlanInputs } = require("../../../src/core/planInputs");
const { planTurnPlay } = require("../../../src/core/playAdvisor");

/**
 * 24. D52 core 层清债（D69 精简）：出牌候选池。
 *
 * 出牌候选池是「从大文件里搬出来的纯函数」，这一节的重点不是功能，而是
 * **搬完之后语义没变**：币 / 激活 / 任务 / 技能 / 空位分类逐条钉住。
 * D69 移除偏差报表与局后复盘，原来这节的报表断言已整段删除。
 */

const CORE_DIR = path.join(__dirname, "../../../src/core");

function testElectronFree() {
  const name = "planInputs.js";
  const src = fs.readFileSync(path.join(CORE_DIR, name), "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${name} 不应 require electron`);
  assert(!/\bnew\s+BrowserWindow\b/.test(src), `${name} 不应直接构造 BrowserWindow`);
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
  console.log("\n=== 24. D52 core 层清债（D69 精简：出牌候选池）断言 ===");
  testElectronFree();
  testPlanInputs();
  console.log("  [PASS] 零 Electron + 候选池六类分类与拆分不改行为");
};
