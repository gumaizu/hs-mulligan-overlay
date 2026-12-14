"use strict";

const { assert } = require("../helpers");
const {
  MAX_FREE_PROMPT_CHARS,
  MAX_THINK_CHARS,
  ORDER_RULE,
  buildFreePlanPrompt,
  parseFreePlanResponse,
} = require("../../../src/core/freePlan");
const { HERO_POWER_BRIEF } = require("../../../src/core/heroPowerBrief");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const { validatePlan } = require("../../../src/core/planValidator");

/** 53b. D87 下半：自由规划 Prompt / 纠错重试 / 超时降级。全程 mock，零真实网络。 */

const CFG = {
  model: "gemini-4-hydrogen",
  provider: { provider: "gemini", configured: true },
};

function card(id, name, cost, extra = {}) {
  return { id, cardId: `CARD_${id}`, name, cost, type: "S", ...extra };
}

function snap({ hp = 10, mana = 5, hand = [card(1, "奥术智慧", 2)], opp = [], oppMax = 4 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 7,
    displayTurn: 7,
    mana: { avail: mana, max: 10, oppMax },
    me: { hp, armor: 0, hand, handCount: hand.length, minions: [], heroPower: { cost: 2, ready: true } },
    opp: { hp: 30, armor: 0, minions: opp, max: oppMax, classZh: "法师" },
  };
}

function stubCtrl(responses, { triggers = ["对手到5费"] } = {}) {
  const prompts = [];
  const states = [];
  let cursor = 0;
  const ctrl = {
    _runToken: 1,
    _state: { status: "idle" },
    _cache: new Map(),
    cloudClient: {
      configure() {},
      cancelInFlight() {},
      async generateFreePlan(prompt, opts) {
        prompts.push({ prompt, opts });
        const item = responses[cursor++];
        if (item instanceof Error) throw item;
        if (item && item.__timeout) {
          return { ok: false, status: "timeout", latencyMs: item.__timeout, model: "m" };
        }
        return item;
      },
    },
    gamePlan: {
      snapshot: () => ({
        anchor: "铺场抢血",
        triggers,
        nextTurnPlan: "下回合解场",
      }),
      promptText: () => "【锚点】铺场抢血\n【前瞻】下回合解场",
    },
    _emitState(next) {
      states.push(next);
      this._state = next;
    },
  };
  return { ctrl, prompts, states, calls: () => prompts.length };
}

const ok = (steps, reason = "自由规划") => ({
  ok: true,
  status: "ready",
  advice: { steps, reason },
  latencyMs: 90,
  model: "gemini-4-hydrogen",
});

const legal = [playStep()];
function playStep() {
  return { kind: "play", name: "奥术智慧", entityId: 1 };
}
const invalid = [{ kind: "play", name: "火球术", entityId: 999 }];

async function run(args) {
  return maybeRunFreePlan({
    cfg: CFG,
    signature: "sig-1",
    runToken: 1,
    plan: { mode: "full" },
    anchorLines: "【锚点】铺场抢血\n【前瞻】下回合解场",
    silent: true,
    ...args,
  });
}

module.exports = async function testFreePlan() {
  // 1) Prompt 完整性：场面 / 手牌 id / 台账 / 锚点 / 嘲讽潜行 / 纠错
  {
    const board = snap({
      mana: 6,
      hand: [card(1, "奥术智慧", 2), card(2, "暴风雪", 6)],
      opp: [
        { id: 41, name: "嘲讽卫士", atk: 1, hp: 5, taunt: true },
        { id: 42, name: "潜行刺客", atk: 4, hp: 3, stealth: true },
      ],
    });
    const prompt = buildFreePlanPrompt({
      boardSnapshot: board,
      ledgerLines: "【牌库】剩10：奥术智慧x2\n【已交】我 愤怒x1",
      anchorLines: "【锚点】铺场抢血\n【前瞻】下回合解场",
      deckName: "控制法",
      oppArchetype: "快攻猎",
    });
    assert(prompt.includes("【牌库】剩10"), "自由规划 Prompt 必须带 D85 台账");
    assert(prompt.includes("id=1"), "必须给手牌实体 id 供校验器核对");
    assert(prompt.includes("嘲讽") && prompt.includes("潜行"), "目标词条必须原样进 Prompt");
    assert(prompt.includes("【锚点】") && prompt.includes("【前瞻】"), "必须带 D86 锚点与前瞻");
    assert(prompt.includes('"kind":"play"'), "Prompt 必须给出结构化 JSON 样例");
    assert(prompt.includes("我方英雄 攻0，不可攻"), "无攻击力时必须明确标注英雄不可攻");
    assert(prompt.includes("标注不可攻时禁止安排英雄攻击"), "协议必须禁止不可攻时安排英雄攻击");
    assert(prompt.length <= MAX_FREE_PROMPT_CHARS, `Prompt 超预算：${prompt.length}`);

    const armed = snap();
    armed.me.atk = 2;
    armed.me.rem = 1;
    const armedPrompt = buildFreePlanPrompt({ boardSnapshot: armed });
    assert(armedPrompt.includes("我方英雄 攻2，可攻1"), "必须透出英雄剩余攻击次数");
    assert(armedPrompt.length <= MAX_FREE_PROMPT_CHARS, `武装态 Prompt 超预算：${armedPrompt.length}`);

    const fix = buildFreePlanPrompt({
      boardSnapshot: board,
      correction: "第2步费用不足：剩余2费无法打出3费奥术智慧",
    });
    assert(fix.includes("【上次错误】") && fix.includes("费用不足"), "纠错 Prompt 必须带精确中文原因");
    console.log("  [PASS] 自由规划 Prompt：台账 / 实体 id / 词条 / 锚点 / 纠错块齐全");
  }

  // 2) JSON 解析：围栏 / 空对象 / 步骤上限
  {
    const parsed = parseFreePlanResponse(
      '```json\n{"steps":[{"kind":"play","name":"奥术智慧","entityId":1}],"reason":"先过牌"}\n```'
    );
    assert(parsed && parsed.steps.length === 1 && parsed.reason === "先过牌", "围栏 JSON 应能解析");
    assert(parseFreePlanResponse("{}") === null, "无步骤必须判废");
    const many = parseFreePlanResponse(
      JSON.stringify({ steps: Array.from({ length: 10 }, () => ({ kind: "play", name: "A" })), reason: "" })
    );
    assert(many && many.steps.length === 6, "步骤数上限应与校验器一致");
    console.log("  [PASS] 自由规划 JSON：围栏解析 / 空判废 / 6 步上限");
  }

  // 3) 首次合法通过：一次请求、一次提交、无重试
  {
    const { ctrl, prompts, states, calls } = stubCtrl([ok(legal)]);
    const handled = await run({ ctrl, ctx: { boardSnapshot: snap(), ledgerLines: "【牌库】剩10" } });
    assert(handled === true, "决胜档应接管本次请求");
    assert(calls() === 1, `合法方案不该重试，实际 ${calls()} 次`);
    assert(prompts[0].opts.reasoningEffort === "low", "决胜档应用 low 推理档位");
    assert(prompts[0].opts.timeoutMs === 10000, "单次超时应为 10s 档");
    const ready = states.find((s) => s.status === "ready");
    assert(ready && ready.freePlan === true && ready.pick === "C", "应提交自由规划状态");
    assert(ready.steps[0] === "打出 奥术智慧", "校验通过后才落成中文步骤");
    assert(ctrl._cache.has("sig-1"), "结果应进缓存，避免同签名重复请求");
    console.log("  [PASS] 决胜档：首次合法一次通过，low 推理 + 10s 超时 + 中文步骤 + 缓存");
  }

  // 4) 首次失败 → 带报错重试 1 次成功
  {
    const { ctrl, prompts, states, calls } = stubCtrl([ok(invalid), ok(legal)]);
    const handled = await run({ ctrl, ctx: { boardSnapshot: snap() } });
    assert(handled === true, "重试成功后应由决胜档接管");
    assert(calls() === 2, `应恰好重试一次，实际 ${calls()} 次`);
    assert(prompts[1].prompt.includes("【上次错误】"), "纠错 Prompt 必须带错误块");
    assert(prompts[1].prompt.includes("手牌中没有"), "中文报错原因必须原样回灌");
    const ready = states.find((s) => s.status === "ready");
    assert(ready && ready.retried === true, "状态应标记已重试");
    assert(ready.steps.length === 1 && ready.steps[0] === "打出 奥术智慧", "重试结果才允许提交");
    console.log("  [PASS] 纠错重试：首次非法 → 中文报错回灌 → 第二次合法才提交");
  }

  // 5) 重试仍失败 / 超时 / 异常 → 交回 D83，绝不提交半成品
  {
    const bad = stubCtrl([ok(invalid), ok(invalid)]);
    const badHandled = await run({ ctrl: bad.ctrl, ctx: { boardSnapshot: snap() } });
    assert(badHandled === false, "重试仍非法必须降级回 D83");
    assert(bad.calls() === 2, "仍应只重试一次");
    assert(!bad.states.some((s) => s.status === "ready"), "非法方案不得提交任何 ready 状态");

    const timeout = stubCtrl([{ __timeout: 8000 }]);
    const timeoutHandled = await run({ ctrl: timeout.ctrl, ctx: { boardSnapshot: snap() } });
    assert(timeoutHandled === false, "超时必须降级回 D83");
    assert(timeout.calls() === 1, "网络超时不应在客户端层重试");

    const crash = stubCtrl([new Error("boom")]);
    const crashHandled = await run({ ctrl: crash.ctrl, ctx: { boardSnapshot: snap() } });
    assert(crashHandled === false, "接口异常必须降级回 D83");
    assert(!crash.states.some((s) => s.status === "ready"), "异常路径不得提交状态");
    console.log("  [PASS] 降级三连：重试仍非法 / 超时 / 接口异常全部交回 D83");
  }

  // 6) 非关键回合零请求；老响应在换令牌后一个字都不写
  {
    const quiet = stubCtrl([ok(legal)], { triggers: [] });
    const quietHandled = await run({
      ctrl: quiet.ctrl,
      ctx: { boardSnapshot: snap({ hp: 30, mana: 3, hand: [card(1, "A", 1)] }) },
    });
    assert(quietHandled === false, "非关键回合必须原路走 D83");
    assert(quiet.calls() === 0, "非关键回合不得发自由规划请求");
    assert(quiet.states.length === 0, "非关键回合不得推 loading");

    const stale = stubCtrl([ok(legal)]);
    const task = run({ ctrl: stale.ctrl, ctx: { boardSnapshot: snap() } });
    stale.ctrl._runToken += 1;
    const staleHandled = await task;
    assert(staleHandled === true, "迟到响应应被令牌作废，不再交回旧 D83 路径");
    assert(!stale.ctrl._cache.has("sig-1"), "迟到响应不得写缓存");
    assert(!stale.states.some((s) => s.status === "ready"), "迟到响应不得改状态");
    assert(
      stale.states.some((s) => s.status === "loading" && s.reason === "局面已变，重新规划中…"),
      "stale 必须推送局面已变的 loading 提示，不能静默干等"
    );
    console.log("  [PASS] 守门：非关键零请求 / 换令牌后迟到响应作废");
  }

  // 7) 局内风怒法术放行两次攻击并拦截第三次，通配风怒只给一个随从
  {
    const windfuryBoard = {
      active: true,
      isMyTurn: true,
      mana: { avail: 2, max: 6, oppMax: 5 },
      me: {
        hp: 25, armor: 0, handCount: 1,
        hand: [{ id: 501, cardId: "CS2_039", name: "风怒", cost: 2, type: "S" }],
        minions: [
          { id: 101, name: "森金持盾卫士", atk: 3, hp: 5, rem: 1 },
          { id: 102, name: "冰川裂片", atk: 2, hp: 1, rem: 1 },
        ],
      },
      opp: { hp: 20, armor: 0, minions: [] },
    };
    const ok2 = validatePlan({
      boardSnapshot: windfuryBoard,
      actions: [
        { kind: "play", entityId: 501, name: "风怒" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
      ],
    });
    assert(ok2.ok, `风怒应允许同一随从攻两次：${ok2.reason}`);
    const bad3 = validatePlan({
      boardSnapshot: windfuryBoard,
      actions: [
        { kind: "play", entityId: 501, name: "风怒" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
      ],
    });
    assert(!bad3.ok && bad3.reason.includes("重复攻击"), "风怒随从第3次攻击应被拦截");
    const noShare = validatePlan({
      boardSnapshot: windfuryBoard,
      actions: [
        { kind: "play", entityId: 501, name: "风怒" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 102, name: "冰川裂片", target: "face" },
        { kind: "attack", entityId: 102, name: "冰川裂片", target: "face" },
      ],
    });
    assert(!noShare.ok && noShare.reason.includes("重复攻击"), "单体风怒被101消耗后不应让102也攻两次");
    console.log("  [PASS] PlanValidator：局内风怒双打放行与单目标绑定");
  }

  // 8) G3 T13：先解光嘲讽再打脸应放行；没解完/只破盾/只打残仍拦截
  {
    const board = {
      active: true,
      isMyTurn: true,
      mana: { avail: 6, max: 10, oppMax: 6 },
      me: {
        hp: 13, armor: 1, handCount: 0, hand: [],
        minions: [
          { id: 601, name: "死亡之翼的后嗣", atk: 12, hp: 8, rem: 1 },
          { id: 602, name: "奥卓克希昂", atk: 10, hp: 3, rem: 1 },
          { id: 603, name: "奥拉基尔的士兵", atk: 4, hp: 4, rem: 1 },
        ],
      },
      opp: {
        hp: 18, armor: 0,
        minions: [
          { id: 36, name: "末世特使", atk: 9, health: 4, damage: 0, taunt: true },
          { id: 9, name: "女巫的学徒", atk: 4, health: 1, damage: 0, taunt: true },
        ],
      },
    };
    const before = JSON.stringify(board.opp.minions);
    const cleared = validatePlan({
      boardSnapshot: board,
      actions: [
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "36" },
        { kind: "attack", entityId: 602, name: "奥卓克希昂", target: "9" },
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "face" },
      ],
    });
    assert(cleared.ok, `解光两个嘲讽后打脸应通过：${cleared.reason}`);
    assert(JSON.stringify(board.opp.minions) === before, "校验不得污染原始快照");

    const half = validatePlan({
      boardSnapshot: board,
      actions: [
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "36" },
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "face" },
      ],
    });
    assert(!half.ok && half.reason.includes("嘲讽"), "只解一个嘲讽时打脸仍应拦截");

    const shielded = {
      ...board,
      opp: { hp: 18, armor: 0, minions: [{ id: 77, name: "圣盾嘲讽", atk: 3, health: 9, damage: 0, taunt: true, divineShield: true }] },
    };
    const shieldOnly = validatePlan({
      boardSnapshot: shielded,
      actions: [
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "77" },
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "face" },
      ],
    });
    assert(!shieldOnly.ok && shieldOnly.reason.includes("嘲讽"), "只破圣盾未击杀时打脸仍应拦截");

    const wounded = {
      ...board,
      opp: { hp: 18, armor: 0, minions: [{ id: 88, name: "高血嘲讽", atk: 3, health: 9, damage: 0, taunt: true }] },
    };
    const hurtOnly = validatePlan({
      boardSnapshot: wounded,
      actions: [
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "88" },
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "face" },
      ],
    });
    assert(!hurtOnly.ok && hurtOnly.reason.includes("嘲讽"), "打残未击杀时打脸仍应拦截");
    console.log("  [PASS] PlanValidator：解光嘲讽放行 / 半解·破盾·打残仍拦截");
  }

  // 9) D91：牌序铁律 + 本地算术/交换喂饭 + think 草稿字段
  {
    const board = snap({
      mana: 8,
      hand: [card(1, "奥术智慧", 2), card(2, "暴风雪", 6)],
      opp: [
        { id: 41, name: "末世特使", atk: 9, health: 4, damage: 0, taunt: true },
        { id: 42, name: "女巫的学徒", atk: 4, health: 1, damage: 0 },
      ],
    });
    board.opp.hp = 20;
    // 4/4 不能打脸的兵解 9/4 嘲讽：本地 boardTrades 会判为「解威胁」并产出交换参考。
    board.me.minions = [
      { id: 11, name: "奥拉基尔的士兵", atk: 4, hp: 4, rem: 1, canHitFace: false },
    ];
    const tactical = {
      maxTotalDamage: 18,
      boardFaceDamage: 12,
      handAndPowerDamage: 6,
      oppEffectiveHp: 20,
    };
    const withFeed = buildFreePlanPrompt({
      boardSnapshot: board,
      tactical,
      deckName: "控制法",
      oppArchetype: "快攻猎",
    });
    assert(withFeed.includes("【牌序】"), "协议段必须带牌序铁律");
    for (const keyword of ["先过牌", "先随机", "先Buff", "7格", "费用从低到高"]) {
      assert(withFeed.includes(keyword), `牌序铁律缺少「${keyword}」`);
    }
    assert(withFeed.includes("【算术】") && withFeed.includes("明面总伤18/敌20血，差2"),
      "算术行必须用本地算好的明面总伤与差血");
    assert(withFeed.includes("嘲讽1"), "算术行必须透出嘲讽数");
    assert(withFeed.includes("【交换参考】") && withFeed.includes("末世特使"),
      "交换参考行必须带本地白吃结论");
    assert(withFeed.includes('"think":"40字内先比两条线再定序"'), "JSON 示例必须引导 think 前置比对");
    assert(withFeed.length <= MAX_FREE_PROMPT_CHARS, `喂饭后 Prompt 超预算：${withFeed.length}`);

    // 无 tactical / 无可解交换时这两行整行不出现（零字数）
    const bareBoard = snap({ hand: [card(1, "奥术智慧", 2)] });
    const bare = buildFreePlanPrompt({ boardSnapshot: bareBoard });
    assert(!bare.includes("【算术】") && !bare.includes("【交换参考】"),
      "缺本地算术与可解交换时不得输出空壳行");
    assert(bare.includes("【牌序】"), "牌序铁律是静态规矩，任何回合都要带");

    // think 解析：正常透传 + 超长截断 + 缺字段兼容
    const thought = parseFreePlanResponse(
      JSON.stringify({ think: "先比解场与抢脸两条线", steps: [playStep()], reason: "先过牌" })
    );
    assert(thought && thought.think === "先比解场与抢脸两条线", "think 字段必须原样透传");
    assert(thought.steps.length === 1 && thought.reason === "先过牌", "think 不得破坏 steps/reason");
    const longThink = parseFreePlanResponse(
      JSON.stringify({ think: "很长".repeat(80), steps: [playStep()], reason: "" })
    );
    assert(longThink && longThink.think.length <= MAX_THINK_CHARS, "think 必须截断到 40 字内");
    const noThink = parseFreePlanResponse(
      JSON.stringify({ steps: [playStep()], reason: "" })
    );
    assert(noThink && noThink.think === "", "缺 think 时不得判废整份方案");
    console.log("  [PASS] D91：牌序铁律 / 算术·交换喂饭 / think 前置草稿解析");
  }

  // 10) D91b：技能简表（含兹伊的力量）透出名称/费用/效果
  {
    assert(HERO_POWER_BRIEF["兹伊的力量"] && HERO_POWER_BRIEF["兹伊的力量"].includes("第5张随从双倍战吼"),
      "HERO_POWER_BRIEF 必须收录兹伊的力量被动说明");
    const board = snap({ hand: [card(1, "哀嚎蒸汽", 1)] });
    board.me.heroPower = { cost: 2, ready: true, name: "兹伊的力量" };
    const p = buildFreePlanPrompt({ boardSnapshot: board });
    assert(p.includes('技能「兹伊的力量」2费(可用)：被动：第5张随从双倍战吼，注意留给强战吼怪'),
      "Prompt 必须透出变身技能名、费用与效果文本");
    board.me.heroPower.scriptDataNum1 = 4;
    const p4 = buildFreePlanPrompt({ boardSnapshot: board });
    assert(p4.includes("进度4/5，下张随从双倍战吼；无强战吼且不危及生存时，允许空费留给下回合，勿用杂毛浪费"), "进度4必须提示留强战吼且允许空费");
    assert(p4.length <= MAX_FREE_PROMPT_CHARS, `进度提示后 Prompt 超预算：${p4.length}`);
    console.log("  [PASS] D91b：技能简表含兹伊的力量，名称/费用/效果全透出");
  }
};
