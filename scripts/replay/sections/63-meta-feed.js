"use strict";

const { assert, fs, os, path, mkEl, mkSpy, mkEmitter } = require("../helpers");
const {
  normalizeHeroZh,
  parseMetaFeed,
  matchMetaDeck,
  resolveStateMetaMatch,
  buildMulliganMetaHint,
  formatMetaPromptLine,
  MetaFeedClient,
} = require("../../../src/core/metaFeedClient");
const {
  MAX_MULLIGAN_PROMPT_CHARS,
  MAX_LOOKAHEAD_PROMPT_CHARS,
  buildMulliganPrompt,
  buildLookaheadPrompt,
} = require("../../../src/core/planCoach");
const { MAX_FREE_PROMPT_CHARS, buildFreePlanPrompt } = require("../../../src/core/freePlan");
global.window = global.window || {};
const { renderMulliganMetaCard } = require("../../../src/renderer/trackerCoach");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const { startMulligan, maybeLookahead } = require("../../../src/main/mulliganCoach");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");

const JARGON_RE = /\bpp\b|\bSE\b|Δ/i;

const SAMPLE_FEED = {
  updatedAt: "2026-12-15T05:59:55.000Z",
  decks: {
    "yogg-warrior": {
      name: "尤格战",
      hero: "战士",
      winRate: 56.54,
      games: 62016,
      mullKeep: [
        { name: "石头护手", gain: 4.94 },
        { name: "起源熔炉", gain: 4.19 },
        { name: "火炮长", gain: 3.59 },
        { name: "钩手拖曳", gain: 2.74 },
        { name: "第5张冗余留牌", gain: 1.1 },
      ],
      mullDrop: [
        { name: "突牙", gain: -11.3 },
        { name: "破链灾星霍格", gain: -10.7 },
        { name: "第3张冗余弃牌", gain: -4.2 },
      ],
      favored: [
        { hero: "猎人", winRate: 71.52 },
        { hero: "术士", winRate: 67.86 },
      ],
      unfavored: { hero: "牧师", winRate: 50.84 },
    },
    "quest-warrior": {
      name: "任务战",
      hero: "战士",
      winRate: 44.97,
      games: 6280,
      mullKeep: [
        { name: "阿扎达斯", gain: 8.68 },
        { name: "托维尔先锋", gain: 4.29 },
      ],
      mullDrop: [],
      favored: [
        { hero: "死亡骑士", winRate: 56.21 },
        { hero: "萨满祭司", winRate: 54.14 },
      ],
      unfavored: { hero: "德鲁伊", winRate: 28.86 },
    },
    "burn-mage": {
      name: "直伤法",
      hero: "法师",
      winRate: 52.93,
      games: 17370,
      mullKeep: [{ name: "机灵的即兴舞者", gain: 8.14 }],
      mullDrop: [{ name: "灼烧之风", gain: -11.8 }],
      favored: [{ hero: "圣骑士", winRate: 61.3 }],
      unfavored: [{ hero: "战士", winRate: 41.08 }],
    },
  },
};

module.exports = async function testMetaFeed() {
  console.log("\n=== 63. meta-feed.json 拉取缓存 / 匹配 / 提示词与 UI 断言 ===");

  // 1) 解析与结构归一（含 unfavored 单对象 / 数组 / 空、非法 JSON）
  {
    assert(normalizeHeroZh("DK") === "死亡骑士" && normalizeHeroZh("MAGE") === "法师", "职业简称应归一");
    const parsed = parseMetaFeed(JSON.stringify(SAMPLE_FEED));
    assert(parsed && parsed.decks.length === 3, "应解析出 3 套卡组");
    const yogg = parsed.decksBySlug.get("yogg-warrior");
    assert(Array.isArray(yogg.unfavored) && yogg.unfavored[0].hero === "牧师", "unfavored 单对象应归一为数组");
    const mage = parsed.decksBySlug.get("burn-mage");
    assert(Array.isArray(mage.unfavored) && mage.unfavored[0].hero === "战士", "unfavored 数组应原样保留");
    assert(parseMetaFeed("{bad json") === null && parseMetaFeed({}) === null, "非法输入应安全返回 null");
  }

  // 2) 卡组匹配：hero + name / slug / mullKeep 重合度 + 泛称防误判
  {
    const parsed = parseMetaFeed(SAMPLE_FEED);
    const bySlug = matchMetaDeck(parsed, { hero: "WARRIOR", archetypeEn: "yogg-warrior" });
    assert(bySlug && bySlug.slug === "yogg-warrior" && bySlug.confidence === "high", "slug 精确匹配应命中尤格战");

    const byCards = matchMetaDeck(parsed, {
      hero: "战士",
      deckName: "未知战士",
      seenCards: ["石头护手", "起源熔炉"],
    });
    assert(byCards && byCards.slug === "yogg-warrior" && byCards.keepHits === 2, "「未知战士」剥离后应靠起手牌命中尤格战");

    const noFalseMage = matchMetaDeck(parsed, { hero: "法师", deckName: "未知法师", seenCards: [] });
    assert(noFalseMage === null, "「未知法师」无任何牌面命中时不应强行误匹配直伤法");

    const crossClass = matchMetaDeck(parsed, { hero: "猎人", seenCards: ["石头护手"] });
    assert(crossClass === null, "同牌名不得跨职业误匹配");

    const fuzzyName = matchMetaDeck(parsed, { hero: "法", deckName: "标准直伤法" });
    assert(fuzzyName && fuzzyName.slug === "burn-mage", "模糊卡组名应命中直伤法");
  }

  // 3) 异步拉取 + 本地缓存写入 + 断网/超时/5xx 降级兜底（零阻塞、零抛错）
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-meta-feed-"));
    try {
      const cacheFile = path.join(tmpDir, "meta-feed-cache.json");
      const okClient = new MetaFeedClient({
        cacheFile,
        timeoutMs: 500,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(SAMPLE_FEED),
        }),
      });
      const res1 = await okClient.load();
      assert(res1.ok && res1.source === "remote" && res1.deckCount === 3, "远端成功应写入内存");
      assert(fs.existsSync(cacheFile), "成功后应写盘到本地缓存");

      const offlineClient = new MetaFeedClient({
        cacheFile,
        timeoutMs: 200,
        fetchImpl: async () => {
          throw new Error("ENETUNREACH");
        },
      });
      const res2 = await offlineClient.load();
      assert(res2.ok && res2.source === "cache" && res2.deckCount === 3, "断网时应静默降级读本地缓存");

      const timeoutClient = new MetaFeedClient({
        cacheFile,
        timeoutMs: 30,
        fetchImpl: (_url, opts) =>
          new Promise((_resolve, reject) => {
            if (opts && opts.signal) {
              opts.signal.addEventListener("abort", () => reject(new Error("aborted")));
            }
          }),
      });
      const res3 = await timeoutClient.load();
      assert(res3.ok && res3.source === "cache", "超时应触发 AbortController 并回退缓存");

      const noCacheClient = new MetaFeedClient({
        cacheFile: path.join(tmpDir, "missing.json"),
        fetchImpl: async () => ({ ok: false, status: 503, text: async () => "" }),
      });
      const res4 = await noCacheClient.load();
      assert(res4.ok === false && res4.deckCount === 0, "无缓存且 5xx 时不得抛错");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 4) 起手卡片视图与渲染（前 4 留 + 前 2 换 + 优劣势 + 零黑话）
  {
    const parsed = parseMetaFeed(SAMPLE_FEED);
    const match = matchMetaDeck(parsed, { hero: "战士", archetypeEn: "yogg-warrior" });
    const hint = buildMulliganMetaHint(match, "牧师");
    assert(hint && hint.keep.length === 4 && hint.drop.length === 2, "必留应截断到 4 张、慎留 2 张");
    assert(hint.matchup.status === "unfavored" && hint.matchup.winRateText === "50.8%", "应标出对牧师劣势");

    const cardEl = mkEl("mulliganMetaCard");
    renderMulliganMetaCard(cardEl, hint);
    assert(cardEl.hidden === false, "匹配到原型时卡片应显示");
    assert(cardEl.innerHTML.includes("尤格战") && cardEl.innerHTML.includes("本局劣势"), "应渲染原型与劣势提醒");
    assert(cardEl.innerHTML.includes("必留") && cardEl.innerHTML.includes("慎留"), "应渲染必留与慎留行");
    assert(!cardEl.innerHTML.includes("第5张冗余留牌") && !cardEl.innerHTML.includes("第3张冗余弃牌"), "超出截断数量的条目不得渲染");
    assert(!JARGON_RE.test(cardEl.innerHTML), `UI 输出禁止出现 pp/SE/Δ：${cardEl.innerHTML}`);

    renderMulliganMetaCard(cardEl, null);
    assert(cardEl.hidden === true && cardEl.innerHTML === "", "非换牌或无匹配时卡片必须隐藏清空");
  }

  // 5) 云端教练 Prompt 注入（planCoach / freePlan）+ 预算 + 零黑话
  {
    const parsed = parseMetaFeed(SAMPLE_FEED);
    const match = matchMetaDeck(parsed, { hero: "战士", archetypeEn: "yogg-warrior" });

    const mullPrompt = buildMulliganPrompt({
      cards: [{ cardId: "BE_558", entityName: "石头护手" }],
      deckName: "尤格战",
      deckClass: "战士",
      isCoin: true,
      opponentClassZh: "猎人",
      metaMatch: match,
    });
    assert(mullPrompt.includes("【环境参考】") && mullPrompt.includes("对猎人优势(71.5%)"), "留牌 Prompt 应注入环境参考与优势提醒");
    assert(mullPrompt.length <= MAX_MULLIGAN_PROMPT_CHARS, "留牌 Prompt 不得超预算");
    assert(!JARGON_RE.test(mullPrompt), `留牌 Prompt 禁黑话：${mullPrompt}`);

    const snap = {
      active: true,
      isMyTurn: true,
      turn: 5,
      displayTurn: 5,
      mana: { avail: 5, max: 5, oppMax: 4 },
      me: { hp: 26, armor: 2, hand: [{ id: 1, cardId: "BE_561", name: "起源熔炉", cost: 3, type: "S" }], handCount: 1, minions: [] },
      opp: { hp: 30, armor: 0, minions: [], classZh: "牧师" },
    };
    const lookPrompt = buildLookaheadPrompt({ boardSnapshot: snap, deckName: "尤格战", metaMatch: match });
    assert(lookPrompt.includes("【环境参考】") && lookPrompt.includes("对牧师劣势"), "前瞻 Prompt 应注入环境参考");
    assert(lookPrompt.length <= MAX_LOOKAHEAD_PROMPT_CHARS, "前瞻 Prompt 不得超预算");
    assert(!JARGON_RE.test(lookPrompt), `前瞻 Prompt 禁黑话：${lookPrompt}`);

    const freePrompt = buildFreePlanPrompt({ boardSnapshot: snap, deckName: "尤格战", metaMatch: match });
    assert(freePrompt.includes("【环境参考】") && freePrompt.includes("56.5%") && freePrompt.includes("石头护手"), "自由规划 Prompt 应注入胜率与核心留牌");
    assert(freePrompt.length <= MAX_FREE_PROMPT_CHARS, "自由规划 Prompt 不得超预算");
    assert(!JARGON_RE.test(freePrompt), `自由规划 Prompt 禁黑话：${freePrompt}`);
    assert(!buildFreePlanPrompt({ boardSnapshot: snap }).includes("【环境参考】"), "无匹配时不得多占 Prompt 字数");
    assert(formatMetaPromptLine(null, "猎人") === "", "空匹配返回空串");
  }

  // 6) 主进程接线链路（resolveStateMetaMatch / trackerPush / parserEvents / mulliganCoach / freePlanCoach）
  {
    const client = new MetaFeedClient();
    client.seedOfflineData(SAMPLE_FEED);
    const runtimeState = {
      metaFeedClient: client,
      parser: {
        getState: () => ({
          phase: "MULLIGAN",
          friendlyClassZh: "战士",
          opponentClassZh: "猎人",
          localPlayerId: 1,
          mulliganCards: [{ cardId: "BE_558", entityName: "石头护手" }],
        }),
        entities: new Map(),
      },
      dataClient: { cardIdIndex: new Map([["BE_558", { name: "石头护手" }]]) },
      selectedDeckFull: null,
      autoMatch: null,
      trackerEngine: null,
    };
    const resolved = resolveStateMetaMatch(runtimeState);
    assert(resolved && resolved.slug === "yogg-warrior", "resolveStateMetaMatch 应从起手牌识别尤格战");

    const spy = mkSpy();
    const parser = mkEmitter();
    parser.getState = runtimeState.parser.getState;
    parser.getTrackerInput = () => ({ phase: "MULLIGAN", opponentClassZh: "猎人" });
    parser.getBoardState = () => ({ turn: 1 });
    const decksParser = mkEmitter();
    const pushState = {
      ...runtimeState,
      parser,
      decksParser,
      configStore: { get: () => true, getAll: () => ({}) },
      trackerEngine: {
        buildSnapshot: () => ({ active: true, opponent: { prediction: null }, boardSnapshot: { turn: 5, me: {}, opp: { classZh: "牧师" }, mana: { avail: 5, max: 5 } } }),
      },
      windowManager: { showTrackers: () => {}, sendTracker: spy.fn("sendTracker"), sendTrackerSide: spy.fn("sendTrackerSide") },
      coachController: { onMulliganStart: spy.fn("onMulliganStart"), onBoardUpdate: spy.fn("onBoardUpdate"), getState: () => ({ status: "idle" }) },
    };
    const { flushTrackerPush } = createTrackerPush({
      state: pushState,
      CLASS_COLORS: {},
      buildTacticalState: () => ({ active: true, isMyTurn: true }),
      withPosture: (t) => t,
      resolveMetaMatch: () => resolved,
      buildMulliganMetaHint,
    });
    setupParserEvents({
      state: pushState,
      applyDecksLogMatch: async () => false,
      flushTrackerPush,
      scheduleTrackerPush: () => {},
      recomputeMulliganAdvice: () => {},
      syncSlotStrip: () => {},
      pushPanelState: () => {},
      maybeApplyPowerFallback: async () => false,
      buildTrackerState: () => ({}),
      buildTacticalState: () => ({}),
      resolveMetaMatch: () => resolved,
    });
    parser.emit("mulligan:start", { mulliganCards: [{ cardId: "BE_558", entityName: "石头护手" }], isCoin: false, opponentClassZh: "猎人" });
    assert(spy.count("onMulliganStart") === 1 && spy.calls.onMulliganStart[0][0].metaMatch === resolved, "mulligan:start 应把 metaMatch 透传给教练");
    assert(spy.calls.sendTracker[0][1].mulliganMeta.name === "尤格战", "MULLIGAN 阶段推送应携带 mulliganMeta");
    assert(spy.calls.onBoardUpdate[0][0].metaMatch === resolved, "flushTrackerPush 应把 metaMatch 透传给 onBoardUpdate");

    const prompts = [];
    const mockCtrl = {
      _readConfig: () => ({ provider: { provider: "gemini", configured: true } }),
      _mulliganToken: 0,
      _lookaheadToken: 0,
      _gameToken: 1,
      _runToken: 1,
      _cache: new Map(),
      _state: { status: "idle" },
      _emitState() {},
      gamePlan: { applyMulligan() {}, applyLookahead() {}, snapshot: () => ({ anchor: "", triggers: [] }), promptText: () => "" },
      mulliganClient: { generateMulliganAdvice: async (p) => { prompts.push(p); return { ok: true, advice: { cards: [], anchor: "稳住", triggers: [] } }; } },
      backgroundClient: { generateLookahead: async (p) => { prompts.push(p); return { ok: true, advice: { nextTurnPlan: "拍怪" } }; } },
      cloudClient: { generateFreePlan: async (p) => { prompts.push(p); return { ok: true, advice: { steps: [{ kind: "play", name: "起源熔炉", entityId: 1 }], reason: "铺场" } }; } },
    };
    await startMulligan(mockCtrl, { cards: [{ cardId: "BE_558", entityName: "石头护手" }], opponentClassZh: "猎人", metaMatch: resolved });
    await maybeLookahead(mockCtrl, {
      boardSnapshot: { active: true, isMyTurn: true, turn: 4, displayTurn: 4, mana: { avail: 4, max: 4 }, me: { hp: 30, armor: 0, minions: [] }, opp: { hp: 30, armor: 0, minions: [], classZh: "猎人" } },
      metaMatch: resolved,
    });
    await maybeRunFreePlan({
      ctrl: mockCtrl,
      cfg: { provider: { provider: "gemini", configured: true } },
      runToken: 1,
      plan: { mode: "full" },
      silent: true,
      ctx: {
        boardSnapshot: { active: true, isMyTurn: true, turn: 7, displayTurn: 7, mana: { avail: 7, max: 7 }, me: { hp: 10, armor: 0, hand: [{ id: 1, cardId: "BE_561", name: "起源熔炉", cost: 3, type: "S" }], handCount: 1, minions: [] }, opp: { hp: 30, armor: 0, minions: [], classZh: "牧师" } },
        metaMatch: resolved,
      },
    });
    assert(prompts.length === 3 && prompts.every((p) => p.includes("【环境参考】") && !JARGON_RE.test(p)), "三条云端 Prompt 通道均应带【环境参考】且零黑话");
  }

  console.log("  [PASS] meta-feed 解析 / 模糊匹配 / 断网缓存兜底 / UI 渲染 / 云端提示词注入与零黑话门禁");
};
