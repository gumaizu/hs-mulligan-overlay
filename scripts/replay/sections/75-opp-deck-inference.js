"use strict";

const assert = require("assert");

const { inferOpponentDeck, normalizeClass } = require("../../../src/core/oppDeckInferencer");
const { VERSION, archetypes } = require("../../../src/core/standardDeckArchetypes");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const { MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const { createTrackerPush } = require("../../../src/main/trackerPush");

/** 75. 标准 37.2.2 对手卡组概率推演 + 剩余关键牌反推（含 Prompt / 推送接线）。 */

const TECH = "BE_EVENT_103"; // 盗宝邪魔：不在 52 套标准构筑内
const CURSE = "TLC_451"; // 咒怨之墓：4 套术士都带（通用职业牌）
const HELLFIRE = "CORE_CS2_062"; // 地狱烈焰：仅克苏恩术 / 兆示术带（招牌低频）
const PURIFY = "BE_036"; // 纯净圣母：仅克苏恩术带
const TEXTS = new Map([[HELLFIRE, "对所有角色造成3点伤害。"]]);
const PLAYED = [
  { cardId: TECH, count: 1 },
  { cardId: CURSE, count: 1 },
  { cardId: HELLFIRE, count: 1 },
];

function testLockAndSubtract() {
  assert.strictEqual(VERSION, "37.2.2", "标准卡池版本应为 37.2.2");
  assert.strictEqual(archetypes.length, 52, "标准卡组应为 52 套");
  assert.strictEqual(normalizeClass("WARLOCK"), "术士");
  assert.strictEqual(normalizeClass("warlock"), "术士");
  assert.strictEqual(normalizeClass("术士"), "术士");

  const res = inferOpponentDeck({ oppClass: "术士", oppPlayed: PLAYED, oppMaxMana: 8, cardTextIndex: TEXTS });
  assert(
    res.topArchetype && (res.topArchetype.name === "克苏恩术" || res.topArchetype.name === "兆示术"),
    `应锁定术士控制形态，实际：${JSON.stringify(res.topArchetype)}`
  );
  assert(res.confidence >= 0.4, `置信度应 >= 0.40，实际 ${res.confidence}`);
  assert.strictEqual(res.posterior.length, 3, "posterior 应输出前 3 名");
  assert(res.confidence >= res.posterior[2].prob * 10, "Top1 应显著领先第三名");
  assert(
    res.posterior.every((p) => ["动物园术", "克苏恩术", "碎片术", "兆示术"].includes(p.name)),
    `候选不得跨出术士构筑：${res.posterior.map((p) => p.name).join(",")}`
  );
  assert.strictEqual(res.nearTwin, true, "克苏恩术 / 兆示术应识别为近似形态");

  const hell = res.remainingKeyCards.find((k) => k.name === "地狱烈焰");
  assert(
    hell && hell.cardId === HELLFIRE && hell.cost === 3 && hell.total === 2 && hell.remain === 1,
    `地狱烈焰应剩 1/2，实际：${JSON.stringify(hell)}`
  );
  const dest = res.remainingKeyCards.find((k) => k.name === "毁灭");
  assert(dest && dest.total === 2 && dest.remain === 2, "未交的关键牌应保持满编");
  const idxHell = res.remainingKeyCards.findIndex((k) => k.name === "地狱烈焰");
  const idxDest = res.remainingKeyCards.findIndex((k) => k.name === "毁灭");
  assert(idxHell >= 0 && idxDest > idxHell, "带清场文本的地狱烈焰应排在毁灭之前");
  assert(res.remainingKeyCards[0].playable === true, "下回合可打出的关键牌应排最前");
  assert(
    res.remainingKeyCards[res.remainingKeyCards.length - 1].playable === false,
    "下回合费用不够的关键牌应排最后"
  );
  assert(
    res.summary.startsWith(`${res.topArchetype.name} ${Math.round(res.confidence * 100)}%｜疑余关键: `),
    `摘要格式不符：${res.summary}`
  );
  assert(res.summary.includes("地狱烈焰×1(3费)"), `摘要缺地狱烈焰剩余数量：${res.summary}`);

  // 费用窗口收紧：oppMaxMana=6 时下回合 7 费，8 费毁灭不可打出，必须全部排到可打出牌之后
  const lowMana = inferOpponentDeck({ oppClass: "术士", oppPlayed: PLAYED, oppMaxMana: 6, cardTextIndex: TEXTS });
  const destLow = lowMana.remainingKeyCards.find((k) => k.name === "毁灭");
  assert(destLow && destLow.playable === false, "7 费回合打不出 8 费毁灭");
  const firstLocked = lowMana.remainingKeyCards.findIndex((k) => !k.playable);
  assert(firstLocked > 0, "应同时存在可打出与不可打出的关键牌");
  assert(
    lowMana.remainingKeyCards.slice(firstLocked).every((k) => !k.playable),
    "不可打出的关键牌必须全部排在可打出之后"
  );

  // 再交一张独占牌（纯净圣母）：单一形态锁定，置信度大幅领先
  const locked = inferOpponentDeck({
    oppClass: "WARLOCK",
    oppPlayed: [...PLAYED, { cardId: PURIFY, count: 1 }],
    oppMaxMana: 8,
    cardTextIndex: TEXTS,
  });
  assert.strictEqual(locked.topArchetype.name, "克苏恩术", "纯净圣母应独占锁定克苏恩术");
  assert(locked.confidence > 0.8, `独占牌锁定后置信度应 > 0.8，实际 ${locked.confidence}`);

  // 地狱烈焰交满 2 张：剩余列表里不再出现
  const doubled = inferOpponentDeck({
    oppClass: "术士",
    oppPlayed: [CURSE, { cardId: HELLFIRE, count: 2 }],
    oppMaxMana: 8,
    cardTextIndex: TEXTS,
  });
  assert(doubled.topArchetype.name === "克苏恩术" && doubled.confidence >= 0.4, "交满地狱烈焰仍应锁定");
  assert(
    !doubled.remainingKeyCards.some((k) => k.name === "地狱烈焰"),
    "满编 2 张全交后不得再列出地狱烈焰"
  );

  // 字符串数组输入 + 低置信度/未交牌分支
  const arr = inferOpponentDeck({ oppClass: "术士", oppPlayed: [CURSE, HELLFIRE], oppMaxMana: 8 });
  assert(arr.topArchetype.name === "克苏恩术" && arr.playedCount === 2, "字符串数组应等价对象输入");

  const none = inferOpponentDeck({ oppClass: "术士", oppPlayed: [], oppMaxMana: 5 });
  assert.strictEqual(none.playedCount, 0);
  assert.strictEqual(none.remainingKeyCards.length, 0, "未交牌不反推剩余关键牌");
  assert(none.summary.includes("未交牌") && none.summary.includes("候选:"), `未交牌应给职业先验：${none.summary}`);
  assert.strictEqual(none.confidence, 0.25, "4 套术士先验均匀 0.25");

  const weak = inferOpponentDeck({ oppClass: "术士", oppPlayed: [{ cardId: CURSE, count: 1 }], oppMaxMana: 5 });
  assert(weak.confidence < 0.4 && weak.nearTwin === false, "仅通用职业牌不应达到高置信度");
  assert(weak.summary.includes("形态待定"), `低置信度应输出形态待定：${weak.summary}`);
  assert.strictEqual(weak.remainingKeyCards.length, 0, "低置信度不输出剩余关键牌");

  console.log("  [PASS] 精准形态锁定 + 关键牌减法 + 费用窗口排序 + 未交牌/低置信度兜底");
}

function testTechToleranceAndCreatedFilter() {
  const base = inferOpponentDeck({ oppClass: "术士", oppPlayed: PLAYED, oppMaxMana: 8 });

  // created / isCreated 衍生牌整条跳过：既不加分也不扣分
  const withCreated = inferOpponentDeck({
    oppClass: "术士",
    oppPlayed: [
      ...PLAYED,
      { cardId: PURIFY, count: 1, created: true },
      { cardId: "CATA_190h", count: 1, isCreated: true },
    ],
    oppMaxMana: 8,
  });
  assert.deepStrictEqual(withCreated.posterior, base.posterior, "衍生牌不得改变后验概率");
  assert.strictEqual(withCreated.summary, base.summary, "衍生牌不得改变摘要");
  assert.strictEqual(withCreated.playedCount, 3, "衍生牌不计入已交张数");

  // 1 张构筑外针对牌：软惩罚不归零，不跨职业误判
  const oneTech = inferOpponentDeck({
    oppClass: "术士",
    oppPlayed: [CURSE, HELLFIRE, { cardId: TECH, count: 1 }],
    oppMaxMana: 8,
  });
  assert(oneTech.confidence >= 0.4, `针对牌不得把置信度打崩：${oneTech.confidence}`);
  assert(oneTech.posterior.every((p) => p.name.endsWith("术")), "不得误判成其他职业构筑");
  const sum1 = oneTech.posterior.reduce((s, p) => s + p.prob, 0);
  assert(sum1 > 0.95, `后验不应归零/坍缩：${sum1}`);

  // 2 张不同构筑外针对牌（环境微调）：仍不归零
  const twoTech = inferOpponentDeck({
    oppClass: "术士",
    oppPlayed: [CURSE, HELLFIRE, { cardId: TECH, count: 1 }, { cardId: "CS2_032", count: 1 }],
    oppMaxMana: 8,
  });
  assert(twoTech.confidence >= 0.4, `两张针对牌仍应保持高置信度：${twoTech.confidence}`);
  assert(twoTech.topArchetype.name === base.topArchetype.name, "针对牌不应改变主推演形态");

  // 超满编（地狱烈焰 ×3）：软惩罚而非归零
  const over = inferOpponentDeck({
    oppClass: "术士",
    oppPlayed: [CURSE, { cardId: HELLFIRE, count: 3 }],
    oppMaxMana: 8,
  });
  assert(over.confidence >= 0.4 && over.topArchetype.name === "克苏恩术", `超满编应软惩罚：${over.confidence}`);
  assert(!over.remainingKeyCards.some((k) => k.name === "地狱烈焰"), "超满编后剩余数量为 0 应剔除");

  // 职业未知：全池检索仍能锁定
  const anyClass = inferOpponentDeck({ oppClass: "", oppPlayed: [CURSE, HELLFIRE], oppMaxMana: 8 });
  assert(
    anyClass.topArchetype.name === "克苏恩术" || anyClass.topArchetype.name === "兆示术",
    `职业未知时应全池锁定，实际：${anyClass.topArchetype && anyClass.topArchetype.name}`
  );
  assert(anyClass.confidence >= 0.4, `全池检索置信度应 >= 0.4：${anyClass.confidence}`);

  console.log("  [PASS] 1–2 张针对卡软容错 + 衍生牌过滤 + 超满编软惩罚 + 职业未知全池检索");
}

async function testPromptAndTrackerWiring() {
  const snap = {
    active: true,
    displayTurn: 7,
    turn: 13,
    mana: { avail: 7, max: 7, oppMax: 8 },
    me: { hp: 25, armor: 0, handCount: 4, heroPower: {}, hand: [], minions: [] },
    opp: { classZh: "术士", hp: 20, armor: 0, handCount: 4, minions: [] },
  };
  const inf = inferOpponentDeck({ oppClass: "术士", oppPlayed: PLAYED, oppMaxMana: 8, cardTextIndex: TEXTS });

  const packed = packEnrichedPromptBlocks(snap, null, { oppDeckInference: inf });
  assert(packed.oppDeck.startsWith("【敌方构筑】"), `缺少【敌方构筑】行：${packed.oppDeck}`);
  assert(packed.oppDeck.includes(inf.topArchetype.name), `行内缺形态名：${packed.oppDeck}`);
  assert(packed.oppDeck.includes("地狱烈焰×1(3费)"), `行内缺剩余关键牌：${packed.oppDeck}`);
  assert(packed.oppDeck.length <= 120, `【敌方构筑】不得超过 120 字：${packed.oppDeck.length}`);
  assert(packed.lines.includes(packed.oppDeck) && packed.text.includes(packed.oppDeck), "应并入 lines/text");

  // 低置信度不输出（不占 Prompt 预算）
  const weak = inferOpponentDeck({ oppClass: "术士", oppPlayed: [{ cardId: CURSE, count: 1 }], oppMaxMana: 8 });
  const packedWeak = packEnrichedPromptBlocks(snap, null, { oppDeckInference: weak });
  assert.strictEqual(packedWeak.oppDeck, "", "低置信度不得输出【敌方构筑】");

  // 脱敏 + 120 字硬上限
  const dirty = packEnrichedPromptBlocks(snap, null, {
    oppDeckInference: {
      confidence: 0.9,
      summary: `克苏恩术 90%｜暗影#5891 D:\\Battle.net\\Hearthstone\\Logs\\Power.log ${"地狱烈焰×1(3费)、".repeat(20)}`,
    },
  });
  assert(!/#\d{3,8}/.test(dirty.oppDeck) && !dirty.oppDeck.includes("Battle.net"), "【敌方构筑】泄露隐私");
  assert(dirty.oppDeck.includes("玩家") && dirty.oppDeck.includes("[路径]"), "脱敏未替换为 玩家 / [路径]");
  assert(dirty.oppDeck.length <= 120, `超 120 字上限：${dirty.oppDeck.length}`);

  // 端到端 free_plan：捕获真正发给云端的 Prompt
  const prompts = [];
  const ctrl = {
    _runToken: 1,
    _state: { status: "idle" },
    _cache: new Map(),
    cloudClient: {
      configure() {},
      cancelInFlight() {},
      async generateFreePlan(prompt) {
        prompts.push(prompt);
        return {
          ok: true,
          status: "ready",
          latencyMs: 30,
          model: "test",
          advice: { steps: [{ kind: "play", name: "末世特使", entityId: 1 }], reason: "稳住场面" },
        };
      },
    },
    gamePlan: { snapshot: () => ({ anchor: "控场", triggers: [] }), promptText: () => "" },
    _emitState() {},
  };
  const boardSnapshot = {
    active: true,
    isMyTurn: true,
    turn: 13,
    displayTurn: 7,
    mana: { avail: 7, max: 7, oppMax: 8 },
    me: {
      hp: 25,
      armor: 0,
      handCount: 4,
      heroPower: { name: "火焰冲击", cost: 2, ready: true },
      hand: [
        { id: 1, cardId: "CATA_570", name: "末世特使", cost: 5, type: "M", atk: 5, hp: 5 },
        { id: 2, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
        { id: 3, cardId: "CATA_489", name: "雷霆动地", cost: 2, type: "S" },
        { id: 4, cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M", atk: 3, hp: 3 },
      ],
      minions: [],
    },
    opp: { classZh: "术士", hp: 20, armor: 0, handCount: 4, minions: [] },
  };
  const handled = await maybeRunFreePlan({
    ctrl,
    ctx: {
      boardSnapshot,
      tactical: { hasLethal: false },
      cardTextIndex: TEXTS,
      deckName: "兆示萨",
      oppArchetype: "克苏恩术",
      ledgerLines: "",
      trackerSnapshot: {
        opponent: { classZh: "术士", playedCards: PLAYED },
        ledger: { myPlayed: [] },
      },
      entities: null,
      localPlayerId: 1,
    },
    cfg: { model: "test", provider: { provider: "gemini", configured: true } },
    signature: "sig-75",
    runToken: 1,
    plan: { mode: "full" },
    anchorLines: "",
    silent: true,
    localSteps: [],
  });
  assert.strictEqual(handled, true, "决胜档应接管本次请求");
  assert.strictEqual(prompts.length, 1, "应只请求云端 1 次");
  const sent = prompts[0];
  assert(sent.includes("【敌方构筑】"), "云端 Prompt 缺【敌方构筑】");
  assert(sent.includes("克苏恩术") && sent.includes("地狱烈焰×1(3费)"), "云端 Prompt 缺剩余关键牌摘要");
  assert(sent.length <= MAX_FREE_PROMPT_CHARS, `云端 Prompt 超预算：${sent.length}`);
  assert(!/#\d{3,8}/.test(sent) && !sent.includes("Battle.net") && !sent.includes("C:\\"), "云端 Prompt 泄露隐私");

  // trackerPush：状态载荷与 onBoardUpdate 均附带 oppDeckInference
  const updates = [];
  const pushed = [];
  const state = {
    parser: { getTrackerInput: () => ({ phase: "IN_GAME" }), getBoardState: () => ({ turn: 13 }) },
    trackerEngine: {
      buildSnapshot: () => ({
        active: true,
        opponent: { classZh: "术士", playedCards: PLAYED, prediction: null },
        boardSnapshot: { turn: 13, mana: { oppMax: 8 } },
      }),
    },
    dataClient: { cardIdIndex: new Map(), dbfIdIndex: new Map(), decks: [] },
    configStore: { getAll: () => ({}) },
    selectedDeckFull: null,
    autoMatch: null,
    cardTextIndex: TEXTS,
    _trackerPushTimer: null,
    coachController: { onBoardUpdate: (u) => updates.push(u), getState: () => ({}) },
    windowManager: {
      sendTracker: (ch, payload) => pushed.push({ ch, payload }),
      sendTrackerSide() {},
    },
  };
  createTrackerPush({
    state,
    CLASS_COLORS: {},
    buildTacticalState: () => ({ active: true, isMyTurn: true }),
    withPosture: (t) => t,
  }).flushTrackerPush();
  assert.strictEqual(pushed.length, 1, "应推送一帧记牌状态");
  const pushInf = pushed[0].payload.oppDeckInference;
  assert(pushInf && pushInf.topArchetype && pushInf.topArchetype.name === "克苏恩术", "推送载荷缺 oppDeckInference");
  assert(typeof pushInf.confidence === "number" && pushInf.confidence >= 0.4, "推送载荷缺 confidence");
  assert(Array.isArray(pushInf.posterior) && pushInf.posterior.length === 3, "推送载荷 posterior 应前 3 项");
  assert(
    pushInf.remainingKeyCards.some((k) => k.name === "地狱烈焰" && k.remain === 1),
    "推送载荷剩余关键牌未减法"
  );
  assert(
    updates.length === 1 && updates[0].oppDeckInference === pushInf,
    "onBoardUpdate 应附带同一份 oppDeckInference"
  );

  console.log(`  [PASS] free_plan 端到端注入【敌方构筑】（${sent.length} 字）+ trackerPush 载荷透传 + 脱敏`);
}

async function run() {
  console.log("\n[75] 标准 37.2.2 对手卡组概率推演 + 剩余关键牌反推");
  testLockAndSubtract();
  testTechToleranceAndCreatedFilter();
  await testPromptAndTrackerWiring();
}

module.exports = run;
