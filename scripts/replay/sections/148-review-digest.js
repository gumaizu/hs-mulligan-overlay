"use strict";

const { assert } = require("../helpers");
const { buildReviewDigest } = require("../../../src/core/reviewDigest");
const { renderReviewDigest } = require("../../../src/hub/hubDigestView");
const { registerHubIpc } = require("../../../src/main/hubIpc");

/** 148. Hub 历史复盘页「近 N 局错题 / 弱点总结」摘要：统计 / 过滤 / 截断 / 渲染 / IPC。 */

const ENTRIES = [
  {
    id: "e1",
    result: "win",
    review: {
      oppArchetype: "任务牧",
      localIssues: [{ turn: 5 }],
      review: {
        points: [
          { turn: 5, verdict: "关键伏笔", lesson: "先解场" },
          { turn: 8, verdict: "合理", lesson: "保持节奏" },
        ],
      },
    },
  },
  {
    id: "e2",
    result: "loss",
    review: {
      oppClassZh: "任务牧",
      localIssues: [{ turn: 4 }, { turn: 6 }],
      review: {
        points: [
          { turn: 4, verdict: "关键伏笔", lesson: "先解场" },
          { turn: 7, verdict: "败因", lesson: "留解牌" },
        ],
      },
    },
  },
  {
    id: "e3",
    result: "loss",
    review: {
      oppArchetype: "快攻瞎",
      hardMistakesCount: 1,
      review: {
        points: [
          { turn: 3, verdict: "败因", lesson: "留解牌" },
          { turn: 6, verdict: "失误", lesson: "别贪" },
        ],
      },
    },
  },
  { id: "e4", result: "tie", review: { oppArchetype: "快攻瞎", localIssues: [], points: [] } },
  {
    id: "e5",
    result: "loss",
    review: { oppArchetype: "铺场骑", localIssues: [{ turn: 2 }], review: { points: [{ turn: 2, verdict: "关键伏笔", lesson: "先解场" }] } },
  },
  { id: "e6", result: "win", review: { oppArchetype: "铺场骑", localIssues: [], review: { points: [] } } },
  { id: "e7", result: "loss", review: { oppArchetype: "铺场骑", localIssues: [], review: { points: [] } } },
  { id: "e8", result: "loss", review: { oppArchetype: "控制战", localIssues: [{ turn: 9 }], points: [] } },
];

function fakeDoc() {
  const mk = (tag) => ({
    tagName: tag,
    className: "",
    hidden: false,
    children: [],
    _text: "",
    get textContent() {
      return this.children.length ? this.children.map((c) => c.textContent).join(" ") : this._text;
    },
    set textContent(v) {
      this._text = String(v == null ? "" : v);
      this.children = [];
    },
    appendChild(c) {
      this.children.push(c);
      return c;
    },
  });
  return { createElement: mk };
}

module.exports = async function testReviewDigest() {
  // 1) 空输入
  const empty = buildReviewDigest([]);
  assert(empty.total === 0 && empty.winRate === 0 && empty.summaryText === "", "空输入 total=0 / winRate=0 / summaryText=''");
  assert(empty.topVerdicts.length === 0 && empty.worstMatchups.length === 0 && empty.recentLessons.length === 0, "空输入数组应为空");
  const none = buildReviewDigest(null);
  assert(none.total === 0 && none.summaryText === "", "null 输入应安全降级");

  // 2) 多局样本
  const d = buildReviewDigest(ENTRIES);
  assert(d.total === 8 && d.wins === 2 && d.losses === 5 && d.ties === 1, "场次/胜负平统计");
  assert(d.winRate === 25, `胜率应为 25，实际 ${d.winRate}`);
  assert(d.hardMistakesTotal === 6, `硬失误应累加 localIssues 与 hardMistakesCount=6，实际 ${d.hardMistakesTotal}`);
  assert(
    d.topVerdicts.length === 3 && d.topVerdicts[0].verdict === "关键伏笔" && d.topVerdicts[0].count === 3 && d.topVerdicts[1].verdict === "败因" && d.topVerdicts[1].count === 2,
    "topVerdicts 应按次数降序取前 3"
  );
  assert(d.worstMatchups.length === 2, `worstMatchups 应过滤 <2 局或胜率>=50%，实际 ${JSON.stringify(d.worstMatchups)}`);
  assert(d.worstMatchups[0].name === "快攻瞎" && d.worstMatchups[0].games === 2 && d.worstMatchups[0].winRate === 0, "最弱对局应为快攻瞎 0%");
  assert(d.worstMatchups[1].name === "铺场骑" && d.worstMatchups[1].games === 3 && d.worstMatchups[1].winRate === 33, "次弱对局应为铺场骑 33%");
  assert(!d.worstMatchups.some((m) => m.name === "任务牧" || m.name === "控制战"), "50% 胜率与单局对手应被过滤");
  assert(
    JSON.stringify(d.recentLessons) === JSON.stringify(["先解场", "保持节奏", "留解牌"]),
    `recentLessons 应去重取最近 3 条，实际 ${JSON.stringify(d.recentLessons)}`
  );
  assert(typeof d.summaryText === "string" && d.summaryText.length > 0 && d.summaryText.length <= 80 && d.summaryText.includes("25%"), "summaryText 应为 <=80 字中文总结");

  // 3) limit 截断
  const lim = buildReviewDigest(ENTRIES, { limit: 2 });
  assert(lim.total === 2 && lim.wins === 1 && lim.losses === 1 && lim.ties === 0 && lim.winRate === 50, "limit=2 应只统计最新 2 局");
  assert(lim.hardMistakesTotal === 3 && lim.topVerdicts[0].verdict === "关键伏笔" && lim.topVerdicts[0].count === 2, "limit 后点评应仅来自前 2 局");
  assert(lim.worstMatchups.length === 0, "limit 后任务牧 2 局 50% 应被过滤");
  const zero = buildReviewDigest(ENTRIES, { limit: 0 });
  assert(zero.total === 0 && zero.summaryText === "", "limit=0 应返回空摘要");

  // 4) IPC 与渲染最小接线
  const handlers = {};
  const store = { list: () => ENTRIES };
  registerHubIpc({ ipcMain: { handle: (ch, fn) => (handlers[ch] = fn) }, state: {}, store });
  const res = handlers["hub:history:digest"](null, { limit: 2 });
  assert(res.ok === true && res.digest.total === 2 && res.digest.winRate === 50, "hub:history:digest 应复用 store.list() 返回摘要");

  const doc = fakeDoc();
  const box = doc.createElement("div");
  box.ownerDocument = doc;
  box.hidden = true;
  assert(renderReviewDigest(box, empty) === false && box.hidden === true, "total=0 时应隐藏容器");
  assert(renderReviewDigest(box, { total: 3, winRate: 33, hardMistakesTotal: 2, summaryText: "<img onerror=alert(1)>", topVerdicts: [{ verdict: "<b>x</b>", count: 2 }], worstMatchups: [{ name: "<script>", games: 2, wins: 0, losses: 2, winRate: 0 }], recentLessons: ["a & b"] }) === true, "有数据应渲染");
  assert(box.hidden === false && box.textContent.includes("场次") && box.textContent.includes("硬失误") && box.textContent.includes("<img onerror=alert(1)>"), "应渲染统计行并保留文本");
  assert(box.children.every((c) => c.tagName !== "script" && c.tagName !== "img") && box.textContent.includes("<b>x</b>"), "XSS 文本不得被解析为 HTML");

  console.log("  [PASS] 148. Hub 复盘摘要：统计 / 弱势对局过滤 / 去重截断 / 渲染转义 / IPC");
};
