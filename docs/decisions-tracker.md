# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D51 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。本文保留 D52 及以后。

## 红线速查（D1–D16 一句话摘要，细节见归档）

- **D1 信息克制**：删比加值钱，只给改变出牌决策的信息；**D4** 三态（在手 / 未露面 / 已出）+ 一行汇总，不做概率云。
- **D9** 不确定写 `≤N`、只许「推测」（表里没有 ≠ 他没有）；**D10** 原型 `hits ≥ 3` 且高出 2 才换，不锁死也不裸重算。
- **D6/D11** 已出折叠（活跃 ≤6 / 已出 ≤2 / 其余 `+N`）；**D8** 明牌必须截断；**D13** 概率只进关键牌行且取整；**D15** 奥秘只计数不猜身份。

---

### D33–D37 已归档

AI 教练回合内新牌入脑静默重算（D33）、语气拟人化 + 温度 0.35（D34）、默认模型升 7B + 超时 10s（D35）、英雄技能降权 + 出牌步骤竖排（D36）、读牌面效果 + 自主方案 C（D37）——全文见 [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)。结论仍在生效。

### D24–D28 已归档

贴牌条窗口与槽位（D24）、发现选牌判据（D25）、面板去重（D26）、字号放大与 `compact` 降级（D27）、发现牌胜率与样本门槛（D28）——全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D29–D31 已归档

出牌建议 Phase 1 战局快照与 `tacticalEngine` 拆分（D29）、本机 Ollama 教练与 A/B 选择题（D30）、发现/抉择实时推荐（D31）——全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。结论仍在生效，操作红线见 `HANDOFF.md` §1。

### D32 已归档

输出防胡说（数字天书判废 / 理由在标点收尾）全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)；结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D39 黑暗帝国「拼装」随从解析与 Prompt 注入（已归档）

三 tag 互为兜底（`ASSEMBLED_MINION` / `CRAFTABLE_SECOND_HALF_DBID` 优先 / `4973`）→ 快照挂 `assembled` → `[拼装:组件名/效果]`，查不到降级 `[拼装]` 绝不塞牌号。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D40 局后关键分歧回合复盘（已归档）

局中轻量记录 → 四类分歧判定 → 3 条上限筛选 → 单次 18000ms 请求 → 本地兜底，**不进任何统计口径**。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D41 steps 操作命令协议 + 禁空打跳费牌 + 空场反幻觉（已归档）

`steps: string[]` 替代 `→` 拼接 / `coachSteps` 收任意形态 / 幸运币与激活改当费用来源且禁止白打 / 空场写「空(无随从)」并两道拦截解怪话术。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D45–D50 已归档

自主战术定调四态（D45）、敌方持续效果法强/奥秘/光环（D46）、项目大扫除与 `.lnk` 修复（D47）、main.js 减负第一刀（D48）、日志/热键/贴牌条三块独立（D49）——全文见 [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。结论仍在生效。

### D50 已归档

解析事件（`parserEvents`）与 IPC 路由（`ipcHandlers`）拆出，测试因合并版破线拆成两节——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D51 已归档

渲染态 / 记牌推送 / 卡组选择三块拆出，`main.js` 正式移出体积豁免——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D52 core 层清债：偏差报表聚合 / 出牌候选池（2026-12-11）

- **问题**：`deviationTracker.js` 22,092B、`playAdvisor.js` 19,409B，两个都在 `LEGACY_OVERSIZE` 豁免里。前者把「落库 / 状态机 / 报表聚合」混在一个类里，后者 325 行的 `planTurnPlay` 前 125 行全是「准备搜索输入」。D51 已把 `main.js` 移出豁免，这两个是最后的代码债（剩 `app.js` / `styles.css` 属渲染层，另案）。
- **方案**：`deviationReport.js`（5.8KB）只导出 `buildDeviationReport(records)` 等纯函数，`getReport()` 缩成一句；`planInputs.js`（7.0KB）导出 `buildPlanInputs(boardState, opts)`，把候选池构造整块搬走。
- **为什么按这条线切**：候选池「加一张牌就要改」，搜索选优「改口径才动」——两者变更频率差一个量级。混在一个函数里，每次加牌都得在 325 行里翻，且改动面覆盖到搜索逻辑，测试也跟着变脏。
- **搬家的第一原则是不改口径**：`deviationRate` 仍只算四类客观错，「留法力」仍只走 winrate 分组；`planTurnPlay` 的候选顺序（币/激活先当费用来源 → 任务牌单拎 → 费用未知跳过 → 技能追加在末尾）逐条保持原序。测试第 24 节的第 9 组专门钉这件事：`DeviationTracker.getReport()` 必须与 `buildDeviationReport(records)` 的 `JSON.stringify` **逐字节一致**。
- **验收**：`deviationTracker.js` 22,092 → **17,375B**、`playAdvisor.js` 19,409 → **14,470B**；`LEGACY_OVERSIZE` 从 3 项降到 2 项（只剩 `app.js` 45.6KB / `styles.css` 22.0KB）。
- **测试**：新增第 `24` 节（13.6KB）。报表 9 组（空样本给 null 而不是 0% / 偏差率不含留法力 / 两侧样本门槛 / topMissed 排序 / byTurn 上限 / recent 裁剪 / 脏数据 / 与 tracker 一致），候选池 9 组（币与激活 / 任务 / 未知费用 / 空位 / 技能 / 存活敌人 / 地标 / 端到端）。
- **踩到的坑**：
  - `buildDeviationReport` 主循环跳过了 falsy 记录，但 `recent` 用 `[...list].sort()` 排**原始数组**，null 照样进比较器 → `Cannot read properties of null (reading 'timestamp')`。修法是在入口统一 `.filter(Boolean)`，而不是给比较器加兜底。**同一个函数里「跳过脏数据」的逻辑只许有一处**，否则两处口径迟早分叉。
  - 两处断言本身写错了：脏数据组期望 `games === 2`（实际只有 1 条有效记录）、期望 `deviationRate === 0`（与第 1 组「无评估回合必须是 null」自相矛盾）；地标组夹具没给 `durability`，`calcDurability` 返回 0 于是全被跳过。**断言写错时先怀疑断言**——这三处都是测试的错，代码一直是对的。
- **被否**：
  - 把 `deviationReport` 做成 `DeviationTracker` 的方法集合（`this.buildReport()`）——那样仍然要 new 一个 tracker 才能测报表，边界问题原样保留。
  - 让 `planInputs` 顺手把「搜索后的选优」也包进去——那就成了换个名字的 `playAdvisor`，且会把变更频率高的部分和低的部分重新缝在一起。
  - 给 `recent` 的排序加 `(a && a.timestamp)` 兜底——治标：下一次有人写第二个 `[...list]` 又会踩同一个坑。

### D53 渲染层大债清零：`app.js` 按视图拆六块并移出豁免（2026-12-11）

- **问题**：`src/renderer/app.js` 46,707B，是最后一个代码体积豁免。它把五件事揉在一个 IIFE 里：DOM 节点表、格式化工具、六个面板的 HTML 拼装、窗口高度同步、还有 60 多条事件绑定。改任何一处视觉细节都要在 1,133 行里翻，且 `esc` / 胜率格式这类规则被复写三遍。
- **方案**：按「一块 DOM 一个文件」拆六块，`app.js` 只留装配与事件。
  - `format.js`（2.4KB）：纯函数格式化（`esc` / `pad2` / `formatBeijing` / `fmtImpact` / `fmtWr` / `wrTone` / `fmtLocalHHMM` / `getStatusDotClass`），**零 DOM**。
  - `domRefs.js`（2.6KB）：`collectEls(doc)` 把 70 个 id 收成一张表。
  - `mulliganView.js`（5.2KB）：起手卡片 / 空闲总览。
  - `tacticalView.js`（7.4KB）：战术横幅 / 姿态 / 斩杀摘要 / 步骤抽屉。
  - `statsView.js`（13.7KB）：战绩 / 偏差复盘。
  - `panelViews.js`（6.7KB）：卡组抽屉 / 设置抽屉 / 局后复盘卡。
- **为什么按 DOM 边界切，而不是按「工具 / 状态 / 渲染」切**：视觉改动几乎总是「只动一块面板」，按 DOM 切能把改动面关在一个文件里；按技术分层切，改一个面板要同时碰三个文件，反而更贵。
- **状态放哪**：只在某个面板内有意义的状态跟着面板走——`tacticalView` 拿 `latestTactical` 与 `tacticalStepsOpen`，`statsView` 拿 `latestDeviation` / `deviationDirty` / `activeTab`。跨面板的（`latestState`、三个抽屉开关、`gridOverride`）留在入口。这样「必斩时姿态让位」「留手样本不足不给数字」都只有一处实现。
- **注入方式**：一律走工厂入参。`createStatsView({ els, format, api, syncHeight, isDrawerOpen })`——`isDrawerOpen` 用函数而不是布尔，是因为抽屉开关属于入口状态，传值会在每次开合后失效。
- **兼容红线**：`index.html` 只在 `app.js` 前插六条 `<script>`（顺序固定「工具 → 节点表 → 视图 → 入口」），DOM 选择器、`coach-theme.css` 类名与冒烟断言文本**一字未动**；`window.hsOverlay` 的调用面也没变。
- **验收**：`app.js` **46,707 → 15,901B**，从 `LEGACY_OVERSIZE` 摘除；豁免名单 2 → 1（只剩 `styles.css`）。`replay` 1~26 全过，`smoke` 的 `PASS` 行逐字一致，`check:size` 142 文件 PASS。
- **测试**：新增第 `25` 节（11.9KB，格式化 / 节点表 / 起手 / 战术）+ 第 `26` 节（10.8KB，战绩 / 偏差 / 卡组 / 设置 / 复盘）。假元素桩（`mkEl` / `mkEls`）提到 `helpers.js`，避免两节各写一份。
- **踩到的坑**：
  - `pad2(null)` 的既有行为是补成 `"00"` 而不是空串（`String("").padStart(2,"0")`）。拆分时「看着不优雅」想改，差点顺手改了口径——**搬家的批次不许顺手改行为**，测试里现在明确钉着 `"00"`。
  - 步骤抽屉的展开态在 `tacticalView` 内部，测试里连点两次才回到收起；写断言时忘了这层状态会串组。
  - `statsView.setTab()` 依赖「上一份 stats」缓存重渲染，第一次没调 `renderMatchStats` 就切页签会什么都不画。
- **被否**：
  - 让子模块自己 `window.hsOverlay`（省掉 `api` 注入）——那样每个模块都能偷偷发 IPC，入口就再也说不清「谁会改主进程状态」。
  - `domRefs` 直接用全局 `document`——测试就得把整个 jsdom 拖进来，而这一节只需要一张 70 键的表。
  - 把 `render()` 里的编排也拆进一个 `layout.js`——它读 20 个字段再分发给五个视图，拆出去只是把「谁负责什么」藏得更深。
  - 一次性把 `styles.css` 也拆了——纯 CSS 拆完要逐个面板真机目视，和这一批的验证手段（冒烟文本一致）不匹配，另案。

### D54 体积债清零：`styles.css` 按面板拆两块，豁免名单归零（2026-12-11）

- **问题**：`src/renderer/styles.css` 22,494B，是最后一个体积豁免。1203 行里混着基础变量、迷你条、展开面板、五个抽屉、起手卡、局后复盘、战绩、战术横幅与偏差复盘。它也是唯一没有测试覆盖的文件——样式搬家一旦改错，冒烟只能证明 DOM 与文本没变，证不了像素。
- **方案**：末尾连续三段（战绩 / 战术横幅 / 偏差复盘，共 8,742B）整体搬进 `styles-panels.css`；`styles.css` 留基础与主面板，13,758B。两块都 ≤ 14,000B，各留 5KB+ 余量。
- **为什么切在文件末尾而不是按「基础 / 组件」重排**：搬末尾连续块能保证**层叠顺序零变化**——原文里这三块本来就在最后，搬出去后仍是最后（`styles.css` → `styles-panels.css` → `coach-theme.css`）。任何重排都会改变同权重规则的胜负，那就不再是搬家了。
- **纯搬家的验收方式**：把两块拼回去（去掉新增的文件头注释）与原文做**逐字节比对**，结果 `true`。这比「看起来一样」可靠得多，也是本批唯一能自动化的等价性证明。
- **新文件头注释是唯一新增内容**（238B）：写明来源、以及「必须在 coach-theme.css 之前」。除此之外选择器、属性值、`!important` 一处未动（panels 里 0 处）。
- **验收**：`LEGACY_OVERSIZE` 从 1 项变为**空集**；`check:size` 144 文件 PASS 且不再打印历史超标警告；`replay` 1~27 全过；`smoke` 的 `PASS` 行逐字一致。
- **测试**：新增第 `27` 节（2.4KB），只守结构不守像素——三表链接顺序（且都排在 `coach-theme.css` 前）、面板三块归属（`.stats-kpi-card` / `.tactical-bar` / `.dev-chip` 只在 panels，`.stats-scroll-body` 的滚动条属于抽屉容器、留在 base）、总体积落在 `[基线, 基线+头注释预算]` 区间、panels 无 `!important`、`coach-theme.css` 不许 `@import`。
- **踩到的坑**：`git checkout` 还原工作副本时 CRLF 会回来，同一份内容体积凭空 +758B（每行一个 `\r`）。拆分脚本先统一按 LF 处理再写回，否则「零膨胀」的断言会被行尾符顶红——**量体积前先确认行尾符**。
- **被否**：
  - 按「变量 / 布局 / 组件 / 主题」重排成三四个文件——每次移动都可能改变同权重规则的先后，纯搬家变成视觉回归风险。
  - 把 `coach-theme.css` 的覆盖规则合并进来做成单一主题文件——那是重写，不是清零体积债，且会让 D44 的视觉基准失去参照。
  - 只拆不改 `LEGACY_OVERSIZE`（留着名单但标 0 项）——空名单就是空名单，留一个「以后可能加回来」的口子等于没有硬约束。
