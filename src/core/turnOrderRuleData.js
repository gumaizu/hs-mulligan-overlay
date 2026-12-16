"use strict";

/**
 * D78/D95/D96 纯数据表：0 费跳费牌名/文本、扣分常量、兆示与抽牌战吼白名单。
 * 只放静态数据，不含判定逻辑；判定仍在 turnOrderRules.js 单点实现。
 */
const { CRITICAL_HP } = require("./constants");

/** 0 费「先打再付」的牌：硬币 / 激活 / 伺机待发（名字兜底，文本是主判据）。 */
const RAMP_NAMES = new Set(["幸运币", "硬币", "thecoin", "激活", "伺机待发", "伪造的硬币"]);
const RAMP_TEXT_RE = /法力水晶|法力值消耗减少|消耗减少|费用减少/;

/** 手牌到这个数就别再往前塞信息牌了——再抽要爆牌。 */
const HAND_ROOM = 9;
const PENALTY_CORE = 18;
const PENALTY_COMBO = 12;
const MAX_PENALTY = 24;
const HERO_ONLY_PENALTY = 12;
const DANGER_HP = CRITICAL_HP;
const CORE_MIN_COST = 6;

/** 兹伊 5/5：低费杂毛吃掉双倍战吼 / 送对手抽牌的扣分与阈值。 */
const ZEE_ID = "JAIL_800hp2";
const ZEE_WASTE_PENALTY = 24;
const ZEE_OPP_DRAW_PENALTY = 32;
const ZEE_CHEAP_COST = 2;
const OPP_DRAW_MILL_HAND = 8;
/** 低费兆示核心怪：双倍战吼正是它要的收益，不能当杂毛罚。 */
const ZEE_OMEN_CORE_IDS = new Set(["CATA_565"]);
const OPP_DRAW_BATTLECRY_IDS = new Set(["DMF_067"]);
const OPP_DRAW_BATTLECRY_NAMES = new Set(["奖品商贩"]);
const OPP_DRAW_TEXT_RE = /每个玩家抽|双方[^。；]{0,6}抽|对手抽/;
const PURE_SELF_BATTLECRY_IDS = new Set(["DINO_411", "CATA_565", "CATA_497"]);
const PURE_SELF_BATTLECRY_NAMES = new Set(["神圣布蛋者", "天空之墙哨兵", "奥卓克希昂"]);

module.exports = {
  RAMP_NAMES, RAMP_TEXT_RE, HAND_ROOM, PENALTY_CORE, PENALTY_COMBO, MAX_PENALTY,
  HERO_ONLY_PENALTY, DANGER_HP, CORE_MIN_COST, ZEE_ID, ZEE_WASTE_PENALTY,
  ZEE_OPP_DRAW_PENALTY, ZEE_CHEAP_COST, OPP_DRAW_MILL_HAND, ZEE_OMEN_CORE_IDS,
  OPP_DRAW_BATTLECRY_IDS, OPP_DRAW_BATTLECRY_NAMES, OPP_DRAW_TEXT_RE,
  PURE_SELF_BATTLECRY_IDS, PURE_SELF_BATTLECRY_NAMES,
};
