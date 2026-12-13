"use strict";

const { assert } = require("../helpers");
const {
  detectNewHandCards,
  hasNewKnownHandCard,
  buildCoachPrompt,
  parseCoachResponse,
  planCostWithinBudget,
  COACH_JSON_SCHEMA,
  MAX_PROMPT_CHARS,
  MAX_PROMPT_CHARS_EXTREME,
} = require("../../../src/core/aiCoach");
const { loadCardTextIndex, buildCardTextMap } = require("../../../src/core/cardTextIndex");
const { evaluateBoard } = require("../../../src/core/tacticalEngine");
const { OllamaClient } = require("../../../src/main/ollamaClient");
const { CoachController } = require("../../../src/main/coachController");

/**
 * 18b. D33 回合内「过牌 / 发现 / 衍生新牌入脑」自动静默重算。
 * 从 18 拆出（单文件 <= 20KB 红线），由 18 用同一套夹具调用。
 */
module.exports = async function runSection18b({ snap, tac, cardIdIndex, createStubConfig }) {
  const baseHand = snap.me.hand.map((c) => ({ ...c }));
  const drawOne = { id: 304, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" };
  const drawTwo = { id: 305, cardId: "GAME_005", name: "幸运币", cost: 0, type: "S" };

  // Pure hand-delta detection
  assert(hasNewKnownHandCard(baseHand, baseHand) === false, "同一手牌快照不得判定为新增");
  assert(
    hasNewKnownHandCard(baseHand, baseHand.slice(0, 2)) === false,
    "打出一张牌（只减不增）不得判定为新增"
  );
  assert(hasNewKnownHandCard(baseHand, [...baseHand, drawOne]) === true, "新 entityId 进手应判定为新增");
  const freshDraw = detectNewHandCards(baseHand, [...baseHand, drawOne]);
  assert(
    freshDraw.length === 1 && freshDraw[0].cardId === "CS2_024" && freshDraw[0].cost === 2,
    `增量应带上牌名与费用供门槛判定，实际 ${JSON.stringify(freshDraw)}`
  );
  assert(
    hasNewKnownHandCard([{ id: 401, cardId: "", name: "手牌", cost: 0 }], [
      { id: 401, cardId: "CS2_024", name: "寒冰箭", cost: 2 },
    ]) === true,
    "原本未知的手牌变为已知应判定为新增"
  );

  const handSnap = (hand, avail = 3) => ({
    ...snap,
    mana: { ...snap.mana, avail },
    me: { ...snap.me, hand },
  });

  // D80：无实质分歧会短路（0 模型调用），这些用例考的是触发/合并，注入一份固定分歧推演。
  const divergentSim = {
    bestLine: { id: "A", label: "A", plays: [{ name: "TEST_M1", cardId: "TEST_M1", cost: 2 }], attack: "trade" },
    score: 50,
    summary: "站场",
    lines: [
      { id: "A", label: "A", attack: "trade", score: 50, plays: [{ name: "TEST_M1", cardId: "TEST_M1", cost: 2 }], metrics: { oppHp: 28, meHp: 26, oppBoardAtk: 0, meBoardAtk: 3, oppMinions: 0, meMinions: 1, handLeft: 2, manaLeft: 2, lethal: false } },
      { id: "B", label: "B", attack: "face", score: 45, plays: [{ name: "TEST_M1", cardId: "TEST_M1", cost: 2 }], metrics: { oppHp: 22, meHp: 26, oppBoardAtk: 2, meBoardAtk: 3, oppMinions: 1, meMinions: 1, handLeft: 2, manaLeft: 2, lethal: false } },
    ],
  };

  const makeHandCtrl = (overrides = {}) => {
    let fetches = 0;
    const client = new OllamaClient({
      fetchImpl: async () => {
        fetches += 1;
        return {
          ok: true,
          json: async () => ({
            response: '{"pick":"A","order":"挂禁忌序列 → 迅猛龙","reason":"稳定推进任务"}',
          }),
        };
      },
    });
    const states = [];
    const ctrl = new CoachController({
      configStore: createStubConfig(overrides),
      ollamaClient: client,
      onStateChange: (s) => states.push(s),
      autoDelayMs: 5,
      handDelayMs: 20,
      discoverDelayMs: 1000,
    });
    const update = (payload) => ctrl.onBoardUpdate({ turnSim: divergentSim, ...payload });
    return { ctrl, states, count: () => fetches, update };
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // 1) D61：整回合锁退役——回合初算一次后，普通打牌改变局面签名也应触发重算
  {
    const h = makeHandCtrl();
    h.update({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    assert(h.count() === 1, `回合初应正常自动触发 1 次，实际 ${h.count()}`);
    h.update({ boardSnapshot: handSnap(baseHand.slice(0, 2)), tactical: tac });
    await wait(40);
    assert(h.count() === 2, `D61：回合内打牌改变签名后应重算，实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 2) 连续抽 2 张只合并成 1 次请求
  {
    const h = makeHandCtrl();
    h.update({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.update({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
    await wait(5);
    h.update({ boardSnapshot: handSnap([...baseHand, drawOne, drawTwo]), tactical: tac });
    await wait(60);
    assert(h.count() === 2, `连续抽 2 张应合并为 1 次重算（共 2 次请求），实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 3) D61 无可用操作守门：0 费 + 无可攻击随从 + 打不起的牌 → 跳过；0 费新牌进手 → 触发
  {
    // 3a：把随从清空、技能置 exhausted、基线手牌只留打不起的牌，确保真的没有可用操作
    const costlyHand = [baseHand[1]]; // TEST_M1，2 费，0 费时打不起
    const idleSnap = (hand) => ({
      ...handSnap(hand, 0),
      me: {
        ...handSnap(hand, 0).me,
        minions: [],
        heroPower: { ...handSnap(hand, 0).me.heroPower, ready: false },
      },
    });
    const h = makeHandCtrl();
    h.update({ boardSnapshot: idleSnap(costlyHand), tactical: tac });
    await wait(40);
    assert(h.count() === 0, `0 费且无任何可用操作时应跳过，实际 ${h.count()}`);
    h.update({ boardSnapshot: idleSnap([...costlyHand, drawOne]), tactical: tac });
    await wait(50);
    assert(h.count() === 0, `无可攻击随从且新牌 2 费打不起时不得重算，实际 ${h.count()}`);
    h.update({ boardSnapshot: idleSnap([...costlyHand, drawOne, drawTwo]), tactical: tac });
    await wait(50);
    assert(h.count() === 1, `0 费新牌（幸运币）进手应触发重算，实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 4) 新抽牌达成斩杀 -> 短路不调 Ollama
  {
    const h = makeHandCtrl();
    h.update({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.update({
      boardSnapshot: handSnap([...baseHand, drawOne]),
      tactical: { ...tac, hasLethal: true },
    });
    await wait(50);
    assert(h.count() === 1, `新抽牌达成斩杀时不得调用 Ollama，实际 ${h.count()}`);
    assert(
      h.states.some((s) => s.status === "skipped" && s.reason === "lethal_local"),
      "斩杀短路应推送 skipped/lethal_local 状态"
    );
    h.ctrl.dispose();
  }

  // 5) 关闭 aiCoachAutoTrigger 时新牌入脑不触发
  {
    const h = makeHandCtrl({ aiCoachAutoTrigger: false });
    h.update({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.update({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
    await wait(50);
    assert(h.count() === 0, `关闭自动触发后不得请求 Ollama，实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 6) 发现弹窗期间不重算；选完新牌进手后自动衔接一次
  {
    const h = makeHandCtrl();
    h.update({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.ctrl.onDiscoverStart({
      choiceId: 7,
      cards: [
        { entityId: 111, cardId: "CS2_024", entityName: "寒冰箭" },
        { entityId: 112, cardId: "CS2_029", entityName: "火球术" },
        { entityId: 113, cardId: "CS2_032", entityName: "烈焰风暴" },
      ],
      boardSnapshot: handSnap(baseHand),
      cardIdIndex,
    });
    h.update({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
    await wait(50);
    assert(h.count() === 1, `发现弹窗激活期间不得触发普通重算，实际 ${h.count()}`);
    h.ctrl.onDiscoverEnd();
    h.update({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
    await wait(60);
    assert(h.count() === 2, `发现选完新牌进手后应自动衔接 1 次重算，实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 7) 默认模型 3b → 7b 的一次性迁移（D35）
  {
    const os = require("os");
    const fs = require("fs");
    const path = require("path");
    const { ConfigStore } = require("../../../src/main/configStore");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-mulligan-config-"));
    const file = path.join(dir, "config.json");
    try {
      fs.writeFileSync(file, JSON.stringify({ aiCoachModel: "qwen2.5:3b", hotkey: "Alt+M" }), "utf8");
      const first = new ConfigStore(file);
      assert(
        first.get("aiCoachModel") === "qwen2.5:7b",
        `旧默认 3b 应迁移到 7b，实际 ${first.get("aiCoachModel")}`
      );
      assert(first.get("hotkey") === "Alt+M", "迁移不得改动其他配置");
      first.set({ aiCoachModel: "qwen2.5:3b" });
      const second = new ConfigStore(file);
      assert(second.get("aiCoachModel") === "qwen2.5:3b", "手改回 3b 后不得被再次迁移");
      const fresh = new ConfigStore(path.join(dir, "fresh.json"));
      assert(fresh.get("aiCoachModel") === "qwen2.5:7b", "全新安装默认应为 7b");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // 8) 英雄技能降权（D36）：同费有高效手牌时不点技能，只在补刀/抢血/空手填费时入选
  {
    const hpIdx = new Map([["CS2_024", { name: "寒冰箭", cost: 2, type: "S", isDamage: true }]]);
    const hero = (id, hp) => ({ id, health: hp, damage: 0, armor: 0, atk: 0 });
    const base = {
      active: true,
      isMyTurn: true,
      availableMana: 2,
      friendlyHero: hero(64, 30),
      opponentHero: hero(66, 30),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [{ id: 301, cardId: "CS2_024", cost: 2, cardType: "SPELL" }],
      handCount: 1,
    };

    const sameCost = evaluateBoard(base, { cardIdIndex: hpIdx });
    assert(
      sameCost.playSuggestion.steps.some((s) => s.includes("寒冰箭")),
      `同费有优质手牌时应打手牌，实际: ${JSON.stringify(sameCost.playSuggestion.steps)}`
    );
    assert(
      !sameCost.playSuggestion.steps.some((s) => s.includes("英雄技能")),
      `同费有优质手牌时不得为了点技能挤掉手牌，实际: ${JSON.stringify(sameCost.playSuggestion.steps)}`
    );

    const race = evaluateBoard({ ...base, opponentHero: hero(66, 8) }, { cardIdIndex: hpIdx });
    assert(
      race.playSuggestion.steps.some((s) => s.includes("英雄技能")),
      `对手残血抢血期技能应入选，实际: ${JSON.stringify(race.playSuggestion.steps)}`
    );

    const emptyHand = evaluateBoard({ ...base, friendlyHand: [], handCount: 0 }, { cardIdIndex: hpIdx });
    assert(
      emptyHand.playSuggestion.steps.some((s) => s.includes("英雄技能")),
      `空手时技能应填补剩余法力，实际: ${JSON.stringify(emptyHand.playSuggestion.steps)}`
    );
  }

  // 9) D37：可打手牌注入精简效果；打不起的牌不补效果；无索引时静默退化
  {
    const spellHand = [
      { id: 701, cardId: "CS2_024", name: "寒冰箭", cost: 2 },
      { id: 702, cardId: "CS2_029", name: "火球术", cost: 4 },
      { id: 703, cardId: "GAME_005", name: "幸运币", cost: 0, isCoin: true },
    ];
    const textIndex = new Map([
      ["CS2_024", "对一个角色造成3点伤害，并使其冻结。"],
      ["CS2_029", "造成6点伤害。"],
    ]);
    const promptSnap = { ...snap, mana: { ...snap.mana, avail: 2 }, me: { ...snap.me, hand: spellHand } };
    const withEffects = buildCoachPrompt({ boardSnapshot: promptSnap, tactical: tac, cardTextIndex: textIndex });

    assert(
      withEffects.includes("2费寒冰箭：对一个角色造成3点伤害"),
      `可打手牌应带上精简效果，实际: ${withEffects.split("\n").find((l) => l.includes("【手牌】"))}`
    );
    // D38 行为变更：打不起的牌也补效果 —— 「先花法力把它减费/等法力渴求」这类配合，
    // 模型不知道它有什么效果就永远想不出来。压缩优先级改由 Prompt 超长时的阶梯负责。
    assert(
      withEffects.includes("火球术：造成6点伤害。"),
      `打不起的牌也应补效果（D38），实际: ${withEffects.split("\n").find((l) => l.includes("【手牌】"))}`
    );
    assert(
      withEffects.includes("按牌面效果配合") && withEffects.includes("别只看身材拍怪"),
      "Prompt 必须引导模型按效果与机制配合，而不是只按身材拍怪"
    );
    assert(
      withEffects.includes("效果里写了触发条件就照做"),
      "Prompt 必须引导模型看清战吼/连击/法力渴求等触发条件"
    );
    assert(
      withEffects.length <= MAX_PROMPT_CHARS_EXTREME,
      `带效果 Prompt 应 <= ${MAX_PROMPT_CHARS_EXTREME} 字，实际 ${withEffects.length}`
    );
    assert(MAX_PROMPT_CHARS_EXTREME > MAX_PROMPT_CHARS, "极端上限必须高于常规上限");

    const withoutIndex = buildCoachPrompt({ boardSnapshot: promptSnap, tactical: tac });
    assert(
      !withoutIndex.includes("2费寒冰箭："),
      "无卡牌文本索引时应静默退化成只报牌名，不得报错或留空冒号"
    );

    // 卡牌文本解析：归一 CORE_ 前缀 + 剥 HTML/`$` + 压到上限字数内
    const parsedMap = buildCardTextMap({
      CORE_CS2_024: ["寒冰箭", 2, "对一个角色造成$3点伤害，<b>并使其冻结</b>。"],
      EMPTY_1: ["空文本", 1, ""],
    });
    assert(
      parsedMap.get("CS2_024") === "对一个角色造成3点伤害，并使其冻结。",
      `卡牌文本应剥标签与 $ 并归一 CORE_ 前缀，实际 ${parsedMap.get("CS2_024")}`
    );
    assert(!parsedMap.has("EMPTY_1"), "无效果文本的牌不应进索引");
  }

  // 10) D37：卡牌文本索引读本地文件，缺文件/坏文件都降级成空 Map（不抛）
  {
    const os = require("os");
    const fs = require("fs");
    const path = require("path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-mulligan-cardtext-"));
    try {
      fs.writeFileSync(
        path.join(dir, "card_texts.js"),
        'window.CARD_TEXTS = {"CORE_CS2_032":["烈焰风暴",7,"对所有敌方随从造成$5点伤害。"]};',
        "utf8"
      );
      const loaded = loadCardTextIndex({ dirs: [dir] });
      assert(loaded.size === 1, `应读到 1 张牌文本，实际 ${loaded.size}`);
      assert(
        loaded.map.get("CS2_032") === "对所有敌方随从造成5点伤害。",
        `索引值应为剥标记后的效果，实际 ${loaded.map.get("CS2_032")}`
      );

      fs.writeFileSync(path.join(dir, "card_texts.js"), "window.CARD_TEXTS = {broken", "utf8");
      assert(loadCardTextIndex({ dirs: [dir] }).size === 0, "损坏的 card_texts.js 必须降级成空 Map");

      const missing = loadCardTextIndex({ dirs: [path.join(dir, "nope")] });
      assert(missing.size === 0 && missing.filePath === null, "文件缺失时必须返回空 Map 且不抛");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // 11) D37：方案 C 合法通过 / 超费静默回退方案 A / 幸运币 1 费容差
  {
    const pickIdx = new Map([
      ["CS2_024", { name: "寒冰箭", cost: 2, type: "S", isDamage: true }],
      ["TEST_M1", { name: "迅猛龙先锋", cost: 2, type: "M" }],
    ]);
    const costHand = [
      { id: 801, cardId: "CS2_024", name: "寒冰箭", cost: 2 },
      { id: 802, cardId: "TEST_M1", name: "迅猛龙先锋", cost: 2 },
    ];
    const costSnap = { ...snap, mana: { ...snap.mana, avail: 3 }, me: { ...snap.me, hand: costHand } };
    const alts = [
      { label: "A", summary: "只打寒冰箭", steps: ["寒冰箭 (2费)"] },
      { label: "B", summary: "只下随从", steps: ["迅猛龙先锋 (2费)"] },
    ];

    assert(
      Array.isArray(COACH_JSON_SCHEMA.properties.pick.enum) &&
        COACH_JSON_SCHEMA.properties.pick.enum.includes("C"),
      "JSON Schema 的 pick 必须允许 C"
    );

    const overCost = planCostWithinBudget("寒冰箭 → 迅猛龙先锋", { boardSnapshot: costSnap });
    assert(
      overCost.ok === false && overCost.spent === 4 && overCost.budget === 3,
      `3 费打 4 费必须判超费，实际 ${JSON.stringify(overCost)}`
    );

    const legalC = parseCoachResponse(
      '{"pick":"C","order":"寒冰箭 → 英雄技能","reason":"先冻住再补刀"}',
      { boardSnapshot: { ...costSnap, mana: { ...costSnap.mana, avail: 4 } }, alternatives: alts }
    );
    assert(
      legalC && legalC.pick === "C" && legalC.steps.join("").includes("寒冰箭"),
      `费用够时方案 C 应原样通过，实际 ${JSON.stringify(legalC)}`
    );

    const overC = parseCoachResponse(
      '{"pick":"C","order":"寒冰箭 → 迅猛龙先锋","reason":"两费都打出去"}',
      { boardSnapshot: costSnap, alternatives: alts }
    );
    assert(
      overC && overC.pick === "A" && overC.steps.join("") === "寒冰箭",
      `方案 C 超费应静默回退到方案 A，实际 ${JSON.stringify(overC)}`
    );
    assert(overC.reason === "", "回退到 A 时必须清空 C 的理由，避免步骤与说法对不上");

    const coinSnap = {
      ...costSnap,
      me: { ...costSnap.me, hand: [...costHand, { id: 803, cardId: "GAME_005", cost: 0, isCoin: true }] },
    };
    const coinC = parseCoachResponse(
      '{"pick":"C","order":"幸运币 → 寒冰箭 → 迅猛龙先锋","reason":"跳币铺满"}',
      { boardSnapshot: coinSnap, alternatives: alts }
    );
    assert(
      coinC && coinC.pick === "C",
      `手牌有幸运币应放宽 1 费，实际 ${JSON.stringify(coinC)}`
    );

    assert(
      parseCoachResponse('{"pick":"C","order":"寒冰箭 → 迅猛龙先锋","reason":"两费都打"}', {
        boardSnapshot: costSnap,
      }) === null,
      "超费且没有本地备选可回退时应判非法返回 null"
    );
  }

  // 12) D37：Prompt 变长后 num_ctx 必须抬到 2048，否则上下文会把【备选】截掉
  {
    let sentBody = null;
    const ctxClient = new OllamaClient({
      fetchImpl: async (_url, opts) => {
        sentBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ response: '{"pick":"A","order":"寒冰箭","reason":"先冻住"}' }),
        };
      },
    });
    await ctxClient.generateCoachAdvice("p");
    assert(
      sentBody && sentBody.options && sentBody.options.num_ctx === 2048,
      `num_ctx 应为 2048，实际 ${sentBody && sentBody.options && sentBody.options.num_ctx}`
    );
  }

  console.log("[18b] 通过!");
};
