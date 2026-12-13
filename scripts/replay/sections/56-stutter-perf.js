"use strict";

const { assert } = require("../helpers");
const { trailingThrottle, createDeadline } = require("../../../src/core/throttle");
const {
  simulateTurnLines,
  SIM_TIME_BUDGET_MS,
} = require("../../../src/core/turnSimulator");

/**
 * 56. D90 实战卡顿优化断言。
 * 钉：高频推送 trailing 合并（窗口内多次只补一帧）/ 时间预算截断（超时返回当前最优，不卡主线程）。
 */

function board({ mana = 2, me = [], opp = [], oppHp = 30 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    mana: { avail: mana, max: 10 },
    me: { hp: 30, armor: 0, damage: 0, minions: me, hand: [] },
    opp: { classZh: "法师", hp: oppHp, armor: 0, damage: 0, minions: opp },
  };
}

module.exports = async function testStutterPerf() {
  console.log("\n=== 56. 实战卡顿优化断言（D90）===");

  // 1) trailingThrottle：窗口内多次触发只排一个定时器，到点补跑一次，参数是最后一次
  {
    const timers = [];
    let now = 0;
    const setT = (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    };
    const clearT = () => {};
    let got = null;
    const t = trailingThrottle((v) => { got = v; }, 100, { setTimeoutImpl: setT, clearTimeoutImpl: clearT });

    t("a"); t("b"); t("c");
    assert(timers.length === 1, `窗口内三次触发只应排一个定时器，实际 ${timers.length}`);
    assert(timers[0].ms === 100, `间隔应为 100ms，实际 ${timers[0].ms}`);
    timers[0].fn();
    assert(got === "c", `到点应补跑最后一次参数 c，实际 ${got}`);

    t("d");
    assert(timers.length === 2, "上一帧跑完后应能再排新的");
    console.log("  [PASS] trailingThrottle 高频合并：多次触发只补一帧最新状态");
  }

  // 2) trailingThrottle.cancel / flush
  {
    let cleared = 0;
    let fired = 0;
    let pending = null;
    const t = trailingThrottle((v) => { fired += 1; pending = v; }, 100, {
      setTimeoutImpl: (fn) => { pending = fn; return 7; },
      clearTimeoutImpl: () => { cleared += 1; },
    });
    t("x");
    t.cancel();
    assert(cleared === 1, `cancel 应清掉待发定时器，实际 ${cleared}`);
    assert(fired === 0, "cancel 后不应触发");

    t("y");
    t.flush();
    assert(fired === 1 && pending === "y", "flush 应立即补跑最后一次调用");
    console.log("  [PASS] trailingThrottle cancel/flush 语义");
  }

  // 3) createDeadline：预算判定与注入时钟
  {
    let now = 0;
    const d = createDeadline(35, () => now);
    assert(d.expired() === false, "起点不应超时");
    now = 34;
    assert(d.expired() === false, "34ms 未到 35ms 预算");
    now = 35;
    assert(d.expired() === true, "35ms 应判定超时");
    assert(d.remaining() === 0, "超时后 remaining 应为 0");
    console.log("  [PASS] createDeadline 时间预算判定（含注入时钟）");
  }

  // 4) simulateTurnLines：注入 0 预算 → 超时截断；正常坐标 → 正常返回且不截断
  {
    const snap = board({ mana: 2, oppHp: 20 });
    const line = { id: "face", label: "走脸", plays: [{ name: "火球术", cardId: "CS2_029", cost: 2, type: "S", damage: 6 }] };
    const optsBase = { strategies: ["face"] };

    let now = 0;
    const truncatedRes = simulateTurnLines(snap, [line], {
      ...optsBase,
      timeBudgetMs: 0,
      nowImpl: () => now,
    });
    // 0 预算在第一条路线前就超时：要么 null（无候选算出），要么标记截断
    if (truncatedRes) {
      assert(truncatedRes._timeBudgetTruncated === true, "0 预算返回结果应标记已截断");
    }
    // 真时钟正常预算：不截断且能出结果
    const normalRes = simulateTurnLines(snap, [line], { ...optsBase });
    assert(normalRes && normalRes.bestLine, "正常预算应返回 bestLine");
    assert(normalRes._timeBudgetTruncated === false, `正常预算不应截断（预算 ${SIM_TIME_BUDGET_MS}ms）`);
    console.log("  [PASS] simulateTurnLines 时间预算截断：0ms 截断 / 正常预算不截断");
  }

  // 5) 复杂场面（多候选 × 多策略）在时间预算内仍返回合法结果
  {
    const snap = board({ mana: 10, oppHp: 30, me: [{ id: 1, name: "随从A", atk: 3, hp: 3, rem: 1 }] });
    const candidates = Array.from({ length: 8 }, (_, i) => ({
      id: `L${i}`,
      label: `路线${i}`,
      plays: [{ name: i % 2 ? "火球术" : "寒冰箭", cardId: i % 2 ? "CS2_029" : "CS2_031", cost: i % 2 ? 2 : 1, type: "S", damage: i % 2 ? 6 : 3 }],
    }));
    const res = simulateTurnLines(snap, candidates, { strategies: ["trade", "face"] });
    assert(res && res.bestLine, "复杂场面（8 候选 × 2 策略）应返回结果");
    assert(typeof res._timeBudgetTruncated === "boolean", "应带截断标记");
    console.log("  [PASS] 复杂场面多候选在时间预算内正常返回");
  }
};
