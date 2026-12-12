"use strict";

/**
 * D45 自主战术定调：本地自动判定四态，并按对手职业 / 下回合费用给出「防关键回合」预警。
 *
 * 四态（纯本地推导，无手动按钮、无额外网络请求）：
 *   DEFEND            保命   —— 我方血线撑不住，先活下来
 *   TWO_TURN_LETHAL   叫杀   —— 本回合明面伤 + 下回合可支配法力补伤够杀
 *   RACE              抢血   —— 对手更早叫杀 / 是组合技，只能抢在他前面
 *   TEMPO             运营   —— 其余情况，按节奏换牌站场
 *
 * 只做「定调 + 一句预警」，不改战术面板的任何数值，也不替 lethalSearch 下结论。
 * 场攻与嘲讽计数的实现都在 `coachContext`，这里只调用（D47 收拢）。
 */

const { boardAttackPotential, countOppTaunts } = require("./coachContext");

// ---------------------------------------------------------------------------
// 文案与阈值（调手感先改这里）
// ---------------------------------------------------------------------------

const POSTURE_DEFEND = "DEFEND";
const POSTURE_TWO_TURN_LETHAL = "TWO_TURN_LETHAL";
const POSTURE_RACE = "RACE";
const POSTURE_TEMPO = "TEMPO";

// D75 攻防定位（Who's the Beatdown）：与四态互补——四态说「这回合干什么」，
// 定位说「这局谁该压」。`even` 不是「没结论」，而是双方都还没到该抢的时点。
const ROLE_AGGRESSOR = "aggressor";
const ROLE_DEFENDER = "defender";
const ROLE_EVEN = "even";

const ROLE_LABEL = {
  [ROLE_AGGRESSOR]: "进攻方",
  [ROLE_DEFENDER]: "防守方",
  [ROLE_EVEN]: "均势",
};

const ROLE_ORDER = {
  [ROLE_AGGRESSOR]: "优先抢节奏施压",
  [ROLE_DEFENDER]: "优先保血控场",
  [ROLE_EVEN]: "按节奏交换，等对面先犯错",
};

/** 速度矩阵：行 = 我方，列 = 对手；正数偏进攻，负数偏防守。 */
const SPEED_MATRIX = {
  aggro: { aggro: 1, tempo: 1, combo: 1, control: 2 },
  tempo: { aggro: -1, tempo: 0, combo: 0, control: 1 },
  combo: { aggro: -2, tempo: -1, combo: 0, control: -1 },
  control: { aggro: -2, tempo: -1, combo: 1, control: 0 },
};

const BEATDOWN_ROLE_THRESHOLD = 2; // 分差 ≥2 才定调，避免每回合翻烧饼
const BEATDOWN_HP_GAP = 10;
const BEATDOWN_BOARD_GAP = 5;
const BEATDOWN_HAND_GAP = 3;

/** 两字标签：卡片 / 横幅只显示这四个，字长了会把预警文字挤掉。 */
const POSTURE_LABEL = {
  [POSTURE_DEFEND]: "保命",
  [POSTURE_TWO_TURN_LETHAL]: "叫杀",
  [POSTURE_RACE]: "抢血",
  [POSTURE_TEMPO]: "运营",
};

/** 姿态决定 Prompt 的第一优先级：7B 只有一句能记住，就给这一句。
 *  D45 定稿时写得偏长（60+ 字/态），实测把常规 Prompt 顶到 954 字、越过 950 的
 *  常规预算线 —— 每态压到 30 字内，只留「先干什么、别干什么」。 */
const POSTURE_ORDER = {
  [POSTURE_DEFEND]: "这回合先活：解掉能打死你的场攻，血线不够别贪脸。",
  [POSTURE_TWO_TURN_LETHAL]: "这回合是叫杀回合：伤害算清，别拿去换怪。",
  [POSTURE_RACE]: "对面更快叫杀，这回合抢脸，只解反杀怪。",
  [POSTURE_TEMPO]: "按节奏运营：该换的换、该站场的站场。",
};

const MY_HP_DANGER = 12; // 我方血 + 甲 ≤ 12 → 直接保命
const OPP_ATK_PRESSURE = 6; // 敌方场攻 ≥ 6 且压过我方场攻 → 保命
const MY_HP_HEALTHY = 18; // 抢血要求我方血线不至于被反杀
const OPP_LOW_HP = 18; // 对手 ≤ 18 且我方血量健康 → 抢血
const TWO_TURN_LETHAL_RATIO = 0.6; // 本回合明面伤 ≥ 敌血 60% 才谈「两回合叫杀」
const OPP_RACE_RATIO = 0.6; // 对手明面伤 ≥ 我方有效血 60% → 他在抢我的血
const BURN_PER_MANA = 1.6; // 每点法力按 1.6 点直伤估（跳费/法强另算，宁低勿高）
const BURN_CAP = 3; // 下回合最多额外算 3 张牌，别把「手里全是火球」当常态
const BURN_MAX_HP = 20; // 下回合预估最多补 20 点，避免早期瞎叫杀

// 各职业的「关键回合」：到费就要防的那一手。`>=` 判定，取命中的最大费用。
const CLASS_KEY_TURNS = {
  法师: [
    [6, "法师 6 费起有烈焰风暴/陨石等清场，铺场别超过 3 个"],
    [7, "法师 7 费起随时可能火球+炎爆偷脸，血线留 8 以上"],
  ],
  牧师: [
    [5, "牧师 5 费起有净场/暗言术，随从别挤成一堆"],
    [7, "牧师 7 费起有灵魂之镜，别把大哥单独丢出去"],
  ],
  术士: [
    [4, "术士 4 费起亵渎/地狱烈焰，1-2 血的小怪别多铺"],
    [8, "术士 8 费扭曲虚空，铺场前先留一手"],
  ],
  萨满祭司: [
    [3, "萨满 3 费起闪电风暴，1-2 血随从别多铺"],
    [6, "萨满 6 费起有妖术/群体返场，大哥要留后手"],
  ],
  圣骑士: [
    [4, "圣骑士 4 费起生平/奉献一套，血少的小怪别堆"],
    [7, "圣骑士 7 费起有守日者，铺场要看他能换多少"],
  ],
  死亡骑士: [
    [4, "死骑 4 费起邪爆/尸爆，场上尸体别送太多"],
    [8, "死骑 8 费起解场返场一体，别把资源全砸上去"],
  ],
  战士: [
    [5, "战士 5 费起绝命乱斗，场上别只留一个大哥"],
    [7, "战士 7 费起乱斗/盾猛反打，血线别掉到斩杀区"],
  ],
  德鲁伊: [
    [4, "德鲁伊 4 费起横扫，血少的随从别挤一排"],
    [7, "德鲁伊 7 费起铺场返场，场面别让他一回合翻回来"],
  ],
  恶魔猎手: [
    [3, "瞎子 3 费起献祭光环，1-2 血随从别多留"],
    [6, "瞎子 6 费起爆发很高，血线留 10 以上"],
  ],
  潜行者: [
    [3, "盗贼 3 费起刀扇/闷棍，别把关键大哥单独丢出去"],
    [6, "盗贼 6 费起爆发连招，血线留 10 以上"],
  ],
  猎人: [
    [4, "猎人 4 费起侧翼/爆炸，1-2 血随从别多铺"],
    [6, "猎人 6 费起直伤偷脸，血线留 10 以上"],
  ],
};

// ---------------------------------------------------------------------------
// 小工具（只读快照，不依赖 Electron）
// ---------------------------------------------------------------------------

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function effectiveHp(hero) {
  const h = hero || {};
  return Math.max(0, toNum(h.hp)) + Math.max(0, toNum(h.armor));
}

/**
 * 场攻只认 `coachContext.boardAttackPotential` 一处实现（D47 收拢）。
 * 这里包一层只是为了入参顺手：那边吃 `{ me: { minions } }`，这边手上只有 hero。
 */
function boardAttack(hero) {
  return boardAttackPotential({ me: hero });
}

/** 手牌里能当回合或下回合打出的「直伤 / 冲锋」估算，只看已知牌。
 *  两张牌同时装不进法力预算时，按「伤害高的先算」——挑最贵那张直伤，
 *  而不是贪便宜先塞两张小伤害把预算占满（叫杀判定宁可算足，也不能少算成不叫杀）。 */
function estimateBurn(boardSnapshot, cardTextIndex) {
  const hand = ((boardSnapshot && boardSnapshot.me && boardSnapshot.me.hand) || []).slice(0, 10);
  if (!hand.length) return 0;
  let getText = null;
  if (cardTextIndex && typeof cardTextIndex.get === "function") {
    getText = (id) => {
      const meta = cardTextIndex.get(id);
      // 词库有两种形态：生产是 Map<id, string>，旧测试桩是 {text}。两种都认，
      // 否则生产侧永远取到空串，`estimateBurn` 会静默退化成 0（D75 修）。
      if (typeof meta === "string") return meta;
      return meta ? String(meta.text || "") : "";
    };
  }
  const mana = Math.max(0, toNum(boardSnapshot && boardSnapshot.mana && boardSnapshot.mana.avail));
  const coin = hand.filter((c) => c && (c.isCoin || c.isCoinCard)).length;
  const budget = mana + coin;

  const candidates = [];
  for (const c of hand) {
    if (!c) continue;
    const cost = toNum(c.cost, 99);
    const text = getText && c.cardId ? getText(c.cardId) : "";
    // 只认「造成 N 点伤害」这类直接写死的直伤；带条件/随机的不算（宁可少算）
    const dmgMatch = /造成\s*(\d+)\s*点伤害/.exec(text);
    const isCharge = /冲锋/.test(text);
    if (!dmgMatch && !isCharge) continue;
    const dmg = isCharge ? Math.max(1, toNum(c.atk, 0) || 3) : Number(dmgMatch[1]) || 0;
    if (dmg <= 0) continue;
    candidates.push({ cost, dmg });
  }
  // 贵的直伤先塞：预算装不下两张时，优先保证伤害最高的那张能打出
  candidates.sort((a, b) => b.dmg - a.dmg || a.cost - b.cost);
  let spent = 0;
  let total = 0;
  let used = 0;
  for (const c of candidates) {
    if (used >= BURN_CAP) break;
    if (spent + c.cost > budget) continue;
    spent += c.cost;
    total += c.dmg;
    used += 1;
  }
  return Math.min(BURN_MAX_HP, total);
}

/** 下回合可支配法力（对手侧也用它估「他下回合能做什么」）。 */
function nextMana(snapshot, side) {
  const mana = (snapshot && snapshot.mana) || {};
  if (side === "opp") {
    const oppMax = toNum(mana.oppMax);
    if (oppMax > 0) return Math.min(10, oppMax + 1);
    return Math.min(10, toNum(mana.max) + 1);
  }
  return Math.min(10, Math.max(toNum(mana.max), toNum(mana.avail)) + 1);
}

// ---------------------------------------------------------------------------
// 主判定
// ---------------------------------------------------------------------------

/**
 * 本地判定当前战术姿态。
 *
 * 入参全部可空；`boardSnapshot` 不 active / 不是我的回合时返回 `null`（调用方按「无姿态」处理）。
 * `tactical` 用到的只有 `hasLethal` / `maxTotalDamage` / `oppEffectiveHp`，缺失时按 0 处理。
 */
function derivePosture({
  boardSnapshot = null,
  tactical = null,
  deckName = "",
  oppArchetype = "",
  cardTextIndex = null,
} = {}) {
  const snap = boardSnapshot || {};
  if (!snap.active || !snap.isMyTurn) return null;

  const me = snap.me || {};
  const opp = snap.opp || {};
  const tac = tactical || {};
  const myHp = effectiveHp(me);
  const oppHp = Math.max(0, toNum(opp.hp)) + Math.max(0, toNum(opp.armor));
  if (oppHp <= 0) return null;

  const myAtk = boardAttack(me);
  const oppAtk = boardAttack(opp);
  const boardFace = toNum(tac.boardFaceDamage);
  const totalDamage = Math.max(toNum(tac.maxTotalDamage), boardFace + toNum(tac.handAndPowerDamage));
  const nextManaCost = nextMana(snap, "me");
  const burn = estimateBurn(snap, cardTextIndex);
  const twoTurnDamage = boardFace + burn;

  const signals = {
    myHp,
    oppHp,
    myAtk,
    oppAtk,
    boardFace,
    totalDamage,
    burn,
    twoTurnDamage,
    nextMana: nextManaCost,
  };

  // ① 保命：血线危险，或敌方场攻明显压过我方且我打不死他。
  //    判据用「差 2 倍且至少差 5 点」而不是「差 3」：差 3 会把 8 vs 12 这种
  //    还能换回来的场面也判成保命，7B 于是整回合只解场、不敢抢。
  if (myHp <= MY_HP_DANGER) return mk(POSTURE_DEFEND, "血线见底，先活下来", signals);
  if (oppAtk >= OPP_ATK_PRESSURE && oppAtk >= myAtk * 2 + 5 && totalDamage < oppHp) {
    return mk(POSTURE_DEFEND, `对面 ${oppAtk} 场攻压过来，先解场保命`, signals);
  }

  // ② 叫杀：本回合已经够近 + 下回合能补上剩下的
  const nearEnough = boardFace >= Math.ceil(oppHp * TWO_TURN_LETHAL_RATIO);
  if (nearEnough && twoTurnDamage >= oppHp) {
    return mk(
      POSTURE_TWO_TURN_LETHAL,
      `本回合 ${boardFace} 伤 + 下回合补 ${burn} 够杀，两回合内解决`,
      signals
    );
  }

  // ③ 抢血：对手更早叫杀，或者对面是组合技/快攻而我在拖。
  //    必须先判「对手反杀」再判「对面残血抢脸」：一个已经叫杀的回合，
  //    不能被「对面血少」这条抢走判定——否则 7B 会在该算斩杀的那回合被劝去换怪。
  //    两回合叫杀已在 ② 短路，走到这里说明我这两回合收不掉，抢血才是对的。
  const oppNextMana = nextMana(snap, "opp");
  const oppTwoTurn = oppAtk * 2 + oppNextMana * BURN_PER_MANA;
  if (myHp >= MY_HP_HEALTHY && oppTwoTurn >= myHp * OPP_RACE_RATIO && myAtk > 0) {
    return mk(POSTURE_RACE, "对面下回合就能反杀，抢在他前面", signals);
  }
  if (oppHp <= OPP_LOW_HP && myHp >= MY_HP_HEALTHY && myAtk >= oppAtk) {
    return mk(POSTURE_RACE, `对面只剩 ${oppHp}，血线还撑得住，直接抢脸`, signals);
  }

  // ④ 运营
  const style = String(oppArchetype || "");
  const vsCombo = /(任务|otk|奇迹|法强|点燃|决斗)/i.test(style);
  if (vsCombo && oppHp > OPP_LOW_HP) {
    return mk(POSTURE_RACE, "对面是组合技，越拖越难打，得抢", signals);
  }
  return mk(POSTURE_TEMPO, "没到斩杀也没被压，按节奏换牌站场", signals);
}

function mk(code, reason, signals) {
  return {
    code,
    label: POSTURE_LABEL[code] || "运营",
    reason,
    ...signals,
  };
}

// ---------------------------------------------------------------------------
// D75 攻防定位（Who's the Beatdown）
// ---------------------------------------------------------------------------

/** 速度标签只认四档；空/未知按节奏处理，不猜。 */
function normalizeSpeed(value) {
  const s = String(value || "");
  return SPEED_MATRIX[s] ? s : "tempo";
}

/**
 * 综合「我方速度 vs 对手速度 + 血量/手牌/场面差」定调。
 *
 * 分项：速度矩阵（±2）→ 血量差（±1）→ 场面差（±1）→ 手牌差（±1）；
 * 再给两条硬覆盖（对面残血且我场面够杀 → 进攻；我残血且对面场攻够杀 → 防守）。
 * 分差不到 ±2 一律 `even`：小样本的 1 分差天天翻面，模型会跟着来回改主意。
 *
 * 快照不 active 返回 null（调用方按「无定位」处理）。
 */
function deriveBeatdown({
  boardSnapshot = null,
  mySpeed = "",
  oppSpeed = "",
  myHandCount = null,
  oppHandCount = null,
} = {}) {
  const snap = boardSnapshot || {};
  if (!snap.active) return null;
  const me = snap.me || {};
  const opp = snap.opp || {};
  const myHp = effectiveHp(me);
  const oppHp = effectiveHp(opp);
  if (myHp <= 0 || oppHp <= 0) return null;

  const myAtk = boardAttack(me);
  const oppAtk = boardAttack(opp);
  const myHand = myHandCount == null ? toNum(me.handCount, (me.hand || []).length) : toNum(myHandCount);
  const oppHand = oppHandCount == null ? toNum(opp.handCount) : toNum(oppHandCount);

  const ms = normalizeSpeed(mySpeed);
  const os = normalizeSpeed(oppSpeed);
  let score = SPEED_MATRIX[ms][os];
  if (myHp - oppHp >= BEATDOWN_HP_GAP) score += 1;
  else if (oppHp - myHp >= BEATDOWN_HP_GAP) score -= 1;
  if (myAtk - oppAtk >= BEATDOWN_BOARD_GAP) score += 1;
  else if (oppAtk - myAtk >= BEATDOWN_BOARD_GAP) score -= 1;
  if (myHand - oppHand >= BEATDOWN_HAND_GAP) score += 1;
  else if (oppHand - myHand >= BEATDOWN_HAND_GAP) score -= 1;

  if (oppHp <= 10 && myAtk >= oppHp) score += 2;
  if (myHp <= 10 && oppAtk >= myHp) score -= 2;

  const role =
    score >= BEATDOWN_ROLE_THRESHOLD
      ? ROLE_AGGRESSOR
      : score <= -BEATDOWN_ROLE_THRESHOLD
        ? ROLE_DEFENDER
        : ROLE_EVEN;
  return {
    role,
    label: ROLE_LABEL[role],
    order: ROLE_ORDER[role],
    score,
    mySpeed: ms,
    oppSpeed: os,
    myHp,
    oppHp,
    myAtk,
    oppAtk,
  };
}

/** 【定位】一行：我方进攻/防守/均势 + 一句宏观动作，供出牌 Prompt 顶部使用。 */
function buildBeatdownLine(beatdown) {
  if (!beatdown) return "";
  const label = beatdown.label || ROLE_LABEL[beatdown.role] || "均势";
  const order = beatdown.order || ROLE_ORDER[beatdown.role] || "";
  return `【定位】我方${label}，${order}`;
}

// ---------------------------------------------------------------------------
// 防关键回合预警
// ---------------------------------------------------------------------------

/**
 * 对手下回合到费就要防的那一手。与 `coachContext.buildOppWarning` 的区别：
 * 那条讲「具体某张解牌」，这条讲「这个职业这个费用段的固定回合」，两条互补不重复。
 */
function buildKeyTurnWarning({ boardSnapshot = null, oppKeyCards = [] } = {}) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  const cls = opp.classZh || "";
  const mana = nextMana(snap, "opp");

  // 已经在对手手牌/牌库里确认的解牌优先（比职业模板准）
  const known = (oppKeyCards || [])
    .filter((c) => c && c.state !== "played" && toNum(c.cost, 99) <= mana)
    .slice(0, 1)
    .map((c) => `${c.name}(${toNum(c.cost)}费)`);
  if (known.length) return `下回合 ${mana} 费，防他手里的 ${known[0]}`;

  const table = CLASS_KEY_TURNS[cls] || [];
  let hit = "";
  for (const [cost, text] of table) {
    if (mana >= cost) hit = text;
  }
  if (hit) return hit;

  // 嘲讽计数复用 `coachContext.countOppTaunts`（D47 收拢），别再内联一份 filter
  const taunts = countOppTaunts(snap);
  if (taunts > 0) return `对面 ${taunts} 面墙，下回合要留过墙手段`;
  return "";
}

/** 【战术】一行：姿态 + 一句动作 + 一句预警，供出牌 Prompt 复用。 */
function buildPostureLine(posture, keyWarning = "") {
  if (!posture) return "";
  const head = `【战术 · ${posture.label}】${POSTURE_ORDER[posture.code] || ""}`;
  return keyWarning ? `${head} 防关键回合：${keyWarning}` : head;
}

/** 挂到 tactical 上给横幅用；不含任何 Electron 依赖。 */
function attachPosture(tactical, posture) {
  if (!tactical || typeof tactical !== "object") return tactical;
  tactical.posture = posture
    ? { code: posture.code, label: posture.label, reason: posture.reason }
    : null;
  return tactical;
}

module.exports = {
  POSTURE_DEFEND,
  POSTURE_TWO_TURN_LETHAL,
  POSTURE_RACE,
  POSTURE_TEMPO,
  POSTURE_LABEL,
  POSTURE_ORDER,
  ROLE_AGGRESSOR,
  ROLE_DEFENDER,
  ROLE_EVEN,
  ROLE_LABEL,
  ROLE_ORDER,
  SPEED_MATRIX,
  BEATDOWN_ROLE_THRESHOLD,
  CLASS_KEY_TURNS,
  MY_HP_DANGER,
  OPP_ATK_PRESSURE,
  MY_HP_HEALTHY,
  OPP_LOW_HP,
  TWO_TURN_LETHAL_RATIO,
  OPP_RACE_RATIO,
  BURN_PER_MANA,
  BURN_CAP,
  BURN_MAX_HP,
  effectiveHp,
  boardAttack,
  estimateBurn,
  nextMana,
  derivePosture,
  deriveBeatdown,
  buildBeatdownLine,
  buildKeyTurnWarning,
  buildPostureLine,
  attachPosture,
};
