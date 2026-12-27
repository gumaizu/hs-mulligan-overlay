const { isCoinCardId, classifyQuestCard, normalizeCardId } = require("./constants");
const { lookupTokenFallback, inferRevealedZeroCost } = require("./tokenCardFallback");
const { isHandCardLockedByOptions, canMinionHitFaceByOptions } = require("./debugOptionsParser");

function lookupCardMetaById(rawId, cardIdIndex) {
  const id = String(rawId || "").trim();
  if (!id) return null;
  if (cardIdIndex && typeof cardIdIndex.get === "function") {
    const hit = cardIdIndex.get(id) || cardIdIndex.get(normalizeCardId(id));
    if (hit) return hit;
  }
  return lookupTokenFallback(id);
}

function stripCorePrefix(cardId) {
  return String(cardId || "")
    .replace(/^CORE_/, "")
    .replace(/_202\d$/, "");
}

function getCardMetaName(card, cardIdIndex) {
  if (card && card.entityName) return String(card.entityName).trim();
  const meta = lookupCardMetaById(card && card.cardId, cardIdIndex);
  if (meta && meta.name) return String(meta.name).trim();
  return "";
}

function getCardCost(card, defaultCost = null, cardIdIndex = null) {
  if (card && card.cost != null && Number.isFinite(Number(card.cost)) && Number(card.cost) >= 0) {
    return Number(card.cost);
  }
  const rawId = String((card && card.cardId) || "").trim();
  const meta = lookupCardMetaById(rawId, cardIdIndex);
  if (meta && meta.cost != null && Number.isFinite(Number(meta.cost)) && Number(meta.cost) >= 0) {
    return Number(meta.cost);
  }
  if (
    card &&
    card.lastKnownCost != null &&
    Number.isFinite(Number(card.lastKnownCost)) &&
    Number(card.lastKnownCost) >= 0
  ) {
    return Number(card.lastKnownCost);
  }
  if (card && (card.isCoin || card.isCoinCard || (rawId && isCoinCardId(rawId)))) {
    return 0;
  }
  if (defaultCost === null) {
    const inferred = inferRevealedZeroCost(card, meta);
    if (inferred !== null) return inferred;
  }
  return defaultCost;
}

function calcDurability(entity) {
  if (!entity) return 0;
  const maxDur = Number(entity.durability) || Number(entity.health) || 0;
  const dmg = Number(entity.damage) || 0;
  return Math.max(0, maxDur - dmg);
}

/**
 * Compute remaining attacks and attack targets (face vs minion) for a unit.
 */
function getRemainingAttacks(unit, { isHero = false } = {}) {
  if (!unit) return { attacks: 0, canHitFace: false, canHitMinion: false };
  if (unit.dormant || unit.frozen || unit.cantAttack) {
    return { attacks: 0, canHitFace: false, canHitMinion: false };
  }
  const atk = Number(unit.atk) || 0;
  if (atk <= 0) return { attacks: 0, canHitFace: false, canHitMinion: false };

  const maxAttacks =
    unit.megaWindfury || unit.windfury >= 3 ? 4 : unit.windfury >= 1 ? 2 : 1;
  const used = Number(unit.numAttacksThisTurn) || 0;
  const rem = Math.max(0, maxAttacks - used);
  if (rem <= 0) return { attacks: 0, canHitFace: false, canHitMinion: false };

  if (isHero) {
    if (unit.exhausted && !(unit.numAttacksThisTurn > 0)) {
      return { attacks: 0, canHitFace: false, canHitMinion: false };
    }
    return { attacks: rem, canHitFace: !unit.cantAttackHeroes, canHitMinion: true };
  }

  const sick = Boolean(
    unit.justPlayed || (unit.exhausted && !(unit.numAttacksThisTurn > 0))
  );
  if (sick) {
    if (unit.charge) {
      return { attacks: rem, canHitFace: !unit.cantAttackHeroes, canHitMinion: true };
    }
    if (unit.rush) {
      return { attacks: rem, canHitFace: false, canHitMinion: true };
    }
    return { attacks: 0, canHitFace: false, canHitMinion: false };
  }

  if (unit.exhausted) {
    return { attacks: 0, canHitFace: false, canHitMinion: false };
  }
  return { attacks: rem, canHitFace: !unit.cantAttackHeroes, canHitMinion: true };
}

function unitDisplayName(u, fallback = "随从") {
  return (u && u.name) || fallback;
}

function compactHero(h, includeRem = false) {
  if (!h) {
    return includeRem
      ? { hp: 30, armor: 0, atk: 0, rem: 0, canAttack: false }
      : { hp: 30, armor: 0, atk: 0 };
  }
  const out = {
    hp: Math.max(0, (Number(h.health) || 30) - (Number(h.damage) || 0)),
    armor: Number(h.armor) || 0,
    atk: Number(h.atk) || 0,
  };
  for (const flag of ["frozen", "cantAttack", "cantAttackHeroes", "immune"]) {
    if (h[flag]) out[flag] = true;
  }
  if (includeRem) {
    const rem = getRemainingAttacks(h, { isHero: true });
    out.rem = rem.attacks;
    out.canAttack = rem.attacks > 0;
    out.canHitFace = rem.canHitFace;
    if (h.exhausted) out.exhausted = true;
    if (h.dormant) out.dormant = true;
  }
  return out;
}

/**
 * 对手挂着但身份未知的奥秘，最多拍平 3 个候选名（D46）。
 *
 * 日志对未触发奥秘不吐 cardId，只能给候选；这里只搬名字，不猜身份。
 * 数据来自 `trackerEngine` 的 `opponent.secrets.active[].candidates`。
 */
function collectSecretHints(trackerSnapshot, limit = 3) {
  const active =
    trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.secrets
      ? trackerSnapshot.opponent.secrets.active
      : null;
  if (!Array.isArray(active) || !active.length) return [];
  const out = [];
  for (const s of active) {
    for (const c of (s && s.candidates) || []) {
      const name = String((c && c.name) || "").trim();
      if (!name || out.includes(name)) continue;
      out.push(name);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function compactWeapon(w, cardIdIndex) {
  if (!w) return null;
  const cardId = String(w.cardId || "").trim();
  return {
    cardId,
    name: getCardMetaName(w, cardIdIndex) || cardId || "武器",
    atk: Number(w.atk) || 0,
    durability: calcDurability(w),
  };
}

function compactHeroPower(hp, cardIdIndex) {
  if (!hp) return null;
  const cardId = String(hp.cardId || "").trim();
  const out = {
    cardId,
    name: getCardMetaName(hp, cardIdIndex) || cardId || "英雄技能",
    cost: getCardCost(hp, 2, cardIdIndex),
    ready: !hp.exhausted,
  };
  const progress = Number(hp.scriptDataNum1);
  if (Number.isFinite(progress) && progress > 0) out.scriptDataNum1 = progress;
  if (hp.cantPlay) out.cantPlay = true;
  if (hp.isPassive || hp.passive) out.passive = true;
  return out;
}

function compactLocation(loc, cardIdIndex) {
  const cardId = String(loc.cardId || "").trim();
  const cooldown = Number(loc.locationCooldown) || 0;
  return {
    id: loc.id,
    pos: Number(loc.zonePos) || 0,
    cardId,
    name: getCardMetaName(loc, cardIdIndex) || cardId || "地标",
    charges: calcDurability(loc),
    ready: !loc.exhausted && cooldown <= 0 && !loc.dormant,
    cooldown,
  };
}

const MINION_BOOL_FLAGS = [
  ["taunt", "taunt"],
  ["divineShield", "shield"],
  ["rush", "rush"],
  ["charge", "charge"],
  ["lifesteal", "lifesteal"],
  ["poisonous", "poisonous"],
  ["reborn", "reborn"],
  ["elusive", "elusive"],
  ["frozen", "frozen"],
  ["dormant", "dormant"],
  ["stealth", "stealth"],
  ["silenced", "silenced"],
  ["immune", "immune"],
  ["exhausted", "exhausted"],
  ["cantAttack", "cantAttack"],
  ["cantAttackHeroes", "cantAttackHeroes"],
];

function compactMinion(m, cardIdIndex, includeRem = false, dbfIdIndex = null, opts = null) {
  const cardId = String(m.cardId || "").trim();
  const hp = Math.max(0, (Number(m.health) || 0) - (Number(m.damage) || 0));
  const out = {
    id: m.id,
    pos: Number(m.zonePos) || 0,
    cardId,
    name: getCardMetaName(m, cardIdIndex) || cardId || "随从",
    atk: Number(m.atk) || 0,
    hp,
  };
  if (m.megaWindfury || m.windfury >= 3) out.megaWindfury = true;
  else if (m.windfury >= 1) out.windfury = true;
  if (m.spellPower) out.sp = Number(m.spellPower) || 0;
  const sNum1 = Number(m.scriptDataNum1);
  if (Number.isFinite(sNum1) && sNum1 > 0) out.scriptDataNum1 = sNum1;
  if (Array.isArray(m.enchantments)) {
    const heraldEnch = m.enchantments.filter(
      (en) => en && normalizeCardId(en.cardId).toUpperCase() === "CATA_153E"
    );
    if (heraldEnch.length > 0) out.enchantments = heraldEnch.map((en) => ({ ...en }));
  }
  for (const [src, dst] of MINION_BOOL_FLAGS) {
    if (m[src]) out[dst] = true;
  }
  if (Number(m.dormantTurns) > 0) {
    out.dormant = true;
    out.dormantTurns = Number(m.dormantTurns);
  }
  const assembled = compactAssembled(rawAssembled(m), dbfIdIndex);
  if (assembled) out.assembled = assembled;
  if (includeRem) {
    const rem = getRemainingAttacks(m, { isHero: false });
    out.rem = rem.attacks;
    out.canAttack = rem.attacks > 0;
    if (rem.attacks > 0) out.canHitFace = rem.canHitFace;
    const usedAtk = Number(m.numAttacksThisTurn) || 0;
    const maxAtk = m.megaWindfury || m.windfury >= 3 ? 4 : m.windfury >= 1 ? 2 : 1;
    const notUsedUp =
      !m.frozen && !m.dormant && !(Number(m.dormantTurns) > 0) &&
      usedAtk < maxAtk && !(m.exhausted && usedAtk > 0);
    if (notUsedUp && opts && canMinionHitFaceByOptions(opts.debugOptions, m.id, opts.oppHeroId)) {
      out.rem = Math.max(out.rem, 1);
      out.canAttack = true;
      out.canHitFace = true;
    }
  }
  return out;
}

// 手牌上需要原样带出来的动态词条（D38）。顺序即展示顺序，靠前的更常见。
const HAND_KEYWORD_FLAGS = [
  "taunt",
  "divineShield",
  "rush",
  "charge",
  "lifesteal",
  "reborn",
  "windfury",
  "megaWindfury",
  "poisonous",
  "elusive",
  "stealth",
];

/**
 * 拼装产物的组件解析（D39）。
 *
 * 优先 `CRAFTABLE_SECOND_HALF_DBID` → `dbfIdIndex`（站点 dbf-map，`dbfId -> {cardId,name}`）；
 * 拿不到再退到 `4973` 指认的组件实体 cardId；两个都没有就留空，
 * 由展示层降级成 `[拼装]` —— 仍然告诉模型「这牌是拼出来的」，只是说不出拼了什么。
 * `text` 不在这里解析：核心层不该知道文本库，交给 `formatCardDynamicState` 的 `effectOf`。
 */
/**
 * 取拼装的原始事实：优先用 parserViews 挂好的 `assembled`，
 * 退一步直接读实体上的 tag 字段（别的调用方可能只给了裸实体）。
 */
function rawAssembled(src) {
  if (!src) return null;
  if (src.assembled && typeof src.assembled === "object") return src.assembled;
  if (!src.assembledMinion) return null;
  return { dbId: Number(src.craftableSecondHalfDbId) || 0, componentCardId: "" };
}

function compactAssembled(raw, dbfIdIndex) {
  if (!raw || typeof raw !== "object") return null;
  const dbId = Number(raw.dbId) || 0;
  let cardId = "";
  let name = "";
  if (dbId && dbfIdIndex && typeof dbfIdIndex.get === "function") {
    const meta = dbfIdIndex.get(dbId);
    if (meta) {
      cardId = String(meta.cardId || "").trim();
      name = String(meta.name || "").trim();
    }
  }
  if (!cardId) cardId = String(raw.componentCardId || "").trim();
  return { dbId, cardId, name };
}

function compactHandCard(c, cardIdIndex, dbfIdIndex = null, debugOptions = null) {
  const cardId = String(c.cardId || "").trim();
  const meta = lookupCardMetaById(cardId, cardIdIndex);
  const name = getCardMetaName(c, cardIdIndex) || cardId || "手牌";
  const cost = getCardCost(c, null, cardIdIndex);
  const type =
    (meta && meta.type) ||
    (c.cardType === "MINION"
      ? "M"
      : c.cardType === "WEAPON"
        ? "W"
        : c.cardType === "LOCATION"
          ? "L"
          : c.cardType === "HERO"
            ? "H"
            : "S");
  const isCoin = Boolean(c.isCoinCard || (cardId && isCoinCardId(cardId)));
  const { isQuestLike } = classifyQuestCard(c, meta);
  const out = { id: c.id, pos: Number(c.zonePos) || 0, cardId, name, cost, type };
  if (isCoin) out.isCoin = true;
  if (isQuestLike) out.quest = true;
  if (c.cantPlay || isHandCardLockedByOptions(debugOptions, c.id)) out.cantPlay = true;
  if (c.hasDarkGift) out.hasDarkGift = true;
  if (Number(c.extraBattlecries) > 0) out.extraBattlecries = Number(c.extraBattlecries);

  // 动态状态（D38）：手牌在手里也会被减费、加身材、贴词条、挂附魔，
  // 静态牌面完全看不出来。这里只搬原始事实，怎么显示由 formatCardDynamicState 决定。
  const base = {};
  const baseCost = Number(meta && meta.cost);
  if (meta && meta.cost != null && Number.isFinite(baseCost)) base.cost = baseCost;
  const baseAtk = Number(meta && meta.atk);
  if (meta && meta.atk != null && Number.isFinite(baseAtk)) base.atk = baseAtk;
  const baseHp = Number(meta && meta.hp);
  if (meta && meta.hp != null && Number.isFinite(baseHp)) base.hp = baseHp;
  if (Object.keys(base).length > 0) out.base = base;

  const curAtk = Number(c.atk);
  if (c.atk != null && Number.isFinite(curAtk)) out.atk = curAtk;
  const curHp = Number(c.health);
  if (c.health != null && Number.isFinite(curHp)) out.hp = curHp;
  for (const flag of HAND_KEYWORD_FLAGS) {
    if (c[flag]) out[flag] = true;
  }

  const enchants = Array.isArray(c.enchantments) ? c.enchantments.slice(0, 3) : [];
  if (enchants.length > 0) {
    out.enchantments = enchants.map((en) => {
      const eid = String((en && en.cardId) || "").trim();
      // 解析不出中文名就留空：附魔 cardId（如 END_007e1）塞进 Prompt 只是噪声，
      // 展示层会退化成「[强化]」，仍然能提示「这牌被强化过」。
      const item = {
        cardId: eid,
        name: (en && en.name) || getCardMetaName({ cardId: eid }, cardIdIndex) || "",
      };
      if (en && en.isDarkGift) item.isDarkGift = true;
      return item;
    });
  }

  const assembled = compactAssembled(rawAssembled(c), dbfIdIndex);
  if (assembled) out.assembled = assembled;
  return out;
}

/**
 * Build a compact, LLM-ready snapshot of the current board state.
 */
function buildBoardSnapshot(
  boardState,
  { cardIdIndex = null, dbfIdIndex = null, trackerSnapshot = null, tactical = null } = {}
) {
  const bs = boardState || {};
  if (!bs.active) {
    return { active: false, phase: bs.phase || "IDLE", turn: 0, displayTurn: 0, isMyTurn: false };
  }

  const optCtx = {
    debugOptions: bs.debugOptions || null,
    oppHeroId: (bs.opponentHero && bs.opponentHero.id) || 0,
  };
  const friendlyMinions = (bs.friendlyMinions || []).map((m) =>
    compactMinion(m, cardIdIndex, true, dbfIdIndex, optCtx)
  );
  const opponentMinions = (bs.opponentMinions || []).map((m) =>
    compactMinion(m, cardIdIndex, false, dbfIdIndex)
  );
  const friendlyLocations = (bs.friendlyLocations || []).map((l) =>
    compactLocation(l, cardIdIndex)
  );
  const opponentLocations = (bs.opponentLocations || []).map((l) =>
    compactLocation(l, cardIdIndex)
  );
  const friendlyHand = (bs.friendlyHand || []).map((c) =>
    compactHandCard(c, cardIdIndex, dbfIdIndex, bs.debugOptions || null)
  );

  const handCount = Number(
    bs.handCount != null ? bs.handCount : friendlyHand.length
  );
  const meHero = compactHero(bs.friendlyHero, true);
  const oppHero = compactHero(bs.opponentHero, false);

  const snap = {
    active: true,
    phase: bs.phase || "IN_GAME",
    turn: Number(bs.turn) || 0,
    displayTurn: Number(bs.displayTurn) || 0,
    isMyTurn: Boolean(bs.isMyTurn),
    mana: {
      avail: Number(bs.availableMana) || 0,
      max: Number(bs.resources) || 0,
      used: Number(bs.resourcesUsed) || 0,
      temp: Number(bs.tempResources) || 0,
      overloadLocked: Number(bs.overloadLocked) || 0,
      overloadOwed: Number(bs.overloadOwed) || 0,
      oppAvail: Number(bs.opponentAvailableMana) || 0,
      oppMax: Number(bs.opponentResources) || 0,
    },
    me: {
      ...meHero,
      spellPower: Number(bs.spellPower) || 0,
      handCount,
      deckCount:
        trackerSnapshot && trackerSnapshot.player
          ? trackerSnapshot.player.deckCount
          : null,
      weapon: compactWeapon(bs.friendlyWeapon, cardIdIndex),
      heroPower: compactHeroPower(bs.friendlyHeroPower, cardIdIndex),
      locations: friendlyLocations,
      minions: friendlyMinions,
      hand: friendlyHand,
      ...(Number(bs.heraldCount) > 0 ? { heraldCount: Number(bs.heraldCount) } : {}),
      ...(Number(bs.heraldAtkBonus) > 0 ? { heraldAtkBonus: Number(bs.heraldAtkBonus) } : {}),
      activeQuests: Array.isArray(bs.activeQuestCardIds) ? [...bs.activeQuestCardIds] : [],
      activeQuestDetails: Array.isArray(bs.activeQuestDetails)
        ? bs.activeQuestDetails.slice(0, 3).map((q) => {
            const cid = String((q && q.cardId) || "").trim();
            const item = {
              cardId: cid,
              name: getCardMetaName(q, cardIdIndex) || cid,
              progress: Number(q && q.progress) || 0,
              total: Number(q && q.total) || 0,
            };
            if (q && q.isSideQuest) item.isSideQuest = true;
            return item;
          })
        : [],
    },
    opp: {
      classZh:
        trackerSnapshot && trackerSnapshot.opponent
          ? trackerSnapshot.opponent.classZh
          : null,
      archetype:
        trackerSnapshot &&
        trackerSnapshot.opponent &&
        trackerSnapshot.opponent.prediction &&
        trackerSnapshot.opponent.prediction.best
          ? trackerSnapshot.opponent.prediction.best.archetype
          : null,
      ...oppHero,
      handCount:
        trackerSnapshot && trackerSnapshot.opponent
          ? trackerSnapshot.opponent.handCount
          : null,
      deckCount:
        trackerSnapshot && trackerSnapshot.opponent
          ? trackerSnapshot.opponent.deckCount
          : null,
      secretCount:
        trackerSnapshot && trackerSnapshot.opponent
          ? Number(trackerSnapshot.opponent.secretCount) || 0
          : 0,
      // D46：奥秘只给候选名（日志不泄露 cardId，身份未知），给教练 Prompt 用
      secretHints: collectSecretHints(trackerSnapshot),
      // D46：对手法强（头像上的闪电徽章），原先只有我方有
      spellPower: Number(bs.opponentSpellPower) || 0,
      weapon: compactWeapon(bs.opponentWeapon, cardIdIndex),
      heroPower: compactHeroPower(bs.opponentHeroPower, cardIdIndex),
      locations: opponentLocations,
      minions: opponentMinions,
    },
  };

  if (tactical && tactical.active) {
    snap.tactical = {
      hasLethal: Boolean(tactical.hasLethal),
      maxTotalDamage: Number(tactical.maxTotalDamage) || 0,
      oppEffectiveHp: Number(tactical.oppEffectiveHp) || 0,
      summary:
        tactical.playSuggestion && tactical.playSuggestion.summary
          ? tactical.playSuggestion.summary
          : "",
    };
  }

  return snap;
}

module.exports = {
  stripCorePrefix,
  compactAssembled,
  rawAssembled,
  getCardMetaName,
  getCardCost,
  calcDurability,
  getRemainingAttacks,
  unitDisplayName,
  buildBoardSnapshot,
};
