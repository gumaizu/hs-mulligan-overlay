"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");

/**
 * 27. 样式拆分守卫（D54 起点，D73 换宿主）。
 *
 * 样式搬家最容易出事的不是内容，而是**加载顺序**与**悄悄多写的规则**。
 * 这一节钉三件事：链接顺序、两块内容各归其位、总体积没有失控膨胀。
 * （真实视觉验证靠冒烟 + 真机目视，这里只守结构。）
 *
 * D73：主悬浮窗下线后 `styles.css` / `styles-panels.css` 一并删除，
 * 面板样式的宿主换成我方记牌窗的 `tracker.css` → `tracker-panels.css` → `coach-theme.css`。
 */

const RENDERER_DIR = path.join(__dirname, "../../../src/renderer");

// 基线（LF 字节）：D54 拆分后 styles.css + styles-panels.css = 21,024；
// D69 删局后复盘与偏差样式；D71 删战术横幅落到 17,903（该文件随主窗在 D73 删除）。
// D73 新增 tracker-panels.css（战绩 / 设置 / 卡组三块，从主窗搬过来）+ tracker.css 原样保留 = 24,909；
// D74 追加离线复盘的按钮 / 摘要 / 错题列表样式（+1,883）= 26,792。
// D97 追加上帝视角赛后复盘卡片的标题栏 / 结构化 points / 兜底行样式（+1,905）= 28,697。
// D99 追加我方牌库卡组代码折叠条 / 下一张抽牌概率列样式（+1,021）= 29,718。
// 两回合抢脸时钟提示条样式（+322）= 30,040。
// 对手情报条样式（奥秘候选 + 手牌角标，+414）= 30,454。
// 有意加样式要在这里登记增量，否则说明体积是「没人打招呼自己长上去的」。
const BASELINE_BYTES = 30454;
// 新增文件头注释的预算，超出说明有人顺手加了规则而不是只搬家。
const HEADER_BUDGET = 400;

function read(name) {
  return fs.readFileSync(path.join(RENDERER_DIR, name), "utf8");
}

module.exports = async function testStyleSplit() {
  console.log("\n=== 27. 样式拆分（顺序 / 归属 / 零膨胀）断言 ===");

  const html = read("tracker.html");
  const base = read("tracker.css");
  const panels = read("tracker-panels.css");
  const theme = read("coach-theme.css");

  // 1) 链接顺序：tracker.css → tracker-panels.css → coach-theme.css
  const atBase = html.indexOf('href="./tracker.css"');
  const atPanels = html.indexOf('href="./tracker-panels.css"');
  const atTheme = html.indexOf('href="./coach-theme.css"');
  assert(atBase > 0 && atPanels > 0 && atTheme > 0, "三张样式表都必须被 tracker.html 引入");
  assert(atBase < atPanels, "tracker.css 必须先于 tracker-panels.css");
  assert(atPanels < atTheme, "两块基础样式都必须排在 coach-theme.css 之前");
  assert(
    !/href="\.\/tracker(-panels)?\.css"[\s\S]*coach-theme[\s\S]*href="\.\/tracker/.test(
      html.replace(/<!--[\s\S]*?-->/g, "")
    ),
    "不许在 coach-theme 之后再补基础样式（会反过来盖掉 D44 主题）"
  );
  // 主窗样式表必须彻底消失
  assert(!html.includes("styles.css") && !html.includes("styles-panels.css"), "不许再引主窗样式表");

  // 2) 归属：面板三块在 panels，基础与记牌行在 base
  for (const [marker, label] of [
    [".stats-kpi-card", "战绩面板"],
    [".recent-match-row", "战绩列表行"],
    [".stats-section-title", "战绩分组"],
    [".deck-picker", "卡组切换"],
    [".mismatch-banner", "错配提示"],
  ]) {
    assert(panels.includes(marker), `${label}（${marker}）应搬进 tracker-panels.css`);
    assert(!base.includes(marker), `${label}（${marker}）不该还留在 tracker.css`);
  }
  // 记牌行与外壳留在 base
  for (const marker of [":root", ".tracker-shell", ".tracker-card-row", ".tracker-empty"]) {
    assert(base.includes(marker), `${marker} 应留在 tracker.css`);
  }

  // 3) 体积：两块加起来只多出文件头注释的量
  const total = Buffer.byteLength(base) + Buffer.byteLength(panels);
  assert(total <= BASELINE_BYTES + HEADER_BUDGET, `拆完总体积 ${total} 超出基线 + 头注释预算`);
  assert(total >= BASELINE_BYTES, "总不该比基线还小（说明有规则被删）");

  // 4) 搬家不引入优先级武器：panels 里一处 !important 都不该有
  assert(!/!important/.test(panels), "tracker-panels.css 不许出现 !important（搬家用不上它）");

  // 5) coach-theme 仍是最后一道覆盖：它自己不许 @import（顺序会脱离 tracker.html）
  assert(!/@import/.test(theme), "coach-theme.css 不该 @import（顺序会脱离 tracker.html）");

  console.log("  [PASS] 三表顺序（基础 → 面板 → 主题）+ 面板五块归属 + 总体积不膨胀 + 主窗样式表已删");
};
