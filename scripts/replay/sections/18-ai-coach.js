"use strict";

const { assert } = require("../helpers");
const { evaluateBoard, buildBoardSnapshot } = require("../../../src/core/tacticalEngine");
const {
  DEFAULT_TIMEOUT_MS,
  MAX_PROMPT_CHARS,
  NORMAL_PROMPT_BUDGET,
  buildBoardSignature,
  shouldSkipAiCoach,
  buildCoachPrompt,
  parseCoachResponse,
  buildMacroContextLine,
} = require("../../../src/core/aiCoach");
const { inferTacticalRole } = require("../../../src/core/coachContext");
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
 * 18. Phase 2 本机 Ollama AI 教练离线单测（守门 / 指纹 / Prompt 长度 / 解析 / Mock 客户端与控制器）。
 */
module.exports = async function runSection18() {
  console.log("[18] 检查 AI Coach 守门、Prompt 长度、响应截断与 Mock Ollama 链路...");

  // D56：12s → 15s（热态实测 4.4~6.4s，12s 只有 2x 余量；显存不足时 7B 会甩 16% 层到 CPU）
  assert(DEFAULT_TIMEOUT_MS === 15000, `默认超时应为 15000ms（D56 放宽），实际 ${DEFAULT_TIMEOUT_MS}`);

  const cardIdIndex = new Map([
    ["SW_450", { name: "禁忌序列", cost: 1, type: "S", isQuest: true }],
    ["CS2_024", { name: "寒冰箭", cost: 2, type: "S", isDamage: true }],
    ["GAME_005", { name: "幸运币", cost: 0, type: "S" }],
    ["TEST_M1", { name: "迅猛龙先锋", cost: 2, type: "M" }],
  ]);

  const rawBoard = {
    active: true,
    isMyTurn: true,
    turn: 5,
    displayTurn: 3,
    availableMana: 3,
    resources: 3,
    spellPower: 0,
    handCount: 3,
    friendlyHero: { id: 1, health: 26, damage: 0, armor: 0, atk: 0 },
    opponentHero: { id: 2, health: 28, damage: 0, armor: 0, atk: 0 },
    friendlyHeroPower: { id: 10, cardId: "HERO_08bp", cost: 2, exhausted: false },
    friendlyMinions: [{ id: 101, atk: 3, health: 2, damage: 0, entityName: "迅猛龙先锋" }],
    opponentMinions: [{ id: 201, atk: 2, health: 3, damage: 0, taunt: true, entityName: "嘲讽怪" }],
    friendlyLocations: [],
    friendlyHand: [
      { id: 301, cardId: "SW_450", cardType: "SPELL", cost: 1, isQuest: true },
      { id: 302, cardId: "TEST_M1", cardType: "MINION", cost: 2 },
      { id: 303, cardId: "GAME_005", cardType: "SPELL", cost: 0, isCoinCard: true },
    ],
  };

  const tac = evaluateBoard(rawBoard, { cardIdIndex });
  assert(tac.hasLethal === false, "测试盘面应为非斩杀");
  assert(
    tac.playSuggestion &&
      Array.isArray(tac.playSuggestion.alternatives) &&
      tac.playSuggestion.alternatives.length >= 1,
    "playSuggestion 应附带备选方案 alternatives"
  );

  const snap = buildBoardSnapshot(rawBoard, { cardIdIndex });
  const guardNormal = shouldSkipAiCoach(snap, tac);
  assert(guardNormal.skip === false, "我方非斩杀回合不应跳过 AI 教练");
  assert(
    shouldSkipAiCoach(snap, { ...tac, hasLethal: true }).reason === "lethal_local",
    "斩杀回合必须一票否决跳过 Ollama"
  );
  assert(
    shouldSkipAiCoach({ ...snap, isMyTurn: false }, tac).reason === "not_my_turn",
    "非我方回合必须跳过 Ollama"
  );

  const sig1 = buildBoardSignature(snap, tac);
  const sig2 = buildBoardSignature({ ...snap }, tac);
  const sigChanged = buildBoardSignature({ ...snap, mana: { ...snap.mana, avail: 2 } }, tac);
  assert(sig1 === sig2 && sig1 !== sigChanged, "同盘面指纹应一致，法力变化应刷新指纹");

  const normalPrompt = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: tac,
    deckName: "任务法",
    oppArchetype: "萨满",
  });
  // D57：950 → 1200（场上随从补效果 + 手牌全带效果），常规局面仍不许顶破
  assert(
    normalPrompt.length <= NORMAL_PROMPT_BUDGET,
    `常规局面 Prompt 应 <= ${NORMAL_PROMPT_BUDGET} 字，实际 ${normalPrompt.length}`
  );
  assert(
    normalPrompt.includes("【局面】") &&
      normalPrompt.includes("【大局观】") &&
      normalPrompt.includes("【备选】") &&
      normalPrompt.includes("A(本地推荐):"),
    "Prompt 应包含局面、大局观和备选方案"
  );
  assert(
    normalPrompt.includes("炉石老哥") &&
      normalPrompt.includes("严禁书面套话") &&
      normalPrompt.includes("有效解决") &&
      normalPrompt.includes("提升胜率"),
    "出牌 Prompt 必须带人设与禁用套话清单"
  );
  assert(
    normalPrompt.includes("能打满就打满") && normalPrompt.includes("血线压不住了先站场"),
    "出牌 Prompt 必须带 2 句口语范例"
  );
  assert(
    normalPrompt.includes("steps 每条一句直白操作命令") && normalPrompt.includes('"steps"'),
    "D41：必须要求 steps 命令数组，不再是 order 单字符串"
  );
  assert(!normalPrompt.includes("冻结高攻怪保命"), "D41：Prompt 不得再带会被 7B 照抄的解怪例句");
  assert(normalPrompt.split("\n").length >= 8, "Prompt 必须保留换行分段（不能被压成一行）");

  // Macro context checks: role & opponent next-turn AOE warning
  const lowHpRole = inferTacticalRole({
    boardSnapshot: { ...snap, me: { ...snap.me, hp: 10, armor: 0 } },
    deckName: "任务法",
    oppArchetype: "海盗战",
  });
  assert(lowHpRole === "保血解场", `低血量应判定为保血解场，实际 ${lowHpRole}`);

  const aggroRole = inferTacticalRole({
    boardSnapshot: { ...snap, me: { ...snap.me, hp: 28, armor: 0 }, opp: { ...snap.opp, hp: 12 } },
    deckName: "快攻猎",
    oppArchetype: "宇宙牧",
  });
  assert(aggroRole === "主动抢血", `快攻占优抢血期应判定为主动抢血，实际 ${aggroRole}`);

  const mageMacro = buildMacroContextLine({
    boardSnapshot: {
      ...snap,
      mana: { ...snap.mana, oppMax: 4 },
      opp: { ...snap.opp, classZh: "法师" },
    },
    deckName: "快攻贼",
    oppArchetype: "控制法",
  });
  assert(
    mageMacro.includes("对手下回合5费(法师)") && mageMacro.includes("扫场"),
    `法师5费节点应给出扫场预警，实际: ${mageMacro}`
  );

  const liveKeyMacro = buildMacroContextLine({
    boardSnapshot: {
      ...snap,
      mana: { ...snap.mana, oppMax: 4 },
      opp: { ...snap.opp, classZh: "法师" },
    },
    deckName: "任务法",
    oppKeyCards: [{ name: "烈焰波及", cost: 4, state: "unseen", aoeLabel: "全场2伤" }],
  });
  assert(
    liveKeyMacro.includes("烈焰波及(4费·全场2伤)"),
    `命中实测 keyCards 时应优先提示具体解牌，实际: ${liveKeyMacro}`
  );

  const arenaBoard = { me: { hp: 30 }, opp: { hp: 30, classZh: "法师" }, mana: { oppMax: 4 } };
  for (const [deckName, oppArchetype, expected] of [
    ["快攻猎", "控制法", "主动抢血"],
    ["任务法", "", "过牌找组件"],
    ["", "控制法", "防清场压节奏"],
    ["", "奇迹贼", "主动抢血"],
  ]) {
    const input = { boardSnapshot: arenaBoard, deckName, oppArchetype };
    assert.strictEqual(inferTacticalRole(input), expected);
    assert.strictEqual(inferTacticalRole({ ...input, isArena: true }), "竞技场打满曲线、有利交换争节奏");
  }
  const arenaCtx = {
    isArena: true, boardSnapshot: arenaBoard,
    get oppArchetype() { throw new Error("竞技场不读原型"); },
    get oppKeyCards() { throw new Error("竞技场不读构筑核心牌"); },
  };
  assert(buildMacroContextLine(arenaCtx).includes("对手下回合5费(法师)，留意扫场"));
  assert(!buildMacroContextLine({ isArena: true, includeWarning: false }).includes("预警"));
  assert.strictEqual(inferTacticalRole({ isArena: true, boardSnapshot: { me: { hp: 10 } } }), "保血解场");
  assert.strictEqual(inferTacticalRole({ isArena: true, boardSnapshot: { opp: { hp: 12 } } }), "主动抢血");

  // Extreme 7v7 + 10-card hand prompt length cap check
  const extremeBoard = {
    ...rawBoard,
    handCount: 10,
    friendlyMinions: Array.from({ length: 7 }, (_, i) => ({
      id: 400 + i,
      atk: 4,
      health: 5,
      damage: 0,
      taunt: true,
      divineShield: true,
      spellPower: 1,
      entityName: `超长名称测试随从甲乙丙丁${i}`,
    })),
    opponentMinions: Array.from({ length: 7 }, (_, i) => ({
      id: 500 + i,
      atk: 5,
      health: 6,
      damage: 0,
      taunt: true,
      reborn: true,
      poisonous: true,
      entityName: `敌方复杂特效嘲讽随从${i}`,
    })),
    friendlyHand: Array.from({ length: 10 }, (_, i) => ({
      id: 600 + i,
      cardId: `LONG_CARD_ID_${i}`,
      cardType: "SPELL",
      cost: i % 8,
      entityName: `极长描述的手牌名称测试条目${i}`,
    })),
  };
  const extremeTac = evaluateBoard(extremeBoard, { cardIdIndex });
  const extremeSnap = buildBoardSnapshot(extremeBoard, { cardIdIndex });
  const extremePrompt = buildCoachPrompt({ boardSnapshot: extremeSnap, tactical: extremeTac });
  assert(
    extremePrompt.length <= MAX_PROMPT_CHARS,
    `极端满场满手 Prompt 必须 <= ${MAX_PROMPT_CHARS}，实际 ${extremePrompt.length}`
  );

  const mixed = {
    boardSnapshot: { ...arenaBoard, active: true, isMyTurn: true, opp: { ...arenaBoard.opp, archetype: "快照原型" } },
    deckName: "标准任务法", oppArchetype: "奇迹贼", playbookHint: "标准攻略",
    oppKeyCards: [{ name: "标准群解", cost: 4, tag: "解牌" }],
    oppThreats: "标准威胁", anchorLines: "【锚点】标准攻略", ledgerLines: "【卡组思路】标准攻略",
    tutorLine: "标准攻略", lineCompareBlock: "标准攻略",
  };
  const standard = buildCoachPrompt(mixed);
  assert.strictEqual(buildCoachPrompt({ ...mixed, isArena: false }), standard);
  assert(standard.includes("标准任务法 vs 法师-奇迹贼") && standard.includes("【卡组思路】标准攻略"));
  assert(standard.includes("标准群解") && standard.includes("标准威胁"));
  assert(buildCoachPrompt({ ...mixed, oppArchetype: "" }).includes("法师-快照原型"));
  const arenaPrompt = buildCoachPrompt({ ...mixed, isArena: true });
  assert.strictEqual(buildCoachPrompt({ ...mixed, trackerSnapshot: { isArena: true } }), arenaPrompt);
  assert.strictEqual(buildCoachPrompt({ boardSnapshot: mixed.boardSnapshot, isArena: true }), arenaPrompt);
  assert(arenaPrompt.includes("【地下竞技场】优先打满曲线、做有利交换争节奏、保单卡质量与即时价值；解牌留给关键威胁，并防对手职业AoE费用点与反击。"));
  assert(arenaPrompt.includes("vs 法师 |") && arenaPrompt.includes("5费(法师)，留意扫场"));
  assert(!/标准|奇迹贼|快照原型|卡组思路/.test(arenaPrompt));
  const heavyArena = buildCoachPrompt({
    isArena: true, boardSnapshot: { ...extremeSnap, mana: arenaBoard.mana, opp: { ...extremeSnap.opp, classZh: "法师" } },
    tactical: { hasLethal: true, maxTotalDamage: 32, oppEffectiveHp: 30, lethalSteps: ["直伤打脸"] },
    arenaIntel: ["长".repeat(2000)],
    get oppInference() { throw new Error("竞技场不读构筑推断"); },
    get playbookHint() { throw new Error("竞技场不读标准攻略"); },
  });
  assert(heavyArena.length <= 1200 && heavyArena.includes("【必杀线】") && heavyArena.includes("直伤打脸"));
  for (const tag of ["【地下竞技场】", "5费(法师)", "【备选】", "【我方场】", "【敌方场】", "【手牌】", '"steps"']) {
    assert(heavyArena.includes(tag), `满场满手仍应保留 ${tag}`);
  }

  // Mock OllamaClient: success / invalid / offline / timeout / cancellation
  const okClient = new OllamaClient({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        response: '{"pick":"A","order":"挂禁忌序列 → 迅猛龙","reason":"一费任务启动最优"}',
      }),
    }),
  });
  const okRes = await okClient.generateCoachAdvice(normalPrompt);
  assert(okRes.ok === true && okRes.status === "ready" && okRes.advice.pick === "A", "Mock 正常返回应解析成功");

  const offlineClient = new OllamaClient({
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  const offRes = await offlineClient.generateCoachAdvice(normalPrompt);
  assert(offRes.ok === false && offRes.status === "offline", "连接拒绝应静默返回 offline");

  const timeoutClient = new OllamaClient({
    timeoutMs: 30,
    fetchImpl: (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () => {
          const e = new Error("Aborted");
          e.name = "AbortError";
          reject(e);
        });
      }),
  });
  const timeoutRes = await timeoutClient.generateCoachAdvice(normalPrompt);
  assert(timeoutRes.ok === false && timeoutRes.status === "timeout", "超时应触发 AbortController 并返回 timeout");

  // Concurrent second call aborts first call
  let firstSignal = null;
  let callNum = 0;
  const raceClient = new OllamaClient({
    timeoutMs: 1000,
    fetchImpl: (_url, opts) => {
      callNum += 1;
      if (callNum === 1) {
        firstSignal = opts.signal;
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
          response: '{"pick":"B","order":"直接打满法力","reason":"抢占场面节奏"}',
        }),
      });
    },
  });
  const p1 = raceClient.generateCoachAdvice("p1");
  const p2 = raceClient.generateCoachAdvice("p2");
  const [r1, r2] = await Promise.all([p1, p2]);
  assert(firstSignal && firstSignal.aborted === true, "新请求必须取消上一条未完成请求");
  assert(r1.status === "cancelled" && r2.ok === true, "并发竞争中旧请求应标记 cancelled，新请求成功");

  // CoachController integration: lethal skips (0 fetch calls), non-lethal caches
  let controllerFetchCount = 0;
  const ctrlClient = new OllamaClient({
    fetchImpl: async () => {
      controllerFetchCount += 1;
      return {
        ok: true,
        json: async () => ({
          response: '{"pick":"A","order":"挂禁忌序列 → 迅猛龙","reason":"稳定推进任务"}',
        }),
      };
    },
  });
  const emitted = [];
  const ctrl = new CoachController({
    configStore: createStubConfig(),
    ollamaClient: ctrlClient,
    onStateChange: (s) => emitted.push(s),
    autoDelayMs: 5,
  });

  // Lethal check -> 0 calls
  ctrl.onBoardUpdate({ boardSnapshot: snap, tactical: { ...tac, hasLethal: true } });
  await ctrl.requestManual();
  assert(controllerFetchCount === 0, "斩杀回合触发 0 次 Ollama 请求");

  // Non-lethal check -> 1st manual triggers fetch, cached on repeat
  // D80：无实质分歧会短路（0 模型调用），这里注入一份「留牌 vs 抢脸」的推演让裁判模式生效。
  const divergentSim = {
    bestLine: { id: "A", label: "A", plays: [{ name: "TEST_M1", cardId: "TEST_M1", cost: 2 }], attack: "trade" },
    score: 50,
    summary: "站场",
    lines: [
      { id: "A", label: "A", attack: "trade", score: 50, plays: [{ name: "TEST_M1", cardId: "TEST_M1", cost: 2 }], metrics: { oppHp: 28, meHp: 26, oppBoardAtk: 0, meBoardAtk: 3, oppMinions: 0, meMinions: 1, handLeft: 2, manaLeft: 2, lethal: false } },
      { id: "B", label: "B", attack: "face", score: 45, plays: [{ name: "TEST_M1", cardId: "TEST_M1", cost: 2 }], metrics: { oppHp: 22, meHp: 26, oppBoardAtk: 2, meBoardAtk: 3, oppMinions: 1, meMinions: 1, handLeft: 2, manaLeft: 2, lethal: false } },
    ],
  };
  ctrl.onBoardUpdate({ boardSnapshot: snap, tactical: tac, turnSim: divergentSim });
  await new Promise((r) => setTimeout(r, 30));
  assert(controllerFetchCount === 1, `我方回合自动触发应请求 1 次，实际 ${controllerFetchCount}`);
  assert(emitted.some((s) => s.status === "ready"), "控制器应推送 ready 状态");

  ctrl.onBoardUpdate({ boardSnapshot: snap, tactical: tac, turnSim: divergentSim });
  await new Promise((r) => setTimeout(r, 20));
  assert(controllerFetchCount === 1, "同盘面签名命中缓存后不得重复请求");
  ctrl.dispose();

  // D33 / D38 / D39 用例较多，拆到 18b / 18c / 18d，守住单文件 <= 20KB
  for (const name of ["18b-ai-coach-hand", "18c-ai-coach-state", "18d-ai-coach-assembled"]) {
    await require(`./${name}`)({ snap, tac, cardIdIndex, createStubConfig });
  }

  console.log("[18] 通过!");
};
