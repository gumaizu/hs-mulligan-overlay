"use strict";

// 嵌套 Power.log 块栈：为 BLOCK_START/END、ZONE_CHANGE、SECRET_PLAYED
// 提供 rootEntityId / parentEntityId / parentCardId 因果归属元数据。
function createBlockStack() {
  let frames = [];

  function push(type, entityId, cardId) {
    const parent = frames.length ? frames[frames.length - 1] : null;
    const root = frames.length ? frames[0] : null;
    const id = entityId || 0;
    const cid = cardId || "";
    frames.push({ type: type || "", entityId: id, cardId: cid });
    return {
      type: type || "",
      entityId: id || undefined,
      cardId: cid || undefined,
      depth: frames.length,
      rootEntityId: (root ? root.entityId : id) || undefined,
      parentEntityId: (parent && parent.entityId) || undefined,
      parentCardId: (parent && parent.cardId) || undefined,
    };
  }

  function pop() {
    const frame = frames.pop();
    if (!frame) return {};
    return {
      type: frame.type || undefined,
      entityId: frame.entityId || undefined,
      cardId: frame.cardId || undefined,
      depth: frames.length,
    };
  }

  function meta(base, entities, creatorId) {
    const parent = frames.length ? frames[frames.length - 1] : null;
    const root = frames.length ? frames[0] : null;
    const out = Object.assign({}, base);
    if (creatorId !== undefined) {
      const ce = creatorId || (parent && parent.entityId) || undefined;
      const ent = creatorId && entities && entities.get(creatorId);
      const cc = (ent && ent.cardId) || (parent && parent.cardId) || undefined;
      if (ce !== undefined) out.creatorEntityId = ce;
      if (cc !== undefined) out.creatorCardId = cc;
    }
    if (parent) {
      if (parent.type) out.blockType = parent.type;
      if (parent.cardId) out.parentCardId = parent.cardId;
      if (root && root.entityId) out.rootEntityId = root.entityId;
    }
    return out;
  }

  function reset() {
    frames = [];
  }

  return { push, pop, meta, reset };
}

module.exports = { createBlockStack };
