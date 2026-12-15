"use strict";

/**
 * 冒烟测试夹具（D48 从 src/main/main.js 拆出）。
 *
 * 只在 `electron . --smoke-test` 下执行：构造一份最小可用的内存数据
 * （数据源 / 卡组 / 战绩），让主窗口与双侧记牌窗在没有网络、没有真实
 * 用户数据的临时 userData 里跑完整条链路。
 *
 * 依赖全部从 ctx 取：`state` 是主进程的运行时状态对象，这里只写不读业务逻辑。
 */

function seedSmokeFixtureData(ctx) {
  const { state } = ctx;
  const sampleDeck = {
    分区: "主流",
    场次档: "≥1万场",
    职业: "战士",
    职业英文: "warrior",
    卡组原型: "尤格战",
    卡组原型英文: "yogg-warrior",
    卡组代码: "SMOKE_YOGG_WARRIOR",
    总场次: 58450,
    "总胜率(%)": 56.67,
    对阵分布: [
      {
        对手职业: "法师",
        对手职业英文: "mage",
        场次: 4129,
        "胜率(%)": 62.7,
        先手场次: 2083,
        "先手胜率(%)": 69.18,
        后手场次: 2046,
        "后手胜率(%)": 56.11,
      },
    ],
    对手留牌: {
      法师: {
        场次: 4129,
        "胜率(%)": 62.7,
        留: [
          ["BE_572", "托维尔先锋", 84.38, 3.29, 794],
          ["BE_558", "石头护手", 88.89, 1.12, 864],
        ],
        换: [
          ["CORE_REV_990", "赤红深渊", 27.37, -2.45, 266],
          ["BE_561", "起源熔炉", 82.43, -1.98, 788],
        ],
      },
    },
    先后手留牌: {
      后手: {
        场次: 26208,
        "胜率(%)": 50.26,
        卡牌列表: [
          {
            卡牌ID: "BE_558",
            卡牌名称: "石头护手",
            费用: 1,
            "留牌率(%)": 90.54,
            "起手胜率(%)": 55.27,
            "起手胜率增益(%)": 5.01,
            换牌后在手次数: 10181,
          },
          {
            卡牌ID: "BE_561",
            卡牌名称: "起源熔炉",
            费用: 3,
            "留牌率(%)": 85.09,
            "起手胜率(%)": 54.29,
            "起手胜率增益(%)": 4.03,
            换牌后在手次数: 9853,
          },
          {
            卡牌ID: "BE_572",
            卡牌名称: "托维尔先锋",
            费用: 2,
            "留牌率(%)": 81.67,
            "起手胜率(%)": 49.41,
            "起手胜率增益(%)": -0.85,
            换牌后在手次数: 9445,
          },
          {
            卡牌ID: "CORE_REV_990",
            卡牌名称: "赤红深渊",
            费用: 1,
            "留牌率(%)": 30.74,
            "起手胜率(%)": 49.5,
            "起手胜率增益(%)": -0.76,
            换牌后在手次数: 5517,
          },
        ],
      },
      先手: {
        场次: 32242,
        "胜率(%)": 61.88,
        卡牌列表: [],
      },
    },
    // 发现牌胜率（D28）：冒烟里的发现三选一是 烈焰风暴 / 火球术 / 寒冰箭。
    // 第一条样本充足（胜率 + 增益都出），第二条只有胜率（<300 不出增益），第三条不在表里。
    发现牌胜率: [
      {
        卡牌ID: "CS2_032",
        卡牌名称: "烈焰风暴",
        费用: 7,
        发现次数: 1200,
        "发现胜率(%)": 56.4,
        "胜率增益(%)": 2.24,
      },
      {
        卡牌ID: "CS2_029",
        卡牌名称: "火球术",
        费用: 4,
        发现次数: 180,
        "发现胜率(%)": 48.6,
        "胜率增益(%)": -5.27,
      },
      {
        卡牌ID: "CS2_031",
        卡牌名称: "暴风雪",
        费用: 6,
        发现次数: 38,
        "发现胜率(%)": 52.4,
        "胜率增益(%)": 1.8,
      },
    ],
  };

  const encodeDeck = (heroDbf, cardPairs) => {
    const out = [];
    const wv = (v) => {
      let n = v >>> 0;
      while (n >= 0x80) {
        out.push((n & 0x7f) | 0x80);
        n >>>= 7;
      }
      out.push(n);
    };
    wv(0);
    wv(1);
    wv(2);
    wv(1);
    wv(heroDbf);
    const once = [];
    const twice = [];
    for (const [id, c] of cardPairs) {
      if (c === 1) once.push(id);
      else if (c === 2) twice.push(id);
    }
    wv(once.length);
    once.forEach(wv);
    wv(twice.length);
    twice.forEach(wv);
    wv(0);
    return Buffer.from(out).toString("base64");
  };

  const oppMageDeck = {
    分区: "主流",
    场次档: "≥1万场",
    职业: "法师",
    职业英文: "mage",
    卡组原型: "星舰法",
    卡组原型英文: "starship-mage",
    卡组代码: encodeDeck(637, [
      [100011, 2], // 火球术
      [100013, 2], // 暴风雪
      [100014, 1], // 烈焰风暴
      [100015, 2], // 冰霜箭
    ]),
    总场次: 24500,
    "总胜率(%)": 55.2,
  };

  state.dataClient.seedOfflineData({
    indexPayload: {
      自动同步时间: "2026-12-07T00:00:00.000Z",
      数据更新时间: "2026-12-07T00:00:00.000Z",
      总对局样本: 1395246,
      卡组列表: [sampleDeck, oppMageDeck],
    },
    shardDecks: [sampleDeck],
    rawDbfMap: {
      "100001": ["BE_558", "石头护手", 1, "M", 0, 0, 0],
      "100002": ["BE_561", "起源熔炉", 3, "S", 0, 0, 0],
      "100003": ["BE_572", "托维尔先锋", 2, "M", 0, 0, 0],
      "100004": ["CORE_REV_990", "赤红深渊", 1, "L", 0, 0, 0],
      "100005": ["BE_855", "始生怪熊", 3, "M", 0, 0, 0],
      "100006": ["TIME_702", "潮起潮落", 2, "S", 0, 0, 0],
      "100007": ["CATA_136", "艾萨拉的胜利", 1, "S", 0, 0, 0],
      "100008": ["BE_208", "型如泰坦", 2, "S", 0, 0, 0],
      "100009": ["TIME_701", "时光扭曲", 1, "S", 0, 0, 0],
      "100010": ["JAIL_860", "典狱长之佑", 4, "S", 0, 0, 0],
      "100011": ["CORE_CS2_029", "火球术", 4, "S", 0, 1, 0],
      "100012": ["TTN_450t", "疫病", 1, "S", 0, 0, 0],
      "100013": ["CORE_CS2_028", "暴风雪", 6, "S", 0, 1, 0],
      "100014": ["CORE_CS2_032", "烈焰风暴", 7, "S", 0, 1, 0],
      "100015": ["CORE_CS2_024", "冰霜箭", 2, "S", 0, 1, 0],
      "100016": ["TLC_460", "禁忌序列", 1, "S", -1, 0, 0],
      // 奥秘（smoke 用）：对手挂着时 cardId 为空，触发时靠 SHOW_ENTITY 才揭出这张。
      "100017": ["CORE_LOOT_101", "爆炸符文", 3, "S", 0, 0, 0],
    },
  });
  state.selectedDeckFull = sampleDeck;
  if (state.metaFeedClient && typeof state.metaFeedClient.seedOfflineData === "function") {
    state.metaFeedClient.seedOfflineData({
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
          ],
          mullDrop: [
            { name: "突牙", gain: -11.3 },
            { name: "破链灾星霍格", gain: -10.7 },
          ],
          favored: [
            { hero: "猎人", winRate: 71.52 },
            { hero: "术士", winRate: 67.86 },
          ],
          unfavored: { hero: "法师", winRate: 45.2 },
        },
      },
    });
  }
  state.dataStatus = {
    loading: false,
    error: null,
    syncedAt: "2026-12-07T00:00:00.000Z",
    deckCount: 1,
    cardIndexSize: state.dataClient.cardIdIndex.size,
    fromCache: true,
  };
}

module.exports = seedSmokeFixtureData;
