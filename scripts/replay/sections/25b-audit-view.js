"use strict";

const { assert, mkEls } = require("../helpers");

const format = require("../../../src/renderer/format");
const { createAuditView } = require("../../../src/renderer/auditView");

/**
 * 25b. D74 记牌窗「复盘最近对局」结果渲染。
 *
 * 只测这一块 DOM：加载态 → 一行摘要 + Top 错题 / 中文提示兜底 / 收起展开。
 * 请求链（IPC + core 扫描）在 22 节与 39 节各测一半。
 */
/* ---------------------------- 离线复盘结果 ---------------------------- */

function mkAuditEls() {
  return mkEls([
    "auditReplayBtn",
    "auditToggleBtn",
    "auditStatus",
    "auditResult",
    "auditSummary",
    "auditIssues",
  ]);
}

function testAuditView() {
  // 1) 加载态：按钮禁用 + 清掉上一次结果（旧数字不许冒充新结果）
  {
    const els = mkAuditEls();
    els.auditIssues.innerHTML = "上一轮的错题";
    const view = createAuditView({ els, format });
    view.renderLoading();
    assert(els.auditReplayBtn.disabled === true && els.auditReplayBtn.textContent === "扫描中", "按钮进加载态");
    assert(els.auditStatus.textContent.includes("扫描"), "要有扫描提示");
    assert(els.auditResult.hidden === true && els.auditIssues.innerHTML === "", "旧结果要清空");
    assert(els.auditToggleBtn.hidden === true, "没结果时不显示收起按钮");
  }

  // 2) 空目录 / 无回合：只给一行中文提示，按钮恢复可点
  {
    const els = mkAuditEls();
    const view = createAuditView({ els, format });
    view.renderLoading();
    view.renderResult({ ok: false, reason: "no-logs", message: "没有找到 Power.log：请先在「设置」里选择炉石 Logs 目录。" });
    assert(els.auditStatus.textContent.includes("Power.log"), "要透出中文提示");
    assert(els.auditStatus.className.includes("warn"), "失败态用 warn 色调");
    assert(els.auditResult.hidden === true && els.auditToggleBtn.hidden === true, "失败不展开结果区");
    assert(els.auditReplayBtn.disabled === false && els.auditReplayBtn.textContent === "复盘最近对局", "按钮要恢复");
  }

  // 3) 有错题：摘要一行 + Top 列表（中文标签 + 回合号 + 来源文件）
  {
    const els = mkAuditEls();
    const view = createAuditView({ els, format });
    view.renderResult({
      ok: true,
      message: "",
      files: ["Power.log", "Power_1.log"],
      summary: { gameCount: 2, turnCount: 11, fileCount: 2, missedLethal: 1, orderIssue: 1, lineDivergence: 0 },
      issues: [
        { type: "missed_lethal", label: "漏斩杀", turn: 7, detail: "本回合可斩（火球术+英雄技能）", file: "Power.log" },
        { type: "order_issue", label: "顺序", turn: 9, detail: "手牌未满却先打过牌", file: "Power_1.log" },
      ],
    });
    assert(els.auditSummary.textContent.includes("复盘：2 局 / 11 个我方回合"), "摘要要有局数与回合数");
    assert(els.auditSummary.textContent.includes("漏斩杀 1"), "摘要要有漏斩杀计数");
    assert(els.auditStatus.textContent.includes("2 个日志"), "状态行要报扫描文件数");
    assert(els.auditIssues.innerHTML.includes("T7·漏斩杀"), "错题要带回合号与中文标签");
    assert(els.auditIssues.innerHTML.includes("火球术"), "错题要带详情");
    assert(els.auditIssues.innerHTML.includes("Power_1.log"), "错题要带来源文件");
    assert(els.auditResult.hidden === false, "有结果要展开");
    assert(els.auditToggleBtn.hidden === false && els.auditToggleBtn.textContent === "收起", "收起按钮要出现");
  }

  // 4) 无错题：给「打得干净」兜底文案，与 CLI 报告同口径
  {
    const els = mkAuditEls();
    const view = createAuditView({ els, format });
    view.renderResult({
      ok: true,
      files: ["Power.log"],
      summary: { gameCount: 1, turnCount: 6, fileCount: 1, missedLethal: 0, orderIssue: 0, lineDivergence: 0 },
      issues: [],
    });
    assert(els.auditIssues.innerHTML.includes("未发现高价值复盘点"), "无错题要有兜底文案");
    assert(els.auditSummary.textContent.includes("漏斩杀 0"), "计数照常显示 0");
  }

  // 5) 收起 / 展开：结果区跟着 toggle 走，数据不丢
  {
    const els = mkAuditEls();
    const view = createAuditView({ els, format });
    view.renderResult({
      ok: true,
      files: ["Power.log"],
      summary: { gameCount: 1, turnCount: 3, fileCount: 1, missedLethal: 0, orderIssue: 0, lineDivergence: 0 },
      issues: [{ type: "line_divergence", label: "分歧", turn: 4, detail: "推荐先打火球术", file: "Power.log" }],
    });
    assert(view.toggle() === false, "第一次 toggle 应收起");
    assert(els.auditResult.hidden === true && els.auditToggleBtn.textContent === "展开", "收起后按钮文案要换");
    assert(els.auditIssues.innerHTML.includes("推荐先打火球术"), "收起只是隐藏，内容不许清");
    assert(view.toggle() === true, "再 toggle 应展开");
    assert(els.auditResult.hidden === false, "展开后结果区可见");
  }

  // 6) 没有结果时 toggle 是空操作（防止误点把按钮文案弄乱）
  {
    const els = mkAuditEls();
    const view = createAuditView({ els, format });
    assert(view.toggle() === false, "无结果时 toggle 返回 false");
    assert(els.auditToggleBtn.hidden === true, "无结果时按钮仍隐藏");
  }
}

module.exports = async function testAuditViewSection() {
  console.log("\n=== 25b. D74 复盘最近对局结果渲染（加载 / 空 / 有错题 / 收起）断言 ===");
  testAuditView();
  console.log("  [PASS] 加载态清旧结果 + 空态中文提示 + 摘要与错题列表 + 收起展开不丢内容");
};
