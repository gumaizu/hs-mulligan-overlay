"use strict";

const { assert } = require("../helpers");
const { evaluateBoard, buildBoardSnapshot } = require("../../../src/core/tacticalEngine");
const {
  DEFAULT_TIMEOUT_MS,
  MAX_PROMPT_CHARS,
  MAX_ORDER_CHARS,
  buildBoardSignature,
  shouldSkipAiCoach,
  buildCoachPrompt,
  parseCoachResponse,
  buildMacroContextLine,
  sanitizeCoachOrder,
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

  assert(DEFAULT_TIMEOUT_MS === 12000, `默认超时应为 12000ms（num_ctx 2048 冷加载 9.3s 留余量），实际 ${DEFAULT_TIMEOUT_MS}`);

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
  assert(normalPrompt.length <= 950, `常规局面 Prompt 应 <= 950 字，实际 ${normalPrompt.length}`);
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
    normalPrompt.includes("先把嘲讽过掉再铺") && normalPrompt.includes("别解了直接抢脸"),
    "出牌 Prompt 必须带 2 句口语范例"
  );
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

  // Response parser tests
  const parsedClean = parseCoachResponse('{"pick":"A","order":"挂禁忌序列 → 下迅猛龙","reason":"先挂任务并站场抢节奏"}');
  assert(parsedClean && parsedClean.pick === "A" && parsedClean.order.includes("禁忌序列"), "应解析标准 JSON");

  const colloquialParsed = parseCoachResponse(
    '{"pick":"B","order":"迅猛龙先锋 → 幸运币","reason":"别解了直接抢脸，对面没奶"}',
    { boardSnapshot: snap }
  );
  assert(
    colloquialParsed && colloquialParsed.reason === "别解了直接抢脸，对面没奶",
    `口语化理由应原样保留，实际: ${JSON.stringify(colloquialParsed)}`
  );

  const verboseOrder = parseCoachResponse(
    '{"pick":"A","order":"4/3 迅猛龙先锋 → 打出 寒冰箭 (2费)","reason":"先用随从解海盗，寒冰箭留着打脸"}',
    { boardSnapshot: snap }
  );
  assert(
    verboseOrder && verboseOrder.order === "迅猛龙先锋 → 寒冰箭" && !verboseOrder.order.includes("…"),
    `超长顺序应先剥身材/费用再判断，不能切成半截，实际: ${verboseOrder && verboseOrder.order}`
  );

  const heroPowerOrder = parseCoachResponse(
    '{"pick":"A","order":"迅猛龙先锋 → 寒冰箭 → 使用英雄技能：火焰冲击","reason":"先解场再补刀，别贪"}',
    { boardSnapshot: snap }
  );
  assert(
    heroPowerOrder && heroPowerOrder.order === "迅猛龙先锋 → 寒冰箭 → 英雄技能",
    `英雄技能长写法应归一化而不是被截断，实际: ${heroPowerOrder && heroPowerOrder.order}`
  );

  const placeholderReason = parseCoachResponse(
    '{"pick":"A","order":"迅猛龙先锋 → 寒冰箭","reason":"22字内一句大白话"}',
    { boardSnapshot: snap }
  );
  assert(
    placeholderReason && placeholderReason.reason === "",
    `模板占位符被当理由时应判空，实际: ${JSON.stringify(placeholderReason)}`
  );

  const parsedFenced = parseCoachResponse(
    "```json\n" +
      JSON.stringify({
        pick: "B",
        order: "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十",
        reason: "这是一段刻意写得很长很长用来验证六十字符上限自动截断是否生效的局势理由说明文字",
      }) +
      "\n```"
  );
  assert(
    parsedFenced && parsedFenced.order.length + parsedFenced.reason.length <= 60,
    `展示总长度应 <= 60 字，实际 ${parsedFenced.order.length + parsedFenced.reason.length}`
  );
  assert(parseCoachResponse("not valid json") === null, "非法输出应返回 null");

  // Anti-repetition boundary checks: 1 copy in hand vs 2 copies in hand vs board attack + hand play
  const singleCopySnap = {
    ...snap,
    me: {
      ...snap.me,
      hand: [
        { id: 301, name: "禁忌序列", cost: 1 },
        { id: 302, name: "迅猛龙先锋", cost: 2 },
      ],
      minions: [],
    },
  };
  const deduped = parseCoachResponse(
    '{"pick":"A","order":"1.禁忌序列 2.迅猛龙先锋 3.迅猛龙先锋","reason":"先挂任务再下随从"}',
    { boardSnapshot: singleCopySnap }
  );
  assert(
    deduped && deduped.order === "禁忌序列 → 迅猛龙先锋",
    `手牌仅1张时必须去重折叠，实际: ${deduped && deduped.order}`
  );

  const twoCopySnap = {
    ...snap,
    me: {
      ...snap.me,
      hand: [
        { id: 302, name: "迅猛龙先锋", cost: 2 },
        { id: 304, name: "迅猛龙先锋", cost: 2 },
      ],
      minions: [],
    },
  };
  const keptTwo = parseCoachResponse(
    '{"pick":"A","order":"1.迅猛龙先锋 2.迅猛龙先锋","reason":"手握两张双拍铺场"}',
    { boardSnapshot: twoCopySnap }
  );
  assert(
    keptTwo && keptTwo.order === "迅猛龙先锋 → 迅猛龙先锋",
    `手牌真有2张时必须允许保留，实际: ${keptTwo && keptTwo.order}`
  );

  const boardAndHandSnap = {
    ...snap,
    me: {
      ...snap.me,
      hand: [{ id: 302, name: "迅猛龙先锋", cost: 2 }],
      minions: [{ id: 101, name: "迅猛龙先锋", atk: 3, hp: 2, rem: 1 }],
    },
  };
  const keptAttackAndPlay = parseCoachResponse(
    '{"pick":"A","order":"迅猛龙先锋 解 嘲讽怪 → 迅猛龙先锋","reason":"先解嘲讽再拍第二张"}',
    { boardSnapshot: boardAndHandSnap }
  );
  assert(
    keptAttackAndPlay && keptAttackAndPlay.order.includes("迅猛龙先锋 解 嘲讽怪 → 迅猛龙先锋"),
    `场上随从攻击 + 手牌同名打出应分别保留，实际: ${keptAttackAndPlay && keptAttackAndPlay.order}`
  );

  const emptySanitized = sanitizeCoachOrder("1.   ", {
    boardSnapshot: singleCopySnap,
    alternatives: [{ label: "A", summary: "挂任务：禁忌序列", steps: ["挂任务：禁忌序列 (1费)"] }],
    pick: "A",
  });
  assert(
    emptySanitized === "挂任务：禁忌序列 (1费)",
    `清洗为空时应回退到本地备选步骤，实际: ${emptySanitized}`
  );

  // Numeric gibberish ("1-3-2-4-5-6") blocked -> automatically uses pick B's Chinese steps
  const gibberishFixed = parseCoachResponse(
    '{"pick":"B","order":"1-3-2-4-5-6","reason":"先稳住当前场面，避免被对手五费扫场反杀，后面再慢慢抢回来。"}',
    {
      boardSnapshot: singleCopySnap,
      alternatives: [
        { label: "A", summary: "挂禁忌序列", steps: ["挂任务：禁忌序列 (1费)"] },
        { label: "B", summary: "迅猛龙+寒冰箭", steps: ["打出 迅猛龙先锋 (2费)", "打出 寒冰箭 (2费)"] },
      ],
    }
  );
  assert(
    gibberishFixed &&
      gibberishFixed.pick === "B" &&
      !/1-3-2/.test(gibberishFixed.order) &&
      gibberishFixed.order.includes("迅猛龙先锋"),
    `纯数字废话必须回退到方案 B 中文步骤，实际: ${JSON.stringify(gibberishFixed)}`
  );
  assert(
    !gibberishFixed.reason.endsWith("…") && gibberishFixed.order.length + gibberishFixed.reason.length <= 60,
    `长理由应尽量在标点处完整收尾且不留半截省略号，实际: ${gibberishFixed.reason}`
  );

  assert(
    parseCoachResponse('{"pick":"A","order":"1 2 3","reason":"测试"}') === null,
    "无备选兜底时纯数字 order 应判非法返回 null"
  );

  // Chinese-but-ungrounded chatter (no card name, no action keyword) must also fall back
  const ungroundedFixed = sanitizeCoachOrder("先打这个再打那个", {
    boardSnapshot: singleCopySnap,
    alternatives: [{ label: "A", summary: "挂任务", steps: ["挂任务：禁忌序列 (1费)"] }],
    pick: "A",
  });
  assert(
    ungroundedFixed === "挂任务：禁忌序列 (1费)",
    `未命中牌名与动作词的含糊输出必须回退本地步骤，实际: ${ungroundedFixed}`
  );

  // Action-word orders (hero power / face) must survive the guard untouched
  const actionKept = sanitizeCoachOrder("英雄技能 → 打脸", {
    boardSnapshot: singleCopySnap,
    alternatives: [{ label: "A", summary: "挂任务", steps: ["挂任务：禁忌序列 (1费)"] }],
    pick: "A",
  });
  assert(actionKept === "英雄技能 → 打脸", `命中动作词的合法顺序不应被误杀，实际: ${actionKept}`);

  // Fallback steps must fit the display cap on their own, or they get cut into a half "…"
  const longFallback = sanitizeCoachOrder("1-3-2", {
    boardSnapshot: singleCopySnap,
    alternatives: [
      {
        label: "A",
        summary: "长名称方案",
        steps: ["打出 超长名称测试随从甲乙 (2费)", "打出 敌方复杂特效嘲讽随从 (3费)"],
      },
    ],
    pick: "A",
  });
  assert(
    longFallback.length <= MAX_ORDER_CHARS && !longFallback.includes("…"),
    `本地兜底步骤必须自带长度上限、不得被二次截断，实际: ${longFallback}`
  );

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
  ctrl.onBoardUpdate({ boardSnapshot: snap, tactical: tac });
  await new Promise((r) => setTimeout(r, 30));
  assert(controllerFetchCount === 1, `我方回合自动触发应请求 1 次，实际 ${controllerFetchCount}`);
  assert(emitted.some((s) => s.status === "ready"), "控制器应推送 ready 状态");

  ctrl.onBoardUpdate({ boardSnapshot: snap, tactical: tac });
  await new Promise((r) => setTimeout(r, 20));
  assert(controllerFetchCount === 1, "同盘面签名命中缓存后不得重复请求");
  ctrl.dispose();

  // D33: 回合内「过牌 / 发现 / 衍生新牌入脑」自动静默重算（用例较多，拆到 18b 守住单文件 <= 20KB）
  await require("./18b-ai-coach-hand")({ snap, tac, cardIdIndex, createStubConfig });

  // D38: 带逗号卡名拆步 / 效果文本完整度 / 手牌动态状态（同样拆出守体积红线）
  await require("./18c-ai-coach-state")({ snap, tac, cardIdIndex, createStubConfig });

  console.log("[18] 通过!");
};
