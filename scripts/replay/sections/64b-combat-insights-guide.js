"use strict";

const { assert, fs, os, path } = require("../helpers");
const {
  MAX_GUIDE_FIELD_CHARS,
  DEFAULT_GUIDE_MAX_RETRIES,
  hasConcreteAnchor,
  buildDeckGuidePrompt,
  parseAndValidateGuide,
  generateDeckGuideDetailed,
} = require("../../../src/core/combatInsights");
const { exportCombatInsights } = require("../../export-combat-insights");

module.exports = async function testCombatInsightsGuide() {
  console.log("\n=== 64b. combat-insights 过审率优化 / 简称锚点 / 分级挽救与诊断日志 ===");

  // 1) 45 字上限与 Prompt 口径同步（兼容长卡名，同时继续拦截真正超长）
  {
    assert(MAX_GUIDE_FIELD_CHARS === 45, `MAX_GUIDE_FIELD_CHARS 应为 45，实际 ${MAX_GUIDE_FIELD_CHARS}`);
    assert(DEFAULT_GUIDE_MAX_RETRIES === 2, `默认重试次数应为 2，实际 ${DEFAULT_GUIDE_MAX_RETRIES}`);

    const longCardDeck = {
      slug: "cthun-eye-war",
      name: "克苏恩，帝国之眼战",
      hero: "战士",
      mullKeep: [{ name: "灭世者死亡之翼", gain: 3.1 }],
      mullDrop: [{ name: "克苏恩，帝国之眼", gain: -6.2 }],
    };
    const prompt = buildDeckGuidePrompt(longCardDeck, null);
    assert(prompt.includes("42字") && prompt.includes("45字"), "Prompt 应明确说明 42 字目标与 45 字上限");

    const ok40 = "打慢速起手可留灭世者死亡之翼，前期靠低费解牌过渡，十费准时拍下清场返场建立胜势";
    assert(ok40.length > 35 && ok40.length <= 45, "测试句应在 36~45 字区间");
    const passLong = parseAndValidateGuide(
      JSON.stringify({
        early: ok40,
        late: "等克苏恩，帝国之眼碎片攒齐再拍本体爆发收割",
        trap: "打快攻别硬留灭世者死亡之翼导致前期断节奏",
      }),
      { knownCards: ["灭世者死亡之翼", "克苏恩，帝国之眼"] }
    );
    assert(passLong.ok, `36~45 字长卡名建议应放行，实际失败: ${passLong.reason}`);

    const over48 = parseAndValidateGuide(
      JSON.stringify({
        early: "起手务必全力找灭世者死亡之翼和低费解牌来撑到十费回合然后一口气清掉对手全场并反推取胜真是太强了",
        late: "克苏恩爆发斩杀",
        trap: "别留高费",
      }),
      { knownCards: ["灭世者死亡之翼", "克苏恩，帝国之眼"] }
    );
    assert(!over48.ok && over48.reasonCode === "over-length", "超 45 字仍应拦截并标为 over-length");
  }

  // 2) 自然简称与标点切分锚点匹配
  {
    const known = ["克苏恩，帝国之眼", "穆格·兹伊", "尤格-萨隆", "灭世者死亡之翼"];
    assert(hasConcreteAnchor("攒齐四张碎片就能拍克苏恩终结", known), "克苏恩，帝国之眼 应命中 克苏恩");
    assert(hasConcreteAnchor("四费优先留穆格抢场面别空过", known), "穆格·兹伊 应命中 穆格");
    assert(hasConcreteAnchor("五费前靠兆示先把兹伊升满", known), "穆格·兹伊 应命中 兹伊");
    assert(hasConcreteAnchor("中期靠尤格转盘解场翻盘", known), "尤格-萨隆 应命中 尤格");
    assert(hasConcreteAnchor("对阵慢速留死亡之翼压场", known), "灭世者死亡之翼 应命中 死亡之翼");
    assert(!hasConcreteAnchor("按费拍怪控场别乱交资源", known), "泛泛空话不得误命中锚点");
  }

  // 3) 分级重试（最多 2 次 = 3 轮）+ 精确列出各不合格字段原因 + 末次单字段挽救
  {
    const deck = {
      slug: "yogg-mage",
      name: "尤格法",
      hero: "法师",
      mullKeep: [{ name: "尤格-萨隆", gain: 2.5 }, { name: "寒冰箭", gain: 3.1 }],
      mullDrop: [{ name: "炎爆术", gain: -4.2 }],
    };

    const prompts = [];
    const salvaged = await generateDeckGuideDetailed(deck, null, {
      requestText: async (prompt) => {
        prompts.push(prompt);
        if (prompts.length === 1) {
          return JSON.stringify({
            early: "起手必须全力调度所有资源去寻找寒冰箭并且每回合都要精打细算费用绝不能浪费一点水晶否则前期就会崩掉太亏了",
            late: "后期拍尤格配合法术返场压血",
            trap: "打快攻别贪",
          });
        }
        if (prompts.length === 2) {
          assert(
            prompt.includes("early 超45字") && prompt.includes("trap 命中黑话或套话"),
            `重试 Prompt 应精确列出逐字段不合格原因，实际: ${prompt}`
          );
          return JSON.stringify({
            early: "起手留寒冰箭两费解关键随从抢节奏",
            late: "后期拍尤格配合法术返场压血",
            trap: "按节奏打别乱交资源",
          });
        }
        assert(prompt.includes("trap 缺具体卡名"), "第 3 轮重试应精确指出 trap 缺具体卡名");
        return JSON.stringify({
          early: "起手留寒冰箭两费解关键随从抢节奏",
          late: "后期拍尤格配合法术返场压血",
          trap: "打牧师记得防AOE",
        });
      },
    });
    assert(prompts.length === 3, `默认 maxRetries=2 应跑满 3 轮，实际 ${prompts.length}`);
    assert(
      salvaged.status === "partial" &&
        salvaged.guide &&
        salvaged.guide.early &&
        salvaged.guide.late &&
        !("trap" in salvaged.guide) &&
        salvaged.keptFields.length === 2 &&
        salvaged.droppedFields[0] === "trap",
      `末次单字段不合格应剔除该字段并保留其余 2 条，实际 ${JSON.stringify(salvaged)}`
    );

    const allBad = await generateDeckGuideDetailed(deck, null, {
      requestText: async () => '{"early":"打快攻别贪","late":"稳住场面就行","trap":"按费拍怪"}',
    });
    assert(allBad.status === "skip" && allBad.guide === null, "三字段全部不合格时应 skip 并返回 null");
  }

  // 4) exportCombatInsights 诊断日志汇总（PASS / PARTIAL / 5 类 SKIP + 紧凑 JSON <20KB 兜底）
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-insights-diag-"));
    try {
      const outPath = path.join(tmpDir, "combat-insights.json");
      const feedDecks = [
        { slug: "d-pass", name: "克苏恩战", hero: "战士", games: 600, mullKeep: [{ name: "克苏恩，帝国之眼", gain: 2 }] },
        { slug: "d-part", name: "穆格萨", hero: "萨满祭司", games: 500, mullKeep: [{ name: "穆格·兹伊", gain: 2 }] },
        { slug: "d-noctx", name: "未知杂牌", hero: "猎人", games: 400, mullKeep: [], mullDrop: [] },
        { slug: "d-len", name: "超长法", hero: "法师", games: 300, mullKeep: [{ name: "寒冰箭", gain: 2 }] },
        { slug: "d-cliche", name: "套话牧", hero: "牧师", games: 200, mullKeep: [{ name: "真言术：盾", gain: 2 }] },
        { slug: "d-noanc", name: "空话贼", hero: "潜行者", games: 100, mullKeep: [{ name: "背刺", gain: 2 }] },
        { slug: "d-err", name: "报错术", hero: "术士", games: 50, mullKeep: [{ name: "暗影箭", gain: 2 }] },
      ];
      const logs = [];
      const res = await exportCombatInsights({
        outPath,
        metaFeed: { updatedAt: "2026-12-16T00:00:00.000Z", decks: feedDecks },
        logTargets: [],
        withGuide: true,
        guideLimit: 31,
        logger: (line) => logs.push(String(line)),
        requestText: async (prompt) => {
          if (prompt.includes("克苏恩战")) {
            return '{"early":"前期攒碎片养克苏恩压场","late":"10费拍克苏恩斩杀","trap":"别乱交低费克苏恩组件"}';
          }
          if (prompt.includes("穆格萨")) {
            return '{"early":"前期留穆格抢血铺场","late":"中期兆示叠满兹伊压死","trap":"打快攻别贪"}';
          }
          if (prompt.includes("超长法")) {
            return '{"early":"寒冰箭……截断","late":"寒冰箭……截断","trap":"寒冰箭……截断"}';
          }
          if (prompt.includes("套话牧")) {
            return '{"early":"打快攻别贪","late":"稳住场面就行","trap":"打牧师记得防AOE"}';
          }
          if (prompt.includes("空话贼")) {
            return '{"early":"按顺序出牌抢先手","late":"慢慢运营取胜","trap":"别乱交手牌"}';
          }
          throw new Error("HTTP 503");
        },
      });

      const joined = logs.join("\n");
      assert(res.guideStats.pass === 1 && res.guideStats.partial === 1 && res.guideStats.skip === 5, "汇总计数应准确");
      assert(
        res.guideStats.skipReasons["no-context"] === 1 &&
          res.guideStats.skipReasons["over-length"] === 1 &&
          res.guideStats.skipReasons.cliche === 1 &&
          res.guideStats.skipReasons["no-anchor"] === 1 &&
          res.guideStats.skipReasons["llm-error"] === 1,
        `5 类跳过原因应全部统计，实际: ${JSON.stringify(res.guideStats.skipReasons)}`
      );
      assert(
        joined.includes("PASS 克苏恩战(d-pass)") &&
          joined.includes("PARTIAL(early,late) 穆格萨(d-part)") &&
          joined.includes("SKIP(no-context)") &&
          joined.includes("SKIP(over-length)") &&
          joined.includes("SKIP(cliche)") &&
          joined.includes("SKIP(no-anchor)") &&
          joined.includes("SKIP(llm-error)") &&
          joined.includes("提炼汇总: 过审 2/7"),
        `诊断日志输出格式不符: ${joined}`
      );
      assert(res.bytes <= 19800 && fs.existsSync(outPath), "导出产物应在体积上限内落盘");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log("  [PASS] 45字长卡名 / 简称锚点 / 2次分级重试与挽救 / 诊断日志汇总");
};
