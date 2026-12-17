"use strict";

// 双层中文名解析：先精确查牌库，未命中再按炉石衍生/抉择后缀回查主卡中文名。
function parseDerivedCardId(cardId) {
  try {
    const id = cardId == null ? "" : String(cardId).trim();
    if (!id) return null;
    let m = /^(.+?)([a-d])$/.exec(id);
    if (m && m[1]) return { baseId: m[1], kind: "choice" };
    m = /^(.+?)t(\d*)$/.exec(id);
    if (m && m[1]) return { baseId: m[1], kind: "token" };
    m = /^(.+?)([a-z]\d*)$/.exec(id);
    if (m && m[1]) return { baseId: m[1], kind: "other" };
    return null;
  } catch (_) {
    return null;
  }
}

function lookupName(id, opts) {
  try {
    const o = typeof opts === "function" ? { getCardMeta: opts } : opts || {};
    let meta = null;
    if (typeof o.getCardMeta === "function") meta = o.getCardMeta(id);
    else if (typeof o.getCardName === "function") {
      const n = o.getCardName(id);
      return typeof n === "string" ? n.trim() : "";
    } else {
      meta = require("./openCardDb").getCardMeta(id);
    }
    const name = meta && typeof meta.name === "string" ? meta.name.trim() : "";
    return name;
  } catch (_) {
    return "";
  }
}

function resolveCardNameZh(cardId, opts) {
  try {
    const id = cardId == null ? "" : String(cardId).trim();
    if (!id) return "";
    const exact = lookupName(id, opts);
    if (exact) return exact;
    const parsed = parseDerivedCardId(id);
    if (!parsed) return id;
    const base = lookupName(parsed.baseId, opts);
    if (!base) return id;
    if (parsed.kind === "choice") return `${base}（抉择）`;
    if (parsed.kind === "token") return `${base}（衍生）`;
    return base;
  } catch (_) {
    return cardId == null ? "" : String(cardId);
  }
}

module.exports = { parseDerivedCardId, resolveCardNameZh };
