"use strict";

const { assert, mkEl } = require("../helpers");
const {
  AXIS_FACE,
  AXIS_BOARD,
  AXIS_HOLD,
  AXIS_TEMPO,
  MAX_BLOCK_CHARS,
  intentOf,
  intentDistance,
  buildLineComparison,
} = require("../../../src/core/lineComparator");
const {
  MAX_TRADEOFF_CHARS,
  normalizeTradeoff,
  extractTradeoff,
  buildTradeoffRule,
} = require("../../../src/core/tradeoffLine");
const { buildCoachPrompt, parseCoachResponse, NORMAL_PROMPT_BUDGET } = require("../../../src/core/aiCoach");
const { CoachController } = require("../../../src/main/coachController");

/**
 * 44. D77 双路线对比（Line A vs Line B）与强制取舍理由。
 *
 *   ① 解场 vs 抢脸：挑出意图不同的 Line B 并算出量化差值；
 *   ② 交资源 vs 留牌：留牌轴命中，手牌差进摘要；
 *   ③ 静默兜底：必杀回合 / 一条线打死对手 / 唯一出牌，一律不硬凑备选；
 *   ④ Prompt 顺序（定位 → 读牌 → 备选对比 → 局面）与单路线零字数占用；
 *   ⑤ 取舍句：字段 / steps / reason 三种来源抽取 + 占位与术语拒收 + 纯规则兜底；
 *   ⑥ 教练卡渲染独立一行。
 */

const SKILL = { name: "点技能", cost: 0, type: "HP" };

function mkSnap({ mana = 0, me = [], opp = [], oppHp = 20, myHp = 30, hand = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    mana: { avail: mana, max: 10 },
    me: { hp: myHp, armor: 0, spellPower: 0, minions: me, hand },
    opp: { hp: oppHp, armor: 0, minions: opp },
  };
}

const unit = (id, name, atk, hp, extra = {}) => ({ id, name, atk, hp, rem: 1, canHitFace: true, ...extra });
const play = (name, cost, extra = {}) => ({ name, cost, type: "M", atk: cost, hp: cost, ...extra });
const tacOf = (plays, alternatives = []) => ({
  hasLethal: false,
  playSuggestion: { summary: "本地建议", plan: { plays }, alternatives },
});

/** 解场 vs 抢脸：我的 6/6 面前是对面 4/2（够格被交换的高威胁怪）。 */
function clearVsFace() {
  // D80：手牌无牌可出会短路，这里塞一张 0 费牌让请求照常走模型（考的是取舍句）。
  const snap = mkSnap({
    mana: 0,
    me: [unit(1, "6/6", 6, 6)],
    opp: [unit(2, "4/2", 4, 2)],
    hand: [{ cardId: "GAME_005", name: "幸运币", cost: 0 }],
  });
  return { snap, tactical: tacOf([SKILL]) };
}

/** 交资源 vs 留牌：主推线把三张牌全打出去，备选只打一张。 */
function spendVsHold() {
  const hand = [
    { cardId: "H1", name: "一费牌", cost: 1 },
    { cardId: "H2", name: "二费牌", cost: 2 },
    { cardId: "H3", name: "三费牌", cost: 3 },
  ];
  const snap = mkSnap({ mana: 6, hand });
  const tactical = tacOf(
    [play("一费牌", 1), play("二费牌", 2), play("三费牌", 3)],
    [{ label: "B", summary: "只打一张", plan: { plays: [play("三费牌", 3)] } }]
  );
  return { snap, tactical };
}

module.exports = async function runSection44() {
  console.log("\n=== 44. D77 双路线对比与强制取舍理由断言 ===");

  // -------------------------------------------------------------------------
  // 1) 解场 vs 抢脸：Line B 必须是「意图不同」的那条，差值要算得出来
  // -------------------------------------------------------------------------
  {
    const { snap, tactical } = clearVsFace();
    const r = buildLineComparison({ boardSnapshot: snap, tactical });
    assert(r.primary, "应给出主推线");
    assert(r.primary.intent === AXIS_BOARD, `主推应是解场控场，实际 ${r.primary.intent}`);
    assert(r.alternative, "应给出备选线");
    assert(r.alternative.intent === AXIS_FACE, `备选应是抢脸压血，实际 ${r.alternative.intent}`);
    assert(r.primary.score > r.alternative.score, "主推线分数必须高于备选");

    const d = r.diffSummary;
    assert(d.axes.primary === AXIS_BOARD && d.axes.alternative === AXIS_FACE, "摘要要带两条线的意图轴");
    assert(d.oppBoardAtk.primary === 0 && d.oppBoardAtk.alternative === 4, "解场线不留敌方场攻");
    assert(d.oppBoardAtk.delta === -4, `敌方场攻差应为 -4，实际 ${d.oppBoardAtk.delta}`);
    assert(d.faceDmg.primary === 0 && d.faceDmg.alternative === 6, "抢脸线打 6 点脸");
    assert(d.faceDmg.delta === -6, `脸伤差应为 -6，实际 ${d.faceDmg.delta}`);
    assert(d.score.delta > 0, "分数差应为主推更高");
    assert(d.handLeft.delta === 0, "两条线都把手牌打空，手牌差为 0");

    assert(r.promptBlock.startsWith("【备选对比】"), `Prompt 块前缀不对：${r.promptBlock}`);
    assert(r.promptBlock.includes("A=解场控场") && r.promptBlock.includes("B=抢脸压血"), "两条线都要点名意图");
    assert(r.promptBlock.length <= MAX_BLOCK_CHARS, `Prompt 块不得超 ${MAX_BLOCK_CHARS} 字，实际 ${r.promptBlock.length}`);
    assert(r.fallbackTradeoff.startsWith("取舍：不选抢脸压血"), `兜底取舍句不对：${r.fallbackTradeoff}`);
    assert(r.fallbackTradeoff.includes("场攻"), "兜底理由要落到场攻上");
    assert(r.fallbackTradeoff.length <= MAX_TRADEOFF_CHARS, "兜底取舍句不得超 40 字");
  }

  // -------------------------------------------------------------------------
  // 2) 交资源 vs 留牌：留牌轴命中，剩余手牌差进摘要
  // -------------------------------------------------------------------------
  {
    const { snap, tactical } = spendVsHold();
    const r = buildLineComparison({ boardSnapshot: snap, tactical });
    assert(r.primary.intent === AXIS_TEMPO, `主推应是全交节奏，实际 ${r.primary.intent}`);
    assert(r.alternative.intent === AXIS_HOLD, `备选应是留牌防返场，实际 ${r.alternative.intent}`);
    assert(r.primary.deltas.handSpent === 3, `主推应打掉 3 张，实际 ${r.primary.deltas.handSpent}`);
    assert(r.alternative.deltas.handSpent === 1, `备选应只打 1 张，实际 ${r.alternative.deltas.handSpent}`);
    assert(r.diffSummary.handLeft.primary === 0 && r.diffSummary.handLeft.alternative === 2, "留牌线剩 2 张");
    assert(r.diffSummary.handLeft.delta === -2, `剩余手牌差应为 -2，实际 ${r.diffSummary.handLeft.delta}`);
    assert(r.promptBlock.includes("留牌防返场"), `Prompt 块应点名留牌线：${r.promptBlock}`);
    assert(r.fallbackTradeoff.includes("少打 2 张"), `兜底理由应讲少打的张数：${r.fallbackTradeoff}`);

    // 意图轴单测：三轴各自的判定门槛
    assert(intentOf({ faceDmg: 5, boardKill: 0, handSpent: 2, manaLeft: 1, boardGain: 0 }) === AXIS_FACE, "5 点脸伤应判抢脸");
    assert(intentOf({ faceDmg: 1, boardKill: 4, handSpent: 1, manaLeft: 0, boardGain: 0 }) === AXIS_BOARD, "解掉 4 点场攻应判解场");
    assert(intentOf({ faceDmg: 0, boardKill: 0, handSpent: 1, manaLeft: 3, boardGain: 0 }) === AXIS_HOLD, "只打 1 张且留 3 费应判留牌");
    assert(intentOf({ faceDmg: 2, boardKill: 2, handSpent: 3, manaLeft: 0, boardGain: 2 }) === AXIS_TEMPO, "都不极端应判全交节奏");
    assert(intentDistance({ faceDmg: 6, boardKill: 0, handSpent: 3, boardGain: 0 }, { faceDmg: 0, boardKill: 4, handSpent: 3, boardGain: 0 }) >= 1, "解场与抢脸的量化分歧必须达标");
    assert(intentDistance({ faceDmg: 3, boardKill: 0, handSpent: 1, boardGain: 0 }, { faceDmg: 3, boardKill: 0, handSpent: 1, boardGain: 0 }) === 0, "同一条线换个顺序分歧应为 0");
  }

  // -------------------------------------------------------------------------
  // 3) 静默兜底：必杀 / 打死对手 / 唯一出牌，一律不给假备选
  // -------------------------------------------------------------------------
  {
    const { snap, tactical } = clearVsFace();
    const lethalTac = { ...tactical, hasLethal: true, maxTotalDamage: 30, oppEffectiveHp: 20 };
    const byTactical = buildLineComparison({ boardSnapshot: snap, tactical: lethalTac });
    assert(byTactical.primary === null && byTactical.alternative === null, "必杀回合不得给备选");
    assert(byTactical.promptBlock === "" && byTactical.fallbackTradeoff === "", "必杀回合 Prompt 零字数");

    // 某条线直接把对面打死：即便 tactical 没标 hasLethal，也算一锤定音。
    const killSnap = mkSnap({ mana: 0, me: [unit(1, "5/5", 5, 5)], opp: [], oppHp: 3 });
    const byLethal = buildLineComparison({ boardSnapshot: killSnap, tactical: tacOf([SKILL]) });
    assert(byLethal.alternative === null, "主推线打死对手时不得给备选");
    assert(byLethal.promptBlock === "", "打死对手时 Prompt 零字数");

    // 唯一可行出牌：没有场面可换，trade / face 结局完全一样 → 无实质分歧。
    const quiet = mkSnap({ mana: 0 });
    const byQuiet = buildLineComparison({ boardSnapshot: quiet, tactical: tacOf([SKILL]) });
    assert(byQuiet.primary === null && byQuiet.alternative === null, "无分歧时不该给对比");
    assert(byQuiet.promptBlock === "" && byQuiet.diffSummary === null, "无分歧时摘要与 Prompt 块都为空");

    // 空快照 / 无 tactical：安全返回空结果，不抛错。
    assert(buildLineComparison({ boardSnapshot: null }).alternative === null, "空快照应静默");
    assert(buildLineComparison({ boardSnapshot: mkSnap(), tactical: null }).alternative === null, "无 playSuggestion 应静默");
  }

  // -------------------------------------------------------------------------
  // 4) Prompt 顺序：定位 → 读牌 → 备选对比 → 局面；单路线零字数占用
  // -------------------------------------------------------------------------
  {
    const { snap, tactical } = clearVsFace();
    const r = buildLineComparison({ boardSnapshot: snap, tactical });
    const base = { boardSnapshot: snap, tactical, deckName: "法师", oppArchetype: "控制牧" };
    const beatdownLine = "【定位】我方进攻方，优先抢节奏施压";
    const handReadLine = "【读牌】烈焰风暴 捏了 5 回合，手里揣着群解，铺场留后手";

    const withCompare = buildCoachPrompt({
      ...base,
      beatdownLine,
      handReadLine,
      lineCompareBlock: r.promptBlock,
      requireTradeoff: true,
    });
    const withoutCompare = buildCoachPrompt({ ...base, beatdownLine, handReadLine });

    assert(withCompare.includes("【备选对比】"), "Prompt 应注入备选对比块");
    assert(withCompare.indexOf(beatdownLine) < withCompare.indexOf(handReadLine), "读牌紧跟定位");
    assert(withCompare.indexOf(handReadLine) < withCompare.indexOf("【备选对比】"), "备选对比排在读牌之后");
    assert(withCompare.indexOf("【备选对比】") < withCompare.indexOf("【局面】"), "备选对比排在局面细节之前");
    assert(withCompare.includes("tradeoff"), "有备选线时必须约束模型输出 tradeoff 字段");
    assert(withCompare.includes("取舍：不选"), "约束文案要给出取舍格式");
    assert(withCompare.length <= NORMAL_PROMPT_BUDGET, `Prompt 不得超 1200 字，实际 ${withCompare.length}`);

    // 单路线：块为空串 + 不注入取舍约束 → 与不带对比时逐字相同。
    const single = buildCoachPrompt({ ...base, beatdownLine, handReadLine, lineCompareBlock: "", requireTradeoff: false });
    assert(!single.includes("【备选对比】"), "单路线不得出现备选对比块");
    assert(single === withoutCompare, "单路线注入必须是零字数占用（逐字相同）");
    assert(!single.includes("tradeoff"), "单路线不该约束取舍字段");
    assert(buildTradeoffRule().includes("tradeoff"), "取舍约束文案应点名 tradeoff 字段");
  }

  // -------------------------------------------------------------------------
  // 5) 取舍句抽取：字段 / steps / reason 三种来源 + 占位与术语拒收
  // -------------------------------------------------------------------------
  {
    const okLine = "取舍：不选抢脸压血，因为对面还有 4 点场攻没解";

    const fromField = parseCoachResponse({ pick: "A", steps: ["打出 火球术"], reason: "先清场", tradeoff: okLine });
    assert(fromField.tradeoff === okLine, `字段来源应原样保留，实际 ${fromField.tradeoff}`);
    assert(fromField.steps.length === 1, "取舍句不该多占一条 steps");

    const fromSteps = parseCoachResponse({
      pick: "A",
      steps: ["打出 火球术", "取舍：不选抢脸压血，因为场攻没解"],
      reason: "先清场",
    });
    assert(fromSteps.tradeoff.startsWith("取舍：不选抢脸压血"), `steps 来源应被抠出，实际 ${fromSteps.tradeoff}`);
    assert(!fromSteps.steps.some((s) => s.includes("取舍")), "steps 里不许残留取舍句");

    const fromReason = parseCoachResponse({
      pick: "A",
      steps: ["打出 火球术"],
      reason: "先清场。取舍：不选抢脸压血，因为场攻没解。",
    });
    assert(fromReason.tradeoff.startsWith("取舍：不选抢脸压血"), `reason 来源应被抠出，实际 ${fromReason.tradeoff}`);
    assert(!fromReason.reason.includes("取舍"), "reason 里不许残留取舍句");

    // 没写就留空（由 controller 用纯规则兜底），绝不在这里硬编一句话
    const missing = parseCoachResponse({ pick: "A", steps: ["打出 火球术"], reason: "先清场" });
    assert(missing.tradeoff === "", "模型没写时 tradeoff 应为空串");

    // 占位模板 / 术语 / 空壳一律拒收
    assert(normalizeTradeoff("不选[备选线]，因为[具体理由]") === "", "模板占位必须拒收");
    assert(normalizeTradeoff("不选B，因为评分更低") === "", "评分/权重这类术语必须拒收");
    assert(normalizeTradeoff("因为场攻没解") === "", "没提「不选」的不算取舍句");
    assert(normalizeTradeoff(okLine) === okLine, "合法取舍句应原样返回");
    assert(normalizeTradeoff("取舍：不选抢脸压血，因为" + "很长的理由".repeat(20)).length <= MAX_TRADEOFF_CHARS, "超长要截断");

    const extracted = extractTradeoff({ tradeoff: "", steps: ["打出 A", okLine], reason: "" });
    assert(extracted.tradeoff === okLine && extracted.steps.length === 1, "extractTradeoff 应同时清理 steps");
  }

  // -------------------------------------------------------------------------
  // 6) 控制器兜底：模型漏写取舍句 → 纯规则补齐并进 ready 状态
  // -------------------------------------------------------------------------
  {
    const { snap, tactical } = clearVsFace();
    const expected = buildLineComparison({ boardSnapshot: snap, tactical }).fallbackTradeoff;
    assert(expected, "夹具必须能算出兜底取舍句");

    let fetchCount = 0;
    const stubClient = {
      baseUrl: "http://127.0.0.1:11434",
      model: "qwen2.5:3b",
      configure() {},
      cancelInFlight() {},
      async generateCoachAdvice() {
        fetchCount += 1;
        return {
          ok: true,
          status: "ok",
          advice: { pick: "A", steps: ["点技能"], reason: "先清场" },
          latencyMs: 12,
          model: "qwen2.5:3b",
        };
      },
    };
    const configStore = {
      getAll: () => ({ aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" }),
      get: (k) => ({ aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" })[k],
    };
    const ctrl = new CoachController({ configStore, ollamaClient: stubClient, autoDelayMs: 1 });
    ctrl.onBoardUpdate({ boardSnapshot: snap, tactical, deckName: "法师", oppArchetype: "控制牧" });
    const state = await ctrl.requestManual();
    assert(fetchCount === 1, `应只请求 1 次，实际 ${fetchCount}`);
    assert(state.status === "ready", `状态应为 ready，实际 ${state.status}`);
    assert(state.tradeoff === expected, `漏写时应由纯规则补齐，实际 ${state.tradeoff}`);

    // 模型自己写了取舍句时，兜底不得覆盖
    stubClient.generateCoachAdvice = async () => ({
      ok: true,
      status: "ok",
      advice: { pick: "A", steps: ["点技能"], reason: "先清场", tradeoff: "取舍：不选抢脸压血，因为场攻没解" },
      latencyMs: 11,
      model: "qwen2.5:3b",
    });
    const ctrl2 = new CoachController({ configStore, ollamaClient: stubClient, autoDelayMs: 1 });
    ctrl2.onBoardUpdate({ boardSnapshot: snap, tactical, deckName: "法师", oppArchetype: "控制牧" });
    const state2 = await ctrl2.requestManual();
    assert(state2.tradeoff === "取舍：不选抢脸压血，因为场攻没解", `模型原话应优先，实际 ${state2.tradeoff}`);
    ctrl.dispose();
    ctrl2.dispose();
  }

  // -------------------------------------------------------------------------
  // 7) 教练卡渲染：取舍句独立一行，无取舍时不多出空 div
  // -------------------------------------------------------------------------
  {
    global.window = global.window || {};
    require("../../../src/renderer/trackerCoach");
    const render = global.window.renderTrackerCoachCard;
    assert(typeof render === "function", "trackerCoach 应挂到 window 上");

    const tac = { active: true, isMyTurn: true, hasLethal: false, playSuggestion: { summary: "本地建议" } };
    const cardEl = mkEl("trackerCoachCard");
    render({
      cardEl,
      side: "player",
      tac,
      coach: { status: "ready", pick: "A", steps: ["点技能"], reason: "先清场", tradeoff: "取舍：不选抢脸压血，因为场攻没解" },
      lastFlashKey: "",
    });
    assert(cardEl.innerHTML.includes("coach-tradeoff"), "有取舍句时应渲染独立一行");
    assert(cardEl.innerHTML.includes("不选抢脸压血"), "取舍句内容要出现在卡片里");
    assert(
      cardEl.innerHTML.indexOf("coach-tradeoff") < cardEl.innerHTML.indexOf("coach-reason"),
      "取舍句排在理由之前"
    );

    const bare = mkEl("trackerCoachCard");
    render({ cardEl: bare, side: "player", tac, coach: { status: "ready", pick: "A", steps: ["点技能"], reason: "先清场" }, lastFlashKey: "" });
    assert(!bare.innerHTML.includes("coach-tradeoff"), "无取舍句时不该多出空 div");
  }

  console.log("  [PASS] 解场/抢脸 + 交资源/留牌 + 必杀与唯一出牌静默 + Prompt 顺序与零字数 + 取舍三源抽取与兜底 + 卡片独立一行");
};
