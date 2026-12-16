"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { assert } = require("../helpers");

const {
  stripCardText,
  MAX_HAND_EFFECT_CHARS,
} = require("../../../src/core/coachContext");
const {
  ALL_FILENAME,
  PREVIEW_FILENAME,
  loadCardTextIndex,
  getCardEffectText,
} = require("../../../src/core/cardTextIndex");
const { formatHandCard, UNKNOWN_EFFECT_LABEL } = require("../../../src/core/cardLineFormat");

/**
 * 31. D58 卡牌文本「源」与「清洗」。
 *
 * 真机症状的最后一环：「皎洁月光」被硬套「保命防横扫」。
 * D57 修了 Prompt 喂料，但索引本身还有两个洞：
 *   ① 只读 collectible 子集（8,342 张），衍生牌（皎洁月光 TLC_100t12/t22/t32）永远查不到
 *      → 只能标 `[效果未知]`，模型于是自由发挥；
 *   ② 旧爬虫 payload `card_texts.js` 被当成主源，把 105 张官方已改写的卡盖回旧文本，
 *      还带 `&` 软换行与 `~GAMEPLAY ASPROXY` 内部占位（实测 97 条 `&` / 3 条 `~GAMEPLAY`）。
 * 这一节钉三件事：清洗规则、源优先级、衍生牌命中。全用临时目录夹具，不读真实仓库。
 */

// ---------- ① stripCardText 清洗 ----------

function testStripClean() {
  assert(
    stripCardText("战吼：&在本回合结束时，召唤一个本随从的复制。", 80) ===
      "战吼：在本回合结束时，召唤一个本随从的复制。",
    "`&` 软换行分隔符必须直接删掉（中文不需要留空格）"
  );
  assert(
    stripCardText("战吼：消耗一份残骸，&发现一张鲜血符文牌。~GAMEPLAY ASPROXY CORE RLK 066", 80) ===
      "战吼：消耗一份残骸，发现一张鲜血符文牌。",
    "`~GAMEPLAY ASPROXY <SET> <ID>` 内部占位必须整段删掉"
  );
  assert(
    stripCardText("造成1~2点伤害。", 80) === "造成1~2点伤害。",
    "`~` 不是 GAMEPLAY 占位时必须原样保留（别把数值区间也吃掉）"
  );
  assert(
    stripCardText("你的下一个法术拥有<b>法术伤害+1</b>。", 80) === "你的下一个法术拥有法术伤害+1。",
    "HTML 标签仍要剥掉"
  );
  const long = stripCardText(`亡语：&${"召唤".repeat(60)}`, 20);
  assert(long.length <= 20, `清洗后仍要遵守字数上限，实际 ${long.length}`);
  assert(long.endsWith("…"), `超限要带省略号，实际 ${long}`);
  assert(!long.includes("&"), "截断后也不许把 `&` 漏回来");
  assert(
    stripCardText("亡语：&召唤", 58) === stripCardText("亡语：召唤", 58) &&
      stripCardText("亡语：召唤", 58).length <= MAX_HAND_EFFECT_CHARS,
    "默认上限就是 MAX_HAND_EFFECT_CHARS"
  );
}

// ---------- ② 源优先级：cards.all.json → cards.latest.json → card_texts.js ----------

const LEGACY_JS =
  'window.CARD_TEXTS = {"CS2_024":["寒冰箭",2,"旧 payload：不该赢。"],"LEGACY_ONLY":["仅旧源",1,"只有旧 payload 才有。"]};';

const ALL_ROWS = [
  { id: "CS2_024", name: "寒冰箭", cost: 2, collectible: true, text: "全量文本：造成3点伤害。" },
  {
    id: "TLC_100t12",
    name: "皎洁月光",
    cost: 0,
    type: "SPELL",
    set: "THE_LOST_CITY",
    collectible: false,
    text: "你的下一个法术拥有<b>法术伤害+1</b>。",
  },
];

const LATEST_ROWS = [
  { id: "CS2_024", name: "寒冰箭", cost: 2, collectible: true, text: "collectible 文本：不该赢。" },
  { id: "LATEST_ONLY", name: "仅官方子集", cost: 1, type: "SPELL", collectible: true, text: "只有子集才有。" },
];

/** 在临时目录里按 `files` 落盘（键为相对路径），跑完删干净。 */
function withFixture(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-mulligan-d58-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testPriority() {
  withFixture(
    {
      [ALL_FILENAME]: JSON.stringify(ALL_ROWS),
      [PREVIEW_FILENAME]: JSON.stringify(LATEST_ROWS),
      "card_texts.js": LEGACY_JS,
    },
    (dir) => {
      const idx = loadCardTextIndex({ dirs: [dir] });
      assert(idx.allPath && idx.allPath.endsWith(ALL_FILENAME), "应优先命中 cards.all.json");
      assert(
        idx.map.get("CS2_024") === "全量文本：造成3点伤害。",
        `全量必须压过 collectible 与旧 payload，实际 ${idx.map.get("CS2_024")}`
      );
      assert(
        idx.map.get("TLC_100t12") === "你的下一个法术拥有法术伤害+1。",
        `非 collectible 衍生牌必须入索引，实际 ${idx.map.get("TLC_100t12")}`
      );
      assert(
        idx.map.get("LEGACY_ONLY") === "只有旧 payload 才有。",
        "旧 payload 仍要补官方两源都没有的卡"
      );
    }
  );
}

// ---------- ③ 回退链：缺 all 用 latest，全缺才用旧 payload ----------

function testFallbackChain() {
  // 只有 collectible 子集：老仓库布局，all 缺席也不能退化成空索引
  withFixture({ [PREVIEW_FILENAME]: JSON.stringify(LATEST_ROWS) }, (dir) => {
    const idx = loadCardTextIndex({ dirs: [dir] });
    assert(idx.allPath === null && idx.previewPath, "缺 cards.all.json 时应回退 cards.latest.json");
    assert(
      idx.map.get("LATEST_ONLY") === "只有子集才有。",
      `回退源要生效，实际 ${idx.map.get("LATEST_ONLY")}`
    );
    assert(!idx.map.has("TLC_100t12"), "子集里本来就没有衍生牌，不许凭空造");
    const stat = idx.baseStats.get("CS2_024");
    assert(stat && stat.cost === 2, `回退源要给出印刷值，实际 ${JSON.stringify(stat)}`);
  });

  // 只有旧 payload：仍要能用（官方两源全缺的降级路径）
  withFixture({ "card_texts.js": LEGACY_JS }, (dir) => {
    const idx = loadCardTextIndex({ dirs: [dir] });
    assert(!idx.allPath && !idx.previewPath, "官方两源都缺时不应记录路径");
    assert(
      idx.map.get("CS2_024") === "旧 payload：不该赢。",
      `官方两源全缺时旧 payload 才是唯一来源，实际 ${idx.map.get("CS2_024")}`
    );
    assert(idx.baseStats.size === 0, "旧 payload 没有身材字段，不该凭空产出印刷值");
  });

  // 只有全量表：印刷值要从 collectible 标记里筛，而不是整表 36,803 条都建
  withFixture({ [ALL_FILENAME]: JSON.stringify(ALL_ROWS) }, (dir) => {
    const idx = loadCardTextIndex({ dirs: [dir] });
    assert(idx.previewPath === null, "只有全量表时不应记录子集路径");
    const stat = idx.baseStats.get("CS2_024");
    assert(stat && stat.cost === 2, `全量表要按 collectible 标记产出印刷值，实际 ${JSON.stringify(stat)}`);
    assert(!idx.baseStats.has("TLC_100t12"), "非 collectible 衍生牌不参与印刷值（免得顶掉真卡的数值）");
  });
}

// ---------- ④ 皎洁月光：从「效果未知」变成真实效果 ----------

function testDerivedCardHit() {
  const rows = [
    { id: "TLC_100t12", name: "皎洁月光", cost: 0, type: "SPELL", text: "你的下一个法术拥有<b>法术伤害+1</b>。" },
    { id: "TLC_100t22", name: "皎洁月光", cost: 0, type: "SPELL", text: "你的下一个法术拥有<b>法术伤害+2</b>。" },
    { id: "TLC_100t32", name: "皎洁月光", cost: 0, type: "SPELL", text: "你的下一个法术拥有<b>法术伤害+4</b>。" },
  ];
  withFixture({ [ALL_FILENAME]: JSON.stringify(rows) }, (dir) => {
    const idx = loadCardTextIndex({ dirs: [dir] });
    for (const [id, n] of [["TLC_100t12", 1], ["TLC_100t22", 2], ["TLC_100t32", 4]]) {
      assert(
        getCardEffectText(id, idx.map) === `你的下一个法术拥有法术伤害+${n}。`,
        `${id} 必须命中完整中文效果，实际 ${getCardEffectText(id, idx.map)}`
      );
    }
    const card = { cardId: "TLC_100t12", name: "皎洁月光", cost: 0, type: "SPELL" };
    const line = formatHandCard(card, idx.map, { effectMode: "all", budget: 10 });
    assert(line.includes("法术伤害+1"), `手牌行要带上真实效果，实际 ${line}`);
    assert(!line.includes(UNKNOWN_EFFECT_LABEL), `命中后不许再标未知，实际 ${line}`);

    // 反向对照：空索引下未收录兜底的牌只能标未知
    const blindCard = { cardId: "SYNTHETIC_MISSING_999", name: "未知衍生物", cost: 0, type: "SPELL" };
    const blind = formatHandCard(blindCard, new Map(), { effectMode: "all", budget: 10 });
    assert(
      blind.includes(UNKNOWN_EFFECT_LABEL),
      `索引缺失时才允许标未知，实际 ${blind}`
    );
  });
}

module.exports = async function testCardTextSource() {
  console.log("\n=== 31. D58 卡牌文本源与清洗（全量衍生牌 / preview 优先 / & 与 ~GAMEPLAY）断言 ===");
  testStripClean();
  testPriority();
  testFallbackChain();
  testDerivedCardHit();
  console.log("  [PASS] & 与 ~GAMEPLAY 清洗 + 全量压过子集压过旧 payload + 缺源回退链 + 皎洁月光命中真实效果");
};
