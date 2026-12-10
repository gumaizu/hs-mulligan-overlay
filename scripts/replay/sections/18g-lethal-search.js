"use strict";

const { assert } = require("../helpers");
const { searchLethal, MAX_NODES, MAX_MS, buildContext } = require("../../../src/core/lethalSearch");
const { buildActions } = require("../../../src/core/lethalActions");
const { evaluateBoard } = require("../../../src/core/tacticalEngine");

/**
 * 18g. D42 有界 DFS 过墙斩杀搜索（搜索本体）。
 *
 *   ① 圣盾 / 复生嘲讽要按「先破盾 → 再补刀」建模，不能把圣盾当血量算；
 *   ② 顺序斩杀：先下法强 / 先贴 Buff / 先跳费，再拿这套加成去过墙打脸；
 *   ③ 搜索必须有界：节点/时间预算耗尽时安全退出，返回「没找到」而不是「不可能」。
 *
 * 斩杀警戒与 Prompt 注入在 18h（单文件守 20KB 红线）。
 */

// 夹具：直接喂「解析器原始盘面」（boardState），字段名与 powerParser 一致
function mkBs({ minions = [], oppMinions = [], oppHp = 30, oppArmor = 0, hand = [], mana = 0 } = {}) {
  return {
    active: true,
    phase: "IN_GAME",
    turn: 8,
    displayTurn: 8,
    isMyTurn: true,
    availableMana: mana,
    resources: mana,
    friendlyMinions: minions,
    friendlyHand: hand,
    friendlyHero: { health: 30, damage: 0, armor: 0, atk: 0 },
    opponentMinions: oppMinions,
    opponentHero: { health: oppHp, damage: 0, armor: oppArmor },
  };
}

const attacker = (id, name, atk, health) => ({ id, entityName: name, atk, health });

module.exports = async function runSection18g() {
  console.log("\n=== 18g. D42 过墙斩杀搜索（有界 DFS）断言 ===");

  // -------------------------------------------------------------------------
  // 1) 圣盾 / 复生嘲讽：先破盾、再补刀、最后全员打脸
  // -------------------------------------------------------------------------
  {
    // 三个 3/2 打「0/3 圣盾嘲讽」+ 敌 3 血：
    // 甲撞上去只破盾（0 伤），乙才能把墙打死，丙才有脸可打。
    const shield = searchLethal(
      mkBs({
        minions: [attacker(1, "甲", 3, 2), attacker(2, "乙", 3, 2), attacker(3, "丙", 3, 2)],
        oppMinions: [{ id: 11, entityName: "盾墙", atk: 0, health: 3, taunt: true, divineShield: true }],
        oppHp: 3,
      })
    );
    assert(shield.found, `圣盾嘲讽应能过墙斩杀，实际 ${JSON.stringify(shield)}`);
    assert(
      shield.steps[0] === "甲 破 盾墙(圣盾)",
      `破盾必须说「破」而不是「撞」，实际 ${shield.steps[0]}`
    );
    assert(shield.steps[1] === "乙 撞 盾墙(击杀)", `破盾之后才是击杀，实际 ${shield.steps[1]}`);
    assert(
      shield.steps[2] && shield.steps[2].includes("打脸") && shield.steps[2].includes("3伤"),
      `墙倒了之后剩下的随从必须打脸，实际 ${shield.steps[2]}`
    );

    // 0/3 复生嘲讽：要连杀两次（第一次击杀后回 1 血），第三只手才能打脸
    const reborn = searchLethal(
      mkBs({
        minions: [attacker(1, "甲", 3, 2), attacker(2, "乙", 3, 2), attacker(3, "丙", 3, 2)],
        oppMinions: [{ id: 11, entityName: "复生墙", atk: 0, health: 3, taunt: true, reborn: true }],
        oppHp: 3,
      })
    );
    assert(reborn.found, `复生嘲讽应能补刀过墙，实际 ${JSON.stringify(reborn)}`);
    assert(
      reborn.steps.filter((s) => s.includes("复生墙")).length === 2,
      `复生墙必须被杀两次，实际 ${JSON.stringify(reborn.steps)}`
    );
    assert(
      reborn.steps[reborn.steps.length - 1].includes("打脸"),
      `补刀完必须收尾打脸，实际 ${JSON.stringify(reborn.steps)}`
    );

    // 同样一面复生墙，但只有两个随从 → 补刀完没有脸伤，必须诚实返回不可斩
    const rebornShort = searchLethal(
      mkBs({
        minions: [attacker(1, "甲", 3, 2), attacker(2, "乙", 3, 2)],
        oppMinions: [{ id: 11, entityName: "复生墙", atk: 0, health: 3, taunt: true, reborn: true }],
        oppHp: 3,
      })
    );
    assert(!rebornShort.found, "随从不够补刀时绝不能报斩杀");
    assert(rebornShort.steps.length === 0, "没找到斩杀就不能吐步骤");
  }

  // -------------------------------------------------------------------------
  // 2) 顺序斩杀：先法强 / 先 Buff / 先跳费，再过墙打脸
  // -------------------------------------------------------------------------
  {
    // 狗头人地卜师(+1法强) + 寒冰箭×2：不下法强只有 6 伤，敌 8 血打不死
    const sp = searchLethal(
      mkBs({
        oppHp: 8,
        mana: 5,
        hand: [
          { cardId: "EX1_008", entityName: "狗头人地卜师", cost: 1 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        ],
      })
    );
    assert(sp.found, `法强加成后应够斩杀，实际 ${JSON.stringify(sp)}`);
    assert(
      sp.steps[0] === "下场 狗头人地卜师 (法强+1)",
      `必须先下法强再放伤害，实际 ${JSON.stringify(sp.steps)}`
    );
    assert(sp.steps[1] === "寒冰箭 打脸 (4伤)", `法强下地后寒冰箭应是 3+1=4 伤，实际 ${sp.steps[1]}`);

    // 力量祝福(+3攻) 贴 4/2 步兵 → 7 攻打脸，敌 7 血
    const buff = searchLethal(
      mkBs({
        minions: [attacker(1, "步兵", 4, 2)],
        oppHp: 7,
        mana: 1,
        hand: [{ cardId: "CS2_087", entityName: "力量祝福", cost: 1 }],
      })
    );
    assert(buff.found, `贴 Buff 后应够斩杀，实际 ${JSON.stringify(buff)}`);
    assert(
      buff.steps[0] === "力量祝福 贴 步兵 (+3攻)" && buff.steps[1].includes("7伤"),
      `必须先贴再打，实际 ${JSON.stringify(buff.steps)}`
    );

    // 3 费 + 幸运币 + 寒冰箭×2：4 费才够打两发，跳费是必要的
    const coin = searchLethal(
      mkBs({
        oppHp: 6,
        mana: 3,
        hand: [
          { cardId: "GAME_005", entityName: "幸运币", cost: 0 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        ],
      })
    );
    assert(coin.found, `跳费后应够斩杀，实际 ${JSON.stringify(coin)}`);
    assert(
      coin.steps.some((s) => s === "打出 幸运币 (+1费)"),
      `这条线必须用上幸运币，实际 ${JSON.stringify(coin.steps)}`
    );

    // 反例：同样的两发寒冰箭，但只有 2 费、也没有跳费 → 只能打一发
    const noMana = searchLethal(
      mkBs({
        oppHp: 6,
        mana: 2,
        hand: [
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        ],
      })
    );
    assert(!noMana.found, "费用不够时必须老实说斩不掉");

    // 反例：硬币在手里但根本不需要（4 费打一发 3 伤就够）→ 不许空打跳费牌
    const coinUseless = searchLethal(
      mkBs({
        oppHp: 3,
        mana: 4,
        hand: [
          { cardId: "GAME_005", entityName: "幸运币", cost: 0 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        ],
      })
    );
    assert(coinUseless.found, `4 费打一发寒冰箭就够，实际 ${JSON.stringify(coinUseless)}`);
    assert(
      !coinUseless.steps.some((s) => s.includes("幸运币")),
      `用不上的跳费牌绝不能塞进方案，实际 ${JSON.stringify(coinUseless.steps)}`
    );
  }

  // -------------------------------------------------------------------------
  // 3) 有界搜索：节点 / 时间预算耗尽要安全退出，不卡主流程
  // -------------------------------------------------------------------------
  {
    const hardBs = mkBs({
      minions: Array.from({ length: 7 }, (_, i) => attacker(100 + i, `小兵${i}`, 2, 3)),
      oppMinions: [
        { id: 1, entityName: "墙A", atk: 1, health: 9, taunt: true },
        { id: 2, entityName: "墙B", atk: 1, health: 9, taunt: true },
      ],
      oppHp: 20,
      mana: 10,
      hand: [
        { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
      ],
    });

    // 节点预算压到 1 → 立刻以 aborted:"nodes" 收手，不抛异常、不返回 found
    const byNodes = searchLethal(hardBs, { maxNodes: 1 });
    assert(byNodes.found === false, "预算耗尽时 found 必须是 false");
    assert(byNodes.aborted === "nodes", `节点预算耗尽要标 aborted:"nodes"，实际 ${byNodes.aborted}`);
    assert(byNodes.steps.length === 0, "预算耗尽不能吐半截步骤");

    // 时间预算压到负数 → 节点数过 16 就 aborted:"time"
    const byTime = searchLethal(hardBs, { maxMs: -1 });
    assert(byTime.found === false, "时间预算耗尽时 found 必须是 false");
    assert(byTime.aborted === "time", `时间预算耗尽要标 aborted:"time"，实际 ${byTime.aborted}`);

    // 真实局面：必须在 15ms 量级内收手，绝不能拖住 100ms 的推送节奏
    const t0 = Date.now();
    const real = searchLethal(hardBs);
    const elapsed = Date.now() - t0;
    assert(elapsed < 200, `斩杀搜索耗时必须远小于 100ms 推送间隔，实际 ${elapsed}ms`);
    assert(
      real.aborted === null || real.aborted === "nodes" || real.aborted === "time",
      "aborted 只能是三种取值之一"
    );
    assert(MAX_NODES === 3000 && MAX_MS === 15, `预算常量应为 3000/15，实际 ${MAX_NODES}/${MAX_MS}`);

    // 远未到斩杀线：根节点上界就剪掉，一个节点都不展开
    const far = searchLethal(mkBs({ oppHp: 30, minions: [attacker(1, "甲", 2, 2)] }));
    assert(far.found === false && far.pruned === true && far.nodes === 0, "上界不够时必须根节点直接剪枝");

    // 建模自检：动作池把硬币认成跳费，把寒冰箭认成穿透直伤
    const ctx = buildContext(
      mkBs({
        oppHp: 10,
        mana: 3,
        minions: [attacker(1, "甲", 2, 2)],
        oppMinions: [{ id: 9, entityName: "墙", atk: 0, health: 2, taunt: true }],
        hand: [
          { cardId: "GAME_005", entityName: "幸运币", cost: 0 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        ],
      })
    );
    assert(ctx.oppHp === 10 && ctx.mana === 3, `buildContext 应读到血量与法力，实际 ${ctx.oppHp}/${ctx.mana}`);
    assert(ctx.taunts.length === 1 && ctx.attackers.length === 1, "buildContext 应认出 1 面墙 / 1 个攻击者");
    const kinds = buildActions(
      mkBs({
        hand: [
          { cardId: "GAME_005", entityName: "幸运币", cost: 0 },
          { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
        ],
      }),
      null,
      0
    ).map((a) => a.kind);
    assert(
      kinds.includes("tempMana") && kinds.includes("damage"),
      `动作池应含跳费与直伤，实际 ${JSON.stringify(kinds)}`
    );
  }

  // -------------------------------------------------------------------------
  // 4) 接入战术引擎：两段式算不出的线由 DFS 兜住，并回填红色斩杀卡字段
  // -------------------------------------------------------------------------
  {
    const tacBuff = evaluateBoard(
      mkBs({
        minions: [attacker(1, "步兵", 4, 2)],
        oppHp: 7,
        mana: 1,
        hand: [{ cardId: "CS2_087", entityName: "力量祝福", cost: 1 }],
      }),
      { cardIdIndex: null }
    );
    assert(tacBuff.hasLethal === true, "贴 Buff 才能斩的局面，战术引擎必须给出 hasLethal");
    assert(
      tacBuff.lethalSteps[0] === "力量祝福 贴 步兵 (+3攻)",
      `斩杀步骤要保留「先贴再打」的顺序，实际 ${JSON.stringify(tacBuff.lethalSteps)}`
    );
    assert(
      tacBuff.maxTotalDamage >= tacBuff.oppEffectiveHp,
      "命中斩杀时 maxTotalDamage 至少要覆盖有效血量"
    );

    const tacShield = evaluateBoard(
      mkBs({
        minions: [attacker(1, "甲", 3, 2), attacker(2, "乙", 3, 2), attacker(3, "丙", 3, 2)],
        oppMinions: [{ id: 11, entityName: "盾墙", atk: 0, health: 3, taunt: true, divineShield: true }],
        oppHp: 3,
      }),
      { cardIdIndex: null }
    );
    assert(tacShield.hasLethal === true, "圣盾墙过墙斩杀必须被战术引擎识别");
    assert(
      tacShield.lethalSteps.some((s) => s.includes("破 盾墙")),
      `战术引擎的步骤也要说「破盾」，实际 ${JSON.stringify(tacShield.lethalSteps)}`
    );
  }

  console.log("[18g] 通过!");
};
