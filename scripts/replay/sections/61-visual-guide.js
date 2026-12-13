"use strict";

const { assert } = require("../helpers");
const {
  ANCHORS,
  handCardBox,
  boardSlotBox,
  anchorBox,
  resolveBoardLayout,
} = require("../../../src/core/guideLayout");
const {
  VisualGuideEngine,
  normalizeStepList,
} = require("../../../src/core/guideEngine");
const { GuideOverlayController } = require("../../../src/main/guideOverlay");

/** 61. 16:9 透明视觉指引：坐标映射 + 校准 + 步骤自动推进 + 偏离刷新 + 选牌避让。 */
module.exports = async function testVisualGuide() {
  console.log("\n=== 61. 16:9 透明视觉指引模式（坐标 / 推进 / 避让 / 穿透） ===");

  // 1) 手牌 1-10 张坐标单调、边界安全、扇形分布
  for (let n = 1; n <= 10; n++) {
    let prevX = -1;
    for (let i = 0; i < n; i++) {
      const b = handCardBox(i, n);
      assert(b.x > prevX, `${n}张手牌第${i + 1}张 x 应严格递增`);
      assert(b.x > 0.1 && b.x < 0.9 && b.y > 0.8 && b.y <= 0.98, `${n}张手牌应在底部手牌带内`);
      prevX = b.x;
    }
  }
  const edge = handCardBox(0, 9);
  const mid = handCardBox(4, 9);
  assert(edge.y > mid.y, "9张手牌边缘牌 y 应略低于中心（轻微扇形弧度）");

  // 2) 双方战场 1-7 随从居中对称 + 固定锚点 + layoutCalibration 校准
  for (let n = 1; n <= 7; n++) {
    const first = boardSlotBox("me", 0, n);
    const last = boardSlotBox("me", n - 1, n);
    assert(Math.abs((first.x + last.x) / 2 - 0.5) < 1e-6, `${n}怪应严格关于 0.5 居中`);
  }
  const cal = { dx: 0.02, dy: -0.01, scaleX: 1, scaleY: 1, zones: { end_turn: { dx: -0.01, dy: 0 } } };
  const rawEnd = anchorBox("end_turn");
  const calEnd = anchorBox("end_turn", cal);
  assert(Math.abs(calEnd.x - (rawEnd.x + 0.01)) < 1e-6, "全局与分区校准应线性叠加");
  assert(Math.abs(calEnd.y - (rawEnd.y - 0.01)) < 1e-6, "y 校准应生效");

  const layout = resolveBoardLayout({
    me: {
      hand: [{ id: 2, pos: 2 }, { id: 1, pos: 1 }],
      minions: [{ id: 11, pos: 2 }],
      locations: [{ id: 12, pos: 1 }],
    },
    opp: { minions: [{ id: 21, pos: 1 }] },
  });
  assert(layout.handById.get("1").x < layout.handById.get("2").x, "手牌按 pos 排序映射");
  assert(layout.myBoardById.get("12").x < layout.myBoardById.get("11").x, "地标与随从按 pos 合并占位");
  console.log("  [PASS] 16:9 手牌(1-10)/战场(1-7)/地标/固定锚点与 layoutCalibration 校准正确");

  // 3) 步骤绑定、自动推进与最终「结束回合」引导
  const snap1 = {
    active: true,
    turn: 9,
    isMyTurn: true,
    mana: { avail: 3, max: 5 },
    me: {
      hp: 25,
      rem: 0,
      heroPower: { cost: 2, ready: true },
      hand: [
        { id: 101, pos: 1, cardId: "WC_042", name: "哀嚎蒸汽", cost: 1, type: "M" },
        { id: 102, pos: 2, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" },
      ],
      minions: [{ id: 201, pos: 1, name: "冰川裂片", atk: 2, hp: 1, rem: 1 }],
    },
    opp: {
      hp: 20,
      minions: [{ id: 301, pos: 1, name: "森金持盾卫士", atk: 3, hp: 5, taunt: true }],
    },
  };
  const engine = new VisualGuideEngine();
  engine.setEnabled(true);
  engine.onBoardUpdate(snap1);
  let frame = engine.onCoachUpdate({
    status: "ready",
    signature: "sig-t5",
    steps: ["打出 哀嚎蒸汽", "冰川裂片 攻击 森金持盾卫士", "寒冰箭 解 森金持盾卫士"],
    reason: "站场解嘲讽",
  });
  assert(frame.active && frame.stepIndex === 1 && frame.instruction === "打出 哀嚎蒸汽", "第1步应高亮打出哀嚎蒸汽");
  assert(frame.arrowStyle === "play" && Math.abs(frame.toBox.x - ANCHORS.board_center.x) < 1e-6, "无目标出牌应指向战场中央");

  // 玩家打出了哀嚎蒸汽 -> 自动跳到第2步「冰川裂片 攻击 森金持盾卫士」
  const snap2 = {
    ...snap1,
    mana: { avail: 2, max: 5 },
    me: {
      ...snap1.me,
      hand: [snap1.me.hand[1]],
      minions: [...snap1.me.minions, { id: 101, pos: 2, name: "哀嚎蒸汽", atk: 3, hp: 2, rem: 0 }],
    },
  };
  frame = engine.onBoardUpdate(snap2);
  assert(frame.active && frame.stepIndex === 2 && frame.arrowStyle === "attack", `第2步应自动推进到攻击：实际 ${frame.instruction}`);
  assert(frame.instruction.includes("冰川裂片") && frame.instruction.includes("森金"), "攻击步应标出起点和目标");

  // 冰川裂片已撞死/rem归零 -> 自动跳到第3步「寒冰箭 -> 森金持盾卫士」
  const snap3 = {
    ...snap2,
    me: { ...snap2.me, minions: [{ id: 101, pos: 1, name: "哀嚎蒸汽", atk: 3, hp: 2, rem: 0 }] },
    opp: { ...snap2.opp, minions: [{ id: 301, pos: 1, name: "森金持盾卫士", atk: 3, hp: 3, taunt: true }] },
  };
  frame = engine.onBoardUpdate(snap3);
  assert(frame.active && frame.stepIndex === 3 && frame.arrowStyle === "play", "第3步应推进到寒冰箭指向目标");
  assert(Math.abs(frame.toBox.y - 0.405) < 0.02, "有目标法术箭头终点应对准敌方随从");

  // 寒冰箭打完 -> 费用耗尽自动引导「结束回合」
  const snap4 = {
    ...snap3,
    mana: { avail: 0, max: 5 },
    me: { ...snap3.me, hand: [], heroPower: { cost: 2, ready: false } },
    opp: { ...snap3.opp, minions: [] },
  };
  frame = engine.onBoardUpdate(snap4);
  assert(frame.active && frame.kind === "end_turn" && frame.instruction === "点击 结束回合", "步骤耗尽应指引结束回合");

  // 4) 偏离推荐后跟随新一轮教练方案；发现/选牌期间自动避让；对手回合自动熄灭
  const deviated = engine.onCoachUpdate({
    status: "ready",
    signature: "sig-new",
    actions: [{ kind: "hero_power", name: "英雄技能", cost: 2 }],
    steps: ["点英雄技能"],
  });
  assert(deviated.kind === "end_turn", "未匹配新盘面/费用不足时按当前状态判定");
  engine.onBoardUpdate({ ...snap3, mana: { avail: 2, max: 5 }, me: { ...snap3.me, hand: [], heroPower: { cost: 2, ready: true } } });
  const hpFrame = engine.onCoachUpdate({
    status: "ready",
    signature: "sig-hp",
    actions: [{ kind: "hero_power", name: "英雄技能", cost: 2 }],
    steps: ["点英雄技能"],
  });
  assert(hpFrame.active && hpFrame.kind === "hero_power", "偏离重算后应立即切换到新步骤");

  assert(!engine.setChoiceActive(true).active, "贴牌条/发现选牌激活时应自动暂停避让");
  assert(engine.setChoiceActive(false).active, "选牌结束应立即恢复引导");
  assert(!engine.onBoardUpdate({ ...snap3, isMyTurn: false }).active, "非我方回合应熄灭");

  // 5) 主进程控制器验证零键鼠、强制鼠标穿透、focusable:false、screen-saver
  const calls = [];
  class FakeWin {
    constructor(opts) { calls.push({ type: "create", opts }); this._vis = false; this.webContents = { isDestroyed: () => false, on: () => {}, send: (ch, p) => calls.push({ type: "send", ch, p }) }; }
    setAlwaysOnTop(v, lvl) { calls.push({ type: "top", v, lvl }); }
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(v, o) { calls.push({ type: "ignore", v, o }); }
    setBounds() {}
    showInactive() { this._vis = true; calls.push({ type: "showInactive" }); }
    hide() { this._vis = false; }
    isVisible() { return this._vis; }
    isDestroyed() { return false; }
    loadFile() {}
    close() {}
    on() {}
  }
  const ctrl = new GuideOverlayController({
    BrowserWindow: FakeWin,
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    htmlPath: "guideOverlay.html",
    preloadPath: "preload.js",
  });
  ctrl.setEnabled(true);
  ctrl.onBoardUpdate(snap1);
  ctrl.onCoachUpdate({ status: "ready", signature: "s", steps: ["打出 哀嚎蒸汽"] });
  const created = calls.find((c) => c.type === "create");
  assert(created && created.opts.transparent && created.opts.frame === false && created.opts.focusable === false, "引导窗必须透明无边框不抢焦点");
  const ignores = calls.filter((c) => c.type === "ignore");
  assert(ignores.length > 0 && ignores.every((c) => c.v === true && c.o && c.o.forward === true), "引导窗必须始终强制鼠标穿透");
  assert(calls.some((c) => c.type === "top" && c.lvl === "screen-saver"), "引导窗必须使用 screen-saver 置顶");

  const acts = normalizeStepList({ status: "ready", steps: ["寒冰箭 解 森金持盾卫士"] }, snap1);
  assert(acts[0].kind === "play", "手牌解场文本应识别为指向性出牌");
  console.log("  [PASS] 自动推进 / 偏离刷新 / 选牌避让 / 全屏鼠标穿透约束全部通过");
};
