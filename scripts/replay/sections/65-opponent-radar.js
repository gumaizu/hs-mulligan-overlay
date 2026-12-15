"use strict";

const { assert, fs, os, path } = require("../helpers");
const { parseOpponentRadar, OpponentRadarClient } = require("../../../src/core/opponentRadarClient");
const { detectOpponentArchetype } = require("../../../src/core/opponentDetector");
const {
  classifyThreatCard,
  resolveThreatTable,
  evaluateThreatAlert,
} = require("../../../src/core/threatAlert");
const { renderOpponentRadarBar } = require("../../../src/renderer/trackerCoach");

const MOCK_RADAR = {
  updatedAt: "2026-12-16T01:00:00.000Z",
  decks: [
    {
      slug: "cthun-shaman",
      name: "克苏恩萨",
      cls: "萨满祭司",
      share: 0.28,
      sig: [
        ["闪电箭", 2.0],
        ["邪灵召唤师", 4.0],
        ["维克洛尔大帝", 6.5],
      ],
      keyCards: [
        ["闪电风暴", 2],
        ["奥卓克希昂", 1],
        ["克苏恩", 1],
      ],
    },
    {
      slug: "aggro-shaman",
      name: "快攻萨",
      cls: "萨满祭司",
      share: 0.42,
      sig: [
        ["闪电箭", 2.0],
        ["穴居人", 4.5],
        ["毁灭之锤", 6.0],
      ],
      keyCards: [
        ["嗜血", 1],
        ["毁灭之锤", 2],
      ],
    },
    {
      slug: "yogg-warrior",
      name: "尤格战",
      cls: "战士",
      share: 0.35,
      sig: [["石头护手", 4.5]],
      keyCards: [["绝命乱斗", 2]],
    },
  ],
};

const MOCK_CARD_ID_INDEX = new Map([
  ["EX1_259", { cardId: "EX1_259", name: "闪电风暴", cost: 3, type: "S" }],
  ["CATA_901", { cardId: "CATA_901", name: "奥卓克希昂", cost: 6, type: "M" }],
  ["OG_280", { cardId: "OG_280", name: "克苏恩", cost: 8, type: "M" }],
  ["CS2_046", { cardId: "CS2_046", name: "嗜血", cost: 5, type: "S" }],
  ["EX1_567", { cardId: "EX1_567", name: "毁灭之锤", cost: 5, type: "W" }],
]);

const MOCK_CARD_TEXT_INDEX = {
  map: new Map([
    ["EX1_259", "对所有敌方随从造成3点伤害。过载：（2）"],
    ["CATA_901", "战吼：召唤两个具有突袭的4/4龙并获得护甲。"],
    ["OG_280", "战吼：造成等同于该随从攻击力的伤害，随机分配到所有敌人身上。"],
    ["CS2_046", "在本回合中，使你的所有随从获得+3攻击力。"],
    ["EX1_567", "风怒，过载：（2）"],
  ]),
  baseStats: new Map([
    ["EX1_259", { cost: 3 }],
    ["CATA_901", { cost: 6 }],
    ["OG_280", { cost: 8 }],
    ["CS2_046", { cost: 5 }],
    ["EX1_567", { cost: 5 }],
  ]),
};

module.exports = async function testOpponentRadar() {
  console.log("\n=== 65. opponent-radar 原型识别 / 定点亮灯预警 / 断网降级断言 ===");

  // 1) OpponentRadarClient 拉取缓存与断网/404 静默降级
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-opp-radar-"));
  try {
    const cacheFile = path.join(tmpDir, "opponent-radar-cache.json");
    const parsed = parseOpponentRadar(MOCK_RADAR);
    assert(parsed && parsed.decks.length === 3 && parsed.decksBySlug.has("cthun-shaman"), "雷达 JSON 解析应正确");

    const client = new OpponentRadarClient({
      cacheFile,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(MOCK_RADAR) }),
    });
    const okRes = await client.load();
    assert(okRes.ok && okRes.source === "remote" && okRes.deckCount === 3, "远端加载应成功并写入缓存");
    assert(fs.existsSync(cacheFile), "缓存文件应落盘");

    const cachedClient = new OpponentRadarClient({
      cacheFile,
      fetchImpl: async () => ({ ok: false, status: 404 }),
    });
    const fallbackRes = await cachedClient.load();
    assert(
      fallbackRes.ok && fallbackRes.source === "cache" && fallbackRes.deckCount === 3 && /404/.test(fallbackRes.error),
      "404 时应静默回退本地缓存且不抛异常"
    );

    const offlineClient = new OpponentRadarClient({
      cacheFile: path.join(tmpDir, "missing.json"),
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const emptyRes = await offlineClient.load();
    assert(!emptyRes.ok && emptyRes.deckCount === 0 && offlineClient.getDecks().length === 0, "断网无缓存应优雅降级空态");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2) 同职业原型识别（unknown -> likely -> locked）与衍生牌过滤
  {
    const decks = parseOpponentRadar(MOCK_RADAR).decks;

    const u0 = detectOpponentArchetype({ oppClassZh: "萨满祭司", revealedCards: [], radarDecks: decks });
    assert(u0.state === "unknown" && u0.slug === null, "未出牌必须返回 unknown，不瞎猜");

    const uTie = detectOpponentArchetype({ oppClassZh: "萨满祭司", revealedCards: ["闪电箭"], radarDecks: decks });
    assert(uTie.state === "unknown", "仅命中两套共享单卡平分时必须返回 unknown，不能靠 share 硬猜");

    const uCreated = detectOpponentArchetype({
      oppClassZh: "萨满祭司",
      revealedCards: [{ name: "邪灵召唤师", isCreated: true }],
      radarDecks: decks,
    });
    assert(uCreated.state === "unknown", "衍生牌不得计入原型识别");

    const likely = detectOpponentArchetype({
      oppClassZh: "萨满祭司",
      revealedCards: ["邪灵召唤师"],
      radarDecks: decks,
    });
    assert(
      likely.state === "likely" && likely.slug === "cthun-shaman" && likely.name === "克苏恩萨",
      `命中 1 张强特征牌应为 likely，实际 ${JSON.stringify(likely)}`
    );

    const lockedMulti = detectOpponentArchetype({
      oppClassZh: "萨满祭司",
      revealedCards: ["闪电箭", "邪灵召唤师"],
      radarDecks: decks,
    });
    assert(lockedMulti.state === "locked" && lockedMulti.slug === "cthun-shaman", "命中 >= 2 张应升级为 locked");

    const lockedUnique = detectOpponentArchetype({
      oppClassZh: "萨满祭司",
      revealedCards: ["维克洛尔大帝"],
      radarDecks: decks,
    });
    assert(lockedUnique.state === "locked" && lockedUnique.slug === "cthun-shaman", "命中独有高权核心牌应直接 locked");
  }

  // 3) threatAlert 威胁分类、定点亮灯门槛、硬币跳费与交满熄灯
  {
    assert(classifyThreatCard("闪电风暴", "对所有敌方随从造成3点伤害。") === "aoe", "群伤法术应分类为 aoe");
    assert(classifyThreatCard("克苏恩", "战吼：随机分配到所有敌人身上。") === "lethal", "克苏恩应分类为 lethal");
    assert(classifyThreatCard("奥卓克希昂", "战吼：召唤两个突袭龙并获得护甲。") === "swing", "高费展开牌应分类为 swing");

    const decks = parseOpponentRadar(MOCK_RADAR).decks;
    const locked = detectOpponentArchetype({
      oppClassZh: "萨满祭司",
      revealedCards: ["维克洛尔大帝"],
      radarDecks: decks,
    });

    const tbl = resolveThreatTable(locked.deck.keyCards, null);
    assert(tbl.length === 0, "无卡表费用时不构造伪威胁");

    const calm = evaluateThreatAlert({
      detection: locked,
      oppMaxMana: 3, // 下回合 4 费，3费闪电风暴已过期且未到6费奥卓克希昂? Wait: 3 <= 4
      oppPlayedCards: [{ name: "闪电风暴", count: 2 }], // 2张闪电风暴全交，下一个威胁是6费奥卓克希昂
      cardIdIndex: MOCK_CARD_ID_INDEX,
      cardTextIndex: MOCK_CARD_TEXT_INDEX,
    });
    assert(calm.state === "locked" && calm.alert === null, "下回合 4 费未触达 6 费威胁且低费清场已交满时应保持折叠无亮灯");

    const swingHit = evaluateThreatAlert({
      detection: locked,
      oppMaxMana: 5, // 下回合 6 费，刚好触达奥卓克希昂
      oppPlayedCards: [{ name: "闪电风暴", count: 2 }],
      cardIdIndex: MOCK_CARD_ID_INDEX,
      cardTextIndex: MOCK_CARD_TEXT_INDEX,
    });
    assert(
      swingHit.alert &&
        swingHit.alert.text === "下回合防 6 费 奥卓克希昂(展开)" &&
        swingHit.alert.category === "swing",
      `6费门槛应点亮奥卓克希昂，实际 ${JSON.stringify(swingHit.alert)}`
    );

    const coinLethal = evaluateThreatAlert({
      detection: locked,
      oppMaxMana: 6, // 下回合 7 费，手握幸运币有效 8 费 -> 刚好触达 8 费克苏恩(斩杀)
      oppHand: [{ isCoin: true, cardId: "GAME_005" }],
      oppPlayedCards: [{ name: "闪电风暴", count: 2 }],
      cardIdIndex: MOCK_CARD_ID_INDEX,
      cardTextIndex: MOCK_CARD_TEXT_INDEX,
    });
    assert(
      coinLethal.hasCoin &&
        coinLethal.effectiveNextMana === 8 &&
        coinLethal.alert &&
        coinLethal.alert.text === "含硬币防 8 费 克苏恩(斩杀)" &&
        coinLethal.alert.category === "lethal",
      `手握硬币应额外算+1跳费并优先高亮斩杀牌，实际 ${JSON.stringify(coinLethal.alert)}`
    );

    const extinguished = evaluateThreatAlert({
      detection: locked,
      oppMaxMana: 9,
      oppPlayedCards: [
        { name: "闪电风暴", count: 2 },
        { name: "奥卓克希昂", count: 1 },
        { name: "克苏恩", count: 1 },
      ],
      cardIdIndex: MOCK_CARD_ID_INDEX,
      cardTextIndex: MOCK_CARD_TEXT_INDEX,
    });
    assert(
      extinguished.remainingThreats.length === 0 && extinguished.alert === null,
      "全部核心威胁牌打满 copies 后应自动熄灯"
    );

    const createdNotExtinguished = evaluateThreatAlert({
      detection: locked,
      oppMaxMana: 5,
      oppPlayedCards: [
        { name: "闪电风暴", count: 2 },
        { name: "奥卓克希昂", count: 1, isCreated: true },
      ],
      cardIdIndex: MOCK_CARD_ID_INDEX,
      cardTextIndex: MOCK_CARD_TEXT_INDEX,
    });
    assert(
      createdNotExtinguished.alert && createdNotExtinguished.alert.name === "奥卓克希昂",
      "衍生打出的同名牌不得把真构筑 copies 熄灯"
    );
  }

  // 4) 悬浮窗极简 UI 渲染与零黑话门禁
  {
    const barEl = { hidden: true, className: "", innerHTML: "" };
    renderOpponentRadarBar(barEl, { state: "unknown", name: "", alert: null });
    assert(barEl.hidden === true && barEl.innerHTML === "", "unknown 状态必须隐藏不占面积");

    renderOpponentRadarBar(barEl, { state: "likely", name: "克苏恩萨", alert: null });
    assert(
      !barEl.hidden &&
        barEl.innerHTML.includes("疑似") &&
        barEl.innerHTML.includes("克苏恩萨") &&
        !barEl.innerHTML.includes("radar-alert") &&
        !/%|置信|pp|SE/i.test(barEl.innerHTML),
      "likely 无预警时应仅展示折叠态标签且零百分比/黑话"
    );

    renderOpponentRadarBar(barEl, {
      state: "locked",
      name: "克苏恩萨",
      alert: { category: "lethal", text: "含硬币防 8 费 克苏恩(斩杀)" },
    });
    assert(
      !barEl.hidden &&
        barEl.innerHTML.includes("已锁定") &&
        barEl.innerHTML.includes("含硬币防 8 费 克苏恩(斩杀)") &&
        !/%|置信|pp|SE/i.test(barEl.innerHTML),
      "locked 有预警时应点亮单条预警且零黑话"
    );
  }

  console.log("  [PASS] 雷达拉取降级 / 原型三态识别 / 硬币跳费定点亮灯 / 交满熄灯 / 极简UI");
};
