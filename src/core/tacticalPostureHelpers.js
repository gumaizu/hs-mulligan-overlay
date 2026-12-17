"use strict";

// D45/D75 战术定调静态常量、关键回合表与纯状态评分辅助（零 Electron 依赖）。

const POSTURE_DEFEND = "DEFEND";
const POSTURE_TWO_TURN_LETHAL = "TWO_TURN_LETHAL";
const POSTURE_RACE = "RACE";
const POSTURE_TEMPO = "TEMPO";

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

const SPEED_MATRIX = {
  aggro: { aggro: 1, tempo: 1, combo: 1, control: 2 },
  tempo: { aggro: -1, tempo: 0, combo: 0, control: 1 },
  combo: { aggro: -2, tempo: -1, combo: 0, control: -1 },
  control: { aggro: -2, tempo: -1, combo: 1, control: 0 },
};

const BEATDOWN_ROLE_THRESHOLD = 2;
const BEATDOWN_HP_GAP = 10;
const BEATDOWN_BOARD_GAP = 5;
const BEATDOWN_HAND_GAP = 3;

const POSTURE_LABEL = {
  [POSTURE_DEFEND]: "保命",
  [POSTURE_TWO_TURN_LETHAL]: "叫杀",
  [POSTURE_RACE]: "抢血",
  [POSTURE_TEMPO]: "运营",
};

const MY_HP_DANGER = 12;
const MY_HP_HEALTHY = 18;
const OPP_LOW_HP = 18;

const CLASS_KEY_TURNS = {
  法师: [[6, "法师 6 费起有烈焰风暴/陨石等清场，铺场别超过 3 个"], [7, "法师 7 费起随时可能火球+炎爆偷脸，血线留 8 以上"]],
  牧师: [[5, "牧师 5 费起有净场/暗言术，随从别挤成一堆"], [7, "牧师 7 费起有灵魂之镜，别把大哥单独丢出去"]],
  术士: [[4, "术士 4 费起亵渎/地狱烈焰，1-2 血的小怪别多铺"], [8, "术士 8 费扭曲虚空，铺场前先留一手"]],
  萨满祭司: [[3, "萨满 3 费起闪电风暴，1-2 血随从别多铺"], [6, "萨满 6 费起有妖术/群体返场，大哥要留后手"]],
  圣骑士: [[4, "圣骑士 4 费起生平/奉献一套，血少的小怪别堆"], [7, "圣骑士 7 费起有守日者，铺场要看他能换多少"]],
  死亡骑士: [[4, "死骑 4 费起邪爆/尸爆，场上尸体别送太多"], [8, "死骑 8 费起解场返场一体，别把资源全砸上去"]],
  战士: [[5, "战士 5 费起绝命乱斗，场上别只留一个大哥"], [7, "战士 7 费起乱斗/盾猛反打，血线别掉到斩杀区"]],
  德鲁伊: [[4, "德鲁伊 4 费起横扫，血少的随从别挤一排"], [7, "德鲁伊 7 费起铺场返场，场面别让他一回合翻回来"]],
  恶魔猎手: [[3, "瞎子 3 费起献祭光环，1-2 血随从别多留"], [6, "瞎子 6 费起爆发很高，血线留 10 以上"]],
  潜行者: [[3, "盗贼 3 费起刀扇/闷棍，别把关键大哥单独丢出去"], [6, "盗贼 6 费起爆发连招，血线留 10 以上"]],
  猎人: [[4, "猎人 4 费起侧翼/爆炸，1-2 血随从别多铺"], [6, "猎人 6 费起直伤偷脸，血线留 10 以上"]],
};

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function effectiveHp(hero) {
  const h = hero || {};
  return Math.max(0, toNum(h.hp)) + Math.max(0, toNum(h.armor));
}

function nextMana(snapshot, side) {
  const mana = (snapshot && snapshot.mana) || {};
  if (side === "opp") {
    const oppMax = toNum(mana.oppMax);
    if (oppMax > 0) return Math.min(10, oppMax + 1);
    return Math.min(10, toNum(mana.max) + 1);
  }
  return Math.min(10, Math.max(toNum(mana.max), toNum(mana.avail)) + 1);
}

function normalizeSpeed(value) {
  const s = String(value || "");
  return SPEED_MATRIX[s] ? s : "tempo";
}

function scoreBeatdown({
  mySpeed = "",
  oppSpeed = "",
  myHp = 0,
  oppHp = 0,
  myAtk = 0,
  oppAtk = 0,
  myHand = 0,
  oppHand = 0,
} = {}) {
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
  return { role, score, mySpeed: ms, oppSpeed: os };
}

function matchClassKeyTurn(classZh, mana) {
  const table = CLASS_KEY_TURNS[classZh] || [];
  let hit = "";
  for (const [cost, text] of table) {
    if (mana >= cost) hit = text;
  }
  return hit;
}

module.exports = {
  POSTURE_DEFEND,
  POSTURE_TWO_TURN_LETHAL,
  POSTURE_RACE,
  POSTURE_TEMPO,
  ROLE_AGGRESSOR,
  ROLE_DEFENDER,
  ROLE_EVEN,
  ROLE_LABEL,
  ROLE_ORDER,
  SPEED_MATRIX,
  BEATDOWN_ROLE_THRESHOLD,
  BEATDOWN_HP_GAP,
  BEATDOWN_BOARD_GAP,
  BEATDOWN_HAND_GAP,
  POSTURE_LABEL,
  MY_HP_DANGER,
  MY_HP_HEALTHY,
  OPP_LOW_HP,
  CLASS_KEY_TURNS,
  toNum,
  effectiveHp,
  nextMana,
  normalizeSpeed,
  scoreBeatdown,
  matchClassKeyTurn,
};
