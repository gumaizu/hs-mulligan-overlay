"use strict";

const { assert } = require("../helpers");
const { CoachController } = require("../../../src/main/coachController");
const {
  buildMidturnSignature,
  hasPlayableAction,
} = require("../../../src/core/midturnReplan");

/**
 * 34. D61 回合内实时响应：局面签名 + 防抖重算。
 *
 * 旧实现用 `_lastTurnKey` 整回合锁，一个回合只算一次；玩家打牌 / 偏离计划 /
 * 随从交换都不再重算，教练卡停在过时建议上。D61 解除整回合锁，改成：
 *   - 局面签名改变 → 700ms 防抖合并 → 静默重算（保留旧建议，只标「更新中…」）；
 *   - 两道守门：无可用操作跳过、发现三选一让路；
 *   - 防抖到期若旧请求在飞则取消，D56 _runToken 保证晚到的 cancelled 不残留 loading。
 */

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function makeSnap({ mana = 5, hand = null, minions = [], oppHero = 30, heroPower = true } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 5,
    mana: { avail: mana, max: 10 },
    me: {
      hp: 30,
      armor: 0,
      hand: hand || [
        { id: 301, cardId: "CS2_029", name: "火球术", cost: 4, type: "S" },
        { id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
      ],
      minions: minions,
      locations: [],
      heroPower: heroPower ? { cardId: "HERO_08bp", name: "火焰冲击", cost: 2, ready: true } : null,
    },
    opp: { classZh: "猎人", hp: oppHero, armor: 0, minions: [] },
  };
}

const TAC = { hasLethal: false, playSuggestion: { summary: "火球术", steps: ["打出 火球术"], alternatives: [] } };

/** 可控客户端：每次 generateCoachAdvice 入队，cancelInFlight 取消最后一个。 */
function makeClient() {
  const pending = [];
  const calls = { coach: 0, discover: 0, cancels: 0 };
  const client = {
    baseUrl: "",
    model: "qwen2.5:7b",
    configure() {},
    cancelInFlight() {
      calls.cancels += 1;
      const last = pending.pop();
      if (last) last.resolve({ ok: false, status: "cancelled", latencyMs: 1, model: "qwen2.5:7b" });
    },
    generateCoachAdvice() {
      calls.coach += 1;
      return new Promise((resolve) => pending.push({ resolve }));
    },
    generateDiscoverAdvice() {
      calls.discover += 1;
      return new Promise((resolve) => pending.push({ resolve }));
    },
    finish(res) {
      const last = pending.shift();
      if (last) last.resolve(res || { ok: true, status: "ready", advice: { pick: "A", steps: ["打出 火球术"], reason: "抢节奏" }, latencyMs: 800, model: "qwen2.5:7b" });
    },
  };
  return { client, calls, pending };
}

function makeCtrl(client, emitted) {
  return new CoachController({
    configStore: { getAll: () => ({}) },
    ollamaClient: client,
    onStateChange: (s) => emitted.push(s),
    autoDelayMs: 5, // 换回合首帧仍快
    handDelayMs: 15, // D61：未显式传 midturnDelayMs 时用它作回合内防抖
    discoverDelayMs: 5,
  });
}

const readyRes = (steps) => ({
  ok: true,
  status: "ready",
  advice: { pick: "A", steps: steps || ["打出 火球术"], reason: "稳定推进" },
  latencyMs: 900,
  model: "qwen2.5:7b",
});

// ---------- ① core：签名覆盖四要素 + 守门判定 ----------
function testCoreSignatureAndGuard() {
  const base = makeSnap();
  const s0 = buildMidturnSignature(base);
  assert(typeof s0 === "string" && s0.length > 0, "回合内签名应为非空串");

  // 剩余法力变化
  assert(buildMidturnSignature(makeSnap({ mana: 3 })) !== s0, "剩余法力应进签名");
  // 手牌变化（打掉一张）
  const oneCard = makeSnap({ hand: [base.me.hand[0]] });
  assert(buildMidturnSignature(oneCard) !== s0, "手牌变化应进签名");
  // 牌序变化不算新动作（稳定排序）
  const reordered = makeSnap({ hand: [base.me.hand[1], base.me.hand[0]] });
  assert(buildMidturnSignature(reordered) === s0, "手牌顺序变化不得误触发");
  // 场上随从血攻 / 召唤 / 死亡
  const withMinion = makeSnap({ minions: [{ id: 9, atk: 3, hp: 2, rem: 1 }] });
  assert(buildMidturnSignature(withMinion) !== s0, "随从召唤应进签名");
  assert(
    buildMidturnSignature(makeSnap({ minions: [{ id: 9, atk: 3, hp: 1, rem: 1 }] })) !==
      buildMidturnSignature(withMinion),
    "随从血量变化应进签名"
  );
  // 英雄技能可用状态
  assert(buildMidturnSignature(makeSnap({ heroPower: false })) !== s0, "技能可用状态应进签名");
  // 非我方回合 / 非激活 → 空签名
  assert(buildMidturnSignature({ ...base, isMyTurn: false }) === "", "非我方回合签名应为空");
  assert(buildMidturnSignature({ ...base, active: false }) === "", "非激活签名应为空");

  // 守门：有可打牌 / 技能可用 / 可攻击随从三者任一即算有操作
  assert(hasPlayableAction(base) === true, "有可打手牌 → 有操作");
  const noHpNoMinion = makeSnap({ hand: [{ id: 1, cardId: "X", name: "大怪", cost: 9, type: "M" }], mana: 1, heroPower: false });
  assert(hasPlayableAction(noHpNoMinion) === false, "费用打不起任何牌、技能不可用 → 无操作");
  const attackable = makeSnap({ hand: [], mana: 0, heroPower: false, minions: [{ id: 9, atk: 3, hp: 2, rem: 1 }] });
  assert(hasPlayableAction(attackable) === true, "有可攻击随从 → 有操作");
  const freeCard = makeSnap({ hand: [{ id: 1, cardId: "GAME_005", name: "幸运币", cost: 0, type: "S" }], mana: 0, heroPower: false });
  assert(hasPlayableAction(freeCard) === true, "0 费牌在 0 费时仍算可打");
}

// ---------- ② 同回合打牌（含偏离原计划）触发防抖重算 ----------
async function testPlayCardTriggersReplan() {
  const { client, calls } = makeClient();
  const emitted = [];
  const ctrl = makeCtrl(client, emitted);

  ctrl.onBoardUpdate({ boardSnapshot: makeSnap(), tactical: TAC });
  await tick(30);
  assert(calls.coach === 1, `回合初应请求 1 次，实际 ${calls.coach}`);
  client.finish(readyRes()); // 首帧收敛到 ready
  await tick();

  // 偏离原计划：把 4 费火球打掉，剩 2 费寒冰箭 + 技能（签名的手牌/法力都变了）
  const afterPlay = makeSnap({
    mana: 2,
    hand: [{ id: 302, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }],
  });
  ctrl.onBoardUpdate({ boardSnapshot: afterPlay, tactical: { ...TAC, playSuggestion: { summary: "寒冰箭", steps: ["打出 寒冰箭"], alternatives: [] } } });
  assert(calls.coach === 1, "防抖未到期不应立即请求");
  await tick(40);
  assert(calls.coach === 2, `同回合偏离计划打牌后应触发重算，实际 ${calls.coach}`);
  assert(emitted.some((s) => s.refreshing === true), "二次重算应带 refreshing 标记（无感刷新）");
  client.finish(readyRes(["打出 寒冰箭"]));
  await tick();
  assert(ctrl.getState().status === "ready", "新结果回来应收敛到 ready");
  ctrl.dispose();
}

// ---------- ③ 连续多次事件合并为单次请求 ----------
async function testDebounceCoalesces() {
  const { client, calls } = makeClient();
  const ctrl = makeCtrl(client, []);
  ctrl.onBoardUpdate({ boardSnapshot: makeSnap(), tactical: TAC });
  await tick(30);
  client.finish(readyRes());
  await tick();

  // 同一操作引发的连续日志事件：法力 4→3→2，手牌逐步减少
  ctrl.onBoardUpdate({ boardSnapshot: makeSnap({ mana: 4 }), tactical: TAC });
  await tick(3);
  ctrl.onBoardUpdate({ boardSnapshot: makeSnap({ mana: 3 }), tactical: TAC });
  await tick(3);
  ctrl.onBoardUpdate({ boardSnapshot: makeSnap({ mana: 2 }), tactical: TAC });
  await tick(40);
  assert(calls.coach === 2, `连续多次事件应合并为 1 次重算（共 2 次请求），实际 ${calls.coach}`);
  ctrl.dispose();
}

// ---------- ④ 余费无操作跳过 AI ----------
async function testNoActionSkips() {
  const { client, calls } = makeClient();
  const emitted = [];
  const ctrl = makeCtrl(client, emitted);
  // 0 费、只留打不起的大怪、技能不可用、无可攻击随从
  const idle = makeSnap({
    mana: 0,
    hand: [{ id: 1, cardId: "X", name: "大怪", cost: 9, type: "M" }],
    heroPower: false,
  });
  ctrl.onBoardUpdate({ boardSnapshot: idle, tactical: TAC });
  await tick(40);
  assert(calls.coach === 0, `无可用操作时不该请求 Ollama，实际 ${calls.coach}`);
  assert(emitted.some((s) => s.status === "skipped" && s.reason === "no_action"), "应推送 skipped/no_action 状态");
  ctrl.dispose();
}

// ---------- ⑤ 发现态不抢跑：发现期间暂缓，结束后按最新手牌补一次 ----------
async function testDiscoverYields() {
  const { client, calls } = makeClient();
  const ctrl = makeCtrl(client, []);
  ctrl.onBoardUpdate({ boardSnapshot: makeSnap(), tactical: TAC });
  await tick(30);
  client.finish(readyRes());
  await tick();

  // 正在发现三选一
  ctrl.onDiscoverStart({
    choiceId: 1,
    cards: [{ name: "A" }, { name: "B" }, { name: "C" }],
    boardSnapshot: makeSnap(),
    tactical: TAC,
  });
  await tick();
  // 发现期间出牌局面变化 → 只记为 pending，不发请求
  const afterPlay = makeSnap({ mana: 3, hand: [makeSnap().me.hand[0]] });
  ctrl.onBoardUpdate({ boardSnapshot: afterPlay, tactical: TAC });
  await tick(40);
  assert(calls.coach === 1, `发现期间不得抢跑出牌重算，实际 ${calls.coach}`);

  // 发现结束 → 消费 pending，按最新手牌补一次
  client.finish({ ok: true, status: "ready", advice: { pick: "1", cardName: "A", reason: "" }, latencyMs: 500, model: "qwen2.5:7b" });
  await tick();
  ctrl.onDiscoverEnd();
  await tick(40);
  assert(calls.coach === 2, `发现结束后应按最新局面补一次重算，实际 ${calls.coach}`);
  ctrl.dispose();
}

// ---------- ⑥ 旧请求取消不残留 loading ----------
async function testStaleCancelNoResidue() {
  const { client, calls, pending } = makeClient();
  const emitted = [];
  const ctrl = makeCtrl(client, emitted);
  ctrl.onBoardUpdate({ boardSnapshot: makeSnap(), tactical: TAC });
  await tick(30);
  assert(ctrl.getState().status === "loading", "首帧请求应在途");
  const firstPending = pending.length;

  // 同回合打牌 → 防抖到期时取消旧请求，发起新请求
  ctrl.onBoardUpdate({ boardSnapshot: makeSnap({ mana: 2 }), tactical: TAC });
  await tick(40);
  assert(calls.cancels >= 1, `防抖到期应取消在飞旧请求，实际 ${calls.cancels}`);
  assert(calls.coach === 2 && pending.length >= 1, `取消后应发起新的在途请求，实际 calls=${calls.coach} pending=${pending.length}（首帧 ${firstPending}）`);
  // 新请求正常回来 → ready，不留 loading
  client.finish(readyRes());
  await tick();
  assert(ctrl.getState().status === "ready", "新请求回来应收敛到 ready");
  assert(emitted[emitted.length - 1].status === "ready", "最后一条状态应为 ready，不留 loading 残留");
  ctrl.dispose();
}

module.exports = async function testMidturnReplan() {
  console.log("\n=== 34. D61 回合内实时重算（签名 / 防抖 / 双守门 / 无感刷新）断言 ===");
  testCoreSignatureAndGuard();
  await testPlayCardTriggersReplan();
  await testDebounceCoalesces();
  await testNoActionSkips();
  await testDiscoverYields();
  await testStaleCancelNoResidue();
  console.log("  [PASS] 打牌触发重算 + 连续事件合并 + 无操作跳过 + 发现让路 + 旧请求取消不留 loading");
};
