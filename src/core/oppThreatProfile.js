"use strict";

// 对手未交反制全集：按 nextMana 过滤 remainingKeyCards，分 5 类并给 1 行策略提示。
const { getCardEffectText } = require("./cardTextIndex");
const TYPES = ["aoe", "removal", "heal", "freeze", "burn"];
const CATS = {
  aoe: {
    text: /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有(?:敌方)?随从|对所有其他随从造成/,
    name: /烈焰风暴|地狱烈焰|暴风雪|奉献|横扫|绝命乱斗|斗|闪电风暴|亵渎|扭曲虚空|烈焰轰击|魔爆术|火山爆发|灭世/,
  },
  removal: {
    text: /消灭(?:一个|1个)?(?:敌方)?随从|摧毁(?:一个|1个)?(?:敌方)?随从|变形|变羊|妖术|沉默|移回|闷棍|刺杀|致命射击|斩杀|即死|消灭目标|随机消灭/,
    name: /变羊术|变形术|妖术|暗言术|刺杀|闷棍|致命射击|消失|埋葬|精神控制|破法者|猫头鹰|沉默|退化|衰变|变形|变羊|移回/,
  },
  heal: {
    text: /恢复[^。；]{0,10}生命|回复[^。；]{0,10}生命|治疗|获得[^。；]{0,10}护甲|叠甲|护甲值/,
    name: /治疗|圣疗|愈合|恢复|滋养|盾牌格挡|护甲|叠甲|生命之树|雷诺|老司机|大地之鳞|救赎|真言术：盾|神圣新星|绝望祷言/,
  },
  freeze: {
    text: /冻结|冰冻|无法攻击|不能攻击|锁场/,
    name: /暴风雪|冰霜新星|冰环|冰锥|寒冰箭|冰冻陷阱|冰冻|冰封|霜冻|冻结|冰枪|雪崩/,
  },
  burn: {
    text: /造成[^。；]{0,16}伤害|使[^。；]{0,12}受到[^。；]{0,8}伤害|直接伤害|直伤|打脸/,
    name: /火球术|寒冰箭|闪电箭|刺骨|杀戮命令|月火术|炎爆术|火把|熔岩爆裂|冰枪术|心灵震爆|灵魂之火|暗影箭|奥术飞弹|奥术冲击|爆炸射击|爆炸陷阱|直伤|火球|炎爆|月火|斩杀/,
  },
};
const HINTS = {
  aoe: "清场(慎铺杂毛)",
  removal: "单解/变形(慎单押大哥)",
  heal: "回血(慎空手交直伤)",
  freeze: "冰冻/锁场(防被拖节奏)",
  burn: "直伤/斩杀(留意血线)",
};

function normMana(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function emptyByType() {
  return { aoe: [], removal: [], heal: [], freeze: [], burn: [] };
}

function lookup(store, keys, pick) {
  if (!store) return "";
  const cs = [store];
  if (store.cards) cs.push(store.cards);
  if (store.data) cs.push(store.data);
  for (const c of cs) {
    if (!c) continue;
    if (c instanceof Map) {
      for (const k of keys) if (c.has(k)) { const t = pick(c.get(k)); if (t) return t; }
    } else if (Array.isArray(c)) {
      for (const k of keys) {
        const h = c.find((x) => x && (x.cardId === k || x.id === k || x.dbf === k || x.dbfId === k || x.name === k));
        const t = pick(h);
        if (t) return t;
      }
    } else if (typeof c === "object") {
      for (const k of keys) if (c[k] !== undefined) { const t = pick(c[k]); if (t) return t; }
    }
  }
  return "";
}

function cardText(card, idx, db) {
  if (typeof card.text === "string" && card.text.trim()) return card.text.trim();
  const keys = [card.cardId, card.id, card.dbf, card.dbfId, card.name].filter((v) => v !== undefined && v !== null && v !== "");
  const pick = (v) => (typeof v === "string" ? v : v && typeof v === "object" ? v.text || v.cardText || v.description || v.textZh || v.zhText || "" : "");
  let t = idx ? lookup(idx, keys, pick) : "";
  if (!t && idx) {
    for (const k of keys) {
      try { t = getCardEffectText(String(k), idx) || ""; } catch (_) {}
      if (t) break;
    }
  }
  if (!t && db) t = lookup(db, keys, pick);
  return t || "";
}

/** 分析对手未交反制，返回 { nextMana, threats, byType, summary }。 */
function analyzeOpponentThreats(oppInference, opts = {}) {
  let nextMana = null;
  try {
    const o = opts && typeof opts === "object" ? opts : {};
    nextMana = normMana(o.nextMana);
    const byType = emptyByType();
    const threats = [];
    const cards = oppInference && Array.isArray(oppInference.remainingKeyCards) ? oppInference.remainingKeyCards : [];
    for (const card of cards) {
      if (!card || typeof card !== "object") continue;
      const remain = Number(card.remain);
      if (!Number.isFinite(remain) || remain <= 0) continue;
      const costN = Number(card.cost);
      const cost = Number.isFinite(costN) ? costN : 0;
      if (nextMana !== null && cost > nextMana) continue;
      const name = String(card.name || card.cardId || "").trim();
      const txt = cardText(card, o.cardTextIndex, o.db);
      if (!name && !txt) continue;
      const matched = TYPES.filter((t) => (txt ? CATS[t].text : CATS[t].name).test(txt || name));
      if (!matched.length) continue;
      const base = { cardId: String(card.cardId || ""), name: name || String(card.cardId || ""), cost, remain, types: matched.slice() };
      threats.push({ ...base, type: matched[0] });
      for (const t of matched) byType[t].push({ ...base, type: t });
    }
    const parts = TYPES.filter((t) => byType[t].length).map((t) => HINTS[t]);
    const summary = parts.length ? `${nextMana === null ? "敌下回合未交" : `敌下回合(${nextMana}费)未交`}：${parts.join("、")}` : "";
    return { nextMana, threats, byType, summary };
  } catch (_) {
    return { nextMana, threats: [], byType: emptyByType(), summary: "" };
  }
}

module.exports = { analyzeOpponentThreats };
