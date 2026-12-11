"use strict";

const { assert, PowerLogParser } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/tacticalEngine");
const {
  MAX_DISCOVER_PROMPT_CHARS,
  stripCardText,
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
  parseDiscoverResponse,
} = require("../../../src/core/discoverCoach");
const { OllamaClient } = require("../../../src/main/ollamaClient");
const { CoachController } = require("../../../src/main/coachController");

function createStubConfig(overrides = {}) {
  let data = {
    aiCoachEnabled: true,
    aiCoachAutoTrigger: true,
    aiCoachUrl: "http://127.0.0.1:11434",
    aiCoachModel: "qwen2.5:3b",
    aiCoachHotkey: "Alt+A",
    ...overrides,
  };
  return {
    getAll: () => ({ ...data }),
    get: (k) => data[k],
    set: (patch) => {
      data = { ...data, ...patch };
      return { ...data };
    },
  };
}

/**
 * 19. Phase 2 方案 2：「发现 / 抉择」实时 AI 推荐与抢占竞态离线单测。
 */
module.exports = async function runSection19() {
  console.log("[19] 检查 Discover/Choose-One 事件过滤、Prompt 拼装、越界容错与抢占竞态...");

  // 1) Choice parser filtering: MULLIGAN ignored for choice:start; 3-card Discover & 2-card Choose-One; SendChoices & TURN clear
  const parser = new PowerLogParser();
  const choiceStarts = [];
  const choiceEnds = [];
  parser.on("choice:start", (p) => choiceStarts.push(p));
  parser.on("choice:end", (p) => choiceEnds.push(p));

  const setupAndMulligan = [
    "D 23:40:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=4",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=5",
    "D 23:40:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
    "D 23:40:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
    "D 23:40:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=4 CardID=HERO_08",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 23:40:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=5 CardID=HERO_05",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 23:40:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 23:40:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=PlayerOne#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 23:40:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
    "D 23:40:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=火球术 id=20 zone=HAND zonePos=1 cardId=CS2_029 player=1]",
    "D 23:40:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    "D 23:40:01.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY",
    "D 23:40:01.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=3",
  ];
  for (const line of setupAndMulligan) parser.feedLine(line);
  assert(choiceStarts.length === 0, "ChoiceType=MULLIGAN 绝不能触发 choice:start");

  // Two-card Choose-One -> emits choice:start ONLY (not discoverCards), clears on SendChoices
  const chooseOneLines = [
    "D 23:40:02.0000000 GameState.DebugPrintEntityChoices() - id=9 Player=PlayerOne#1234 TaskList=12 ChoiceType=GENERAL CountMin=1 CountMax=1",
    "D 23:40:02.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=抉择抽牌 id=101 zone=SETASIDE zonePos=0 cardId=CHOOSE_A player=1]",
    "D 23:40:02.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=抉择加攻 id=102 zone=SETASIDE zonePos=0 cardId=CHOOSE_B player=1]",
    "D 23:40:02.0000000 ChoiceCardMgr.WaitThenShowChoices() - id=9 WAIT for taskList 12",
  ];
  for (const line of chooseOneLines) parser.feedLine(line);
  assert(
    choiceStarts.length === 1 &&
      choiceStarts[0].cards.length === 2 &&
      parser.discoverCards.length === 0,
    "2张抉择应触发 choice:start 但不误触发 3槽 discoverCards"
  );
  parser.feedLine("D 23:40:03.0000000 GameState.SendChoices() - id=9 ChoiceType=GENERAL");
  assert(choiceEnds.length === 1 && parser.generalChoiceCards.length === 0, "SendChoices 后应清空选择并触发 choice:end");

  // Three-card Discover -> cleared by TURN change if unchosen
  const discoverLines = [
    "D 23:40:04.0000000 GameState.DebugPrintEntityChoices() - id=10 Player=PlayerOne#1234 TaskList=15 ChoiceType=GENERAL CountMin=1 CountMax=1",
    "D 23:40:04.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=寒冰箭 id=111 zone=SETASIDE zonePos=0 cardId=CS2_024 player=1]",
    "D 23:40:04.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=火球术 id=112 zone=SETASIDE zonePos=0 cardId=CS2_029 player=1]",
    "D 23:40:04.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=烈焰风暴 id=113 zone=SETASIDE zonePos=0 cardId=CS2_032 player=1]",
    "D 23:40:04.0000000 ChoiceCardMgr.WaitThenShowChoices() - id=10 WAIT for taskList 15",
  ];
  for (const line of discoverLines) parser.feedLine(line);
  assert(choiceStarts.length === 2 && parser.discoverCards.length === 3, "3张发现应同时更新 discoverCards 与 choice:start");
  parser.feedLine("D 23:40:05.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=4");
  assert(choiceEnds.length === 2 && parser.generalChoiceCards.length === 0 && parser.discoverCards.length === 0, "回合变化必须清理残留发现态");

  // 2) HTML text stripping & candidate enrichment
  const stripped = stripCardText("<b>战吼：</b>对所有敌方随从造成<i>$2</i>点[x]伤害。", 30);
  assert(stripped === "战吼：对所有敌方随从造成2点伤害。", `HTML 剥离结果异常: ${stripped}`);

  const cardIdIndex = new Map([
    ["CS2_024", { name: "寒冰箭", cost: 2, type: "S", isDamage: true, text: "<b>对一个角色造成3点伤害</b>，并使其冻结。" }],
    ["CS2_029", { name: "火球术", cost: 4, type: "S", isDamage: true }],
    ["CS2_032", { name: "烈焰风暴", cost: 7, type: "S", isDamage: false }],
  ]);
  const candidates = enrichDiscoverCandidates(
    [
      { entityId: 111, cardId: "CS2_024", entityName: "寒冰箭" },
      { entityId: 112, cardId: "CS2_029", entityName: "火球术" },
      { entityId: 113, cardId: "CS2_032", entityName: "烈焰风暴" },
    ],
    {
      cardIdIndex,
      deck: { 发现牌胜率: [{ 卡牌ID: "CS2_029", 发现次数: 120, "发现胜率(%)": 56.2 }] },
    }
  );
  assert(candidates[0].effect.length <= 30 && !candidates[0].effect.includes("<b>"), "候选项效果应去除 HTML 并 <= 30字");
  assert(candidates[1].effect.includes("发现56%"), "已有发现胜率时应带入候选项信息");

  // 3) Discover prompt cap & parse validation
  const snap = buildBoardSnapshot(
    {
      active: true,
      isMyTurn: true,
      turn: 5,
      displayTurn: 3,
      availableMana: 3,
      resources: 3,
      opponentResources: 4,
      friendlyHero: { id: 4, health: 25, damage: 0, armor: 0 },
      opponentHero: { id: 5, health: 28, damage: 0, armor: 0 },
      friendlyMinions: [],
      opponentMinions: [{ id: 60, atk: 3, health: 3, damage: 0 }],
      friendlyLocations: [],
      // D61：出牌请求需要「有可用操作」才会发出，给一张 2 费牌让抢占竞态用例有在途请求
      friendlyHand: [{ id: 301, cardId: "CS2_024", cardType: "SPELL", cost: 2, entityName: "寒冰箭" }],
      handCount: 1,
    },
    { cardIdIndex }
  );
  const prompt = buildDiscoverPrompt({
    boardSnapshot: snap,
    candidates,
    deckName: "任务法",
    oppArchetype: "控制法",
  });
  assert(prompt.length <= MAX_DISCOVER_PROMPT_CHARS, `发现 Prompt 应 <= 900 字符，实际 ${prompt.length}`);
  assert(prompt.includes("【大局观】") && prompt.includes("1. [2费] 寒冰箭"), "发现 Prompt 应含大局观与 3 候选");
  // D57：示例改成中性（原来预置的「拿寒冰箭保命」会被小模型当结论抄）
  assert(
    prompt.includes("炉石老哥") &&
      prompt.includes("严禁书面套话") &&
      prompt.includes("这张能补伤害") &&
      prompt.includes("这张太卡手") &&
      !prompt.includes("保命"),
    "发现 Prompt 必须带人设、禁用套话与 2 句中性口语范例"
  );
  // D57：三选一里不再复读职业预警
  assert(!prompt.includes("预警:"), "发现 Prompt 不许再带职业预警（避免硬套防横扫）");
  assert(prompt.split("\n").length >= 5, "发现 Prompt 必须保留换行分段（不能被压成一行）");

  const validPick = parseDiscoverResponse('```json\n{"pick":1,"reason":"费用匹配当前剩余3费，可立即解场"}\n```', {
    candidateCount: 3,
    candidates,
  });
  assert(validPick && validPick.pick === 1 && validPick.cardName === "寒冰箭", "合法 pick=1 应解析成功");
  assert(parseDiscoverResponse('{"pick":0,"reason":"越界"}', { candidateCount: 3, candidates }) === null, "pick=0 必须判非法");
  assert(parseDiscoverResponse('{"pick":4,"reason":"越界"}', { candidateCount: 3, candidates }) === null, "pick=4 必须判非法");
  const placeholderPick = parseDiscoverResponse('{"pick":1,"reason":"30字内一句大白话"}', {
    candidateCount: 3,
    candidates,
  });
  assert(
    placeholderPick && placeholderPick.pick === 1 && placeholderPick.reason === "",
    `模板占位符被当理由时应判空，实际: ${JSON.stringify(placeholderPick)}`
  );

  // 3b) 空场反幻觉（与出牌侧同一份 OPP_MINION_TALK_RE）
  //     真机症状：敌方空场，AI 发现卡给「2费解场防跳费，稳住血线」——「解场」是脑补的。
  {
    const emptyOppSnap = buildBoardSnapshot(
      {
        active: true,
        isMyTurn: true,
        turn: 5,
        displayTurn: 3,
        availableMana: 2,
        resources: 2,
        opponentResources: 3,
        friendlyHero: { id: 4, health: 26, damage: 0, armor: 0 },
        opponentHero: { id: 5, health: 28, damage: 0, armor: 0 },
        friendlyMinions: [],
        opponentMinions: [],
        friendlyLocations: [],
        friendlyHand: [],
        handCount: 4,
      },
      { cardIdIndex }
    );

    const emptyPrompt = buildDiscoverPrompt({
      boardSnapshot: emptyOppSnap,
      candidates,
      deckName: "任务法",
    });
    assert(
      emptyPrompt.includes("敌方: 空(无随从)"),
      `敌方空场必须显式写成「空(无随从)」，实际片段: ${emptyPrompt.slice(0, 240)}`
    );
    assert(
      emptyPrompt.includes("敌方场上没有任何随从") && emptyPrompt.includes("严禁说「解场/解怪/清场/冻怪」"),
      "空场 Prompt 必须带禁用语清单，否则 7B 照样编解场"
    );
    assert(
      emptyPrompt.length <= MAX_DISCOVER_PROMPT_CHARS,
      `空场约束句不得顶破 ${MAX_DISCOVER_PROMPT_CHARS} 字符，实际 ${emptyPrompt.length}`
    );

    // 有随从时不注入这条约束（否则会反过来抑制正常解场建议）
    assert(
      !prompt.includes("敌方场上没有任何随从"),
      "敌方有随从时不得注入空场约束"
    );

    // 解析层：空场 + 解场话术 → 理由清空，但 pick 保留
    const hallucinated = parseDiscoverResponse(
      '{"pick":2,"reason":"2费解场防跳费，稳住血线"}',
      { candidateCount: 3, candidates, boardSnapshot: emptyOppSnap }
    );
    assert(
      hallucinated && hallucinated.pick === 2 && hallucinated.reason === "",
      `空场时的解场理由必须清空，实际: ${JSON.stringify(hallucinated)}`
    );

    // 敌方有随从时同一句放行
    const allowed = parseDiscoverResponse(
      '{"pick":2,"reason":"2费解场防跳费，稳住血线"}',
      { candidateCount: 3, candidates, boardSnapshot: snap }
    );
    assert(
      allowed && allowed.reason.includes("解场"),
      `敌方有随从时解场理由应放行，实际: ${JSON.stringify(allowed.reason)}`
    );

    // 不传快照时保持旧行为（场面未知，不拦）
    const unknown = parseDiscoverResponse(
      '{"pick":1,"reason":"费用匹配当前剩余3费，可立即解场"}',
      { candidateCount: 3, candidates }
    );
    assert(
      unknown && unknown.reason.includes("解场"),
      "未传快照时不得误拦（场面未知不等于空场）"
    );
  }

  // 4) Preemption race: Discover aborts in-flight normal play request & restores after choice:end
  let normalSignal = null;
  let reqStep = 0;
  const raceClient = new OllamaClient({
    timeoutMs: 2000,
    fetchImpl: (_url, opts) => {
      reqStep += 1;
      if (reqStep === 1) {
        normalSignal = opts.signal;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => {
            const e = new Error("Aborted");
            e.name = "AbortError";
            reject(e);
          });
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          response: '{"pick":1,"reason":"本回合可直接打出解掉3/3随从"}',
        }),
      });
    },
  });

  const emitted = [];
  const ctrl = new CoachController({
    configStore: createStubConfig(),
    ollamaClient: raceClient,
    onStateChange: (s) => emitted.push(s),
    autoDelayMs: 5,
    discoverDelayMs: 5,
  });
  ctrl.onBoardUpdate({
    boardSnapshot: snap,
    tactical: { active: true, isMyTurn: true, hasLethal: false, playSuggestion: { summary: "寒冰箭", steps: ["打出寒冰箭"], alternatives: [] } },
  });
  await new Promise((r) => setTimeout(r, 25)); // normal request is now in flight
  assert(normalSignal && !normalSignal.aborted, "触发发现前普通出牌请求应处于在途状态");

  ctrl.onDiscoverStart({
    choiceId: 10,
    cards: [
      { entityId: 111, cardId: "CS2_024", entityName: "寒冰箭" },
      { entityId: 112, cardId: "CS2_029", entityName: "火球术" },
      { entityId: 113, cardId: "CS2_032", entityName: "烈焰风暴" },
    ],
    boardSnapshot: snap,
    cardIdIndex,
  });
  assert(normalSignal.aborted === true, "发现触发瞬间必须立即 abort 正在进行的普通请求");

  await new Promise((r) => setTimeout(r, 30));
  const lastDisc = emitted[emitted.length - 1];
  assert(
    lastDisc && lastDisc.mode === "discover" && lastDisc.status === "ready" && lastDisc.pick === 1 && lastDisc.cardName === "寒冰箭",
    `发现请求完成后应推送 ready 推荐，实际: ${JSON.stringify(lastDisc)}`
  );

  ctrl.onDiscoverEnd();
  const afterClose = emitted[emitted.length - 1];
  assert(afterClose && afterClose.mode !== "discover", "choice:end 后应立即恢复为非发现态");
  ctrl.dispose();

  console.log("[19] 通过!");
};
