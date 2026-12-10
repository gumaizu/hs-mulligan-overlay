"use strict";

const { assert } = require("../helpers");
const { detectNewHandCards, hasNewKnownHandCard } = require("../../../src/core/aiCoach");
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
    return { ctrl, states, count: () => fetches };
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // 1) 回合初基线建立后，普通打牌（只减不增）不触发
  {
    const h = makeHandCtrl();
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    assert(h.count() === 1, `回合初应正常自动触发 1 次，实际 ${h.count()}`);
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap(baseHand.slice(0, 2)), tactical: tac });
    await wait(40);
    assert(h.count() === 1, `回合内普通打牌不得触发自动重算，实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 2) 连续抽 2 张只合并成 1 次请求
  {
    const h = makeHandCtrl();
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
    await wait(5);
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap([...baseHand, drawOne, drawTwo]), tactical: tac });
    await wait(60);
    assert(h.count() === 2, `连续抽 2 张应合并为 1 次重算（共 2 次请求），实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 3) 0 费且新牌 > 0 费不触发；新牌本身 0 费则触发
  {
    const h = makeHandCtrl();
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap([...baseHand, drawOne], 0), tactical: tac });
    await wait(50);
    assert(h.count() === 1, `剩余 0 费且新牌 2 费时不得重算，实际 ${h.count()}`);
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap([...baseHand, drawOne, drawTwo], 0), tactical: tac });
    await wait(50);
    assert(h.count() === 2, `0 费新牌进手应触发重算，实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 4) 新抽牌达成斩杀 -> 短路不调 Ollama
  {
    const h = makeHandCtrl();
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.ctrl.onBoardUpdate({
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
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap(baseHand), tactical: tac });
    await wait(30);
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
    await wait(50);
    assert(h.count() === 0, `关闭自动触发后不得请求 Ollama，实际 ${h.count()}`);
    h.ctrl.dispose();
  }

  // 6) 发现弹窗期间不重算；选完新牌进手后自动衔接一次
  {
    const h = makeHandCtrl();
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap(baseHand), tactical: tac });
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
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
    await wait(50);
    assert(h.count() === 1, `发现弹窗激活期间不得触发普通重算，实际 ${h.count()}`);
    h.ctrl.onDiscoverEnd();
    h.ctrl.onBoardUpdate({ boardSnapshot: handSnap([...baseHand, drawOne]), tactical: tac });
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

  console.log("[18b] 通过!");
};
