"use strict";

const { assert } = require("../helpers");
const { parseCoachResponse } = require("../../../src/core/aiCoach");
const {
  sanitizeCoachSteps,
  sanitizeCoachOrder,
  fitStepsText,
  splitByKnownNames,
  MAX_STEPS,
} = require("../../../src/core/coachSteps");

/**
 * 18f. D41 `steps` 操作命令协议。
 *   ① 数组直接出竖排命令，不再靠 `→` 拆；
 *   ② 模型退化成「多张牌用空格连一条」时仍能拆开，带逗号的牌名不被切碎；
 *   ③ 敌方空场时「解怪/冻怪」话术被拦截，有怪时正常放行。
 * 从 18 拆出：18 已贴 20KB 红线，且这是**协议变更**，单独成节更好定位。
 */

function mkSnap({ hand = [], minions = [], oppMinions = [], avail = 4 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    me: {
      hp: 30,
      armor: 0,
      hand: hand.map((name, i) => ({ id: 100 + i, name, cost: 2 })),
      minions,
      locations: [],
    },
    opp: { hp: 30, armor: 0, minions: oppMinions },
    mana: { avail, max: avail },
  };
}

module.exports = async function runSection18f() {
  // 1) 新协议：steps 数组原样出命令，且不含箭头
  {
    const snap = mkSnap({ hand: ["滑行者巨怪", "柳牙的腿", "纳拉雷克斯，龙群先锋"] });
    const parsed = parseCoachResponse(
      JSON.stringify({
        pick: "A",
        steps: ["打出 滑行者巨怪", "打出 柳牙的腿", "打出 纳拉雷克斯，龙群先锋"],
        reason: "先铺场再留大怪压节奏",
      }),
      { boardSnapshot: snap }
    );
    assert(parsed && Array.isArray(parsed.steps), "steps 数组必须原样返回数组");
    assert(parsed.steps.length === 3, `三条命令应保留三条，实际 ${JSON.stringify(parsed.steps)}`);
    assert(parsed.steps[0] === "打出 滑行者巨怪", `命令要保留动词，实际 ${parsed.steps[0]}`);
    assert(!parsed.steps.join("").includes("→"), "输出里不得再出现箭头");
    assert(!("order" in parsed), "D41 起不再返回 order 字符串");
  }

  // 2) 退化输出：多张牌用空格连在一条，且带逗号的牌名不能被切开
  {
    const dragon = "纳拉雷克斯，龙群先锋";
    const snap = mkSnap({ hand: ["滑行者巨怪", "柳牙的腿", dragon] });
    const joined = "滑行者巨怪 柳牙的腿 纳拉雷克斯，龙群先锋";
    const steps = sanitizeCoachSteps(joined, { boardSnapshot: snap });
    assert(steps.length === 3, `空格连牌应拆成 3 条，实际 ${JSON.stringify(steps)}`);
    assert(steps[2] === dragon, `带逗号的牌名必须完整，实际 ${steps[2]}`);
    assert(
      splitByKnownNames(joined, ["滑行者巨怪", "柳牙的腿", dragon]).length === 3,
      "splitByKnownNames 应按已知牌名切三份"
    );

    // 「打出 A 打出 B」这种带动词的连写也要能拆
    const withVerbs = sanitizeCoachSteps("打出 滑行者巨怪 打出 柳牙的腿", { boardSnapshot: snap });
    assert(withVerbs.length === 2, `带动词的连写应拆成 2 条，实际 ${JSON.stringify(withVerbs)}`);
    assert(withVerbs[1] === "打出 柳牙的腿", `动词要跟着自己的牌名，实际 ${withVerbs[1]}`);

    // 但「随从 解 目标」是一条命令，不能被空格拆开
    const attackSnap = mkSnap({ minions: [{ id: 9, name: "迅猛龙先锋", atk: 3, hp: 2, rem: 1 }] });
    const oneStep = sanitizeCoachSteps("迅猛龙先锋 解 嘲讽怪", { boardSnapshot: attackSnap });
    assert(oneStep.length === 1, `「随从 解 目标」必须是一条，实际 ${JSON.stringify(oneStep)}`);
  }

  // 3) 旧协议兼容：只返回 order 字符串（或字符串里带箭头）也能解析
  {
    const snap = mkSnap({ hand: ["寒冰箭", "火球术"] });
    const legacy = parseCoachResponse(
      '{"pick":"A","order":"寒冰箭 → 火球术","reason":"先冻再补刀"}',
      { boardSnapshot: snap }
    );
    assert(legacy && legacy.steps.length === 2, `旧 order 应兼容成 2 条，实际 ${JSON.stringify(legacy)}`);
    assert(legacy.steps.join("") && !legacy.steps.join("").includes("→"), "兼容路径同样不得输出箭头");
  }

  // 4) 敌方空场：解怪/冻怪话术被拦截；敌方有怪时放行
  {
    const emptyOpp = mkSnap({ hand: ["火球术"], oppMinions: [] });
    const hallucinated = parseCoachResponse(
      '{"pick":"A","steps":["打出 火球术"],"reason":"冻结高攻怪保命"}',
      { boardSnapshot: emptyOpp }
    );
    assert(hallucinated && hallucinated.reason === "", `空场时的解怪话术必须清空，实际 ${JSON.stringify(hallucinated.reason)}`);

    const withOpp = mkSnap({ hand: ["火球术"], oppMinions: [{ id: 7, atk: 8, hp: 8 }] });
    const allowed = parseCoachResponse(
      '{"pick":"A","steps":["火球术 解 8/8 巨怪"],"reason":"解掉高攻怪保命"}',
      { boardSnapshot: withOpp }
    );
    assert(allowed && allowed.reason.includes("高攻怪"), `敌方有怪时解怪话术应放行，实际 ${JSON.stringify(allowed.reason)}`);
  }

  // 5) 空场 Prompt：显式标「空(无随从)」，且不再带会被照抄的解怪例句
  {
    const { buildCoachPrompt } = require("../../../src/core/aiCoach");
    const emptyPrompt = buildCoachPrompt({
      boardSnapshot: mkSnap({ hand: ["火球术"], oppMinions: [] }),
      tactical: { hasActive: true },
      deckName: "任务法",
    });
    assert(emptyPrompt.includes("【敌方场】空(无随从)"), "敌方空场必须显式写成「空(无随从)」");
    assert(emptyPrompt.includes("严禁出现「高攻怪"), "空场 Prompt 必须带禁用语清单");
    assert(!emptyPrompt.includes("冻结高攻怪保命"), "D41：Prompt 不得再带会被 7B 照抄的解怪例句");
    assert(emptyPrompt.includes("不要空打激活或幸运币"), "Prompt 必须提醒别空打跳费牌");
  }

  // 6) 去重 / 兜底 / 判废（原 18 节的清洗用例，按新协议重写）
  {
    const single = mkSnap({ hand: ["禁忌序列", "迅猛龙先锋"] });
    const deduped = sanitizeCoachSteps("1.禁忌序列 2.迅猛龙先锋 3.迅猛龙先锋", { boardSnapshot: single });
    assert(deduped.join("|") === "禁忌序列|迅猛龙先锋", `手牌仅1张必须去重，实际 ${deduped.join("|")}`);

    const two = mkSnap({ hand: ["迅猛龙先锋", "迅猛龙先锋"] });
    const keptTwo = sanitizeCoachSteps("1.迅猛龙先锋 2.迅猛龙先锋", { boardSnapshot: two });
    assert(keptTwo.length === 2, `手牌真有2张必须保留两条，实际 ${JSON.stringify(keptTwo)}`);

    const fallback = sanitizeCoachSteps("1.   ", {
      boardSnapshot: single,
      alternatives: [{ label: "A", summary: "挂任务", steps: ["挂任务：禁忌序列 (1费)"] }],
      pick: "A",
    });
    assert(fallback[0] === "挂任务：禁忌序列", `空输出应回退本地备选，实际 ${JSON.stringify(fallback)}`);

    const gibberish = sanitizeCoachSteps("1-3-2-4-5-6", {
      boardSnapshot: single,
      alternatives: [{ label: "A", summary: "迅猛龙", steps: ["打出 迅猛龙先锋 (2费)"] }],
      pick: "A",
    });
    assert(gibberish[0] === "打出 迅猛龙先锋", `纯数字废话必须回退本地步骤，实际 ${JSON.stringify(gibberish)}`);

    const ungrounded = sanitizeCoachSteps("先打这个再打那个", {
      boardSnapshot: single,
      alternatives: [{ label: "A", summary: "挂任务", steps: ["挂任务：禁忌序列 (1费)"] }],
      pick: "A",
    });
    assert(ungrounded[0] === "挂任务：禁忌序列", `含糊输出必须回退，实际 ${JSON.stringify(ungrounded)}`);

    const actionKept = sanitizeCoachSteps("英雄技能 打脸", { boardSnapshot: single });
    assert(actionKept.length >= 1 && actionKept[0].includes("英雄技能"), `命中动作词不应误杀，实际 ${JSON.stringify(actionKept)}`);
  }

  // 7) 展示收口：单条 18 字、最多 3 条、箭头一律清掉
  {
    const fitted = fitStepsText([
      "打出 一二三四五六七八九十一二三四五六七八九十",
      "点英雄技能",
      "打出 第三张牌",
      "打出 第四张牌",
    ]);
    assert(fitted.length <= MAX_STEPS, `最多 ${MAX_STEPS} 条，实际 ${fitted.length}`);
    assert(fitted[0].length <= 18 && fitted[0].endsWith("…"), `单条必须截断到 18 字，实际 ${fitted[0]}`);
    assert(fitStepsText(["A → B"]).join("") === "A B", "展示层必须把箭头换成空格");
  }

  // 8) 旧入口 sanitizeCoachOrder 仍可用（18c 的逗号保护用例走这条）
  {
    const dragon = "伊瑟拉，翡翠守护巨龙";
    const snap = mkSnap({ hand: ["激活", dragon] });
    const legacyStr = sanitizeCoachOrder(`激活，${dragon}`, { boardSnapshot: snap });
    assert(legacyStr === `激活 → ${dragon}`, `逗号兜底应拆两步且牌名完整，实际 ${legacyStr}`);
  }

  // 9) 0 费跳费牌（D41）：水晶够用时不许空打，差 1 费才允许入选
  {
    const { planTurnPlay } = require("../../../src/core/playAdvisor");
    const mkBoard = (avail) => ({
      availableMana: avail,
      friendlyHand: [
        { id: 1, cardId: "CORE_EX1_169", entityName: "激活", cost: 0, cardType: "SPELL" },
        { id: 2, cardId: "CS2_029", entityName: "火球术", cost: 4, cardType: "SPELL" },
      ],
      handCount: 2,
      friendlyMinions: [],
      friendlyLocations: [],
      friendlyHeroPower: null,
      opponentMinions: [],
      opponentHero: { health: 30, damage: 0, armor: 0 },
      activeQuestCardIds: [],
      hasActiveQuest: false,
    });

    // 5 费：火球术本来就打得起 → 激活纯属浪费手牌
    const rich = planTurnPlay(mkBoard(5), { cardIdIndex: new Map() });
    assert(rich.plan.useCoin === false, `水晶够用时不得打激活，实际 ${JSON.stringify(rich.plan)}`);
    assert(!rich.steps.join("").includes("激活"), `步骤里不得出现激活，实际 ${JSON.stringify(rich.steps)}`);
    assert(rich.plan.plays.some((p) => p.name === "火球术"), "5 费应直接打火球术");

    // 3 费：不跳费就打不出 4 费火球术 → 激活必须入选
    const short = planTurnPlay(mkBoard(3), { cardIdIndex: new Map() });
    assert(short.plan.useCoin === true, `差 1 费时激活应入选，实际 ${JSON.stringify(short.plan)}`);
    assert(short.steps.some((s) => s.includes("激活")), `步骤应包含打出激活，实际 ${JSON.stringify(short.steps)}`);
    assert(short.plan.plays.some((p) => p.name === "火球术"), "跳费后应能打出火球术");
  }

  console.log("[18f] 通过!");
};
