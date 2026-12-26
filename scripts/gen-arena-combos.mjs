#!/usr/bin/env node
/**
 * 地下竞技场 11 职业 0 幻觉两卡配合表（18 组确定性硬因果接口）。
 * 用法：node scripts/gen-arena-combos.mjs [--top=100] [--polish]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_PATH = path.join(ROOT, "data", "arena-pool-catalog.json");
const TIER_PATH = path.join(ROOT, "data", "arena-tier-scores.json");
const OUT_PATH = path.join(ROOT, "data", "arena-combos.json");

const CLASSES = [
  "DEATHKNIGHT", "DEMONHUNTER", "DRUID", "HUNTER", "MAGE",
  "PALADIN", "PRIEST", "ROGUE", "SHAMAN", "WARLOCK", "WARRIOR",
];

const mkTribeRx = (zh, extra = "") =>
  new RegExp(`(?:${zh}牌|[一两三]?(?:个|条|只)${zh}|所有${zh}|友方${zh}|你的${zh}|抽[^。]*${zh}|发现[^。]*${zh}${extra ? "|" + extra : ""})`);

const TRIBES = [
  ["DRAGON", "龙", "手牌中有龙"],
  ["MECHANICAL", "机械", "磁力"],
  ["ELEMENTAL", "元素", "使用过元素"],
  ["MURLOC", "鱼人", ""],
  ["PIRATE", "海盗", ""],
  ["BEAST", "野兽", ""],
  ["DEMON", "恶魔", ""],
  ["UNDEAD", "亡灵", "死去[^。]*亡灵"],
  ["TOTEM", "图腾", ""],
  ["NAGA", "纳迦", ""],
  ["DRAENEI", "德莱尼", "下个德莱尼"],
].map(([id, zh, extra]) => [id, zh, mkTribeRx(zh, extra)]);

const SCHOOLS = [
  ["FIRE", "火焰"], ["FROST", "冰霜"], ["ARCANE", "奥术"],
  ["NATURE", "自然"], ["HOLY", "神圣"], ["SHADOW", "暗影"], ["FEL", "邪能"],
].map(([id, zh]) => [id, zh, new RegExp(`${zh}法术`)]);

const clean = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const hasMech = (c, m) => Array.isArray(c.mechanics) && c.mechanics.includes(m);
const hasRace = (c, r) => Array.isArray(c.races) && (c.races.includes(r) || c.races.includes("ALL"));
const isNeutral = (c) => c.cardClass === "NEUTRAL" && (!Array.isArray(c.classes) || c.classes.length === 0);
const inClass = (c, cls) =>
  Array.isArray(c.classes) && c.classes.length > 0 ? c.classes.includes(cls) : c.cardClass === cls || c.cardClass === "NEUTRAL";

function extractTags(card, tier) {
  const t = clean(card.text);
  const cost = Number(card.cost) || 0;
  const score = tier ? Number(tier.score) || 45 : 45;
  const tags = new Set();

  if (/获得[^。，]*残骸|产生[^。，]*残骸/.test(t) || hasMech(card, "REBORN") ||
      (card.cardClass === "DEATHKNIGHT" && /召唤(?:两|三|四|五|六|\d+)个/.test(t))) tags.add("corpse_prod");
  if (/消耗[^。，]*残骸|残骸[^。，]*翻倍|每消耗[^。，]*残骸/.test(t)) tags.add("corpse_spend");

  if (hasMech(card, "DEATHRATTLE") && !/对手[^。]*抽|对你的英雄造成/.test(t)) tags.add("dr_body");
  if (/触发[^。，]*亡语|亡语[^。，]*两次|复活[^。，]*亡语|使[^。，]*亡语[^。，]*触发|赋予[^。，]*复生|使其获得复生/.test(t)) tags.add("dr_trigger");

  if (/获得\d+点护甲|获得双倍的护甲|先获得\d+点护甲/.test(t) && !/在你的英雄获得护甲值后/.test(t)) tags.add("armor_gain");
  if (/每有[^。]*护甲|等同于你的护甲|在你的英雄获得护甲值后|每当你获得护甲|消耗\d+点护甲/.test(t)) tags.add("armor_payoff");

  if (hasMech(card, "SPELLPOWER") || /法术伤害\+\d/.test(t)) tags.add("spell_power");
  if (card.type === "SPELL" && cost <= 4 && /造成\d+点伤害|造成[^。，]*点伤害/.test(t) && !/对你的英雄造成/.test(t)) tags.add("spell_dmg_low");

  if (/空的法力水晶|法力值上限|复原[^。，]*法力水晶|法力值消耗减少\(\d+\)|法力值消耗为\(/.test(t) && !/对手/.test(t)) tags.add("ramp_cheat");
  if (cost >= 7 && score >= 68) tags.add("high_bomb");

  for (const [race, , rx] of TRIBES) {
    if (hasRace(card, race)) tags.add(`race:${race}`);
    if (rx.test(t) && !/消灭一个/.test(t)) tags.add(`race_payoff:${race}`);
  }

  if (hasMech(card, "MAGNETIC")) tags.add("magnetic");
  if (hasRace(card, "MECHANICAL") && card.type === "MINION" && cost <= 5) tags.add("mech_host");

  if (/发掘一个/.test(t)) tags.add("excavate_src");
  if (/发掘过/.test(t)) tags.add("excavate_payoff");

  if (hasMech(card, "FORGE")) tags.add("forge");
  if (/每当你锻造|锻造过|如果你锻造/.test(t)) tags.add("forge_payoff");

  if (card.type === "WEAPON" || /装备一把/.test(t)) tags.add("weapon_src");
  if (/你的武器|武器获得\+|抽一张武器|装备[^。，]*武器时|武器[^。，]*耐久/.test(t)) tags.add("weapon_payoff");

  if ((hasMech(card, "FREEZE") || /冻结一个|冻结所有|冻结随机|冻结攻击目标/.test(t)) && !/这些构造体被冻结/.test(t)) tags.add("freeze_src");
  if (/被冻结的敌|冻结的敌人|冻结的随从|每当你冻结|若目标已被冻结|如果目标已被冻结/.test(t)) tags.add("freeze_payoff");

  if (hasMech(card, "OVERLOAD") || /过载：/.test(t)) tags.add("overload_src");
  if (/过载的法力水晶|解锁[^。，]*过载|每当你过载|若你过载/.test(t)) tags.add("overload_payoff");

  if (/对你的英雄造成\d+点伤害|对你的英雄造成[^。，]*伤害/.test(t)) tags.add("self_dmg");
  if (/你的英雄[^。，]*受到伤害|本回合[^。，]*受到伤害/.test(t)) tags.add("self_dmg_payoff");
  if (/恢复\d+点生命值|恢复所有生命值/.test(t) || hasMech(card, "LIFESTEAL")) tags.add("heal_src");
  if (hasMech(card, "OVERHEAL") || /每当[^。，]*恢复[^。，]*生命值|过量治疗/.test(t)) tags.add("heal_payoff");

  if (hasMech(card, "DISCOVER") || /发现一张|发现一个/.test(t)) tags.add("discover_src");
  if (/每当你发现|你发现的|发现的牌/.test(t)) tags.add("discover_payoff");

  if (hasMech(card, "BATTLECRY") && card.type === "MINION" && score >= 62) tags.add("bc_strong");
  if (/战吼[^。，]*触发两次|一个友方随从移回你的手牌|友方随从移回你的手牌/.test(t)) tags.add("bc_amp");

  if (card.type === "SPELL" && card.spellSchool) tags.add(`school:${card.spellSchool}`);
  for (const [sch, , rx] of SCHOOLS) if (rx.test(t)) tags.add(`school_payoff:${sch}`);
  if (/不同派系|每个派系|施放过一个派系/.test(t)) tags.add("school_multi_payoff");

  if (/召唤(?:两|三|四|五|六|七|\d+)个/.test(t)) tags.add("token_wide");
  if (/使你的所有随从获得\+|所有友方随从获得\+|每有一个友方随从/.test(t)) tags.add("wide_payoff");

  if (/淤泥桶/.test(t)) tags.add("sludge");
  if (/疫病/.test(t)) tags.add("plague");
  if (hasMech(card, "SECRET")) tags.add("secret_src");
  if (/奥秘/.test(t) && !hasMech(card, "SECRET")) tags.add("secret_payoff");
  if (cost <= 1 && card.type !== "HERO") tags.add("cheap_enabler");
  if (hasMech(card, "COMBO")) tags.add("combo_payoff");
  if (/手牌中[^。，]*随从[^。，]*获得\+|手牌中的[^。，]*获得\+/.test(t)) tags.add("handbuff_src");
  if (card.type === "MINION" && cost <= 6 &&
      (hasMech(card, "RUSH") || hasMech(card, "CHARGE") || hasMech(card, "WINDFURY") ||
       hasMech(card, "LIFESTEAL") || /召唤[^。，]*复制/.test(t))) tags.add("handbuff_target");

  return { card, tier, cost, score, tags, pureNeutral: isNeutral(card) };
}

const INTERFACES = [
  ["corpse_loop", 48, (a, b) => a.tags.has("corpse_prod") && b.tags.has("corpse_spend")
    ? `${a.card.name}稳定产残骸，供${b.card.name}消耗触发高额收益` : null],
  ["deathrattle_trigger", 48, (a, b) => a.tags.has("dr_body") && b.tags.has("dr_trigger") && a.score >= 55
    ? `${a.card.name}带高价值亡语，${b.card.name}可额外触发或复生放大收益` : null],
  ["armor_payoff", 50, (a, b) => a.tags.has("armor_gain") && b.tags.has("armor_payoff")
    ? `${a.card.name}提供护甲，直接转化${b.card.name}的护甲收益` : null],
  ["spell_power_burst", 44, (a, b) => a.tags.has("spell_power") && b.tags.has("spell_dmg_low") && a.cost + b.cost <= 8
    ? `${a.card.name}加法伤，放大${b.card.name}的低费解场/直伤` : null],
  ["ramp_to_bomb", 41, (a, b) => a.tags.has("ramp_cheat") && b.tags.has("high_bomb") && a.cost < b.cost
    ? `${a.card.name}跳费/减费，提前打出高分核心${b.card.name}` : null],
  ["tribe_synergy", 45, (a, b) => {
    for (const [r, zh] of TRIBES) {
      if (a.tags.has(`race:${r}`) && b.tags.has(`race_payoff:${r}`) && a.cost <= 6) {
        return `${a.card.name}为${zh}随从，直接触发${b.card.name}的${zh}联动`;
      }
    }
    return null;
  }],
  ["magnetic_mech", 46, (a, b) => a.tags.has("magnetic") && b.tags.has("mech_host")
    ? `${a.card.name}磁力贴合${b.card.name}，当回合直冲抢节奏` : null],
  ["excavate_chain", 46, (a, b) => {
    if (a.tags.has("excavate_src") && b.tags.has("excavate_payoff")) return `${a.card.name}叠发掘进度，激活${b.card.name}的发掘回报`;
    if (a.tags.has("excavate_src") && b.tags.has("excavate_src") && a.card.id < b.card.id) return `${a.card.name}与${b.card.name}叠发掘进度，加速拿高阶宝藏`;
    return null;
  }],
  ["forge_synergy", 45, (a, b) => a.tags.has("forge") && b.tags.has("forge_payoff")
    ? `${a.card.name}完成锻造，激活${b.card.name}的锻造回报` : null],
  ["weapon_synergy", 46, (a, b) => a.tags.has("weapon_src") && b.tags.has("weapon_payoff")
    ? `${a.card.name}提供武器，配合${b.card.name}强化或检索武器` : null],
  ["freeze_payoff", 45, (a, b) => a.tags.has("freeze_src") && b.tags.has("freeze_payoff")
    ? `${a.card.name}冻结目标，稳定触发${b.card.name}的冻结收益` : null],
  ["overload_synergy", 46, (a, b) => a.tags.has("overload_src") && b.tags.has("overload_payoff")
    ? `${a.card.name}带过载，配合${b.card.name}解锁或转化过载收益` : null],
  ["self_damage_heal", 45, (a, b) => {
    if (a.tags.has("self_dmg") && b.tags.has("self_dmg_payoff")) return `${a.card.name}主动掉血，触发${b.card.name}的受伤收益`;
    if (a.tags.has("heal_src") && b.tags.has("heal_payoff")) return `${a.card.name}提供回复，触发${b.card.name}的治疗/过量治疗`;
    return null;
  }],
  ["discover_engine", 45, (a, b) => a.tags.has("discover_src") && b.tags.has("discover_payoff")
    ? `${a.card.name}触发发现，联动${b.card.name}滚雪球赚资源` : null],
  ["battlecry_bounce", 46, (a, b) => a.tags.has("bc_strong") && b.tags.has("bc_amp") && a.cost <= 7
    ? `${b.card.name}回手或双倍触发${a.card.name}的强力战吼` : null],
  ["spell_school_chain", 44, (a, b) => {
    for (const [sch, zh] of SCHOOLS) {
      if (a.tags.has(`school:${sch}`) && b.tags.has(`school_payoff:${sch}`)) return `${a.card.name}为${zh}法术，直接配合${b.card.name}`;
    }
    if (a.card.type === "SPELL" && a.card.spellSchool && a.cost <= 3 && b.tags.has("school_multi_payoff")) {
      return `${a.card.name}低费补法术派系，加速叠高${b.card.name}收益`;
    }
    return null;
  }],
  ["token_buff_wide", 44, (a, b) => a.tags.has("token_wide") && b.tags.has("wide_payoff")
    ? `${a.card.name}单卡铺多频场面，${b.card.name}群体放大收益` : null],
  ["archetype_package", 47, (a, b) => {
    if (a.tags.has("sludge") && b.tags.has("sludge") && a.card.id < b.card.id) return `${a.card.name}与${b.card.name}同属淤泥桶体系，联动直伤/清场`;
    if (a.tags.has("plague") && b.tags.has("plague") && a.card.id < b.card.id) return `${a.card.name}与${b.card.name}叠加疫病洗牌与触发效率`;
    if (a.tags.has("secret_src") && b.tags.has("secret_payoff")) return `${a.card.name}挂奥秘，直接激活${b.card.name}的奥秘联动`;
    if (a.tags.has("cheap_enabler") && b.tags.has("combo_payoff") && a.score >= 58 && b.score >= 58) return `${a.card.name}低费起手，轻松触发${b.card.name}连击效果`;
    if (a.tags.has("handbuff_src") && b.tags.has("handbuff_target") && b.score >= 58) return `${a.card.name}手牌增益，${b.card.name}凭词条/复制高效变现身材`;
    return null;
  }],
];

function buildClassCombos(cls, entries, topN) {
  const usable = entries.filter((e) => inClass(e.card, cls) && e.tier && e.score >= 40);
  const map = new Map();
  for (let i = 0; i < usable.length; i++) {
    const a = usable[i];
    for (let j = 0; j < usable.length; j++) {
      if (i === j) continue;
      const b = usable[j];
      const key = a.card.id < b.card.id ? `${a.card.id}|${b.card.id}` : `${b.card.id}|${a.card.id}`;
      for (const [rule, weight, fn] of INTERFACES) {
        const reason = fn(a, b);
        if (!reason) continue;
        const clsBonus = (!a.pureNeutral && !b.pureNeutral) ? 5 : (!a.pureNeutral || !b.pureNeutral) ? 2.5 : 0;
        const rawScore = weight + 0.42 * ((a.score + b.score) / 2) + clsBonus;
        const prev = map.get(key);
        if (!prev) {
          map.set(key, {
            a: a.card.id, b: b.card.id, nameA: a.card.name, nameB: b.card.name,
            scoreA: a.score, scoreB: b.score, bestWeight: weight, rawScore,
            rule, rules: [rule], reason,
          });
        } else if (!prev.rules.includes(rule)) {
          prev.rules.push(rule);
          if (weight > prev.bestWeight) {
            Object.assign(prev, {
              bestWeight: weight, rule, reason,
              a: a.card.id, b: b.card.id, nameA: a.card.name, nameB: b.card.name,
              scoreA: a.score, scoreB: b.score,
            });
          }
          prev.rawScore = Math.max(prev.rawScore, rawScore) + Math.min(8, (prev.rules.length - 1) * 3.5);
        }
      }
    }
  }
  const all = [...map.values()]
    .map((p) => ({
      a: p.a, b: p.b, nameA: p.nameA, nameB: p.nameB,
      scoreA: p.scoreA, scoreB: p.scoreB,
      comboScore: Math.min(100, Math.round(p.rawScore * 10) / 10),
      rule: p.rule, rules: p.rules, reason: p.reason,
    }))
    .sort((x, y) => y.comboScore - x.comboScore || (y.scoreA + y.scoreB) - (x.scoreA + x.scoreB));

  const cardUse = new Map(), ruleUse = new Map(), picked = [], pickedKeys = new Set();
  for (const [maxCard, maxRule] of [[8, 32], [12, 48]]) {
    for (const p of all) {
      if (picked.length >= topN) break;
      const pk = `${p.a}|${p.b}`;
      if (pickedKeys.has(pk)) continue;
      if ((cardUse.get(p.a) || 0) >= maxCard || (cardUse.get(p.b) || 0) >= maxCard || (ruleUse.get(p.rule) || 0) >= maxRule) continue;
      pickedKeys.add(pk);
      cardUse.set(p.a, (cardUse.get(p.a) || 0) + 1);
      cardUse.set(p.b, (cardUse.get(p.b) || 0) + 1);
      ruleUse.set(p.rule, (ruleUse.get(p.rule) || 0) + 1);
      picked.push(p);
    }
  }
  return { totalCandidates: all.length, picked };
}

function buildByCard(pairs) {
  const byCard = {};
  const add = (id, partner, partnerName, p) => {
    (byCard[id] ||= []).push({ partner, partnerName, comboScore: p.comboScore, rule: p.rule, reason: p.reason });
  };
  for (const p of pairs) { add(p.a, p.b, p.nameB, p); add(p.b, p.a, p.nameA, p); }
  return byCard;
}

function loadGeminiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const envPath = path.join(ROOT, ".env.local");
  if (!fs.existsSync(envPath)) return "";
  const m = fs.readFileSync(envPath, "utf8").match(/^GEMINI_API_KEY=(.+)$/m);
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
}

async function polishTopCombos(classesMap, poolById, limit = 20) {
  const key = loadGeminiKey();
  if (!key) { console.warn("[polish] 未检测到 GEMINI_API_KEY，跳过润色。"); return false; }
  const model = process.env.GEMINI_POLISH_MODEL || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
  for (const cls of CLASSES) {
    const slice = (classesMap[cls] || []).slice(0, limit);
    if (!slice.length) continue;
    const items = slice.map((p, i) => ({
      i, a: p.nameA, textA: clean(poolById[p.a]?.text),
      b: p.nameB, textB: clean(poolById[p.b]?.text), draft: p.reason,
    }));
    const prompt = `严格只依据 textA/textB，把 draft 润色为 18 字内中文配合口诀，严禁编造牌面未写效果。只返回 JSON 数组 [{"i":0,"reason":"..."}]。\n${JSON.stringify(items)}`;
    const res = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1 } }),
    });
    if (!res.ok) continue;
    const raw = (await res.json())?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) continue;
    try {
      for (const r of JSON.parse(m[0])) {
        if (slice[r.i] && typeof r.reason === "string" && r.reason.trim()) slice[r.i].reason = r.reason.trim().slice(0, 40);
      }
    } catch { /* skip */ }
  }
  return true;
}

async function main() {
  const argv = process.argv.slice(2);
  const topArg = argv.find((a) => a.startsWith("--top="));
  const topN = Math.max(10, Math.min(200, Number(topArg ? topArg.split("=")[1] : 100) || 100));
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  const tierData = JSON.parse(fs.readFileSync(TIER_PATH, "utf8"));
  const poolArr = Object.values(catalog.pool || {}).filter((c) => c && c.collectible !== false);
  const poolById = Object.fromEntries(poolArr.map((c) => [c.id, c]));
  const tierCards = tierData.cards || {};
  const entries = poolArr.map((c) => extractTags(c, tierCards[c.id] || null));

  const classesOut = {}, byCardOut = {}, candidateCounts = {}, uniqueCards = new Set();
  let totalPairs = 0;
  for (const cls of CLASSES) {
    const { totalCandidates, picked } = buildClassCombos(cls, entries, topN);
    classesOut[cls] = picked;
    candidateCounts[cls] = totalCandidates;
    totalPairs += picked.length;
    for (const p of picked) { uniqueCards.add(p.a); uniqueCards.add(p.b); }
  }

  const polished = argv.includes("--polish") ? await polishTopCombos(classesOut, poolById, 20) : false;
  for (const cls of CLASSES) byCardOut[cls] = buildByCard(classesOut[cls]);

  const output = {
    _meta: {
      mode: catalog._meta?.mode || "arena-underground",
      generatedAt: new Date().toISOString(),
      poolGeneratedAt: catalog._meta?.generatedAt || null,
      tierGeneratedAt: tierData._meta?.generatedAt || null,
      interfaces: INTERFACES.length,
      topNPerClass: topN,
      polished,
      counts: { classes: CLASSES.length, totalPairs, uniqueCards: uniqueCards.size, candidatesByClass: candidateCounts },
    },
    classes: classesOut,
    byCard: byCardOut,
  };

  fs.writeFileSync(OUT_PATH, JSON.stringify(output), "utf8");
  console.log(`[gen-arena-combos] OK: ${CLASSES.length} classes, ${totalPairs} pairs (${uniqueCards.size} unique cards) -> data/arena-combos.json`);
  for (const cls of CLASSES) {
    const t = classesOut[cls][0];
    console.log(`  ${cls.padEnd(11)} picked=${String(classesOut[cls].length).padStart(3)} / cand=${String(candidateCounts[cls]).padStart(4)} | #1 ${t ? `${t.nameA}+${t.nameB} (${t.comboScore}, ${t.rule})` : "-"}`);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
