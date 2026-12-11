"use strict";

const fs = require("fs");
const path = require("path");
const { assert, mkEls } = require("../helpers");

const format = require("../../../src/renderer/format");
const domRefs = require("../../../src/renderer/domRefs");
const { createMulliganView } = require("../../../src/renderer/mulliganView");
const { createTacticalView } = require("../../../src/renderer/tacticalView");

/**
 * 25. D53 渲染层拆分（一）：格式化 / 节点表 / 起手卡 / 战术横幅。
 *
 * 不碰真 DOM —— 用假元素桩住 classList / dataset / innerHTML，断言「给了什么状态吐什么片段」。
 * 重点是拆分后最容易走样的规则：必斩让位、去重、样本门槛、脏值兜底。
 */

const RENDERER_DIR = path.join(__dirname, "../../../src/renderer");

function testElectronFree() {
  const names = [
    "format.js",
    "domRefs.js",
    "mulliganView.js",
    "tacticalView.js",
    "statsView.js",
    "panelViews.js",
    "app.js",
  ];
  for (const name of names) {
    const src = fs.readFileSync(path.join(RENDERER_DIR, name), "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${name} 不应 require electron`);
    assert(!/\bnew\s+BrowserWindow\b/.test(src), `${name} 不应构造 BrowserWindow`);
  }
  // 入口只做装配：具体面板的 HTML 片段不该再出现在 app.js 里
  const app = fs.readFileSync(path.join(RENDERER_DIR, "app.js"), "utf8");
  assert(
    !/stats-kpi-card|postgame-item|card-tile|tactical-step-item/.test(app),
    "app.js 不应再拼装面板 HTML"
  );
}

/* ---------------------------- 格式化 ---------------------------- */

function testFormat() {
  // 1) esc 覆盖五个实体，null/undefined 归一为空串
  assert(format.esc("<b>&\"'") === "&lt;b&gt;&amp;&quot;&#39;", "esc 要转义五个实体");
  assert(format.esc(null) === "" && format.esc(undefined) === "", "空值转义成空串");

  // 2) pad2：两位补零；空值补成 "00"（既有行为，拆分不改口径）
  assert(format.pad2(3) === "03" && format.pad2(12) === "12", "pad2 只补到两位");
  assert(format.pad2(null) === "00", "pad2 遇空值补成 00");

  // 3) fmtImpact：正数带 +、负数带 -、非数字给破折号
  assert(format.fmtImpact(2.34) === "+2.3pp", "正增益带加号并保留一位");
  assert(format.fmtImpact(-1) === "-1.0pp", "负增益保留负号");
  assert(format.fmtImpact(null) === "—" && format.fmtImpact("abc") === "—", "非数字给破折号");

  // 4) 胜率：null 不给 0%，四舍五入到整数
  assert(format.fmtWr(null) === "—" && format.fmtWr(undefined) === "—", "无胜率不许显示 0%");
  assert(format.fmtWr(52.6) === "53%", "胜率取整");
  assert(
    format.wrTone(52) === "good" && format.wrTone(47.9) === "bad" && format.wrTone(50) === "",
    "胜率色调三段"
  );
  assert(format.wrTone(null) === "", "无胜率不给色调");

  // 5) 状态点四态
  assert(format.getStatusDotClass(null) === "warn", "无状态给 warn");
  assert(format.getStatusDotClass({ game: { phase: "MULLIGAN" } }) === "mulligan", "选牌阶段优先");
  assert(format.getStatusDotClass({ logConfig: { configured: false } }) === "err", "配置缺失给 err");
  assert(
    format.getStatusDotClass({ logConfig: { configured: true }, watcherStatus: { status: "watching" } }) === "ok",
    "监听中给 ok"
  );

  // 6) 北京时间：+8 小时，非法值原样返回
  assert(format.formatBeijing("2026-12-11T04:00:00.000Z") === "12-11 12:00", "北京时间要 +8");
  assert(format.formatBeijing("bad") === "bad", "非法时间原样返回");
  assert(format.formatBeijing("") === "", "空值给空串");

  // 7) 本地时分
  const ts = new Date(2026, 11, 11, 9, 5).getTime();
  assert(format.fmtLocalHHMM(ts) === "09:05", "本地时分两位补零");
  assert(format.fmtLocalHHMM(null) === "", "无时间戳给空串");
}

/* ---------------------------- 节点表 ---------------------------- */

function testDomRefs() {
  const seen = [];
  const doc = {
    getElementById(id) {
      seen.push(id);
      return { id };
    },
  };
  const els = domRefs.collectEls(doc);
  assert(Object.keys(els).length === domRefs.IDS.length, "节点表键数必须与 id 清单一致");
  assert(els.miniBar.id === "miniBar" && els.statsDeviationBody.id === "statsDeviationBody", "键名与 id 一致");
  assert(seen.length === domRefs.IDS.length, "每个 id 都要查一次");

  // 缺节点 / 缺文档都不许炸，缺的给 null
  const empty = domRefs.collectEls({ getElementById: () => null });
  assert(empty.miniBar === null, "节点不存在时给 null");
  const noDoc = domRefs.collectEls(null);
  assert(noDoc.miniBar === null, "没有文档时也要给 null 而不是抛错");
}

/* ---------------------------- 起手卡 / 空闲总览 ---------------------------- */

function testMulliganView() {
  const els = mkEls(domRefs.IDS);
  const view = createMulliganView({ els, format });

  // 1) 四张及以上切 cols-4；卡片带 verdict 与增益
  view.renderCards({
    sideLabel: "先手",
    cards: [
      {
        name: "火球术",
        cardId: "CS2_029",
        cost: 4,
        artUrl: "http://x/a.png",
        verdict: { tone: "keep", label: "留" },
        baseImpact: 2.3,
        keepRate: 61.4,
        sample: 1234,
      },
      { name: "寒冰箭", cardId: "CS2_001", cost: 2, artUrl: "", verdict: null, baseImpact: null, sample: 0 },
      { name: "奥术<飞弹>", cardId: "CS2_023", cost: 1, artUrl: "", verdict: null, baseImpact: null },
      { name: "变羊术", cardId: "CS2_022", cost: 4, artUrl: "", verdict: null, baseImpact: null },
    ],
  });
  assert(els.mulliganGrid.classList.contains("cols-4"), "四张卡要切 cols-4");
  assert(els.mulliganGrid.innerHTML.includes("card-tile tone-keep"), "verdict 决定卡片色调");
  assert(els.mulliganGrid.innerHTML.includes("+2.3pp"), "增益按 pp 格式化");
  assert(els.mulliganGrid.innerHTML.includes("留率 61%"), "留率取整");
  assert(els.mulliganGrid.innerHTML.includes("暂无该卡样本"), "无样本要说明，不许显示 0");
  assert(els.mulliganGrid.innerHTML.includes("&lt;飞弹&gt;"), "卡名要转义");

  // 2) 空建议不炸，且不该留 cols-4
  view.renderCards(null);
  assert(els.mulliganGrid.innerHTML === "", "空建议渲染成空串");
  assert(!els.mulliganGrid.classList.contains("cols-4"), "空建议要撤掉 cols-4");

  // 3) 空闲总览：非标准模式优先提示；缺 overview 时给加载中文案
  view.renderIdleOverview({
    game: { phase: "IDLE", ignoredMode: true },
    selectedDeckMeta: null,
    deckOverview: null,
  });
  assert(els.idleStatusText.textContent.includes("酒馆战棋"), "忽略模式要有专门文案");
  assert(els.overviewColumns.innerHTML.includes("正在加载"), "缺总览时给加载中");

  // 4) 有总览：留/换各成 chip，胜率按 % 显示
  view.renderIdleOverview({
    game: { phase: "IN_GAME" },
    selectedDeckMeta: { classZh: "法师", winrate: 53.2, games: 1200 },
    deckOverview: {
      play: { winrate: 52.5, keep: [{ name: "火球术", impact: 1.2 }], drop: [] },
      coin: { winrate: null, keep: [], drop: [{ name: "寒冰箭", impact: -0.4 }] },
    },
  });
  assert(els.idleDeckStats.textContent.includes("法师"), "卡组元信息要显示职业");
  assert(els.overviewColumns.innerHTML.includes("留 火球术"), "必留要有 chip");
  assert(els.overviewColumns.innerHTML.includes("换 寒冰箭"), "换牌要有 chip");
  assert(els.overviewColumns.innerHTML.includes("暂无显著必留"), "先手无必留时要有兜底文案");
}

/* ---------------------------- 战术横幅 ---------------------------- */

function testTacticalView() {
  const els = mkEls(domRefs.IDS);
  let heightSyncs = 0;
  const view = createTacticalView({
    els,
    format,
    syncHeight: () => {
      heightSyncs += 1;
    },
  });

  // 1) 非我方回合：整条收起，徽标与按钮一起藏
  view.renderTactical({ active: true, isMyTurn: false });
  assert(els.tacticalBar.hidden && els.miniTacticalBadge.hidden, "非我方回合要收起");
  assert(els.aiCoachBtn.hidden, "收起时 AI 教练按钮也要藏");
  assert(heightSyncs > 0, "每次渲染都要重算窗口高度");

  // 2) 必斩：红条 + 姿态让位 + 步骤用「查看步骤」
  view.renderTactical({
    active: true,
    isMyTurn: true,
    hasLethal: true,
    maxTotalDamage: 18,
    oppEffectiveHp: 15,
    boardFaceDamage: 10,
    handAndPowerDamage: 8,
    posture: { label: "叫杀", code: "lethal_push", reason: "两回合内可斩" },
    lethalSteps: ["先打脸", "再补刀"],
    warnings: [{ code: "mill_risk", label: "爆牌风险", severity: "warn" }],
    handCount: 9,
  });
  assert(els.tacticalBar.classList.contains("lethal"), "必斩要红条");
  assert(els.miniTacticalBadge.textContent.includes("斩杀 18/15"), "徽标显示斩杀进度");
  assert(els.miniTacticalBadge.textContent.includes("9张"), "爆牌风险要带手牌张数");
  assert(els.tacticalPosture.hidden === true, "必斩时姿态必须让位");
  assert(els.tacticalSummaryText.textContent.includes("可斩杀 18 / 敌 15"), "摘要给可斩杀");
  assert(els.tacticalSummaryText.textContent.includes("场攻 10 + 手牌/技能 8"), "摘要要拆解伤害来源");
  assert(els.tacticalStepsToggle.textContent === "查看步骤", "必斩用「查看步骤」");
  assert(els.aiCoachBtn.hidden === true, "必斩时不给 AI 教练按钮");

  // 3) 展开步骤：序号两位补零，文案变成「收起」
  view.toggleSteps();
  assert(els.tacticalStepsBox.hidden === false, "点一次要展开");
  assert(els.tacticalStepsList.innerHTML.includes("01"), "步骤序号两位补零");
  assert(els.tacticalStepsToggle.textContent === "收起步骤", "展开后文案要变");
  view.toggleSteps();
  assert(view.isStepsOpen() === false, "再点一次要收起");

  // 4) 有建议：非红条、姿态显示、文案用「出牌建议」
  view.renderTactical({
    active: true,
    isMyTurn: true,
    hasLethal: false,
    boardFaceDamage: 4,
    oppEffectiveHp: 22,
    handAndPowerDamage: 0,
    posture: { label: "抢血", code: "race", reason: "对面空场" },
    playSuggestion: { summary: "打脸", reason: "对面没解", steps: ["随从打脸"] },
    warnings: [],
  });
  assert(!els.tacticalBar.classList.contains("lethal"), "非必斩不红条");
  assert(els.tacticalPosture.hidden === false && els.tacticalPosture.textContent === "抢血", "姿态要显示");
  assert(els.tacticalPosture.dataset.posture === "race", "姿态码落到 dataset");
  assert(els.tacticalStepsToggle.textContent === "出牌建议", "建议模式用「出牌建议」");
  assert(els.tacticalStepsList.innerHTML.includes("思路：对面没解"), "建议要带思路");

  // 5) AI 教练按钮：加载中写「思考中」，关掉配置就藏
  view.syncAiCoachBtn({ enabled: true, status: "loading" });
  assert(els.aiCoachBtn.textContent === "思考中...", "加载中要写思考中");
  view.syncAiCoachBtn({ enabled: false, status: "idle" });
  assert(els.aiCoachBtn.hidden === true, "关闭教练后按钮要藏");

  // 6) 迷你条徽标：没有步骤时不该展开
  view.renderTactical({ active: true, isMyTurn: true, hasLethal: false, warnings: [], boardFaceDamage: 0 });
  assert(view.openStepsForCurrent() === false, "没有步骤时徽标点击不展开");
  assert(view.isStepsOpen() === false, "不该把展开态置真");
}

module.exports = async function testRendererModules() {
  console.log("\n=== 25. D53 渲染层拆分（一）格式化 / 节点表 / 起手卡 / 战术横幅 ===");
  testElectronFree();
  testFormat();
  testDomRefs();
  testMulliganView();
  testTacticalView();
  console.log("  [PASS] 零 Electron + 纯函数格式化与节点表 + 起手去重/必斩让位/步骤开关");
};
