"use strict";

const { assert } = require("../helpers");
const {
  MAX_ANCHOR_CHARS,
  MAX_PLAN_CHARS,
  MAX_TRIGGERS,
  createGamePlan,
  normalizeTriggers,
} = require("../../../src/core/gamePlan");
const {
  MAX_MULLIGAN_PROMPT_CHARS,
  MAX_LOOKAHEAD_PROMPT_CHARS,
  buildMulliganPrompt,
  parseMulliganResponse,
  mergeAiMulligan,
  buildLookaheadPrompt,
  parseLookaheadResponse,
} = require("../../../src/core/planCoach");
const { buildMulliganSlots } = require("../../../src/core/slotAdvisor");
const { setArenaTierIndex } = require("../../../src/core/arenaTierDb");

/**
 * 52. D86 起手留牌 + 动态对局锚点 + 简单回合后台前瞻。
 *
 *   ① 锚点状态机：设置 / 合并 / 回溯清空 / 上限；
 *   ② 留牌与前瞻的 Prompt 与 JSON 解析（越界槽位、超长字段、垃圾输入）；
 *   ③ 贴牌条叠加：AI 结论只覆盖徽章与理由，本地增益不动；
 *   ④ 控制器：留牌成功写锚点、失败静默、换牌结束作废晚到响应；
 *   ⑤ 简单回合只发一次前瞻，结果只写状态、不动当前建议；
 *   ⑥ 两条 Prompt 的注入位置与空数据零字数。
 */

const ANGER = { cardId: "ANGER", name: "愤怒", cost: 2, type: "S" };
const unit = (id, name, atk, hp, extra = {}) => ({ id, name, atk, hp, rem: 1, canHitFace: true, ...extra });

function mkSnap({ mana = 4, hand = [], turn = 5, me = [], opp = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    mana: { avail: mana, max: 10 },
    me: { hp: 30, armor: 0, spellPower: 0, hand, handCount: hand.length, minions: me },
    opp: { hp: 30, armor: 0, minions: opp, classZh: "德鲁伊" },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

module.exports = async function runSection52() {
  console.log("\n=== 52. D86 锚点状态机与规划 Prompt ===");

  // -------------------------------------------------------------------------
  // 1) 锚点状态机：设置 / 合并 / 回溯 / 上限
  // -------------------------------------------------------------------------
  {
    const plan = createGamePlan();
    assert(plan.promptText() === "", "空计划必须零字数");

    plan.applyMulligan({ anchor: "  铺场抢血，\n5 费前压死  ", triggers: ["对手到5费", "对手到5费", "我方≤15血"], turn: 0 });
    const snap = plan.snapshot();
    assert(snap.anchor === "铺场抢血， 5 费前压死", `锚点应压平换行，实际 ${snap.anchor}`);
    assert(snap.triggers.length === 2, `触发器应去重，实际 ${snap.triggers.join("/")}`);
    assert(plan.promptText() === "【锚点】铺场抢血， 5 费前压死", `注入串不符：${plan.promptText()}`);

    // 前瞻只回前瞻：锚点与触发器必须原样留着
    const changed = plan.applyLookahead({ nextTurnPlan: "先解场再铺" }, { turn: 6 });
    assert(changed === true, "只回前瞻也算写成功");
    const after = plan.snapshot();
    assert(after.anchor === snap.anchor, "空锚点不得覆盖旧锚点");
    assert(after.triggers.length === 2, "空触发器不得覆盖旧触发器");
    assert(plan.promptText().includes("【前瞻】先解场再铺"), "前瞻行应出现在注入串里");
    assert(plan.promptText().indexOf("【锚点】") < plan.promptText().indexOf("【前瞻】"), "锚点在前、前瞻在后");

    // 全空 → 不算写成功
    assert(plan.applyLookahead({}, { turn: 7 }) === false, "全空前瞻不得改状态");

    // 回溯：回合倒退清空
    plan.observeTurn(6);
    assert(plan.snapshot().anchor !== "", "正常推进不得清空");
    plan.observeTurn(3);
    assert(plan.snapshot().anchor === "" && plan.promptText() === "", "回溯必须清空锚点");

    // 上限
    plan.applyMulligan({ anchor: "长".repeat(120), triggers: Array.from({ length: 8 }, (_, i) => `条件${i}`) });
    assert(plan.snapshot().anchor.length === MAX_ANCHOR_CHARS, `锚点应截到 ${MAX_ANCHOR_CHARS}，实际 ${plan.snapshot().anchor.length}`);
    assert(plan.snapshot().triggers.length === MAX_TRIGGERS, `触发器最多 ${MAX_TRIGGERS} 条`);
    assert(normalizeTriggers([{ when: "对手到7费" }, { action: "无 when" }]).length === 1, "对象形式只认 when/condition/text");

    plan.reset();
    assert(plan.snapshot().anchor === "" && plan.snapshot().nextTurnPlan === "", "reset 必须全清");
    console.log("  [PASS] 锚点状态机：设置 / 合并不覆盖 / 回溯清空 / 截断与条数上限");
  }

  // -------------------------------------------------------------------------
  // 2) 留牌 Prompt 与解析
  // -------------------------------------------------------------------------
  {
    const cardIdIndex = new Map([
      ["T_AOE", { name: "横扫", cost: 4, type: "S" }],
      ["T_ONE", { name: "小精灵", cost: 1, type: "M" }],
    ]);
    const cardTextIndex = new Map([
      ["T_AOE", "对一个随从造成4点伤害，并对所有其他敌人造成1点伤害。"],
      ["T_ONE", ""],
    ]);
    const cards = [
      { cardId: "T_AOE", entityName: "横扫", zonePos: 1 },
      { cardId: "T_ONE", entityName: "小精灵", zonePos: 2 },
    ];
    const args = {
      cards,
      deckName: "控制法",
      deckClass: "法师",
      isCoin: true,
      opponentClassZh: "德鲁伊",
      oppArchetype: "跳费德",
      metaMatch: { name: "标准样本", winRate: 59, favored: [{ hero: "德鲁伊", winRate: 64 }] },
      cardIdIndex,
      cardTextIndex,
      stats: { cards: [{ cardId: "T_AOE", keepRate: 61.4, baseImpact: 1.2 }] },
    };
    const prompt = buildMulliganPrompt(args);
    assert(prompt.includes("后手（有硬币）"), "应标明后手");
    assert(prompt.includes("1. [4费] 横扫"), `应带费用与牌名：${prompt.slice(0, 120)}`);
    assert(prompt.includes("留率61% 增益+1.2"), "应带本地统计参考");
    assert(prompt.includes("德鲁伊-跳费德") && prompt.includes("对德鲁伊优势(64.0%)"), "标准模式保留原型和对阵胜率");
    setArenaTierIndex({ cards: { T_ONE: { tier: "A", score: 85, onCurveDelta: 0.06 } } });
    try {
      const arena = buildMulliganPrompt({ ...args, deckName: "", isArena: true });
      assert(arena.includes("对手 德鲁伊\n") && arena.includes("地下竞技场"), "竞技场只标对手职业");
      assert(arena.includes("竞技场A 85分 准时拍+6%"), "竞技场保留单卡评分与曲线");
      assert(!/跳费德|标准样本|环境参考|胜率|留率|增益/.test(arena), "竞技场不混用标准原型、对阵或留牌统计");
    } finally {
      setArenaTierIndex(null);
    }
    assert(prompt.includes("game_plan_anchor") && prompt.includes("critical_triggers"), "应要求锚点与触发器");
    assert(prompt.length <= MAX_MULLIGAN_PROMPT_CHARS, `留牌 Prompt 不得超 ${MAX_MULLIGAN_PROMPT_CHARS}`);

    const empty = buildMulliganPrompt({ cards: [], isCoin: false });
    assert(empty.includes("先手（无硬币）") && empty.includes("（无手牌数据）"), "空手牌也要给可解析的 Prompt");

    const parsed = parseMulliganResponse(
      '```json\n{"cards":[{"slot":1,"keep":"留","reason":"1费站场"},{"slot":9,"keep":true,"reason":"越界"}],"game_plan_anchor":"铺场抢血","critical_triggers":["对手到5费","我方≤15血"]}\n```',
      { cardCount: 2 }
    );
    assert(parsed.cards.length === 1, `越界槽位必须丢弃，实际 ${parsed.cards.length}`);
    assert(parsed.cards[0].keep === true, "「留」应归一成 true");
    assert(parsed.cards[0].reason === "1费站场", "理由应原样保留");
    assert(parsed.anchor === "铺场抢血" && parsed.triggers.length === 2, "锚点与触发器应解析出来");

    // 只回锚点也收（云端偶尔缺 cards）
    const anchorOnly = parseMulliganResponse({ game_plan_anchor: "拖到十费赢" }, { cardCount: 3 });
    assert(anchorOnly && anchorOnly.cards.length === 0 && anchorOnly.anchor === "拖到十费赢", "只回锚点应照收");
    assert(parseMulliganResponse({}, { cardCount: 3 }) === null, "空对象应判废");
    assert(parseMulliganResponse("不是 JSON", { cardCount: 3 }) === null, "非 JSON 应判废");

    // 贴牌条叠加：只换徽章与理由，本地增益不动
    const local = {
      cards: [
        { slot: 1, name: "横扫", verdict: { label: "留", tone: "keep" }, baseImpact: 1.2, keepRate: 61 },
      ],
    };
    const merged = mergeAiMulligan(local, { cards: [{ slot: 1, keep: false, reason: "对面快攻太慢" }] });
    assert(merged.cards[0].ai.keep === false, "应挂上 ai 结论");
    assert(local.cards[0].ai === undefined, "不得原地改动本地建议");
    const slots = buildMulliganSlots(merged.cards);
    assert(slots[0].badge === "AI换" && slots[0].tone === "drop", `徽章应显示 AI 结论，实际 ${slots[0].badge}`);
    assert(slots[0].ref === "对面快攻太慢", `第二行应是 AI 理由，实际 ${slots[0].ref}`);
    assert(Boolean(slots[0].delta), "本地增益仍要留着");
    const plain = buildMulliganSlots(local.cards)[0];
    assert(plain.badge === "留" && plain.ref === "留率 61%", "没有 AI 结论时保持原样");
    console.log("  [PASS] 留牌 Prompt 与解析：越界槽位丢弃 / 「留」归一 / 只回锚点照收 / 贴牌条叠加");
  }

  // -------------------------------------------------------------------------
  // 3) 前瞻 Prompt 与解析
  // -------------------------------------------------------------------------
  {
    const bs = mkSnap({ hand: [ANGER], me: [unit(1, "3/3", 3, 3)], opp: [unit(9, "2/2", 2, 2)] });
    const prompt = buildLookaheadPrompt({
      boardSnapshot: bs,
      ledgerLines: "【牌库】剩7：横扫x1\n【已交】我 火球术x1",
      plan: { anchor: "铺场抢血", triggers: ["对手到5费"] },
      deckName: "控制法",
      oppArchetype: "中速德",
    });
    assert(prompt.includes("T5"), "应带回合数");
    assert(prompt.includes("【牌库】剩7"), "应带台账");
    assert(prompt.includes("【当前锚点】铺场抢血"), "应带当前锚点");
    assert(prompt.includes("next_turn_plan"), "应要求下回合计划");
    assert(prompt.includes("watch_out"), "前瞻 Prompt 应要求可选 watch_out");
    assert(prompt.length <= MAX_LOOKAHEAD_PROMPT_CHARS, `前瞻 Prompt 不得超 ${MAX_LOOKAHEAD_PROMPT_CHARS}`);

    const parsed = parseLookaheadResponse('{"next_turn_plan":"先解场再铺","critical_triggers":["对手到7费"],"watch_out":"防5费乱斗"}');
    assert(parsed.nextTurnPlan === "先解场再铺" && parsed.triggers.length === 1 && parsed.watchOut === "防5费乱斗", "前瞻解析不符");
    assert(parsed.anchor === "", "没回锚点就是空串");
    assert(parseLookaheadResponse('{"watch_out":"防下回合直伤"}').watchOut === "防下回合直伤", "仅回 watch_out 也应有效");
    assert(parseLookaheadResponse('{"watch_out":"' + "防".repeat(60) + '"}').watchOut.length === 32, "watch_out 应截断到 32 字");
    assert(parseLookaheadResponse("{}") === null, "全空应判废");
    assert(parseLookaheadResponse(null) === null, "null 应判废");
    assert(parseLookaheadResponse('{"next_turn_plan":"' + "长".repeat(80) + '"}').nextTurnPlan.length === MAX_PLAN_CHARS, "前瞻应截断");

    const { createGamePlan } = require("../../../src/core/gamePlan");
    const gp = createGamePlan();
    assert(gp.applyLookahead({ watchOut: "防6费暴风雪" }, { turn: 5 }) === true, "applyLookahead 应写入 watchOut");
    assert(gp.snapshot().watchOut === "防6费暴风雪", "snapshot 应包含 watchOut");
    assert(gp.promptText().includes("【防什么】防6费暴风雪"), "promptText 应包含【防什么】");
    gp.reset();
    assert(gp.snapshot().watchOut === "", "reset 应清空 watchOut");
    console.log("  [PASS] 前瞻 Prompt 与解析：台账 + 当前锚点 / 三字段归一 / watch_out / 全空判废");
  }
};
