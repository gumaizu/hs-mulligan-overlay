"use strict";

const fs = require("fs");
const path = require("path");
const { assert, mkEls } = require("../helpers");

const format = require("../../../src/renderer/format");
const { esc, renderCardRows, renderThreatRows } = require("../../../src/renderer/trackerRows");
const { createSetupView } = require("../../../src/renderer/setupView");
const { createDeckPicker } = require("../../../src/renderer/deckPicker");

/**
 * 25. D53 渲染层拆分（一）：格式化 / 记牌行 / 设置表单 / 卡组切换。
 *
 * 不碰真 DOM —— 用假元素桩住 classList / dataset / innerHTML，断言「给了什么状态吐什么片段」。
 * 重点是拆分后最容易走样的规则：去重、样本门槛、脏值兜底。
 *
 * D73：主悬浮窗（`domRefs` / `mulliganView` / `panelViews` / `app.js`）整批下线，
 * 这一节改测从 `panelViews` 拆出来的 `setupView` / `deckPicker`，以及从 `tracker.js`
 * 拆出来的 `trackerRows`（纯字符串，能 Node 直测）。
 */

const RENDERER_DIR = path.join(__dirname, "../../../src/renderer");

function testElectronFree() {
  const names = [
    "format.js",
    "trackerRows.js",
    "setupView.js",
    "deckPicker.js",
    "statsView.js",
    "trackerPanels.js",
    "tracker.js",
  ];
  for (const name of names) {
    const src = fs.readFileSync(path.join(RENDERER_DIR, name), "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${name} 不应 require electron`);
    assert(!/\bnew\s+BrowserWindow\b/.test(src), `${name} 不应构造 BrowserWindow`);
  }
  // 主窗文件必须真的消失（留着就是死代码 + 20KB 硬线的隐形压力）
  for (const gone of [
    "index.html",
    "app.js",
    "domRefs.js",
    "mulliganView.js",
    "panelViews.js",
    "styles.css",
    "styles-panels.css",
  ]) {
    assert(!fs.existsSync(path.join(RENDERER_DIR, gone)), `${gone} 应已删除`);
  }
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

/* ---------------------------- 记牌行 ---------------------------- */

function testTrackerRows() {
  // 1) esc 与 format.esc 同口径（两份实现不许漂）
  assert(esc("<a>") === format.esc("<a>") && esc(null) === "", "trackerRows.esc 要与 format.esc 一致");

  // 2) 空列表给专用文案，两侧不同
  assert(renderCardRows([], true).includes("暂无牌库记录"), "我方空列表文案");
  assert(renderCardRows(null, false).includes("对手暂未显露卡牌"), "对手空列表文案");

  // 3) 我方行：×N / 1 / 0、耗尽标灰、衍牌标签、关键牌概率
  const player = renderCardRows(
    [
      { name: "火球术", cardId: "CS2_029", cost: 4, artUrl: "a.png", remaining: 2, isKey: true, probPct: "12.5" },
      { name: "寒冰箭", cardId: "CS2_001", cost: 2, artUrl: "", remaining: 1 },
      { name: "变羊术", cardId: "CS2_022", cost: 4, artUrl: "", remaining: 0 },
      { name: "衍生物", cardId: "X1", cost: 1, artUrl: "", remaining: 1, isCreated: true },
    ],
    true
  );
  assert(player.includes("×2"), "两张要显示 ×2");
  assert(player.includes("depleted"), "剩余 0 要标 depleted");
  assert(player.includes(">衍<"), "衍生物要有「衍」标签");
  assert(player.includes("row-prob") && player.includes("12.5%"), "关键牌要标抽到概率");
  assert(player.includes("抽到 0.0%") === false, "非关键牌不标概率");

  // 4) 我方 seen 模式：张数改用 seenModeCount
  const seen = renderCardRows(
    [{ name: "火球术", cardId: "A", cost: 1, artUrl: "", remaining: 2, mode: "seen", seenModeCount: "已见2" }],
    true
  );
  assert(seen.includes("已见2"), "seen 模式用 seenModeCount");

  // 5) 对手行用 count，不标 depleted / 抽到概率
  const opp = renderCardRows(
    [{ name: "火球术", cardId: "A", cost: 1, artUrl: "", count: 2, isKey: true, probPct: "9" }],
    false
  );
  assert(opp.includes("×2") && !opp.includes("depleted"), "对手行用 count 且不标耗尽");
  assert(!opp.includes("row-prob"), "对手行不标抽到概率");

  // 6) 威胁行三态：在手（含库数）/ 已出（消耗比）/ 未露面（≤ 上界）
  const threats = renderThreatRows(
    [
      { name: "烈焰风暴", cardId: "A", cost: 7, artUrl: "", state: "inHand", inHand: 1, left: 1, consumed: 0, initial: 2 },
      { name: "暴风雪", cardId: "B", cost: 6, artUrl: "", state: "played", inHand: 0, left: 0, consumed: 2, initial: 2 },
      { name: "冰锥术", cardId: "C", cost: 4, artUrl: "", state: "unseen", inHand: 0, left: 1, consumed: 0, initial: 2, aoeLabel: "打3" },
    ],
    1
  );
  assert(threats.includes("threat-tag-hand"), "在手要有标签");
  assert(threats.includes("threat-tag-deck"), "在手且库里有货要标库数");
  assert(threats.includes("threat-tag-played"), "已出要有标签");
  assert(threats.includes("2/2"), "已出显示消耗比");
  assert(threats.includes("≤1"), "未露面且有上界时显示 ≤");
  assert(threats.includes("threat-tag-aoe") && threats.includes("打3"), "群体解牌要标范围");
  assert(renderThreatRows(null, false) === "", "空威胁列表给空串");
}

/* ---------------------------- 设置表单 ---------------------------- */

function mkSetupEls() {
  return mkEls([
    "logConfigDetail",
    "fixLogConfigBtn",
    "logWatchDetail",
    "aiCoachEnabledChk",
    "aiCoachAutoChk",
    "aiCoachUrlInput",
    "aiCoachModelInput",
  ]);
}

function testSetupView() {
  // 1) log.config 三态：未检测 / 已就绪 / 待补全（含按钮文案分支）
  {
    const els = mkSetupEls();
    const view = createSetupView({ els, doc: { activeElement: null } });
    view.renderSetup(null);
    assert(els.logConfigDetail.textContent === "", "空状态不渲染");

    view.renderSetup({});
    assert(els.logConfigDetail.textContent === "未检测", "缺 logConfig 给未检测");

    view.renderSetup({
      logConfig: { configured: true, fullyConfigured: true, path: "C:/HS/log.config" },
    });
    assert(els.logConfigDetail.textContent.includes("已就绪"), "已就绪文案");
    assert(els.logConfigDetail.className.includes("ok"), "已就绪给 ok 色调");
    assert(els.fixLogConfigBtn.textContent === "重新校验", "全配好时按钮是重新校验");

    view.renderSetup({
      logConfig: { configured: true, fullyConfigured: false, path: "p" },
    });
    assert(els.fixLogConfigBtn.textContent === "补全 Verbose", "差 Verbose 时按钮换文案");

    view.renderSetup({
      logConfig: { configured: false, missingKeys: ["[Decks]"], path: "p", powerConfigured: true, decksConfigured: false },
    });
    assert(els.logConfigDetail.textContent.includes("待补全"), "待补全文案");
    assert(els.logConfigDetail.className.includes("warn"), "待补全给 warn 色调");
    assert(els.fixLogConfigBtn.textContent === "一键补全 [Decks]", "只缺 Decks 时按钮针对性文案");

    view.renderSetup({ logConfig: { configured: false, missingKeys: [], path: "p" } });
    assert(els.fixLogConfigBtn.textContent === "一键写入配置", "全缺时按钮是写入配置");
  }

  // 2) 监听状态三态：双日志就绪 / 只定位到目录 / 未定位
  {
    const els = mkSetupEls();
    const view = createSetupView({ els, doc: { activeElement: null } });
    view.renderSetup({
      logConfig: { configured: true, fullyConfigured: true, path: "p" },
      watcherStatus: { filePath: "D:/Logs/Power.log" },
      decksWatcherStatus: { filePath: "D:/Logs/Decks.log" },
    });
    assert(els.logWatchDetail.textContent.includes("Decks.log 已连"), "两只都在监听");
    assert(els.logWatchDetail.className.includes("ok"), "监听中给 ok");

    view.renderSetup({ logConfig: { configured: true, fullyConfigured: true, path: "p" }, watcherStatus: { filePath: "P" } });
    assert(els.logWatchDetail.textContent.includes("等待 Decks.log"), "缺 Decks.log 要说明");

    view.renderSetup({ logConfig: { configured: true, fullyConfigured: true, path: "p" }, watcherStatus: { logsDir: "D:/Logs" } });
    assert(els.logWatchDetail.textContent.includes("等待生成日志"), "只定位到目录的文案");

    view.renderSetup({ logConfig: { configured: true, fullyConfigured: true, path: "p" }, watcherStatus: {} });
    assert(els.logWatchDetail.textContent.includes("请手动选择"), "未定位要提示手动选");
  }

  // 3) AI 教练：勾选回填；正在输入的框不许被推送覆盖
  {
    const els = mkSetupEls();
    const doc = { activeElement: null };
    const view = createSetupView({ els, doc });
    view.renderSetup({
      logConfig: { configured: true, fullyConfigured: true, path: "p" },
      aiCoach: { enabled: false, autoTrigger: false, url: "http://x:1", model: "m1" },
    });
    assert(els.aiCoachEnabledChk.checked === false && els.aiCoachAutoChk.checked === false, "布尔要回填");
    assert(els.aiCoachUrlInput.value === "http://x:1" && els.aiCoachModelInput.value === "m1", "地址与模型要回填");

    els.aiCoachUrlInput.value = "正在输入中";
    doc.activeElement = els.aiCoachUrlInput;
    view.renderSetup({
      logConfig: { configured: true, fullyConfigured: true, path: "p" },
      aiCoach: { url: "http://old:1", model: "m2" },
    });
    assert(els.aiCoachUrlInput.value === "正在输入中", "焦点所在输入框不许被覆盖");
    assert(els.aiCoachModelInput.value === "m2", "没焦点的框照常更新");

    doc.activeElement = null;
    view.renderSetup({ logConfig: { configured: true, fullyConfigured: true, path: "p" }, aiCoach: {} });
    assert(els.aiCoachUrlInput.value === "http://127.0.0.1:11434", "缺省地址要兜底");
    assert(els.aiCoachModelInput.value === "qwen2.5:7b", "缺省模型要兜底");
    assert(els.aiCoachEnabledChk.checked === true, "缺省开启");

    // 基础版：设置页安静显示纯本地状态并禁用 Ollama 测试/保存，不出现「未启动 / 未检测」
    const bEls = mkSetupEls();
    bEls.aiCoachHealthText = { textContent: "", className: "" };
    bEls.aiCoachTestBtn = { disabled: false };
    bEls.aiCoachSaveBtn = { disabled: false };
    const bView = createSetupView({ els: bEls, doc: { activeElement: null } });
    bView.renderSetup({ logConfig: { configured: true, fullyConfigured: true, path: "p" }, aiCoach: { edition: "basic" } });
    assert(bEls.aiCoachHealthText.textContent === "基础版 · 纯本地免费" && bEls.aiCoachHealthText.className.includes("ok"), "基础版设置页安静显示纯本地");
    assert(bEls.aiCoachTestBtn.disabled === true && bEls.aiCoachSaveBtn.disabled === true, "基础版禁用 Ollama 测试/保存");
    bView.renderSetup({ logConfig: { configured: true, fullyConfigured: true, path: "p" }, aiCoach: { edition: "pro" } });
    assert(bEls.aiCoachTestBtn.disabled === false && bEls.aiCoachSaveBtn.disabled === false, "进阶版控件恢复可用");
  }
}

/* ---------------------------- 卡组切换 / 错配 ---------------------------- */

function mkDeckEls() {
  return mkEls([
    "deckListBox",
    "deckPickerClassDot",
    "deckPickerName",
    "mismatchBanner",
    "mismatchText",
    "mismatchQuickSwitch",
  ]);
}

function testDeckPicker() {
  const baseState = {
    selectedDeckCode: "AAE",
    selectedDeckMeta: { archetype: "快攻瞎", classZh: "恶魔猎手" },
    classColors: { 恶魔猎手: { border: "#a330c9" } },
    decks: [
      { code: "AAE", archetype: "快攻瞎", classZh: "恶魔猎手", archetypeEn: "AggroDH", winrate: 55.5, games: 1200 },
      { code: "BBB", archetype: "控制法", classZh: "法师", archetypeEn: "ControlMage", winrate: null, games: 8 },
    ],
    game: { friendlyClassZh: "恶魔猎手" },
    dataStatus: { loading: false },
  };

  // 1) 列表：选中态 / 胜率与场次 / 无胜率给破折号
  {
    const els = mkDeckEls();
    const picked = [];
    const view = createDeckPicker({ els, format, onDeckPicked: (c) => picked.push(c) });
    view.renderDeckList(baseState);
    assert(els.deckListBox.innerHTML.includes("deck-opt selected"), "当前卡组要标 selected");
    assert(els.deckListBox.innerHTML.includes("55.5%"), "胜率保留一位");
    assert(els.deckListBox.innerHTML.includes("1,200场"), "场次要千分位");
    assert(els.deckListBox.innerHTML.includes("— · 8场"), "无胜率给破折号");
    assert(els.deckListBox.innerHTML.includes("#a330c9"), "职业色点用 classColors");

    // 2) 搜索过滤：按原型 / 职业 / 英文原型都能命中；无命中给提示
    view.renderDeckList(baseState, "法师");
    assert(els.deckListBox.innerHTML.includes("控制法") && !els.deckListBox.innerHTML.includes("快攻瞎"), "按职业过滤");
    view.renderDeckList(baseState, "aggro");
    assert(els.deckListBox.innerHTML.includes("快攻瞎"), "按英文原型过滤");
    view.renderDeckList(baseState, "zzz");
    assert(els.deckListBox.innerHTML.includes("无匹配卡组"), "无命中给提示");
    view.renderDeckList(null);
    assert(picked.length === 0, "渲染本身不触发回调");
  }

  // 3) 卡组胶囊：有元信息用原型名；缺元信息按 loading 分两档
  {
    const els = mkDeckEls();
    const view = createDeckPicker({ els, format, onDeckPicked: () => {} });
    view.renderDeckPill(baseState);
    assert(els.deckPickerName.textContent === "快攻瞎", "胶囊显示原型");
    assert(els.deckPickerClassDot.style.background === "#a330c9", "胶囊色点用职业色");

    view.renderDeckPill({ selectedDeckMeta: null, dataStatus: { loading: true } });
    assert(els.deckPickerName.textContent === "加载卡组...", "加载中文案");
    view.renderDeckPill({ selectedDeckMeta: null, dataStatus: {} });
    assert(els.deckPickerName.textContent === "未选卡组", "未选卡组文案");
  }

  // 4) 错配：职业一致不亮；不一致时亮出并给同职业快捷 code；无同职业卡组则藏按钮
  {
    const els = mkDeckEls();
    const view = createDeckPicker({ els, format, onDeckPicked: () => {} });
    assert(view.renderMismatch(baseState) === "", "职业一致不返回 code");
    assert(els.mismatchBanner.hidden === true, "职业一致时横幅隐藏");

    const mismatched = Object.assign({}, baseState, { game: { friendlyClassZh: "法师" } });
    assert(view.renderMismatch(mismatched) === "BBB", "应给出同职业可切卡组");
    assert(els.mismatchBanner.hidden === false, "错配要亮横幅");
    assert(els.mismatchText.textContent.includes("法师"), "文案要带对局职业");
    assert(els.mismatchText.textContent.includes("快攻瞎"), "文案要带已选卡组");
    assert(els.mismatchQuickSwitch.hidden === false, "有同职业卡组时显示快捷按钮");

    const noAlt = Object.assign({}, mismatched, { decks: [baseState.decks[0]] });
    assert(view.renderMismatch(noAlt) === "", "没有同职业卡组时返回空串");
    assert(els.mismatchQuickSwitch.hidden === true, "没有同职业卡组要藏按钮");

    assert(view.renderMismatch({ selectedDeckMeta: null }) === "", "没选卡组时不判错配");
  }
}

module.exports = async function testRendererModules() {
  console.log("\n=== 25. 渲染层拆分（一）格式化 / 记牌行 / 设置 / 卡组 ===");
  testElectronFree();
  testFormat();
  testTrackerRows();
  testSetupView();
  testDeckPicker();
  console.log("  [PASS] 零 Electron + 主窗文件已删 + 格式化与记牌行三态 + 设置三态与输入保护 + 卡组过滤/错配");
};
