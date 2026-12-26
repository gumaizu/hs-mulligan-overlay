"use strict";

const {
  stripCorePrefix,
  getCardMetaName,
  getCardCost,
  unitDisplayName,
} = require("./boardSnapshot");
const {
  resolveHeraldState,
  classifyHeraldCard,
  pickHeraldMinionTarget,
  findRightmostMinion,
  formatHeraldStep,
} = require("./heraldCombat");

const MAX_TAUNT_NODES = 4000;

const HERO_POWER_EFFECTS = {
  稳固射击: { kind: "spell_hp", damage: 2, defaultCost: 2, label: "稳固射击" },
  弩炮射击: { kind: "spell_hp", damage: 3, defaultCost: 2, label: "弩炮射击" },
  火焰冲击: { kind: "spell_hp", damage: 1, defaultCost: 2, label: "火焰冲击" },
  二级火焰冲击: { kind: "spell_hp", damage: 2, defaultCost: 2, label: "二级火焰冲击" },
  心灵尖刺: { kind: "spell_hp", damage: 2, defaultCost: 2, label: "心灵尖刺" },
  心灵碎裂: { kind: "spell_hp", damage: 3, defaultCost: 2, label: "心灵碎裂" },
  恶魔之爪: { kind: "hero_buff", damage: 1, defaultCost: 1, label: "恶魔之爪" },
  恶魔之咬: { kind: "hero_buff", damage: 2, defaultCost: 1, label: "恶魔之咬" },
  变形: { kind: "hero_buff", damage: 1, defaultCost: 2, label: "变形" },
  恐熊变形: { kind: "hero_buff", damage: 2, defaultCost: 2, label: "恐熊变形" },
  匕首精通: { kind: "dagger_mastery", damage: 1, defaultCost: 2, label: "匕首精通" },
};

const HERO_POWER_BY_ID = {
  HERO_05bp: "稳固射击",
  DS1h_292: "稳固射击",
  HERO_05bp2: "弩炮射击",
  AT_132_HUNTER: "弩炮射击",
  HERO_08bp: "火焰冲击",
  HERO_08fbp: "火焰冲击",
  CS2_034: "火焰冲击",
  HERO_08bp2: "二级火焰冲击",
  AT_132_MAGE: "二级火焰冲击",
  EX1_625t: "心灵尖刺",
  HERO_09bp: "心灵尖刺",
  EX1_625t2: "心灵碎裂",
  HERO_10bp: "恶魔之爪",
  HERO_10bp2: "恶魔之咬",
  HERO_06bp: "变形",
  CS2_017: "变形",
  HERO_06bp2: "恐熊变形",
  HERO_03bp: "匕首精通",
  CS2_083b: "匕首精通",
};

const DIRECT_DAMAGE_BY_NAME = {
  火球术: { type: "spell", damage: 6, bypassTaunt: true, defaultCost: 4 },
  炎爆术: { type: "spell", damage: 10, bypassTaunt: true, defaultCost: 10 },
  寒冰箭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  奥术箭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  杀戮命令: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 3 },
  快速射击: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  奥术射击: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 1 },
  心灵震爆: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 2 },
  灵魂之火: { type: "spell", damage: 4, bypassTaunt: true, defaultCost: 1 },
  暗色炸弹: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 2 },
  熔岩爆裂: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 3 },
  闪电箭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 1 },
  影袭: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 1 },
  刺骨: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 2 },
  致死打击: { type: "spell", damage: 4, bypassTaunt: true, defaultCost: 4 },
  月火术: { type: "spell", damage: 1, bypassTaunt: true, defaultCost: 0 },
  活体根须: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 1 },
  星火术: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 6 },
  横扫: { type: "spell", damage: 4, bypassTaunt: true, defaultCost: 3 },
  地狱烈焰: { type: "spell", damage: 3, bypassTaunt: true, defaultCost: 4 },
  烈焰喷涌: { type: "spell", damage: 2, bypassTaunt: true, defaultCost: 1 },
  神圣之火: { type: "spell", damage: 5, bypassTaunt: true, defaultCost: 6 },

  英勇打击: { type: "hero_buff", damage: 4, bypassTaunt: false, defaultCost: 2 },
  爪击: { type: "hero_buff", damage: 2, bypassTaunt: false, defaultCost: 1 },
  撕咬: { type: "hero_buff", damage: 4, bypassTaunt: false, defaultCost: 4 },
  双刃斩击: { type: "hero_buff", damage: 2, bypassTaunt: false, defaultCost: 1 },

  火车王里诺艾: { type: "charge", damage: 6, bypassTaunt: false, defaultCost: 5 },
  狼骑兵: { type: "charge", damage: 3, bypassTaunt: false, defaultCost: 3 },
  银色骑手: { type: "charge", damage: 2, bypassTaunt: false, defaultCost: 3 },
  鲁莽火箭兵: { type: "charge", damage: 5, bypassTaunt: false, defaultCost: 6 },
  奥术傀儡: { type: "charge", damage: 4, bypassTaunt: false, defaultCost: 3 },
  蓝鳃战士: { type: "charge", damage: 2, bypassTaunt: false, defaultCost: 2 },
  石牙野猪: { type: "charge", damage: 1, bypassTaunt: false, defaultCost: 1 },
  库卡隆精英卫士: { type: "charge", damage: 4, bypassTaunt: false, defaultCost: 4 },
  毁灭守卫: { type: "charge", damage: 5, bypassTaunt: false, defaultCost: 5 },
  暴风城骑士: { type: "charge", damage: 2, bypassTaunt: false, defaultCost: 4 },
};

const DIRECT_DAMAGE_BY_CARDID = {
  CS2_029: "火球术",
  CS2_062: "地狱烈焰",
  CS2_024: "寒冰箭",
  CS2_012: "横扫",
  EX1_241: "熔岩爆裂",
  EX1_238: "闪电箭",
  EX1_308: "灵魂之火",
  DS1_184: "奥术射击",
  EX1_539: "杀戮命令",
  CS2_075: "影袭",
  EX1_124: "刺骨",
  DS1_233: "心灵震爆",
  CS2_008: "月火术",
  EX1_116: "火车王里诺艾",
  CS2_124: "狼骑兵",
  CS2_173: "蓝鳃战士",
  CS2_171: "石牙野猪",
  CS2_213: "鲁莽火箭兵",
  NEW1_011: "库卡隆精英卫士",
  EX1_310: "毁灭守卫",
  EX1_137: "暴风城骑士",
};

function ntAtkKillsHero(heroUnit, tauntUnit) {
  const atk = Number(tauntUnit && tauntUnit.atk) || 0;
  return atk > 0 && (Number(heroUnit && heroUnit.hp) || 0) <= atk;
}

function canHeroGainAttackAndHitFace(hero) {
  if (!hero || hero.dormant || hero.frozen || hero.cantAttack || hero.cantAttackHeroes) {
    return 0;
  }
  if (hero.exhausted && !(hero.numAttacksThisTurn > 0)) return 0;
  const maxAttacks =
    hero.megaWindfury || hero.windfury >= 3 ? 4 : hero.windfury >= 1 ? 2 : 1;
  return Math.max(0, maxAttacks - (Number(hero.numAttacksThisTurn) || 0));
}

/**
 * Branch-and-bound search for clearing enemy taunts while maximizing remaining
 * face damage. Handles Divine Shield, Poisonous, and Reborn taunts.
 */
function solveTauntClear(attackers, taunts) {
  const faceUpperAll = (list) => {
    let total = 0;
    for (const a of list) {
      if (a.canHitFace && a.rem > 0) total += a.atk * a.rem;
    }
    return total;
  };

  if (taunts.length === 0) {
    return {
      cleared: true,
      faceDamage: faceUpperAll(attackers),
      tradeSteps: [],
      remainingAttackers: attackers.map((a) => ({ ...a })),
    };
  }

  let bestFace = -1;
  let bestSteps = [];
  let bestRemaining = null;
  let nodes = 0;

  const initA = attackers.map((a) => ({ ...a }));
  const initT = taunts.map((t) => ({ ...t }));

  function dfs(aState, tState, steps) {
    if (++nodes > MAX_TAUNT_NODES) return;

    const targetIdx = tState.findIndex((t) => t.hp > 0);
    if (targetIdx === -1) {
      const faceDmg = faceUpperAll(aState);
      if (
        faceDmg > bestFace ||
        (faceDmg === bestFace && steps.length < bestSteps.length)
      ) {
        bestFace = faceDmg;
        bestSteps = [...steps];
        bestRemaining = aState.map((a) => ({ ...a }));
      }
      return;
    }

    const upper = faceUpperAll(aState);
    if (upper <= bestFace) return;

    const target = tState[targetIdx];
    const seen = new Set();
    const candidates = [];

    for (let i = 0; i < aState.length; i++) {
      const a = aState[i];
      if (a.rem <= 0 || a.atk <= 0) continue;
      if (a.isHero && !a.shield && ntAtkKillsHero(a, target)) continue;
      const sig = `${a.isHero ? 1 : 0}:${a.atk}:${a.hp}:${a.shield ? 1 : 0}:${a.poisonous ? 1 : 0}:${a.rem}:${a.canHitFace ? 1 : 0}:${a.isRightmost ? 1 : 0}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      candidates.push(i);
    }

    candidates.sort((ia, ib) => {
      const a = aState[ia];
      const b = aState[ib];
      if (a.canHitFace !== b.canHitFace) return a.canHitFace ? 1 : -1;
      if (Boolean(a.isRightmost) !== Boolean(b.isRightmost)) return a.isRightmost ? 1 : -1;
      if (target.shield) return a.atk - b.atk;
      const aKills = a.atk >= target.hp || Boolean(a.poisonous);
      const bKills = b.atk >= target.hp || Boolean(b.poisonous);
      if (aKills !== bKills) return aKills ? -1 : 1;
      if (aKills) return a.atk - b.atk;
      return b.atk - a.atk;
    });

    for (const idx of candidates) {
      const nextA = aState.map((x) => ({ ...x }));
      const nextT = tState.map((x) => ({ ...x }));
      const na = nextA[idx];
      const nt = nextT[targetIdx];

      let actionDesc;
      if (nt.shield) {
        nt.shield = false;
        actionDesc = `${unitDisplayName(na)} 破 ${unitDisplayName(nt, "嘲讽")}(圣盾)`;
      } else if (na.poisonous) {
        nt.hp = 0;
        actionDesc = `${unitDisplayName(na)} 剧毒撞 ${unitDisplayName(nt, "嘲讽")}(击杀)`;
      } else {
        nt.hp -= na.atk;
        actionDesc = `${unitDisplayName(na)} 撞 ${unitDisplayName(nt, "嘲讽")}${nt.hp <= 0 ? "(击杀)" : ""}`;
      }

      if (nt.hp <= 0 && nt.reborn) {
        nt.hp = 1;
        nt.shield = false;
        nt.reborn = false;
      }

      na.rem -= 1;
      if (na.isHero && nt.atk > 0 && !na.shield) {
        na.hp -= nt.atk;
        if (na.hp <= 0) continue;
      } else if (!na.isHero && nt.atk > 0) {
        if (na.shield) {
          na.shield = false;
        } else {
          na.hp -= nt.atk;
          if (nt.poisonous || na.hp <= 0) {
            na.hp = 0;
            na.rem = 0;
          }
        }
      }

      steps.push(actionDesc);
      dfs(nextA, nextT, steps);
      steps.pop();
    }
  }

  dfs(initA, initT, []);

  if (bestFace < 0) {
    return {
      cleared: false,
      faceDamage: 0,
      tradeSteps: [],
      remainingAttackers: [],
    };
  }

  return {
    cleared: true,
    faceDamage: bestFace,
    tradeSteps: bestSteps,
    remainingAttackers: bestRemaining || [],
  };
}

function resolveHeroPowerAction(hp, friendlyHero, cardIdIndex) {
  if (!hp || hp.exhausted) return null;
  const rawId = String(hp.cardId || "").trim();
  const baseId = stripCorePrefix(rawId);
  const nameFromMap =
    HERO_POWER_BY_ID[rawId] ||
    HERO_POWER_BY_ID[baseId] ||
    getCardMetaName(hp, cardIdIndex);
  const effect = HERO_POWER_EFFECTS[nameFromMap];
  if (!effect) return null;

  const cost = getCardCost(hp, effect.defaultCost, cardIdIndex);
  if (effect.kind === "dagger_mastery") {
    if (friendlyHero && friendlyHero.atk > 0) return null;
    return {
      kind: "hero_buff",
      name: `技能·${effect.label}`,
      cost,
      damage: effect.damage,
      bypassTaunt: false,
      needsBoardSlot: false,
      spellScaling: false,
    };
  }
  return {
    kind: effect.kind,
    name: `技能·${effect.label}`,
    cost,
    damage: effect.damage,
    bypassTaunt: effect.kind === "spell_hp",
    needsBoardSlot: false,
    spellScaling: false,
  };
}

function collectHandActions(friendlyHand, cardIdIndex, spellPower, opts = {}) {
  const actions = [];
  const bs = opts && opts.boardState ? opts.boardState : null;
  const remAttackers = Array.isArray(opts && opts.remainingAttackers) ? opts.remainingAttackers : [];
  const heraldState = bs ? resolveHeraldState(bs) : null;
  const minionTarget = bs ? pickHeraldMinionTarget(remAttackers) : null;
  const rightMinion = bs ? findRightmostMinion(bs.friendlyMinions, bs.friendlyLocations) : null;
  const spellTarget = rightMinion
    ? remAttackers.find((a) => !a.isHero && a.id === rightMinion.id && a.canHitFace && a.rem > 0)
    : null;

  for (const card of friendlyHand || []) {
    const rawId = String(card.cardId || "").trim();
    const baseId = stripCorePrefix(rawId);
    const metaName = getCardMetaName(card, cardIdIndex);
    const keyName =
      DIRECT_DAMAGE_BY_CARDID[rawId] ||
      DIRECT_DAMAGE_BY_CARDID[baseId] ||
      (DIRECT_DAMAGE_BY_NAME[metaName] ? metaName : null);
    if (!keyName) {
      if (bs && heraldState && heraldState.isShamanContext) {
        const hInfo = classifyHeraldCard(card, cardIdIndex, opts.cardTextIndex || null, bs);
        const hCost = getCardCost(card, null, cardIdIndex);
        if (hInfo && hCost != null && Number.isFinite(hCost)) {
          const target = hInfo.kind === "spell" ? spellTarget : minionTarget;
          if (target) {
            const cardName = metaName || card.name || rawId || "兆示牌";
            const swings = Math.max(1, Number(target.rem) || 1);
            actions.push({
              id: card.id,
              kind: "herald_buff",
              heraldKind: hInfo.kind,
              name: cardName,
              cost: hCost,
              damage: heraldState.atkBonus * swings,
              bypassTaunt: false,
              needsBoardSlot: true,
              slotCost: hInfo.kind === "minion" ? 2 : 1,
              atkBonus: heraldState.atkBonus,
              targetName: target.name,
              stepText: formatHeraldStep(cardName, hInfo.kind, target.name, heraldState.atkBonus),
            });
          }
        }
      }
      continue;
    }

    const spec = DIRECT_DAMAGE_BY_NAME[keyName];
    if (!spec) continue;
    const cost = getCardCost(card, spec.defaultCost, cardIdIndex);
    const dmg =
      spec.type === "spell" ? spec.damage + Math.max(0, spellPower || 0) : spec.damage;
    if (keyName === "地狱烈焰" && bs && bs.friendlyHero && !bs.friendlyHero.immune) {
      const heroBaseHp = bs.friendlyHero.health != null ? Number(bs.friendlyHero.health) : 30;
      const myEffHp =
        Math.max(0, heroBaseHp - (Number(bs.friendlyHero.damage) || 0)) +
        Math.max(0, Number(bs.friendlyHero.armor) || 0);
      if (myEffHp <= dmg) continue;
    }

    actions.push({
      kind: spec.type,
      name: metaName || keyName,
      cost,
      damage: dmg,
      bypassTaunt: spec.bypassTaunt,
      needsBoardSlot: spec.type === "charge",
    });
  }
  return actions;
}

function optimizeSpendableDamage(actions, { manaBudget, freeBoardSlots, heroFaceSwings }) {
  const slotOf = (a) => (a.slotCost != null ? a.slotCost : a.needsBoardSlot ? 1 : 0);
  const usable = actions.filter((a) => {
    if (a.cost > manaBudget) return false;
    if (a.kind === "hero_buff" && heroFaceSwings <= 0) return false;
    if (slotOf(a) > freeBoardSlots) return false;
    return true;
  });

  const gainOf = (a) => (a.kind === "hero_buff" ? a.damage * Math.max(1, heroFaceSwings) : a.damage);
  const items = usable
    .slice()
    .sort((a, b) => gainOf(b) - gainOf(a) || a.cost - b.cost)
    .slice(0, 12);
  let bestDmg = 0;
  let bestSpent = 0;
  let bestChosen = [];

  function dfs(idx, remMana, remSlots, spellHeraldUsed, curDmg, curSpent, chosen) {
    if (
      curDmg > bestDmg ||
      (curDmg === bestDmg &&
        (chosen.length < bestChosen.length ||
          (chosen.length === bestChosen.length && curSpent < bestSpent)))
    ) {
      bestDmg = curDmg;
      bestSpent = curSpent;
      bestChosen = [...chosen];
    }
    if (idx >= items.length) return;

    let remMax = curDmg;
    for (let j = idx; j < items.length; j++) {
      remMax +=
        items[j].kind === "hero_buff"
          ? items[j].damage * Math.max(1, heroFaceSwings)
          : items[j].damage;
    }
    if (remMax < bestDmg) return;

    const item = items[idx];
    const slotCost = slotOf(item);
    const blockedSpellHerald = item.kind === "herald_buff" && item.heraldKind === "spell" && spellHeraldUsed;
    if (!blockedSpellHerald && item.cost <= remMana && slotCost <= remSlots) {
      const gain =
        item.kind === "hero_buff"
          ? item.damage * Math.max(1, heroFaceSwings)
          : item.damage;
      chosen.push({ ...item, effectiveDamage: gain });
      dfs(
        idx + 1,
        remMana - item.cost,
        remSlots - slotCost,
        spellHeraldUsed || (item.kind === "herald_buff" && item.heraldKind === "spell"),
        curDmg + gain,
        curSpent + item.cost,
        chosen
      );
      chosen.pop();
    }
    dfs(idx + 1, remMana, remSlots, spellHeraldUsed, curDmg, curSpent, chosen);
  }

  dfs(0, manaBudget, freeBoardSlots, false, 0, 0, []);
  return { damage: bestDmg, spentMana: bestSpent, chosen: bestChosen };
}

/**
 * D42：复杂过墙顺序的有界 DFS。实现在 `lethalSearch.js`，
 * 这里用延迟 require 保持「lethalSearch → lethalSolver（取伤害表）」单向依赖。
 */
function searchLethal(boardState, opts) {
  return require("./lethalSearch").searchLethal(boardState, opts);
}

module.exports = {
  HERO_POWER_EFFECTS,
  HERO_POWER_BY_ID,
  DIRECT_DAMAGE_BY_NAME,
  DIRECT_DAMAGE_BY_CARDID,
  canHeroGainAttackAndHitFace,
  solveTauntClear,
  resolveHeroPowerAction,
  collectHandActions,
  optimizeSpendableDamage,
  searchLethal,
};
