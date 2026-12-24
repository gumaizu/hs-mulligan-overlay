"use strict";

const { assert } = require("../helpers");
const fs = require("fs");
const path = require("path");
const { validatePlan } = require("../../../src/core/planValidator");
const { extractTurns, auditPowerLog } = require("../../../src/core/replayAuditor");
const { cloneState } = require("../../../src/core/turnSimulator");
const { detectGameBlunder } = require("../../../src/core/blunderDetector");
const {
  isSymmetricAoePlay,
  isZeroCostEnabler,
  zeeDoubleBattlecryPenalty,
} = require("../../../src/core/turnOrderRules");
const { buildFreePlanPrompt } = require("../../../src/core/freePlan");

/** 173. 体检 5 条最小修法回归（校验结算 / 复盘分桶 / 法强 / 失误抓捕 / 牌序与自由规划）。 */

const FIXTURES = path.join(__dirname, "..", "..", "fixtures");

function board(o = {}) {
  return {
    active: true,
    isMyTurn: true,
    mana: { avail: o.avail != null ? o.avail : 10, max: 10 },
    me: {
      hp: o.myHp != null ? o.myHp : 20,
      armor: 0,
      atk: o.atk != null ? o.atk : 0,
      rem: o.rem != null ? o.rem : 0,
      exhausted: Boolean(o.exhausted),
      hand: o.hand || [],
      minions: o.myMinions || [],
      heroPower: o.heroPower || { cost: 2, ready: true },
      ...(o.weapon ? { weapon: o.weapon } : {}),
    },
    opp: { hp: o.oppHp != null ? o.oppHp : 30, armor: 0, minions: o.oppMinions || [] },
  };
}

function blunderSnap(o = {}) {
  return {
    active: true,
    isMyTurn: true,
    mana: { avail: o.avail != null ? o.avail : 6, max: o.avail != null ? o.avail : 6 },
    me: {
      hp: o.myHp != null ? o.myHp : 20,
      armor: 0,
      minions: o.myMinions || [],
      hand: o.hand || [],
      spellPower: 0,
    },
    opp: { hp: o.oppHp != null ? o.oppHp : 25, armor: 0, minions: o.oppMinions || [] },
  };
}

module.exports = async function testAuditFiveFixRegressions() {
  console.log("\n=== 173. 体检 5 条最小修法回归 ===");

  // 1) planValidator：出牌/技能后更新 oppBoard；挂刀按 heroMax 算攻击次数
  {
    const fire = validatePlan({
      boardSnapshot: board({
        hand: [{ id: 1, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
        myMinions: [{ id: 11, name: "雪人", atk: 4, hp: 5, rem: 1 }],
        oppMinions: [{ id: 21, name: "嘲讽", atk: 2, hp: 5, taunt: true }],
      }),
      actions: [
        { kind: "play", entityId: 1, name: "火球术", target: "21" },
        { kind: "attack", entityId: 11, name: "雪人", target: "face" },
      ],
    });
    assert(fire.ok, `火球解嘲讽后应可打脸：${fire.reason}`);

    const silenced = validatePlan({
      boardSnapshot: board({
        hand: [{ id: 1, cardId: "EX1_332", name: "沉默", cost: 0, type: "S" }],
        myMinions: [{ id: 11, name: "雪人", atk: 4, hp: 5, rem: 1 }],
        oppMinions: [{ id: 21, name: "嘲讽", atk: 2, hp: 5, taunt: true }],
      }),
      actions: [
        { kind: "play", entityId: 1, name: "沉默", target: "21" },
        { kind: "attack", entityId: 11, name: "雪人", target: "face" },
      ],
      cardTextIndex: new Map([["EX1_332", "沉默一个随从。"]]),
    });
    assert(silenced.ok, `沉默嘲讽后应可打脸：${silenced.reason}`);

    const bounced = validatePlan({
      boardSnapshot: board({
        hand: [{ id: 1, cardId: "X1", name: "回收", cost: 2, type: "S" }],
        myMinions: [{ id: 11, name: "雪人", atk: 4, hp: 5, rem: 1 }],
        oppMinions: [{ id: 21, name: "嘲讽", atk: 2, hp: 5, taunt: true }],
      }),
      actions: [
        { kind: "play", entityId: 1, name: "回收", target: "21" },
        { kind: "attack", entityId: 11, name: "雪人", target: "face" },
      ],
      cardTextIndex: new Map([["X1", "将一个敌方随从移回其拥有者的手牌。"]]),
    });
    assert(bounced.ok, `回手嘲讽后应可打脸：${bounced.reason}`);

    const heroPower = validatePlan({
      boardSnapshot: board({
        avail: 4,
        myMinions: [{ id: 11, name: "雪人", atk: 4, hp: 5, rem: 1 }],
        oppMinions: [{ id: 21, name: "小嘲讽", atk: 2, hp: 1, taunt: true }],
        heroPower: { cost: 2, ready: true, name: "火焰冲击", cardId: "CS2_034" },
      }),
      actions: [
        { kind: "hero_power", target: "21" },
        { kind: "attack", entityId: 11, name: "雪人", target: "face" },
      ],
    });
    assert(heroPower.ok, `技能解嘲讽后应可打脸：${heroPower.reason}`);

    const battlecry = validatePlan({
      boardSnapshot: board({
        hand: [{ id: 1, cardId: "BOT_104", name: "掷弹机器人", cost: 5, type: "M", atk: 3, hp: 4 }],
        myMinions: [{ id: 11, name: "雪人", atk: 4, hp: 8, rem: 1 }],
        oppMinions: [{ id: 21, name: "小嘲讽", atk: 2, hp: 2, taunt: true }],
      }),
      actions: [
        { kind: "play", entityId: 1, name: "掷弹机器人" },
        { kind: "attack", entityId: 11, name: "雪人", target: "face" },
      ],
    });
    assert(battlecry.ok, `战吼AOE清嘲讽后应可打脸：${battlecry.reason}`);

    const weapon = validatePlan({
      boardSnapshot: board({
        hand: [{ id: 1, cardId: "CS2_105", name: "炽炎战斧", cost: 2, type: "W", atk: 3 }],
      }),
      actions: [
        { kind: "play", entityId: 1, name: "炽炎战斧" },
        { kind: "attack", name: "我方英雄", target: "face" },
      ],
    });
    assert(weapon.ok, `0攻英雄挂刀后应可攻击：${weapon.reason}`);

    const exhausted = validatePlan({
      boardSnapshot: board({
        exhausted: true,
        hand: [{ id: 1, cardId: "CS2_105", name: "炽炎战斧", cost: 2, type: "W", atk: 3 }],
      }),
      actions: [
        { kind: "play", entityId: 1, name: "炽炎战斧" },
        { kind: "attack", name: "我方英雄", target: "face" },
      ],
    });
    assert(!exhausted.ok && exhausted.reason.includes("重复攻击"), "疲惫英雄挂刀后仍不得攻击");
    console.log("  [PASS] 1) 法术/技能/战吼/AOE/沉默/回手后更新嘲讽与挂刀攻击次数");
  }

  // 2) replayAuditor：displayTurn / 我方回合 / 多局分桶 / 末回合敌血
  {
    const fixture = fs.readFileSync(path.join(FIXTURES, "sample_play_deviation.log"), "utf8");
    const turns = extractTurns(fixture);
    assert.deepStrictEqual(turns.map((t) => t.turn), [1, 2], "应按 displayTurn 建表而非半回合 turn");
    assert(turns.every((t) => t.game === 0 && t.plays.length === 1), "单局回合应归入同一局且出牌正确归位");

    const two = extractTurns(`${fixture}\r\n${fixture}`);
    assert.deepStrictEqual(two.map((t) => t.game), [0, 0, 1, 1], "多局同 log 应按 game:create 分桶");
    assert.deepStrictEqual(two.map((t) => t.turn), [1, 2, 1, 2], "多局回合号不得串局");

    const lines = fixture.split(/\r?\n/);
    const injected = [];
    for (const line of lines) {
      injected.push(line);
      if (line.includes("tag=TURN value=1")) {
        injected.push("D 22:10:10.1500000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=HEALTH value=5");
        injected.push("D 22:10:10.1600000 GameState.DebugPrintPower() - TAG_CHANGE Entity=2 tag=RESOURCES value=4");
      }
    }
    const cut = injected.findIndex((l) => l.includes("tag=TURN value=2"));
    const lastTurnLog = injected
      .slice(0, cut)
      .concat(injected.filter((l) => l.includes("tag=STATE value=COMPLETE") || l.includes("PLAYSTATE value=LOST")))
      .join("\r\n");
    const lastTurns = extractTurns(lastTurnLog);
    assert(
      lastTurns.length === 1 && lastTurns[0].oppEffHpAtEnd === 5,
      `末回合应取本局最后敌方有效血量：${JSON.stringify(lastTurns)}`
    );
    const audit = auditPowerLog(lastTurnLog);
    assert(audit.issueCounts.missed_lethal === 1, `末回合漏斩不得因敌血=0 漏判：${JSON.stringify(audit)}`);
    console.log("  [PASS] 2) 复盘按 displayTurn/我方回合建表、多局分桶、末回合取最后敌血");
  }

  // 3) turnSimulator：法强取较大值并兼容 spellPower
  {
    const real = cloneState({
      mana: { avail: 5 },
      me: { hp: 20, spellPower: 2, minions: [{ id: 1, name: "法强随从", atk: 2, hp: 2, sp: 2 }], hand: [] },
      opp: { hp: 20, minions: [] },
    });
    assert(real.spellPower === 2, `真实快照法强不得重复累加：${real.spellPower}`);
    const fieldOnly = cloneState({
      mana: { avail: 5 },
      me: { hp: 20, spellPower: 0, minions: [{ id: 1, name: "法强随从", atk: 2, hp: 2, spellPower: 2 }], hand: [] },
      opp: { hp: 20, minions: [] },
    });
    assert(fieldOnly.spellPower === 2, `无 sp 字段的随从法强应读 spellPower：${fieldOnly.spellPower}`);
    console.log("  [PASS] 3) 法强取快照与场上较大值且兼容 spellPower 字段");
  }

  // 4) blunderDetector：补全/同尺/保命牌/过墙
  {
    const hand = [{ id: "h1", name: "石拳食人魔", cardId: "CS2_186", cost: 6, type: "M", atk: 6, hp: 7 }];
    const snap = blunderSnap({
      avail: 6, myHp: 24, oppHp: 25, oppMinions: [{ id: "o1", name: "大怪", atk: 6, hp: 6 }], hand,
    });
    const enriched = detectGameBlunder({
      matchKey: "m-actual", mySlug: "a", oppSlug: "b", result: "loss", finalTurn: 7,
      turns: [{
        turn: 5, boardSnapshot: snap,
        actualPlays: [{ entityId: "h1", cardId: "CS2_186", name: "石拳食人魔", cost: 6 }],
      }],
    });
    assert(enriched === null, `实打缺 type/atk/hp 时补全后同尺打分不得误报：${JSON.stringify(enriched)}`);

    const passed = detectGameBlunder({
      matchKey: "m-pass", mySlug: "a", oppSlug: "b", result: "loss", finalTurn: 7,
      turns: [{ turn: 5, boardSnapshot: snap, actualPlays: [] }],
    });
    assert(passed && passed.kind === "major_throw", `真空过仍应抓 major_throw：${JSON.stringify(passed)}`);

    const coinHand = [
      { id: "coin", cardId: "GAME_005", name: "幸运币", cost: 0, type: "S" },
      { id: "h2", cardId: "CS2_182", name: "冰风雪人", cost: 4, type: "M", atk: 4, hp: 5 },
    ];
    const coinRes = detectGameBlunder({
      matchKey: "m-coin", mySlug: "a", oppSlug: "b", result: "loss", finalTurn: 7,
      turns: [{
        turn: 5,
        boardSnapshot: blunderSnap({ avail: 3, myHp: 20, oppHp: 20, hand: coinHand }),
        actualPlays: [{ entityId: "h2", cardId: "CS2_182", name: "冰风雪人", cost: 4 }],
      }],
    });
    assert(coinRes === null, `硬币被日志滤掉时应补算 +1 费：${JSON.stringify(coinRes)}`);

    const idx = new Map([["CS2_028", "冻结所有敌方随从。"], ["HEAL1", "恢复8点生命值。"]]);
    const freezeSnap = blunderSnap({
      avail: 3, myHp: 6, oppHp: 22,
      oppMinions: [{ id: "o1", name: "库卡隆", atk: 7, hp: 5 }],
      hand: [{ id: "h1", cardId: "CS2_028", name: "冰环", cost: 3, type: "S" }],
    });
    const freezeRes = detectGameBlunder({
      matchKey: "m-freeze", mySlug: "a", oppSlug: "b", result: "loss", finalTurn: 6,
      turns: [{ turn: 5, boardSnapshot: freezeSnap, actualPlays: [], oppKilledUsNextTurn: true }],
    }, { cardTextIndex: idx });
    assert(
      freezeRes && freezeRes.kind === "missed_defense" && freezeRes.bestPlay === "冰环",
      `应识别冰环保命线：${JSON.stringify(freezeRes)}`
    );

    const healSnap = blunderSnap({
      avail: 3, myHp: 6, oppHp: 22,
      oppMinions: [{ id: "o1", name: "库卡隆", atk: 7, hp: 5 }],
      hand: [{ id: "h1", cardId: "HEAL1", name: "治疗之触", cost: 3, type: "S" }],
    });
    const healRes = detectGameBlunder({
      matchKey: "m-heal", mySlug: "a", oppSlug: "b", result: "loss", finalTurn: 6,
      turns: [{ turn: 5, boardSnapshot: healSnap, actualPlays: [], oppKilledUsNextTurn: true }],
    }, { cardTextIndex: idx });
    assert(
      healRes && healRes.kind === "missed_defense" && healRes.bestPlay === "治疗之触",
      `应识别回血保命线：${JSON.stringify(healRes)}`
    );

    const shieldSnap = blunderSnap({
      avail: 2, myHp: 5, oppHp: 22,
      myMinions: [{ id: "t1", name: "盾墙", atk: 0, hp: 2, taunt: true, shield: true }],
      oppMinions: [{ id: "o1", name: "大怪", atk: 8, hp: 8 }],
      hand: [{ id: "h1", cardId: "HEAL1", name: "治疗之触", cost: 1, type: "S" }],
    });
    const shieldRes = detectGameBlunder({
      matchKey: "m-shield", mySlug: "a", oppSlug: "b", result: "loss", finalTurn: 6,
      turns: [{ turn: 5, boardSnapshot: shieldSnap, actualPlays: [], oppKilledUsNextTurn: true }],
    }, { cardTextIndex: idx });
    assert(shieldRes === null, `圣盾嘲讽吸收整次攻击不得按穿透算死：${JSON.stringify(shieldRes)}`);

    const wfSnap = blunderSnap({
      avail: 1, myHp: 12, oppHp: 22,
      oppMinions: [{ id: "o1", name: "风怒怪", atk: 6, hp: 6, windfury: true }],
      hand: [{ id: "h1", name: "小墙", cardId: "T1", cost: 1, type: "M", atk: 1, hp: 5, taunt: true }],
    });
    const wfRes = detectGameBlunder({
      matchKey: "m-wf", mySlug: "a", oppSlug: "b", result: "loss", finalTurn: 6,
      turns: [{ turn: 5, boardSnapshot: wfSnap, actualPlays: [], oppKilledUsNextTurn: true }],
    });
    assert(wfRes && wfRes.kind === "missed_defense", `应按攻击频率算风怒过墙致死：${JSON.stringify(wfRes)}`);
    console.log("  [PASS] 4) 失误抓捕：实打/候选补全、硬币+1费、同尺打分、冰环回血保命、逐次撞盾过墙");
  }

  // 5) turnOrderRules / freePlan：对称战吼AOE / 0费巨人 / 兹伊urgent / 武器文案
  {
    assert(isSymmetricAoePlay({ cardId: "BOT_104", name: "掷弹机器人", type: "M" }), "对称战吼AOE随从应参与前置排序");
    assert(!isSymmetricAoePlay({ cardId: "AT_123", name: "冰喉", type: "M" }), "亡语AOE随从不得参与前置排序");
    assert(isSymmetricAoePlay({ cardId: "BAR_845", name: "仇怨累积", type: "S" }), "对称法术AOE应保持判定");

    const ctx = { cardTextIndex: new Map([["GIANT", "本牌的法力值消耗减少（1）点。"]]) };
    assert(!isZeroCostEnabler({ name: "山岭巨人", cardId: "GIANT", cost: 0 }, ctx), "本牌减费到0费的巨人不得当跳费牌");
    assert(isZeroCostEnabler({ name: "幸运币", cardId: "GAME_005", cost: 0 }, ctx), "硬币仍应是0费跳费牌");

    const zeePlays = [{ name: "杂毛", cost: 1, type: "M" }, { name: "大哥", cost: 4, type: "M" }];
    const urgentSnap = {
      mana: { avail: 5 },
      me: { hp: 20, armor: 0, heroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 5 } },
      opp: { minions: [{ name: "大怪", atk: 20, hp: 20 }] },
    };
    assert(zeeDoubleBattlecryPenalty(zeePlays, urgentSnap, {}) === 0, "敌场攻致死高压时兹伊杂毛惩罚应与 urgent 对齐豁免");
    const safeSnap = {
      mana: { avail: 5 },
      me: { hp: 20, armor: 0, heroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 5 } },
      opp: { minions: [] },
    };
    assert(zeeDoubleBattlecryPenalty(zeePlays, safeSnap, {}) > 0, "安全场面仍应惩罚杂毛吃双倍战吼");

    const heroLine = (o) => {
      const prompt = buildFreePlanPrompt({ boardSnapshot: board({ avail: 5, ...o }) });
      return (prompt.match(/我方英雄[^|\n]*/) || [""])[0];
    };
    assert(
      heroLine({ weapon: { name: "炽炎战斧", atk: 3 }, atk: 0, rem: 0 }).includes("攻3，可攻1"),
      "Prompt 应合并武器攻击力并给可攻次数"
    );
    assert(
      heroLine({
        atk: 0, rem: 0,
        hand: [{ id: 1, name: "炽炎战斧", cardId: "CS2_105", cost: 2, type: "W", atk: 3 }],
      }).includes("先提刀/加攻后可攻"),
      "手握武器时应提示先提刀可攻"
    );
    assert(
      heroLine({
        atk: 0, rem: 0,
        hand: [{ id: 1, name: "奥术智慧", cardId: "CS2_023", cost: 3, type: "S" }],
      }).includes("不可攻"),
      "无提刀/加攻手段仍应写不可攻"
    );
    console.log("  [PASS] 5) 对称战吼AOE / 0费减费巨人 / 兹伊urgent / 武器攻击与提刀文案");
  }
};
