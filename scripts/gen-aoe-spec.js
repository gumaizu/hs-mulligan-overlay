#!/usr/bin/env node
"use strict";

/**
 * 从炉石卡牌数据生成 `src/core/aoeSpec.js`。
 *
 * 输入：兄弟仓库 `hearthstone-firestone-scraper/.preview/cards.latest.json`
 *      （HearthstoneJSON 全量 dump，带中文 `text`）。
 * 输出：`src/core/aoeSpec.js`（静态数据，提交进仓库）。
 *
 * 为什么不用站点自带的 `dbf-map`：它的 `isDamage` 字段对「火球术」「寒冰箭」
 * 同样是 true，区分不了单体还是群体。只有卡牌文本能分出这个差别。
 *
 * 用法：
 *   node scripts/gen-aoe-spec.js                 # 用默认路径
 *   node scripts/gen-aoe-spec.js <cards.json>    # 指定 dump
 *   node scripts/gen-aoe-spec.js --review        # 只打印分类清单，不写文件
 *
 * 这个脚本只在开发时手动跑，运行时不依赖它，也不依赖兄弟仓库。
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
const OUTPUT_DIR = path.resolve(__dirname, "..", "src", "core");
const OUTPUT_PATH = path.join(OUTPUT_DIR, "aoeSpec.js");

const TAG_RE = /<[^>]*>/g;
const CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function plainText(text) {
  return String(text || "")
    .replace(TAG_RE, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 判一张卡的某个分句是不是「群体清场」。
 * 返回 `{ scope, kind, damage, hits }` 或 null。
 *
 * 关键取舍：判据是「这句话会不会同时打到多个随从」，不是「这张牌强不强」。
 * 所以「随机对一个敌方随从」不算群体，「随机对两个」才算。
 */
function classifyClause(clause) {
  if (!clause) return null;
  // 打自己人的群体效果不构成对手威胁（塔隆·血魔、升腾、风暴聚合器）
  if (/友方/.test(clause)) return null;
  if (/(你的|你控制)所有/.test(clause)) return null;

  // 十种群体措辞。缺一类就会漏掉整批牌，所以每一类都要写清对应的真实牌名：
  //   massDirect      对所有随从/敌人/角色    —— 烈焰风暴、奉献
  //   massDestroy     消灭…所有…随从          —— 绝命乱斗（「消灭除了该随从外的所有其他随从」）
  //   massRandomSplit 随机分配到所有…         —— 掷弹机器人、邪恶入骨
  //   massRandomMulti 随机对两个/触发 N 次     —— 顺劈斩、星界坠雨
  //   massBounce/Transform/Attack             —— 消失、群体变形、群体狂乱
  //   massStatOne     所有…的生命/攻击变为1    —— 生而平等、萎缩射线（改属性，不是清除）
  //   massChain       向左侧或右侧重复此效果   —— 多米诺效应（单点起手、沿场面扩散）
  //   massCopyFight   召唤所有敌方随从的复制   —— 灵魂之镜（复制我方随从再互撞）
  const massDirect = /对所有[^，。；]*(随从|角色|敌人|敌方)/.test(clause);
  const massDestroy = /消灭[^，。；]*所有[^，。；]*随从/.test(clause);
  const massRandomSplit = /随机分配到所有/.test(clause);
  const massRandomMulti =
    /随机对(两个|三个|多个|两个以上)/.test(clause) ||
    (/随机对/.test(clause) && /(触发|重复)\s*[一二两三四五六七八九十\d]+\s*次|两次/.test(clause));
  const massBounce = /将所有[^，。；]*随从移回/.test(clause);
  const massTransform = /(将所有|使所有)[^，。；]*随从变形/.test(clause);
  const massAttack = /使每个随从随机攻击/.test(clause);
  // 「变为1」必须带否定前瞻，否则「守日者塔林姆」的「变为3」（增益）会被当成威胁。
  const massStatOne = /将所有[^，。；]*随从的[^，。；]*(生命值|攻击力)[^，。；]*变为\s*\$?1(?!\d)/.test(
    clause
  );
  const massChain = /向左侧或右侧重复此效果/.test(clause);
  const massCopyFight = /召唤所有敌方随从的复制/.test(clause);

  if (
    !massDirect &&
    !massDestroy &&
    !massRandomSplit &&
    !massRandomMulti &&
    !massBounce &&
    !massTransform &&
    !massAttack &&
    !massStatOne &&
    !massChain &&
    !massCopyFight
  ) {
    return null;
  }

  let scope;
  if (massChain) {
    // 多米诺效应只沿一条链扩散，报「全场」会把「打 3 个」说成「打全部」。
    scope = "chain";
  } else if (massRandomMulti && /敌方|敌人/.test(clause)) {
    scope = "random_enemy_minions";
  } else if (!massRandomSplit && !/奥秘/.test(clause) && /对所有(?:敌人|敌方角色)造成\s*\$?\d+\s*点\s*伤害/.test(clause)) {
    scope = "enemy_characters";
  } else if (/角色/.test(clause) && !/随从/.test(clause)) {
    scope = "all_characters";
  } else if (/敌方|敌人/.test(clause)) {
    scope = "enemy_minions";
  } else {
    scope = "all_minions";
  }

  let kind = "variable";
  let damage = null;
  const dmg = clause.match(/造成\s*\$?(\d+)\s*点\s*伤害/);
  if (dmg) {
    kind = "damage";
    damage = Number(dmg[1]);
  } else if (/消灭/.test(clause)) {
    kind = "destroy";
  } else if (massStatOne) {
    kind = "stat";
  } else if (massCopyFight) {
    kind = "copy";
  }

  let hits = 1;
  if (/两次/.test(clause)) hits = 2;
  const hitMatch = clause.match(/(?:触发|重复)\s*([一二两三四五六七八九十\d]+)\s*次/);
  if (hitMatch) {
    hits = CN_NUM[hitMatch[1]] || Number(hitMatch[1]) || 1;
  }

  return { scope, kind, damage, hits };
}

function detectTrigger(fullText, type) {
  if (/战吼/.test(fullText)) return "battlecry";
  if (/亡语/.test(fullText)) return "deathrattle";
  if (/在你的回合结束时|在你的回合开始时|回合结束/.test(fullText)) return "end_of_turn";
  if (/暴怒/.test(fullText)) return "frenzy";
  if (String(type || "").toUpperCase() === "SPELL") return "spell";
  return "other";
}

/** 一张卡只要有一个分句命中群体效果，就算群体解牌。 */
function classifyCard(card) {
  const text = plainText(card.text);
  if (!text || !/[\u4e00-\u9fa5]/.test(text)) return null;

  const clauses = text.split(/[。；]/);
  let best = null;
  for (const clause of clauses) {
    const hit = classifyClause(clause);
    if (!hit) continue;
    // 同一张卡多个分句都命中时，保留威胁最大的那个（有伤害 > 消灭 > 变量）
    if (!best || rankOf(hit) > rankOf(best)) best = hit;
  }
  if (!best) return null;

  return {
    cardId: card.id,
    name: card.name,
    cost: Number.isFinite(Number(card.cost)) ? Number(card.cost) : null,
    scope: best.scope,
    kind: best.kind,
    damage: best.damage,
    hits: best.hits,
    trigger: detectTrigger(text, card.type),
  };
}

// 同卡多分句命中时保留威胁最大的那个：有伤害 > 消灭 > 复制 > 变量 > 改属性。
// 改属性排最后，「巴罗夫领主」的「对所有随从造成1点伤害」才不会被「生命值变为1」压掉。
const KIND_RANK = { damage: 3, destroy: 2, copy: 1, variable: 1, stat: 0 };

function rankOf(hit) {
  return (KIND_RANK[hit.kind] ?? 0) * 100 + (hit.damage || 0);
}

function buildSpec(cards) {
  const entries = {};
  let skippedNoText = 0;
  for (const card of cards) {
    if (!card || !card.id) continue;
    if (!card.text) {
      skippedNoText += 1;
      continue;
    }
    const spec = classifyCard(card);
    if (!spec) continue;
    entries[card.id] = spec;
  }
  return { entries, skippedNoText };
}

const SCOPE_LABEL = {
  enemy_minions: "群体",
  enemy_characters: "全体敌人",
  all_minions: "全场",
  all_characters: "全场",
  random_enemy_minions: "随机群",
  chain: "链式",
};

/** 一句话的「效果量」措辞。生成器自检与生成物里的 describeAoe 必须保持一致。 */
function amountLabel(kind, damage) {
  if (kind === "destroy") return "消灭";
  if (kind === "damage") return `${damage}伤`;
  if (kind === "stat") return "改属性";
  if (kind === "copy") return "复制对撞";
  return "变量";
}

const TRIGGER_LABEL = {
  battlecry: "战吼",
  deathrattle: "亡语",
  end_of_turn: "回合末",
  frenzy: "暴怒",
  spell: "法术",
  other: "其他",
};

function describeForReview(spec) {
  const scope = SCOPE_LABEL[spec.scope] || spec.scope;
  const amount = amountLabel(spec.kind, spec.damage);
  const times = spec.hits > 1 ? `×${spec.hits}` : "";
  return `${scope} ${amount}${times} [${TRIGGER_LABEL[spec.trigger] || spec.trigger}]`;
}

function renderShard(label, lines) {
  return `"use strict";\n\n// AUTO-GENERATED SHARD ${label} — 由 scripts/gen-aoe-spec.js 生成，勿手工编辑。\nmodule.exports = {\n${lines.join("\n")}\n};\n`;
}

function renderModules({ entries, sourcePath, totalCards, generatedAt }) {
  const ids = Object.keys(entries).sort();
  const buckets = { A: [], B: [], C: [] };
  for (const id of ids) {
    const e = entries[id];
    const tuple = [e.name, e.cost, e.scope, e.kind, e.damage, e.hits, e.trigger]
      .map((v) => (v === null ? "null" : JSON.stringify(v)))
      .join(",");
    const line = `  ${JSON.stringify(id)}: [${tuple}],`;
    const ch = id.charAt(0).toUpperCase();
    if (ch <= "C") buckets.A.push(line);
    else if (ch <= "O") buckets.B.push(line);
    else buckets.C.push(line);
  }

  const entry = `"use strict";

/**
 * AUTO-GENERATED ENTRY — 请勿手工编辑。
 *
 * 由 \`scripts/gen-aoe-spec.js\` 从 HearthstoneJSON 卡牌 dump 生成。
 * 源文件：${path.basename(sourcePath)}（共 ${totalCards} 张卡）
 * 生成时间：${generatedAt}
 *
 * 数据按首字母域分片在 \`aoeSpecDataA/B/C.js\`（各 <= 16 KB），本文件保留统一查询与导出入口。
 * 每条记录是定长元组：[名称, 费用, 范围, 类型, 伤害, 段数, 触发方式]
 */

const RAW = Object.assign(
  {},
  require("./aoeSpecDataA"),
  require("./aoeSpecDataB"),
  require("./aoeSpecDataC")
);

const FIELDS = ["name", "cost", "scope", "kind", "damage", "hits", "trigger"];

const SCOPE_LABEL = {
  enemy_minions: "群体",
  enemy_characters: "全体敌人",
  all_minions: "全场",
  all_characters: "全场",
  random_enemy_minions: "随机群",
  chain: "链式",
};

function decode(tuple) {
  const out = {};
  for (let i = 0; i < FIELDS.length; i++) out[FIELDS[i]] = tuple[i];
  return out;
}

/** 查一张卡的群体规格；不是群体解牌则返回 null。 */
function getAoeSpec(cardId) {
  if (!cardId) return null;
  const tuple = RAW[String(cardId)];
  return tuple ? decode(tuple) : null;
}

function isAoeCard(cardId) {
  return Boolean(cardId && RAW[String(cardId)]);
}

/** 给界面用的一句话标签，例如「群体 5伤」「全场 消灭」「随机群 2伤×5」。 */
function describeAoe(spec) {
  if (!spec) return "";
  const scope = SCOPE_LABEL[spec.scope] || "";
  const amount =
    spec.kind === "destroy"
      ? "消灭"
      : spec.kind === "damage"
        ? \`\${spec.damage}伤\`
        : spec.kind === "stat"
          ? "改属性"
          : spec.kind === "copy"
            ? "复制对撞"
            : "变量";
  const times = spec.hits > 1 ? \`×\${spec.hits}\` : "";
  return [scope, \`\${amount}\${times}\`].filter(Boolean).join(" ");
}

module.exports = {
  GENERATED_AT: ${JSON.stringify(generatedAt)},
  SOURCE: ${JSON.stringify(path.basename(sourcePath))},
  CARD_COUNT: Object.keys(RAW).length,
  getAoeSpec,
  isAoeCard,
  describeAoe,
};
`;

  return {
    entry,
    shards: [
      { file: "aoeSpecDataA.js", content: renderShard("A (A-C)", buckets.A) },
      { file: "aoeSpecDataB.js", content: renderShard("B (D-O)", buckets.B) },
      { file: "aoeSpecDataC.js", content: renderShard("C (P-Z)", buckets.C) },
    ],
  };
}

function main() {
  const args = process.argv.slice(2);
  const reviewOnly = args.includes("--review");
  const sourcePath = args.find((a) => !a.startsWith("--")) || DEFAULT_SOURCE;

  if (!fs.existsSync(sourcePath)) {
    console.error(`[GEN-AOE] 找不到卡牌数据：${sourcePath}`);
    console.error("[GEN-AOE] 先确认兄弟仓库已拉取卡牌 dump，或用参数指定路径。");
    process.exit(1);
  }

  const cards = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  if (!Array.isArray(cards) || cards.length === 0) {
    console.error("[GEN-AOE] 卡牌数据不是非空数组，拒绝生成空表。");
    process.exit(1);
  }

  const { entries, skippedNoText } = buildSpec(cards);
  const ids = Object.keys(entries);
  if (ids.length === 0) {
    console.error("[GEN-AOE] 分类结果为空，规则或数据源有问题，拒绝写文件。");
    process.exit(1);
  }

  const byScope = {};
  for (const id of ids) {
    const s = entries[id].scope;
    byScope[s] = (byScope[s] || 0) + 1;
  }

  console.log(`[GEN-AOE] 源文件：${sourcePath}`);
  console.log(`[GEN-AOE] 卡牌总数 ${cards.length}，无文本跳过 ${skippedNoText}`);
  console.log(`[GEN-AOE] 命中群体效果 ${ids.length} 张`);
  for (const [scope, n] of Object.entries(byScope).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${scope.padEnd(22)} ${n}`);
  }

  if (reviewOnly) {
    console.log("\n[GEN-AOE] 分类清单：");
    for (const id of ids.sort()) {
      const e = entries[id];
      console.log(`  ${id.padEnd(18)} ${String(e.name).padEnd(14)} ${e.cost}\u8d39 ${describeForReview(e)}`);
    }
    return;
  }

  const generatedAt = new Date().toISOString().slice(0, 10);
  const { entry, shards } = renderModules({
    entries,
    sourcePath,
    totalCards: cards.length,
    generatedAt,
  });
  for (const s of shards) {
    fs.writeFileSync(path.join(OUTPUT_DIR, s.file), s.content, "utf8");
  }
  fs.writeFileSync(OUTPUT_PATH, entry, "utf8");
  console.log(`[GEN-AOE] 已写入 ${OUTPUT_PATH} 与 3 个数据分片（共 ${ids.length} 条）`);
}

if (require.main === module) {
  main();
}

module.exports = { classifyClause, classifyCard, buildSpec, plainText };
