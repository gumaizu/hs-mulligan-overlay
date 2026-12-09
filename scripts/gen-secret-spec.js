#!/usr/bin/env node
"use strict";

/**
 * 从炉石卡牌数据生成 `src/core/secretSpec.js`（奥秘候选池）。
 *
 * 输入：兄弟仓库 `hearthstone-firestone-scraper/.preview/cards.latest.json`
 *      （HearthstoneJSON 全量 dump，带中文 `mechanics` 与 `set`）。
 * 输出：`src/core/secretSpec.js`（静态数据，提交进仓库）。
 *
 * 为什么需要这张表：日志能给出「对手挂了个法师奥秘」，但 `cardId` 是空的，
 * 只有 `CLASS` 和费用（见 docs/decisions-tracker.md 第 4 轮实测）。候选只能
 * 靠静态卡池推。实测同一职业的奥秘费用全都一样（法师全 3 费、猎人全 2 费），
 * 所以「职业 + 费用」收不窄，必须再按「当前标准赛制」过滤一次。
 *
 * 用法：
 *   node scripts/gen-secret-spec.js                 # 用默认路径
 *   node scripts/gen-secret-spec.js <cards.json>    # 指定 dump
 *   node scripts/gen-secret-spec.js --review        # 只打印清单，不写文件
 *
 * 这个脚本只在开发时手动跑，运行时不依赖它，也不依赖兄弟仓库。
 * 换版本（赛季轮换）时重跑一次并核对 `--review` 输出即可。
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_SOURCE = path.resolve(
  __dirname,
  "..",
  "..",
  "hearthstone-firestone-scraper",
  ".preview",
  "cards.latest.json"
);
const DEFAULT_SITE_DATA = path.resolve(
  __dirname,
  "..",
  "..",
  "hearthstone-firestone-scraper",
  "deploy",
  "output",
  "mulligan_data.js"
);
const OUTPUT_PATH = path.resolve(__dirname, "..", "src", "core", "secretSpec.js");

/**
 * 当前标准赛制的 set 清单（D18）。
 *
 * 来源：站点 70 套标准卡组里出现过的 set 并集 + `CORE_HIDDEN`。
 * `CORE_HIDDEN` 是核心集里不出现在卡组码中的那批印刷（法师的镜像实体、
 * 异议、复仇之像都只在这个 set 里），所以必须手动补进来。
 *
 * 轮换时跑 `--review`，它会用站点数据重新推导一遍并对比这份清单。
 */
const STANDARD_SETS = new Set([
  "CORE",
  "CORE_HIDDEN",
  "EVENT",
  "ESCAPEFROM_VIOLET_HOLD",
  "BE",
  "EMERALD_DREAM",
  "CATACLYSM",
  "THE_LOST_CITY",
  "TIME_TRAVEL",
]);

function isSecretCard(card) {
  if (!card) return false;
  if (card.collectible !== true) return false;
  if (card.type !== "SPELL") return false;
  return Array.isArray(card.mechanics) && card.mechanics.includes("SECRET");
}

/** 从站点 payload 反推「当前标准卡组涉及哪些 set」，用于核对 STANDARD_SETS。 */
function deriveSetsFromSiteData(sitePath, cardsById) {
  if (!fs.existsSync(sitePath)) return null;
  let payload;
  try {
    const txt = fs.readFileSync(sitePath, "utf8");
    payload = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
  const decks = payload["卡组列表"] || [];
  const byDbf = new Map();
  for (const c of cardsById.values()) if (c.dbfId) byDbf.set(c.dbfId, c);

  // deckstring 解码只需要 dbfId 列表，这里内联一份最小实现，避免脚本依赖 src/。
  const sets = new Set();
  for (const deck of decks) {
    const code = deck["卡组代码"];
    if (!code) continue;
    for (const dbfId of decodeDeckDbfIds(code)) {
      const card = byDbf.get(dbfId);
      if (card && card.set) sets.add(card.set);
    }
  }
  return { mode: payload["模式"] || "", sets: [...sets].sort() };
}

/** 最小 deckstring 解码：只取 dbfId 列表（格式 2 的 once/twice/more 三段）。 */
function decodeDeckDbfIds(code) {
  let buf;
  try {
    buf = Buffer.from(String(code || ""), "base64");
  } catch {
    return [];
  }
  let i = 0;
  const readVarint = () => {
    let result = 0;
    let shift = 0;
    while (i < buf.length) {
      const b = buf[i++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
      if (shift > 35) throw new Error("varint too long");
    }
    throw new Error("unexpected end");
  };
  try {
    const reserved = readVarint();
    if (reserved !== 0) return [];
    readVarint(); // version
    readVarint(); // format
    const heroCount = readVarint();
    for (let h = 0; h < heroCount; h++) readVarint();
    const out = [];
    const once = readVarint();
    for (let n = 0; n < once; n++) out.push(readVarint());
    const twice = readVarint();
    for (let n = 0; n < twice; n++) out.push(readVarint());
    const more = readVarint();
    for (let n = 0; n < more; n++) {
      const id = readVarint();
      readVarint();
      out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

function main() {
  const args = process.argv.slice(2);
  const reviewOnly = args.includes("--review");
  const sourcePath = args.find((a) => !a.startsWith("--")) || DEFAULT_SOURCE;

  if (!fs.existsSync(sourcePath)) {
    console.error(`找不到卡牌数据：${sourcePath}`);
    process.exit(1);
  }

  const cards = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  const cardsById = new Map();
  for (const c of cards) if (c && c.id) cardsById.set(c.id, c);

  const secrets = cards.filter(isSecretCard);

  // 按 cardId 建索引（覆盖所有重印，供 isSecretCard 判定用）
  const byCardId = {};
  // 按职业 + 名字去重后的候选池（优先保留标准印刷当代表）
  const byClass = {};
  const setStats = new Map();

  for (const c of secrets) {
    const isStandard = STANDARD_SETS.has(c.set) ? 1 : 0;
    byCardId[c.id] = [c.name, c.cost, c.cardClass, isStandard];
    setStats.set(c.set, (setStats.get(c.set) || 0) + 1);

    if (!byClass[c.cardClass]) byClass[c.cardClass] = new Map();
    const key = c.name;
    const prev = byClass[c.cardClass].get(key);
    // 同名取标准印刷当代表；都是标准或都不是时保留先出现的
    if (!prev || (isStandard && !prev.isStandard)) {
      byClass[c.cardClass].set(key, {
        name: c.name,
        cost: c.cost,
        cardId: c.id,
        isStandard,
        set: c.set,
      });
    }
  }

  const sortedClass = {};
  for (const cls of Object.keys(byClass).sort()) {
    sortedClass[cls] = [...byClass[cls].values()]
      .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name, "zh-Hans-CN"))
      .map((x) => [x.name, x.cost, x.isStandard, x.cardId]);
  }

  const derived = deriveSetsFromSiteData(DEFAULT_SITE_DATA, cardsById);

  if (reviewOnly) {
    console.log(`卡牌 dump：${sourcePath}`);
    console.log(`带 SECRET 机制的 collectible 法术：${secrets.length} 个\n`);
    console.log("按 set 收录（★ = 在 STANDARD_SETS 里）：");
    for (const [set, n] of [...setStats.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${STANDARD_SETS.has(set) ? "★" : " "} ${set}: ${n}`);
    }
    console.log("\n按职业（同名去重后）：");
    for (const cls of Object.keys(sortedClass)) {
      const list = sortedClass[cls];
      const std = list.filter((x) => x[2] === 1);
      console.log(`  ${cls}: 共 ${list.length} 个，标准 ${std.length} 个`);
      console.log(`    标准：${std.map((x) => `${x[1]}费${x[0]}`).join(", ") || "（无）"}`);
      const wild = list.filter((x) => x[2] === 0);
      if (wild.length) console.log(`    非标准：${wild.map((x) => x[0]).join(", ")}`);
    }
    if (derived) {
      console.log(`\n站点数据反推（模式=${derived.mode}）：${derived.sets.join(", ")}`);
      const missing = derived.sets.filter((s) => !STANDARD_SETS.has(s));
      const extra = [...STANDARD_SETS].filter((s) => !derived.sets.includes(s));
      if (missing.length) console.log(`  ⚠ 站点里出现但 STANDARD_SETS 没有：${missing.join(", ")}`);
      if (extra.length) console.log(`  · STANDARD_SETS 有但站点没用到（正常，可能没人带）：${extra.join(", ")}`);
    } else {
      console.log("\n（读不到站点 payload，跳过 set 反推）");
    }
    return;
  }

  const body = `"use strict";

// 生成物，请勿手改。生成器：scripts/gen-secret-spec.js
// 数据源：兄弟仓库 .preview/cards.latest.json（HearthstoneJSON 全量 dump）
//
// 收录条件：collectible === true && type === "SPELL" && mechanics 含 SECRET。
// 标准与否由生成器的 STANDARD_SETS 决定，运行期零判断（D18）。
// 换版本（赛季轮换）时重跑生成器并核对 --review 输出。

/** cardId -> [名称, 费用, 职业英文, 是否标准(1/0)]，覆盖全部重印。 */
const SECRET_SPEC = ${JSON.stringify(byCardId, null, 0).replace(/\},/g, "},\n  ").replace(/^\{/, "{\n  ").replace(/\}$/, ",\n}")};

/** 职业 -> 同名去重后的候选池，元素 [名称, 费用, 是否标准(1/0), 代表 cardId]。 */
const SECRET_BY_CLASS = ${JSON.stringify(sortedClass, null, 0).replace(/\],\[/g, "],\n      [").replace(/\]\},/g, "]\n  },").replace(/^\{/, "{\n  ").replace(/\}$/, ",\n}")};

function getSecretSpec(cardId) {
  const id = String(cardId || "");
  return id ? SECRET_SPEC[id] || null : null;
}

function isSecretCardId(cardId) {
  return Boolean(getSecretSpec(cardId));
}

function listSecretCandidates(classEnum) {
  const key = String(classEnum || "").toUpperCase();
  return SECRET_BY_CLASS[key] || [];
}

module.exports = {
  SECRET_SPEC,
  SECRET_BY_CLASS,
  getSecretSpec,
  isSecretCardId,
  listSecretCandidates,
};
`;

  fs.writeFileSync(OUTPUT_PATH, body, "utf8");
  const bytes = fs.statSync(OUTPUT_PATH).size;
  console.log(`已写入 ${OUTPUT_PATH}（${(bytes / 1024).toFixed(1)} KB）`);
  console.log(
    `收录 ${Object.keys(byCardId).length} 张（含重印），去重后 ` +
      `${Object.values(sortedClass).reduce((a, b) => a + b.length, 0)} 个，` +
      `其中标准 ${Object.values(sortedClass).reduce(
        (a, b) => a + b.filter((x) => x[2] === 1).length,
        0
      )} 个`
  );
}

if (require.main === module) {
  main();
}

// 规则本身要被测试直接调（和 gen-aoe-spec 一样），所以导出而不是只跑一次。
module.exports = { isSecretCard, STANDARD_SETS };
