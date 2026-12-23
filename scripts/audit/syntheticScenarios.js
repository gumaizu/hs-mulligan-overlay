"use strict";

/**
 * 5 组合成高压局面实测（turnSimulator + Gemini 云端自由规划 + planValidator）。
 */
const { redactSecret } = require("../../src/core/coachProvider");
const { simulateTurnLines } = require("../../src/core/turnSimulator");
const { isPointlessCoinLine } = require("../../src/core/tempoDiscipline");
const {
  FREE_PLAN_TIMEOUT_MS,
  FREE_PLAN_REASONING_EFFORT,
  MAX_FREE_PROMPT_CHARS,
  buildFreePlanPrompt,
} = require("../../src/core/freePlan");
const { validatePlan } = require("../../src/core/planValidator");
const { GeminiClient } = require("../../src/main/geminiClient");
const { checkBoardInvariants } = require("./invariants");

const AUDIT_CLOUD_TIMEOUT_MS = 25000;
const num = (v, d = 0) => (v == null || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));

function buildSyntheticScenarios() {
  return [
    {
      name: "1_复杂随从交换与嘲讽圣盾破盾",
      deckName: "圣契骑",
      oppArchetype: "防战",
      expectedTerms: ["嘲讽", "圣盾", "奉献"],
      candidates: [
        { id: "c1", label: "奉献接冰川", plays: [{ name: "奉献", cardId: "CS2_093", cost: 3, type: "S", aoe: true }, { name: "冰川裂片", cardId: "UNG_205", cost: 1, type: "M", atk: 2, hp: 1 }], attack: "trade" },
        { id: "c2", label: "王者接冰川", plays: [{ name: "王者祝福", cardId: "CS2_092", cost: 4, type: "S" }, { name: "冰川裂片", cardId: "UNG_205", cost: 1, type: "M", atk: 2, hp: 1 }], attack: "trade" },
      ],
      snap: {
        active: true, turn: 11, displayTurn: 6, isMyTurn: true,
        mana: { avail: 6, max: 6, used: 0, oppMax: 5 },
        me: {
          hp: 22, armor: 0, spellPower: 0, handCount: 4, heroPower: { cost: 2, ready: true },
          minions: [
            { id: 101, pos: 1, cardId: "ICC_038", name: "正义保护者", atk: 1, hp: 1, taunt: true, shield: true, rem: 1, canHitFace: true },
            { id: 102, pos: 2, cardId: "CS2_179", name: "森金持盾卫士", atk: 3, hp: 5, taunt: true, rem: 1, canHitFace: true },
          ],
          hand: [
            { id: 201, cardId: "CS2_093", name: "奉献", cost: 3, type: "S", aoe: true },
            { id: 202, cardId: "CS2_092", name: "王者祝福", cost: 4, type: "S" },
            { id: 203, cardId: "UNG_205", name: "冰川裂片", cost: 1, type: "M", atk: 2, hp: 1 },
            { id: 204, cardId: "CS2_039", name: "风怒", cost: 2, type: "S" },
          ],
        },
        opp: {
          classZh: "战士", hp: 24, armor: 4,
          minions: [
            { id: 301, pos: 1, cardId: "EX1_383", name: "提里奥·弗丁", atk: 6, hp: 6, taunt: true, shield: true },
            { id: 302, pos: 2, cardId: "EX1_007", name: "苦痛侍僧", atk: 1, hp: 3 },
          ],
        },
      },
    },
    {
      name: "2_法强跳币直伤跨费精准斩杀",
      deckName: "法强法",
      oppArchetype: "控制术",
      expectedTerms: ["法术伤害+1", "造成6点伤害"],
      candidates: [
        {
          id: "c1", label: "幸运币血法寒冰箭火球",
          plays: [
            { name: "幸运币", cardId: "GAME_005", cost: 0, type: "S", isTempMana: true },
            { name: "血法师萨尔诺斯", cardId: "EX1_012", cost: 2, type: "M", atk: 1, hp: 1, spellPower: 1 },
            { name: "寒冰箭", cardId: "CS2_024", cost: 2, type: "S", damage: 3 },
            { name: "火球术", cardId: "CS2_029", cost: 4, type: "S", damage: 6 },
          ],
          attack: "face",
        },
        { id: "c2", label: "只打火球寒冰箭", plays: [{ name: "火球术", cardId: "CS2_029", cost: 4, type: "S", damage: 6 }, { name: "寒冰箭", cardId: "CS2_024", cost: 2, type: "S", damage: 3 }], attack: "face" },
      ],
      snap: {
        active: true, turn: 13, displayTurn: 7, isMyTurn: true,
        mana: { avail: 7, max: 7, used: 0, oppMax: 7 },
        me: {
          hp: 9, armor: 0, spellPower: 0, handCount: 4, heroPower: { cost: 2, ready: true }, minions: [],
          hand: [
            { id: 211, cardId: "EX1_012", name: "血法师萨尔诺斯", cost: 2, type: "M", atk: 1, hp: 1, spellPower: 1 },
            { id: 212, cardId: "CS2_029", name: "火球术", cost: 4, type: "S", damage: 6 },
            { id: 213, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S", damage: 3 },
            { id: 214, cardId: "GAME_005", name: "幸运币", cost: 0, type: "S", isCoin: true },
          ],
        },
        opp: {
          classZh: "术士", hp: 11, armor: 0,
          minions: [{ id: 311, pos: 1, cardId: "FP1_012", name: "淤泥喷射者", atk: 3, hp: 5, taunt: true }],
        },
      },
    },
    {
      name: "3_满手10张动态0费减费与皮肤币防爆牌",
      deckName: "元素萨",
      oppArchetype: "节奏贼",
      expectedTerms: ["0费", "女巫的学徒", "奥术智慧"],
      candidates: [
        {
          id: "c1", label: "学徒接哀嚎蒸汽不爆牌",
          plays: [
            { name: "女巫的学徒", cardId: "CORE_GIL_531", cost: 0, type: "M", atk: 0, hp: 2 },
            { name: "哀嚎蒸汽", cardId: "WC_042", cost: 1, type: "M", atk: 1, hp: 3 },
            { name: "苦痛侍僧", cardId: "EX1_007", cost: 3, type: "M", atk: 1, hp: 3 },
            { name: "闪电箭", cardId: "EX1_238", cost: 1, type: "S", damage: 3 },
          ],
          attack: "trade",
        },
      ],
      snap: {
        active: true, turn: 9, displayTurn: 5, isMyTurn: true,
        mana: { avail: 5, max: 5, used: 0, oppMax: 5 },
        me: {
          hp: 19, armor: 0, spellPower: 0, handCount: 10, heroPower: { cost: 2, ready: true },
          minions: [{ id: 121, pos: 1, cardId: "UNG_205", name: "冰川裂片", atk: 2, hp: 1, rem: 1, canHitFace: true }],
          hand: [
            { id: 221, cardId: "CORE_GIL_531", name: "女巫的学徒", cost: 0, type: "M", base: { cost: 0 } },
            { id: 222, cardId: "CS2_023", name: "奥术智慧", cost: 0, type: "S", base: { cost: 3 } },
            { id: 223, cardId: "WC_042", name: "哀嚎蒸汽", cost: 1, type: "M", base: { cost: 1 } },
            { id: 224, cardId: "EX1_238", name: "闪电箭", cost: 1, type: "S", damage: 3 },
            { id: 225, cardId: "DINO_COIN1", name: "幸运币", cost: 0, type: "S", isCoin: true },
            { id: 226, cardId: "EX1_007", name: "苦痛侍僧", cost: 3, type: "M" },
            { id: 227, cardId: "EX1_059", name: "疯狂的炼金师", cost: 2, type: "M" },
            { id: 228, cardId: "GVG_001", name: "烈焰轰击", cost: 2, type: "S" },
            { id: 229, cardId: "CS2_057", name: "暗影箭", cost: 3, type: "S" },
            { id: 230, cardId: "CS2_039", name: "风怒", cost: 2, type: "S" },
          ],
        },
        opp: {
          classZh: "潜行者", hp: 20, armor: 0,
          minions: [{ id: 321, pos: 1, cardId: "CS2_179", name: "森金持盾卫士", atk: 3, hp: 5, taunt: true }],
        },
      },
    },
    {
      name: "4_地标护甲联动与武器英雄攻击",
      deckName: "防战",
      oppArchetype: "快攻瞎",
      expectedTerms: ["起源熔炉", "前锋战斧", "消耗3点护甲值"],
      candidates: [
        { id: "c1", label: "下炼金师冰川砍苦痛", plays: [{ name: "疯狂的炼金师", cardId: "EX1_059", cost: 2, type: "M", atk: 2, hp: 2 }, { name: "冰川裂片", cardId: "UNG_205", cost: 1, type: "M", atk: 2, hp: 1 }], attack: "trade" },
      ],
      snap: {
        active: true, turn: 11, displayTurn: 6, isMyTurn: true,
        mana: { avail: 6, max: 6, used: 0, oppMax: 5 },
        me: {
          hp: 21, armor: 6, atk: 3, rem: 1, spellPower: 0, handCount: 3, heroPower: { cost: 2, ready: true },
          weapon: { cardId: "BAR_844", name: "前锋战斧", atk: 3, durability: 2 },
          locations: [{ id: 141, pos: 1, cardId: "BE_561", name: "起源熔炉", charges: 2, ready: true, cooldown: 0 }],
          minions: [{ id: 131, pos: 2, cardId: "CS2_179", name: "森金持盾卫士", atk: 3, hp: 5, taunt: true, rem: 1, canHitFace: true }],
          hand: [
            { id: 241, cardId: "EX1_059", name: "疯狂的炼金师", cost: 2, type: "M", atk: 2, hp: 2 },
            { id: 242, cardId: "UNG_205", name: "冰川裂片", cost: 1, type: "M", atk: 2, hp: 1 },
            { id: 243, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
          ],
        },
        opp: {
          classZh: "恶魔猎手", hp: 22, armor: 0,
          minions: [
            { id: 341, pos: 1, cardId: "FP1_012", name: "淤泥喷射者", atk: 3, hp: 5, taunt: true },
            { id: 342, pos: 2, cardId: "EX1_007", name: "苦痛侍僧", atk: 1, hp: 3 },
          ],
        },
      },
    },
    {
      name: "5_任务法6之8推进与幸运币克制",
      deckName: "任务法",
      oppArchetype: "跳费德",
      expectedTerms: ["禁忌序列", "6/8", "发现8张牌"],
      candidates: [
        { id: "c1", label: "远古雕文接寒冰箭", plays: [{ name: "远古雕文", cardId: "UNG_941", cost: 2, type: "S" }, { name: "寒冰箭", cardId: "CS2_024", cost: 2, type: "S", damage: 3 }], attack: "trade" },
        { id: "c2", label: "浪费币打远古雕文", plays: [{ name: "幸运币", cardId: "GAME_005", cost: 0, type: "S", isTempMana: true }, { name: "远古雕文", cardId: "UNG_941", cost: 2, type: "S" }, { name: "寒冰箭", cardId: "CS2_024", cost: 2, type: "S", damage: 3 }], attack: "trade" },
      ],
      snap: {
        active: true, turn: 7, displayTurn: 4, isMyTurn: true,
        mana: { avail: 4, max: 4, used: 0, oppMax: 5 },
        me: {
          hp: 25, armor: 0, spellPower: 0, handCount: 3, heroPower: { cost: 2, ready: true }, minions: [],
          activeQuests: ["TLC_460"],
          activeQuestDetails: [{ cardId: "TLC_460", name: "禁忌序列", progress: 6, total: 8 }],
          hand: [
            { id: 251, cardId: "UNG_941", name: "远古雕文", cost: 2, type: "S" },
            { id: 252, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S", damage: 3 },
            { id: 253, cardId: "GAME_005", name: "幸运币", cost: 0, type: "S", isCoin: true },
          ],
        },
        opp: {
          classZh: "德鲁伊", hp: 28, armor: 2,
          minions: [{ id: 351, pos: 1, cardId: "EX1_007", name: "苦痛侍僧", atk: 1, hp: 3 }],
        },
      },
    },
  ];
}

async function auditSyntheticScenarios({ cardIdIndex, cardTextIndex, providerCfg, noCloud }) {
  const scenarios = buildSyntheticScenarios();
  const useCloud = !noCloud && providerCfg.configured;
  const client = useCloud
    ? new GeminiClient({ apiKey: providerCfg.apiKey, model: providerCfg.model, timeoutMs: AUDIT_CLOUD_TIMEOUT_MS })
    : null;
  const results = [];

  for (const sc of scenarios) {
    const t0 = Date.now();
    const sim = simulateTurnLines(sc.snap, sc.candidates, { cardIdIndex, cardTextIndex });
    const simMs = Date.now() - t0;
    const simPlays = sim && sim.bestLine ? sim.bestLine.plays.map((p) => p.name) : [];
    const simPointlessCoin =
      sim && sim.bestLine
        ? isPointlessCoinLine(sim.bestLine.plays, sc.snap.mana.avail, { cardTextIndex, boardSnapshot: sc.snap })
        : false;

    const prompt = buildFreePlanPrompt({
      boardSnapshot: sc.snap,
      deckName: sc.deckName,
      oppArchetype: sc.oppArchetype,
      cardTextIndex,
    });
    const promptChecks = {
      len: prompt.length,
      withinBudget: prompt.length <= MAX_FREE_PROMPT_CHARS,
      hasQuestionCost: /\?费/.test(prompt),
      missingExpectedTerms: sc.expectedTerms.filter((t) => !prompt.includes(t)),
    };

    const cloud = {
      enabled: useCloud,
      firstValid: false,
      retried: false,
      finalValid: false,
      latencyMs: 0,
      firstLatencyMs: 0,
      overProdTimeout: false,
      steps: [],
      reason: "",
      error: "",
    };
    if (client) {
      const r1 = await client.generateFreePlan(prompt, {
        timeoutMs: AUDIT_CLOUD_TIMEOUT_MS,
        reasoningEffort: FREE_PLAN_REASONING_EFFORT,
      });
      cloud.firstLatencyMs = num(r1 && r1.latencyMs);
      cloud.latencyMs += cloud.firstLatencyMs;
      cloud.overProdTimeout = cloud.firstLatencyMs > FREE_PLAN_TIMEOUT_MS;
      if (r1 && r1.ok && r1.advice) {
        const c1 = validatePlan({ boardSnapshot: sc.snap, actions: r1.advice.steps, cardIdIndex, cardTextIndex });
        cloud.firstValid = c1.ok;
        if (c1.ok) {
          cloud.finalValid = true;
          cloud.steps = c1.steps;
          cloud.reason = r1.advice.reason || "";
        } else {
          cloud.retried = true;
          cloud.error = `first_invalid: ${c1.reason}`;
          const retryPrompt = buildFreePlanPrompt({
            boardSnapshot: sc.snap,
            deckName: sc.deckName,
            oppArchetype: sc.oppArchetype,
            cardTextIndex,
            correction: c1.reason,
          });
          const r2 = await client.generateFreePlan(retryPrompt, {
            timeoutMs: AUDIT_CLOUD_TIMEOUT_MS,
            reasoningEffort: FREE_PLAN_REASONING_EFFORT,
          });
          cloud.latencyMs += num(r2 && r2.latencyMs);
          if (r2 && r2.ok && r2.advice) {
            const c2 = validatePlan({ boardSnapshot: sc.snap, actions: r2.advice.steps, cardIdIndex, cardTextIndex });
            cloud.finalValid = c2.ok;
            if (c2.ok) {
              cloud.steps = c2.steps;
              cloud.reason = r2.advice.reason || "";
              cloud.error = "";
            } else {
              cloud.error = `retry_invalid: ${c2.reason}`;
            }
          } else {
            cloud.error = redactSecret(
              String((r2 && r2.error) || (r2 && r2.status) || "retry_failed"),
              providerCfg.apiKey
            );
          }
        }
      } else {
        cloud.error = redactSecret(
          String((r1 && r1.error) || (r1 && r1.status) || "request_failed"),
          providerCfg.apiKey
        );
      }
    }

    const invariants = checkBoardInvariants(sc.snap, {
      simPlays: sim && sim.bestLine ? sim.bestLine.plays : [],
      cardTextIndex,
    });
    results.push({ name: sc.name, simMs, simPlays, simPointlessCoin, promptChecks, invariants, cloud });
  }
  return results;
}

module.exports = { buildSyntheticScenarios, auditSyntheticScenarios };
