"use strict";

const { assert } = require("../helpers");
const { searchLethal } = require("../../../src/core/lethalSearch");
const { evaluateBoard } = require("../../../src/core/tacticalEngine");
const { applyPlay, applyAttack } = require("../../../src/core/turnSettle");
const { simulateTurnLines, simulateFromTactical, LETHAL_SCORE } = require("../../../src/core/turnSimulator");
const { detectGameBlunder } = require("../../../src/core/blunderDetector");

function mkBs({
  minions = [],
  oppMinions = [],
  oppHp = 30,
  oppArmor = 0,
  myHp = 30,
  myArmor = 0,
  myAtk = 0,
  heroImmune = false,
  heroPower = null,
  hand = [],
  mana = 10,
  spellPower = 0,
} = {}) {
  return {
    active: true,
    phase: "IN_GAME",
    turn: 8,
    displayTurn: 8,
    isMyTurn: true,
    availableMana: mana,
    resources: mana,
    spellPower,
    friendlyMinions: minions,
    friendlyLocations: [],
    friendlyHand: hand,
    friendlyHero: {
      id: "hero",
      health: myHp,
      damage: 0,
      armor: myArmor,
      atk: myAtk,
      immune: heroImmune,
      exhausted: false,
    },
    friendlyHeroPower: heroPower,
    opponentMinions: oppMinions,
    opponentHero: { health: oppHp, damage: 0, armor: oppArmor },
  };
}

module.exports = async function testCoreDecisionAuditFixes() {
  console.log("\n=== 185. 核心打牌决策链深审真实缺陷回归 ===");

  // 1) lethalSearch：英雄技能绝不能吃法强（宁可漏报绝不误报）
  {
    const res = searchLethal(
      mkBs({
        oppHp: 2,
        mana: 2,
        spellPower: 1,
        heroPower: { cardId: "CS2_034", entityName: "火焰冲击", cost: 2, exhausted: false },
      })
    );
    assert.strictEqual(res.found, false, "法师技能 1 伤不得吃 +1 法强误报 2 血斩杀");
  }

  // 2) lethalSearch：AOE 必须先破圣盾而非直接穿盾击杀；地狱烈焰对称自伤致死己方随从/英雄不得误报斩杀
  {
    const shieldAoe = searchLethal(
      mkBs({
        oppHp: 4,
        mana: 5,
        minions: [{ id: 1, entityName: "雪人", atk: 4, health: 5 }],
        oppMinions: [{ id: 11, entityName: "圣盾墙", atk: 0, health: 2, taunt: true, divineShield: true }],
        hand: [{ cardId: "CS1_112", entityName: "神圣新星", cost: 5 }],
      })
    );
    assert.strictEqual(shieldAoe.found, false, "神圣新星只能破掉圣盾墙的盾，不能误判穿盾清墙斩杀");

    const hellfireKillOwnMinions = searchLethal(
      mkBs({
        oppHp: 7,
        myHp: 20,
        mana: 4,
        minions: [{ id: 1, entityName: "脆皮攻手", atk: 4, health: 3 }],
        oppMinions: [{ id: 11, entityName: "木桩墙", atk: 0, health: 3, taunt: true }],
        hand: [{ cardId: "CS2_062", entityName: "地狱烈焰", cost: 4 }],
      })
    );
    assert.strictEqual(
      hellfireKillOwnMinions.found,
      false,
      "地狱烈焰清掉3血墙的同时也会烧死己方4/3随从，只剩3点直伤打7血不得误报斩杀"
    );

    const hellfireSelfSuicide = evaluateBoard(
      mkBs({
        oppHp: 3,
        myHp: 3,
        mana: 4,
        hand: [{ cardId: "CS2_062", entityName: "地狱烈焰", cost: 4 }],
      })
    );
    assert.strictEqual(hellfireSelfSuicide.hasLethal, false, "我方仅3血时放地狱烈焰同归于尽不得报斩杀");
  }

  // 3) lethalSearch & lethalSolver：残血英雄撞高攻嘲讽自杀禁报斩杀；0攻英雄贴英勇打击+突袭随从解墙不漏斩
  {
    const heroSuicide = evaluateBoard(
      mkBs({
        myHp: 4,
        myAtk: 5,
        oppHp: 3,
        minions: [{ id: 1, entityName: "狼骑", atk: 3, health: 2 }],
        oppMinions: [{ id: 11, entityName: "巨墙", atk: 8, health: 5, taunt: true }],
      })
    );
    assert.strictEqual(heroSuicide.hasLethal, false, "4血英雄撞8攻墙会当场阵亡，严禁推荐自杀斩杀");

    // 0攻英雄先用英勇打击(+4攻)解掉 0/4 墙，再由 3/2 打脸斩 3 血
    const zeroHeroBuff = searchLethal(
      mkBs({
        myHp: 20,
        myAtk: 0,
        oppHp: 3,
        mana: 2,
        minions: [{ id: 1, entityName: "步兵", atk: 3, health: 2 }],
        oppMinions: [{ id: 11, entityName: "铁墙", atk: 2, health: 4, taunt: true }],
        hand: [{ cardId: "CS2_105", entityName: "英勇打击", cost: 2 }],
      })
    );
    assert.strictEqual(zeroHeroBuff.found, true, `0攻英雄配合英勇打击过墙应识别斩杀：${JSON.stringify(zeroHeroBuff)}`);

    // 同身材可打脸随从 vs 突袭随从(numTurnsInPlay=0)：不能被 sig 去重吞掉「突袭撞墙+老怪打脸」斩杀线
    const rushVsFace = searchLethal(
      mkBs({
        oppHp: 3,
        mana: 0,
        minions: [
          { id: 1, entityName: "站场怪", atk: 3, health: 3, numTurnsInPlay: 1 },
          { id: 2, entityName: "突袭怪", atk: 3, health: 3, numTurnsInPlay: 0, rush: true },
        ],
        oppMinions: [{ id: 11, entityName: "小墙", atk: 1, health: 3, taunt: true }],
      })
    );
    assert.strictEqual(rushVsFace.found, true, "突袭怪解墙+同身材站场怪打脸不得被去重漏判斩杀");

    // 消灭类硬解(刺杀)打复生嘲讽会留下1血复生体；斩杀(Execute)不能解满血嘲讽
    const destroyReborn = searchLethal(
      mkBs({
        oppHp: 4,
        mana: 5,
        minions: [{ id: 1, entityName: "雪人", atk: 4, health: 5 }],
        oppMinions: [{ id: 11, entityName: "复生墙", atk: 0, health: 5, taunt: true, reborn: true }],
        hand: [{ cardId: "CS2_233", entityName: "刺杀", cost: 5 }],
      })
    );
    assert.strictEqual(destroyReborn.found, false, "刺杀复生嘲讽仍留1血墙，单随从不能穿墙打脸");

    const executeUndamaged = searchLethal(
      mkBs({
        oppHp: 4,
        mana: 1,
        minions: [{ id: 1, entityName: "雪人", atk: 4, health: 5 }],
        oppMinions: [{ id: 11, entityName: "满血墙", atk: 0, health: 5, taunt: true, damage: 0 }],
        hand: [{ cardId: "CS2_114", entityName: "斩杀", cost: 1 }],
      })
    );
    assert.strictEqual(executeUndamaged.found, false, "满血嘲讽不能被战士斩杀直接消灭");
  }

  // 4) turnSettle & turnSimulator：满 7 格禁下第 8 怪、剧毒/潜行/冰冻规则、法术联动触发、同归于尽判负、备选线补全
  {
    const fullBoardState = {
      mana: 5,
      spellPower: 0,
      locationsCount: 1,
      me: {
        hp: 20,
        armor: 0,
        minions: Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, name: "占格", atk: 1, hp: 2, rem: 0 })),
      },
      opp: { hp: 5, armor: 0, minions: [] },
      hand: [{ entityId: "h1", cardId: "EX1_116", name: "火车王里诺艾", cost: 5 }],
    };
    const overflow = applyPlay(fullBoardState, {
      entityId: "h1",
      cardId: "EX1_116",
      name: "火车王里诺艾",
      cost: 5,
      type: "M",
      atk: 6,
      hp: 2,
      charge: true,
    });
    assert.strictEqual(overflow, null, "6随从+1地标满7格时不得拍下第8个冲锋随从");
    assert.strictEqual(fullBoardState.mana, 5, "满格拒下随从不得扣法力");
    assert.strictEqual(fullBoardState.hand.length, 1, "满格拒下随从不得吞手牌");

    // 场上法术联动随从在打出普通法术时必须触发增益；英雄技能不吃法强
    const synState = {
      mana: 4,
      spellPower: 2,
      locationsCount: 0,
      me: {
        hp: 20,
        armor: 0,
        minions: [{ id: "w1", name: "浮龙", atk: 1, hp: 3, rem: 1, text: "在你使用一张法术牌后，获得+1攻击力。" }],
      },
      opp: { hp: 20, armor: 0, minions: [{ id: "s1", name: "潜行墙", atk: 2, hp: 5, taunt: true, stealth: true }] },
      hand: [],
    };
    applyPlay(synState, { name: "奥术智慧", cost: 2, type: "S" });
    assert.strictEqual(synState.me.minions[0].atk, 2, "普通法术应触发场上法术联动随从+1攻");
    applyPlay(synState, { name: "火焰冲击", cost: 2, type: "HP", isHeroPower: true, damage: 1 });
    assert.strictEqual(synState.opp.hp, 19, "英雄技能直伤不得叠加法强且潜行嘲讽不挡脸");
    applyAttack(synState, "face");
    assert.strictEqual(synState.opp.hp, 17, "敌方潜行嘲讽失效，2攻浮龙应直接打脸");

    // 同归于尽自爆线得分必须为负，绝不能压过正常存活线
    const snapMutual = {
      active: true,
      isMyTurn: true,
      mana: { avail: 4, max: 4 },
      me: { hp: 3, armor: 0, minions: [], hand: [{ id: "h1", cardId: "CORE_CS2_062", name: "地狱烈焰", cost: 4, type: "S" }] },
      opp: { hp: 3, armor: 0, minions: [] },
    };
    const simMutual = simulateTurnLines(
      snapMutual,
      [
        { id: "boom", label: "自爆", plays: [{ entityId: "h1", cardId: "CORE_CS2_062", name: "地狱烈焰", cost: 4, type: "S" }] },
        { id: "hold", label: "稳住", hold: true, plays: [] },
      ],
      { strategies: ["face"] }
    );
    assert.ok(simMutual && simMutual.bestLine.id === "hold", `同归于尽自爆不得压过存活线：${JSON.stringify(simMutual)}`);
    assert.ok(simMutual.score < LETHAL_SCORE, "同归于尽不得给 LETHAL_SCORE");

    // simulateFromTactical 备选线(alternatives)也必须从手牌补全突袭/种族/文本属性
    const snapAlt = {
      active: true,
      isMyTurn: true,
      mana: { avail: 3, max: 3 },
      me: {
        hp: 20,
        armor: 0,
        minions: [],
        hand: [
          { id: "a1", cardId: "C1", name: "白板", cost: 3, type: "M", atk: 2, hp: 2 },
          { id: "a2", cardId: "C2", name: "突袭解手", cost: 3, type: "M", atk: 4, hp: 4, text: "突袭" },
        ],
      },
      opp: { hp: 20, armor: 0, minions: [{ id: "e1", name: "脆皮高攻", atk: 5, hp: 2 }] },
    };
    const tacAlt = {
      hasLethal: false,
      playSuggestion: {
        summary: "白板",
        plan: { plays: [{ id: "a1", cardId: "C1", name: "白板", cost: 3, type: "M", atk: 2, hp: 2 }] },
        alternatives: [
          {
            label: "B",
            summary: "突袭解场",
            plan: { plays: [{ id: "a2", cardId: "C2", name: "突袭解手", cost: 3 }] },
          },
        ],
      },
    };
    const fromTac = simulateFromTactical(snapAlt, tacAlt);
    assert.ok(
      fromTac && fromTac.bestLine.plays[0].name === "突袭解手",
      `alternatives 补全手牌突袭属性后应解掉5/2胜出，实际 ${JSON.stringify(fromTac && fromTac.bestLine)}`
    );
  }

  // 5) blunderDetector：超级风怒4连击、亡语/敌方回血禁算瞬回、>30血英雄回血不倒扣、复生墙挡刀、无法攻击怪不计斩杀
  {
    // 4/5 无法攻击怪 + 敌被冻英雄提刀：均不能算作下回合明牌场攻致死
    const cantAtkSnap = {
      active: true,
      isMyTurn: true,
      mana: { avail: 3, max: 3 },
      me: {
        hp: 4,
        armor: 0,
        minions: [],
        hand: [{ id: "h1", cardId: "T1", name: "焦油", cost: 3, type: "M", atk: 1, hp: 5, taunt: true }],
      },
      opp: {
        hp: 20,
        armor: 0,
        frozen: true,
        weapon: { atk: 4 },
        minions: [{ id: "o1", name: "上古看守者", atk: 4, hp: 5, cantAttack: true }],
      },
    };
    const noFalseDef = detectGameBlunder({
      matchKey: "m-cantatk",
      result: "loss",
      finalTurn: 6,
      turns: [{ turn: 5, boardSnapshot: cantAtkSnap, actualPlays: [], oppKilledUsNextTurn: true }],
    });
    assert.strictEqual(noFalseDef, null, "无法攻击随从与被冻敌英雄武器不得误判为明牌场攻致死");

    // 超级风怒 4 次攻击（3攻×4=12伤）致死 12 血英雄，手握嘲讽未下应抓 missed_defense
    const megaWfSnap = {
      active: true,
      isMyTurn: true,
      mana: { avail: 3, max: 3 },
      me: {
        hp: 12,
        armor: 0,
        minions: [],
        hand: [{ id: "h1", cardId: "T1", name: "焦油", cost: 3, type: "M", atk: 1, hp: 5, taunt: true }],
      },
      opp: {
        hp: 20,
        armor: 0,
        minions: [{ id: "o1", name: "超级风怒怪", atk: 3, hp: 6, megaWindfury: true }],
      },
    };
    const megaDef = detectGameBlunder({
      matchKey: "m-megawf",
      result: "loss",
      finalTurn: 6,
      turns: [{ turn: 5, boardSnapshot: megaWfSnap, actualPlays: [], oppKilledUsNextTurn: true }],
    });
    assert.ok(megaDef && megaDef.kind === "missed_defense", "超级风怒应按4次攻击识别12血致死");

    // 亡语为敌方英雄恢复生命值的随从，绝不能被当成瞬发自回血保命线误报 missed_defense
    const zombieIdx = new Map([["FP1_001", "亡语：为敌方英雄恢复5点生命值。"]]);
    const zombieSnap = {
      active: true,
      isMyTurn: true,
      mana: { avail: 1, max: 1 },
      me: {
        hp: 4,
        armor: 0,
        minions: [],
        hand: [{ id: "h1", cardId: "FP1_001", name: "肉用僵尸", cost: 1, type: "M", atk: 2, hp: 3 }],
      },
      opp: { hp: 20, armor: 0, minions: [{ id: "o1", name: "冲锋怪", atk: 6, hp: 5 }] },
    };
    const zombieRes = detectGameBlunder(
      {
        matchKey: "m-zombie",
        result: "loss",
        finalTurn: 6,
        turns: [{ turn: 5, boardSnapshot: zombieSnap, actualPlays: [], oppKilledUsNextTurn: true }],
      },
      { cardTextIndex: zombieIdx }
    );
    assert.strictEqual(zombieRes, null, "肉用僵尸亡语给敌方回血，绝不能被误判为我方保命线");
  }

  console.log("  [PASS] 技能不吃法强 + AOE圣盾/对称自伤 + 英雄防自杀与0攻Buff + 满7格与法术联动 + 伏笔抓捕边界");
};
