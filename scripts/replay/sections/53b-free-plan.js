"use strict";
const { assert } = require("../helpers");
const {
  MAX_FREE_PROMPT_CHARS,
  buildFreePlanPrompt,
  parseFreePlanResponse,
} = require("../../../src/core/freePlan");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const { buildBoardSignature } = require("../../../src/core/boardSignature");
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
  const logs = [];
  let cursor = 0;
  const ctrl = {
    _runToken: 1,
    _state: { status: "idle" },
    _cache: new Map(),
    telemetry: { logFreePlan: (p) => logs.push(p) },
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
  return { ctrl, prompts, states, logs, calls: () => prompts.length };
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
  {
    const { ctrl, prompts, states, calls } = stubCtrl([ok(legal)]);
    const handled = await run({ ctrl, ctx: { boardSnapshot: snap(), ledgerLines: "【牌库】剩10" } });
    assert(handled === true, "决胜档应接管本次请求");
    assert(calls() === 1, `合法方案不该重试，实际 ${calls()} 次`);
    assert(prompts[0].opts.reasoningEffort === "medium", "决胜档应用 medium 推理档位");
    assert(prompts[0].opts.timeoutMs === 14000, "单次超时应为 14s 档");
    const ready = states.find((s) => s.status === "ready");
    assert(ready && ready.freePlan === true && ready.pick === "C", "应提交自由规划状态");
    assert(ready.steps[0] === "打出 奥术智慧", "校验通过后才落成中文步骤");
    assert(ctrl._cache.has("sig-1"), "结果应进缓存，避免同签名重复请求");
    console.log("  [PASS] 决胜档：首次合法一次通过，medium 推理 + 14s 超时 + 中文步骤 + 缓存");
  }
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
    assert(!stale.states.some((s) => s.status === "loading"), "stale 必须静默丢弃，不得反向覆盖为 loading");
    console.log("  [PASS] 守门：非关键零请求 / 换令牌后迟到响应作废");
  }
  {
    // 重发前令牌已变 → 立刻 stale 止损，绝不发第二次
    const tok = stubCtrl([ok(invalid), ok(legal)]);
    const origGen = tok.ctrl.cloudClient.generateFreePlan;
    tok.ctrl.cloudClient.generateFreePlan = async (prompt, opts) => {
      tok.ctrl._runToken += 1;
      return origGen(prompt, opts);
    };
    const handled = await run({ ctrl: tok.ctrl, ctx: { boardSnapshot: snap() } });
    assert(handled === true, "重发前令牌过期应直接 stale 接管");
    assert(tok.calls() === 1, `令牌过期不得重发，实际 ${tok.calls()} 次`);
    assert(tok.logs[0] && tok.logs[0].fallbackReason === "stale", "日志应记 stale");
    assert(!tok.states.some((s) => s.status === "ready"), "stale 不得提交 ready");
    console.log("  [PASS] 重发止损：令牌已变 → 只发 1 次直接 stale");
  }
  {
    // 重发前局面已推进（同令牌但最新盘面指纹不同）→ stale 止损
    const base = snap();
    const sig = buildBoardSignature(base, null);
    const adv = stubCtrl([ok(invalid), ok(legal)]);
    adv.ctrl._latestCtx = { boardSnapshot: snap({ mana: 3 }), tactical: null };
    const handled = await run({ ctrl: adv.ctrl, signature: sig, ctx: { boardSnapshot: base } });
    assert(handled === true, "局面已变应直接 stale 接管");
    assert(adv.calls() === 1, `局面已变不得重发，实际 ${adv.calls()} 次`);
    assert(adv.logs[0] && adv.logs[0].fallbackReason === "stale", "日志应记 stale");
    console.log("  [PASS] 重发止损：盘面指纹已变 → 只发 1 次直接 stale");
  }
  {
    // 非法目标 + 剩余时间紧（1.8s~3.6s）→ 放弃重发回退 D83
    const realNow = Date.now;
    let now = 1000000;
    Date.now = () => now;
    try {
      const tgtBoard = snap({
        mana: 6,
        hand: [card(1, "奥术智慧", 2)],
      });
      tgtBoard.me.minions = [{ id: 7, name: "森金持盾卫士", atk: 3, hp: 5, rem: 1 }];
      const tgtInvalid = [{ kind: "attack", entityId: 7, name: "森金持盾卫士", target: "15" }];
      const tgt = stubCtrl([ok(tgtInvalid), ok(legal)]);
      const origGen = tgt.ctrl.cloudClient.generateFreePlan;
      tgt.ctrl.cloudClient.generateFreePlan = async (prompt, opts) => {
        now += 11500;
        return origGen(prompt, opts);
      };
      const handled = await run({ ctrl: tgt.ctrl, ctx: { boardSnapshot: tgtBoard } });
      assert(handled === false, "非法目标且时间紧应回退 D83");
      assert(tgt.calls() === 1, `不得重发，实际 ${tgt.calls()} 次`);
      assert(tgt.logs[0] && tgt.logs[0].fallbackReason === "invalid_target", `应记 invalid_target，实际 ${tgt.logs[0] && tgt.logs[0].fallbackReason}`);
      assert(tgt.logs[0].firstError.includes("非法目标"), "应保留首次非法目标原因");
      assert(tgt.ctrl._lastFreePlanFailReason === "invalid_target", "失败原因应落 invalid_target");
      console.log("  [PASS] 重发止损：非法目标 + 剩余时间紧 → 不重发回退");
    } finally {
      Date.now = realNow;
    }
  }
  {
    // 非法目标但时间充裕、局面未变 → 仍按原逻辑重试一次
    const tgtBoard = snap({ mana: 6, hand: [card(1, "奥术智慧", 2)] });
    tgtBoard.me.minions = [{ id: 7, name: "森金持盾卫士", atk: 3, hp: 5, rem: 1 }];
    const tgtInvalid = [{ kind: "attack", entityId: 7, name: "森金持盾卫士", target: "15" }];
    const tgt = stubCtrl([ok(tgtInvalid), ok(legal)]);
    const handled = await run({ ctrl: tgt.ctrl, ctx: { boardSnapshot: tgtBoard } });
    assert(handled === true && tgt.calls() === 2, "时间充裕且局面未变应允许纠错重试");
    const ready = tgt.states.find((s) => s.status === "ready");
    assert(ready && ready.retried === true, "重试成功应标 retried");
    console.log("  [PASS] 重发止损：非法目标但时间充裕且局面未变 → 照常重试");
  }
  await require("./53c-free-plan-rules")({ snap, card, playStep });
};
