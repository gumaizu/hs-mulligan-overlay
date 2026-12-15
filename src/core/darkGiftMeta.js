"use strict";

/**
 * 黑暗之赐（Dark Gift）全量衍生牌/附魔词典与发现加分规则（纯 Node，零 Electron）。
 * 词条全部核对自暴雪官方 cards-all.json 与真实 Power.log。
 */

const { normalizeCardId } = require("./constants");

const DARK_GIFT_CARDS = {
  EDR_102T: { name: "黑暗之赐", cost: 0, type: "S", text: "梦魇的恩赠", shortTag: "黑暗之赐" },
  EDR_100T: { name: "起床怒气", cost: 0, type: "S", text: "+3攻击力和吸血。", shortTag: "+3攻吸血" },
  EDR_100TE: { name: "起床怒气", cost: 0, type: "E", text: "+3攻击力和吸血。", shortTag: "+3攻吸血" },
  EDR_100T1: { name: "休憩饱足", cost: 0, type: "S", text: "+2/+2和扰魔。", shortTag: "+2/+2扰魔" },
  EDR_100T1E: { name: "休憩饱足", cost: 0, type: "E", text: "+2/+2和扰魔。", shortTag: "+2/+2扰魔" },
  EDR_100T2: {
    name: "短小利爪",
    cost: 0,
    type: "S",
    text: "法力值消耗减少（2）点，但拥有-2攻击力。",
    shortTag: "-2费-2攻",
  },
  EDR_100T2E: {
    name: "短小利爪",
    cost: 0,
    type: "E",
    text: "法力值消耗减少（2）点，但拥有-2攻击力。",
    shortTag: "-2费-2攻",
  },
  EDR_100T3: { name: "衣甲厚实", cost: 0, type: "S", text: "+4生命值和嘲讽。", shortTag: "+4血嘲讽" },
  EDR_100T3E: { name: "衣甲厚实", cost: 0, type: "E", text: "+4生命值和嘲讽。", shortTag: "+4血嘲讽" },
  EDR_100T4: { name: "心中的恶魔", cost: 0, type: "S", text: "亡语：抽两张牌。", shortTag: "亡语抽2" },
  EDR_100T4E: { name: "心中的恶魔", cost: 0, type: "E", text: "亡语：抽两张牌。", shortTag: "亡语抽2" },
  EDR_100T5: {
    name: "活体梦魇",
    cost: 0,
    type: "S",
    text: "当你使用本牌时，召唤一个它的2/2的复制。",
    shortTag: "召2/2复制",
  },
  EDR_100T5E: {
    name: "活体梦魇",
    cost: 0,
    type: "E",
    text: "当你使用本牌时，召唤一个它的2/2的复制。",
    shortTag: "召2/2复制",
  },
  EDR_100T5E2: { name: "小小梦魇", cost: 0, type: "E", text: "1/1。", shortTag: "1/1" },
  EDR_100T5E5: { name: "活体梦魇", cost: 0, type: "E", text: "2/2。", shortTag: "2/2" },
  EDR_100T6: { name: "梦境行者", cost: 0, type: "S", text: "冲锋", shortTag: "冲锋" },
  EDR_100T6E: { name: "隐匿梦行", cost: 0, type: "E", text: "冲锋", shortTag: "冲锋" },
  EDR_100T7: { name: "粗暴唤醒", cost: 0, type: "S", text: "本随从的战吼会触发两次。", shortTag: "双倍战吼" },
  EDR_100T7E: { name: "粗暴唤醒", cost: 0, type: "E", text: "本随从的战吼会触发两次。", shortTag: "双倍战吼" },
  EDR_100T7E1: { name: "扭曲双重战吼", cost: 0, type: "E", text: "所选的随从会触发两次其战吼。", shortTag: "双倍战吼" },
  EDR_100T8: { name: "甜美梦境", cost: 0, type: "S", text: "+4/+5。将本牌置于你的牌库顶。", shortTag: "+4/+5置顶" },
  EDR_100T8E: { name: "混乱强化", cost: 0, type: "E", text: "+3/+3并打乱属性值。", shortTag: "+3/+3" },
  EDR_100T8E1: { name: "甜美梦境", cost: 0, type: "E", text: "+4/+5。", shortTag: "+4/+5" },
  EDR_100T9: {
    name: "回荡恐怖",
    cost: 0,
    type: "S",
    text: "复生。复生时会具有所有生命值和附加效果。",
    shortTag: "满血复生",
  },
  EDR_100T9E: {
    name: "回荡恐怖",
    cost: 0,
    type: "E",
    text: "复生。复生时会具有所有生命值和附加效果。",
    shortTag: "满血复生",
  },
  EDR_100T10: {
    name: "梦魇之鳞",
    cost: 0,
    type: "S",
    text: "拥有一道承受3次伤害才会破灭的圣盾。",
    shortTag: "3层圣盾",
  },
  EDR_100T13: { name: "鹰身人之爪", cost: 0, type: "S", text: "圣盾，风怒", shortTag: "圣盾风怒" },
  EDR_100T13E: { name: "鹰身人之爪", cost: 0, type: "E", text: "圣盾，风怒", shortTag: "圣盾风怒" },
};

function lookupDarkGift(rawId) {
  const id = String(rawId || "").trim();
  if (!id) return null;
  const upper = id.toUpperCase();
  if (DARK_GIFT_CARDS[upper]) return DARK_GIFT_CARDS[upper];
  const norm = String(normalizeCardId(id) || "").toUpperCase();
  return (norm && DARK_GIFT_CARDS[norm]) || null;
}

function shortDarkGiftTag(bonus) {
  if (!bonus || typeof bonus !== "object") return "";
  const hit = lookupDarkGift(bonus.cardId);
  if (hit && hit.shortTag && hit.name !== "黑暗之赐") {
    return hit.shortTag;
  }
  const name = String(bonus.name || "").trim();
  if (name && name !== "黑暗之赐") return name.slice(0, 5);
  return bonus.isDarkGift ? "黑暗之赐" : "";
}

/** 结合候选牌面特征与黑暗之赐词条给出情境加分（仅作用于发现打分）。 */
function scoreDarkGiftBonus({ bonuses = [], cardText = "", atk = null, cost = null, situation = "", handCount = 0 } = {}) {
  const list = Array.isArray(bonuses) ? bonuses : [];
  if (!list.length) return { scoreDelta: 0, shortTag: "", reasonHint: "" };
  let scoreDelta = 0;
  let shortTag = "";
  let reasonHint = "";
  const txt = String(cardText || "");
  const isBattlecry = /战吼/.test(txt);
  const atkNum = Number(atk);
  const costNum = Number(cost);

  for (const b of list) {
    if (!b) continue;
    const hit = lookupDarkGift(b.cardId);
    const id = String(b.cardId || "").toUpperCase();
    const tag = shortDarkGiftTag(b);
    if (!shortTag && tag) shortTag = tag;
    const combined = `${(hit && hit.name) || b.name || ""} ${(hit && hit.text) || b.text || ""}`;

    if (/EDR_100T7/.test(id) || /战吼.*两次/.test(combined)) {
      const pts = isBattlecry ? 18 : 2;
      scoreDelta += pts;
      if (isBattlecry && !reasonHint) reasonHint = "双倍战吼";
    } else if (/EDR_100T6/.test(id) || /冲锋/.test(combined)) {
      const pts = situation === "lethal" ? 22 : 14;
      scoreDelta += pts;
      if (!reasonHint) reasonHint = "冲锋";
    } else if (/EDR_100T9/.test(id) || /复生/.test(combined)) {
      scoreDelta += 15;
      if (!reasonHint) reasonHint = "满血复生";
    } else if (/EDR_100T13/.test(id) || /风怒/.test(combined)) {
      scoreDelta += 14;
      if (!reasonHint) reasonHint = "圣盾风怒";
    } else if (/EDR_100T5/.test(id) || /2\/2的复制/.test(combined)) {
      scoreDelta += 12;
      if (!reasonHint) reasonHint = "2/2复制";
    } else if (/EDR_100T(?:$|E$)|EDR_100T3/.test(id) || /吸血|嘲讽/.test(combined)) {
      scoreDelta += situation === "defend" ? 14 : 9;
      if (!reasonHint) reasonHint = /吸血/.test(combined) ? "+3攻吸血" : "+4血嘲讽";
    } else if (/EDR_100T4/.test(id) || /抽两张牌/.test(combined)) {
      const pts = Number(handCount) < 9 ? 10 : -5;
      scoreDelta += pts;
      if (pts > 0 && !reasonHint) reasonHint = "亡语抽2";
    } else if (/EDR_100T1(?:$|E$)|EDR_100T10|EDR_100T8/.test(id)) {
      scoreDelta += 10;
      if (!reasonHint && tag) reasonHint = tag;
    } else if (/EDR_100T2/.test(id) || /消耗减少（2）/.test(combined)) {
      const ok = Number.isFinite(costNum) && costNum >= 2 && (!Number.isFinite(atkNum) || atkNum >= 3);
      scoreDelta += ok ? 8 : 3;
      if (ok && !reasonHint) reasonHint = "减2费";
    }
  }
  return { scoreDelta, shortTag, reasonHint };
}

module.exports = {
  DARK_GIFT_CARDS,
  lookupDarkGift,
  shortDarkGiftTag,
  scoreDarkGiftBonus,
};
