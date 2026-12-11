"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");

/**
 * 27. D54 样式拆分：零视觉改动的结构守卫。
 *
 * 样式搬家最容易出事的不是内容，而是**加载顺序**与**悄悄多写的规则**。
 * 这一节钉三件事：链接顺序、两块内容各归其位、总体积没有膨胀。
 * （真实视觉验证靠冒烟 + 真机目视，这里只守结构。）
 */

const RENDERER_DIR = path.join(__dirname, "../../../src/renderer");

// 拆分基线与后续登记（LF 字节）：
//   原始 styles.css 22,494；D55 亮点 +569；D69 移除局后复盘卡与偏差样式后落到 21,024；
//   D71 移除主窗战术横幅样式（-3,121）后落到 17,903。
// 有意加样式要在这里登记增量，否则说明体积是「没人打招呼自己长上去的」。
const BASELINE_BYTES = 17903;
// 新文件头注释的预算，超出说明有人顺手加了规则而不是只搬家。
const HEADER_BUDGET = 300;

function read(name) {
  return fs.readFileSync(path.join(RENDERER_DIR, name), "utf8");
}

module.exports = async function testStyleSplit() {
  console.log("\n=== 27. D54 样式拆分（顺序 / 归属 / 零膨胀）断言 ===");

  const html = read("index.html");
  const base = read("styles.css");
  const panels = read("styles-panels.css");
  const theme = read("coach-theme.css");

  // 1) 链接顺序：styles.css → styles-panels.css → coach-theme.css
  const atBase = html.indexOf('href="./styles.css"');
  const atPanels = html.indexOf('href="./styles-panels.css"');
  const atTheme = html.indexOf('href="./coach-theme.css"');
  assert(atBase > 0 && atPanels > 0 && atTheme > 0, "三张样式表都必须被 index.html 引入");
  assert(atBase < atPanels, "styles.css 必须先于 styles-panels.css");
  assert(atPanels < atTheme, "两块基础样式都必须排在 coach-theme.css 之前");
  assert(
    !/href="\.\/styles(-panels)?\.css"[\s\S]*coach-theme[\s\S]*href="\.\/styles/.test(html),
    "不许在 coach-theme 之后再补基础样式（会反过来盖掉 D44 主题）"
  );

  // 2) 归属：面板三块在 panels，基础与主面板在 base
  for (const [marker, label] of [
    [".stats-kpi-card", "战绩面板"],
    [".recent-match-row", "战绩列表行"],
    [".stats-section-title", "战绩分组"],
  ]) {
    assert(panels.includes(marker), `${label}（${marker}）应搬进 styles-panels.css`);
    assert(!base.includes(marker), `${label}（${marker}）不该还留在 styles.css`);
  }
  // 抽屉外壳与主面板留在 base：`.stats-scroll-body` 的滚动条属于抽屉容器，不跟着战绩面板走
  for (const marker of [":root", ".mini-bar", ".card-grid", ".stats-scroll-body"]) {
    assert(base.includes(marker), `${marker} 应留在 styles.css`);
  }

  // 3) 零膨胀：两块加起来只多出一个文件头注释的量
  const total = Buffer.byteLength(base) + Buffer.byteLength(panels);
  assert(total <= BASELINE_BYTES + HEADER_BUDGET, `拆完总体积 ${total} 超出基线 + 头注释预算`);
  assert(total >= BASELINE_BYTES, "总不该比基线还小（说明有规则被删）");

  // 4) 搬家不引入优先级武器：panels 里一处 !important 都不该有
  assert(!/!important/.test(panels), "styles-panels.css 不许出现 !important（搬家用不上它）");

  // 5) coach-theme 仍是最后一道覆盖：它自己不许 @import（顺序会脱离 index.html）
  assert(!/@import/.test(theme), "coach-theme.css 不该 @import（顺序会脱离 index.html）");

  console.log("  [PASS] 三表顺序（基础 → 面板 → 主题）+ 面板三块归属 + 总体积零膨胀");
};
