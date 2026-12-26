"use strict";

// 斩杀搜索的「手牌动作池」建模（D42）。
//
// 从 `lethalSearch.js` 拆出来的：搜索树本身（DFS/剪枝/预算）和「手牌怎么变成动作」
// 是两件事，混在一个文件里已经顶到 20KB 红线。
//
// 这里只做一件事：把 `friendlyHand` + `friendlyHeroPower` 翻译成一组
//   { kind, name, cost, ... }
// 动作，伤害数值直接复用 `lethalSolver` 的表，避免两处维护同一份卡牌数据。

const { getCardMetaName, getCardCost, stripCorePrefix } = require("./boardSnapshot");
const { isCoinCardId } = require("./constants");
const {
  DIRECT_DAMAGE_BY_NAME,
  DIRECT_DAMAGE_BY_CARDID,
  HERO_POWER_EFFECTS,
  HERO_POWER_BY_ID,
} = require("./lethalSolver");
const { resolveHeraldState, classifyHeraldCard } = require("./heraldCombat");

// 硬解 / 沉默 / 变形 / 回手：唯一作用就是把墙拿掉。
// 名字匹配为主（`cardIdIndex` 给的中文名），cardId 只补最常见的几张。
const REMOVAL_BY_NAME = {
  变形术: { kind: "transform", defaultCost: 4, label: "变形" },
  妖术: { kind: "transform", defaultCost: 4, label: "变形" },
  沉默: { kind: "silence", defaultCost: 0, label: "沉默" },
  破法者: { kind: "silence", defaultCost: 4, label: "沉默", needsSlot: true },
  铁喙猫头鹰: { kind: "silence", defaultCost: 3, label: "沉默", needsSlot: true },
  刺杀: { kind: "destroy", defaultCost: 5, label: "消灭" },
  斩杀: { kind: "destroy", defaultCost: 1, label: "消灭", damagedOnly: true },
  闷棍: { kind: "bounce", defaultCost: 2, label: "回手" },
};
const REMOVAL_BY_CARDID = {
  CS2_022: "变形术",
  EX1_246: "妖术",
  CS2_233: "刺杀",
  CS2_114: "斩杀",
};

// 加攻 Buff：只影响「某个还能攻击的随从」，够不够斩由搜索自己算。
const BUFF_BY_NAME = {
  力量祝福: { atk: 3, defaultCost: 1 },
  恶魔之火: { atk: 2, defaultCost: 2 },
  狂暴: { atk: 2, defaultCost: 2 },
  冷血: { atk: 2, defaultCost: 1 },
};

// 法强随从：下场后本回合后续法术 +N（对已经算好的伤害不追溯，符合实际规则）。
const SPELL_POWER_BY_NAME = {
  血法师萨尔诺斯: { sp: 1, defaultCost: 2 },
  狗头人地卜师: { sp: 1, defaultCost: 1 },
  血mage萨尔诺斯: { sp: 1, defaultCost: 2 },
};

// AOE：只按「打到所有敌方嘲讽」建模（不折算成打脸）。
// 把 AOE 当单体打脸会凭空造出斩杀，宁可保守。
const AOE_BY_NAME = {
  地狱烈焰: { damage: 3, defaultCost: 4, allCharacters: true },
  横扫: { damage: 1, defaultCost: 3 },
  烈焰风暴: { damage: 4, defaultCost: 7 },
  神圣新星: { damage: 2, defaultCost: 5 },
};

const TEMP_MANA_IDS = new Set(["EX1_169"]);
const TEMP_MANA_NAMES = new Set(["激活"]);

/** 手牌 → 动作池。伤害法术复用 `lethalSolver` 的表，避免两处维护同一份数据。 */
function buildActions(boardState, cardIdIndex, spellPower, cardTextIndex = null) {
  const bs = boardState || {};
  const actions = [];
  const heraldState = resolveHeraldState(bs);
  let seq = 0;
  for (const card of bs.friendlyHand || []) {
    const rawId = String(card.cardId || "").trim();
    const baseId = stripCorePrefix(rawId);
    const name = getCardMetaName(card, cardIdIndex) || rawId;
    const costOf = (fallback) => getCardCost(card, fallback, cardIdIndex);
    const id = `a${seq++}`;

    // 幸运币 / 激活这类 0 费跳费牌：单独建模成 +1 法力，不进伤害池
    if (card.isCoinCard || isCoinCardId(rawId)) {
      actions.push({ id, kind: "tempMana", name: "幸运币", cost: 0 });
      continue;
    }
    if (TEMP_MANA_IDS.has(baseId) || TEMP_MANA_NAMES.has(name)) {
      actions.push({ id, kind: "tempMana", name: name || "激活", cost: 0 });
      continue;
    }

    const removalKey = REMOVAL_BY_CARDID[rawId] || REMOVAL_BY_CARDID[baseId] || (REMOVAL_BY_NAME[name] ? name : null);
    if (removalKey) {
      const spec = REMOVAL_BY_NAME[removalKey];
      actions.push({
        id,
        kind: "removal",
        removal: spec.kind,
        name,
        cost: costOf(spec.defaultCost),
        label: spec.label,
        needsSlot: Boolean(spec.needsSlot),
        damagedOnly: Boolean(spec.damagedOnly),
      });
      continue;
    }

    const aoeKey = AOE_BY_NAME[name];
    if (aoeKey) {
      actions.push({
        id,
        kind: "aoe",
        name,
        cost: costOf(aoeKey.defaultCost),
        damage: aoeKey.damage,
        allCharacters: Boolean(aoeKey.allCharacters),
      });
      continue;
    }

    const spKey = SPELL_POWER_BY_NAME[name];
    if (spKey) {
      actions.push({ id, kind: "spellPower", name, cost: costOf(spKey.defaultCost), sp: spKey.sp });
      continue;
    }

    const buffKey = BUFF_BY_NAME[name];
    if (buffKey) {
      actions.push({ id, kind: "buff", name, cost: costOf(buffKey.defaultCost), atk: buffKey.atk });
      continue;
    }

    const dmgKey = DIRECT_DAMAGE_BY_CARDID[rawId] || DIRECT_DAMAGE_BY_CARDID[baseId] || (DIRECT_DAMAGE_BY_NAME[name] ? name : null);
    if (!dmgKey) {
      if (heraldState.isShamanContext) {
        const heraldInfo = classifyHeraldCard(card, cardIdIndex, cardTextIndex, bs);
        const hCost = costOf(null);
        if (heraldInfo && hCost != null && Number.isFinite(hCost)) {
          actions.push({
            id,
            kind: "herald",
            heraldKind: heraldInfo.kind,
            name,
            cost: hCost,
            atk: heraldState.atkBonus,
            slotCost: heraldInfo.kind === "minion" ? 2 : 1,
          });
        }
      }
      continue;
    }
    const spec = DIRECT_DAMAGE_BY_NAME[dmgKey];
    const baseDamage =
      spec.type === "spell" ? Math.max(0, spec.damage) : Math.max(0, spec.damage);
    actions.push({
      id,
      kind: spec.type === "charge" ? "charge" : spec.type === "hero_buff" ? "heroBuff" : "damage",
      name,
      cost: costOf(spec.defaultCost),
      baseDamage,
      bypassTaunt: Boolean(spec.bypassTaunt),
    });
  }

  // 英雄技能：只认「能直接造成伤害」和「英雄加攻」两类，其他一律不建模
  const hp = bs.friendlyHeroPower;
  if (hp && !hp.exhausted) {
    const rawId = String(hp.cardId || "").trim();
    const baseId = stripCorePrefix(rawId);
    const hpName =
      HERO_POWER_BY_ID[rawId] || HERO_POWER_BY_ID[baseId] || getCardMetaName(hp, cardIdIndex) || "";
    const effect = HERO_POWER_EFFECTS[hpName];
    if (effect && !(effect.kind === "dagger_mastery" && bs.friendlyHero && Number(bs.friendlyHero.atk) > 0)) {
      actions.push({
        id: `hp`,
        kind: effect.kind === "hero_buff" || effect.kind === "dagger_mastery" ? "heroBuff" : "damage",
        name: `技能·${effect.label}`,
        cost: getCardCost(hp, effect.defaultCost, cardIdIndex),
        baseDamage: effect.damage,
        bypassTaunt: effect.kind === "spell_hp",
        isHeroPower: true,
        spellScaling: false,
      });
    }
  }
  return actions;
}


module.exports = { buildActions, SPELL_POWER_BY_NAME };
