# 决策记录归档 7：D50–D54（2026-12-11）

> 承接 [](./decisions-tracker-archive-6.md)。该卷已到 17.1KB，D50 放不下，按规矩新开本卷；D51 收尾时 `decisions-tracker.md` 需要腾位给 D52，D51 全文顺延进本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。D53 / D54 收尾时 `decisions-tracker.md` 再次顶线，两段全文顺延进本卷。D56 收尾时 D55 全文放不下，另开 `archive-8`。

### D50 main.js 减负第三刀：解析事件与 IPC 路由（2026-12-11）

- **问题**：D49 之后 `main.js` 剩 43,046B，其中两块是「一改就得翻主进程」的：`setupParserEvents` 近 300 行把 11 个解析事件、对局流转、结算四分支全揉在一起；`registerIpcHandlers` 180 行把 25 条通道与启动流程混着写。想知道「某个按钮点了走哪条路」或「某个事件谁在听」，都只能全文搜。
- **方案**：各成一块，依赖全显式注入。`parserEvents.js`（12.3KB）承接全部订阅与分发；`ipcHandlers.js`（8.6KB）把 `ipcMain`/`dialog`/`shell` 当参数收，25 条通道集中注册。`main.js` 只留两段装配包装。
- **为什么 `parserEvents` 的 ctx 有 11 个回调**：这块天生是「事件 → 一堆动作」的扇出，动作本身（推送、重算、兜底、投影）都是 `main.js` 的职责。把它们注入而不是让模块自己 require，是为了保持**单向依赖**：模块不知道谁实现了这些动作，只负责在正确时机调用。
- **为什么 `ipcHandlers` 的 ctx 也要传 `state`**：IPC 处理函数本质上就是「读写共享状态 + 调窗口」。把 `state` 拆成几十个独立参数会让签名比函数体还长；`state` 本来就是主进程的单一事实源，注入它不破坏可测性——测试里传一个普通对象即可。
- **测试为什么拆成两节**：合并版写出来 21,794B，直接破 20,000 红线。按「事件 / IPC」拆成 `21-main-events`（12.1KB）+ `22-main-ipc`（10.7KB），并把 `mkEmitter` / `mkSpy` 提到 `helpers.js` 复用——两节各自都能独立跑，失败时定位也更快。
- **踩到的坑**：`game:end` 的桩漏了 `parser.getBoardState`，而它被两层 `try/catch` 包着（记账与局后记录都不能影响主流程），结果测试报的是「`endGame` 没被调用」而不是「方法不存在」。**桩必须补齐被测代码会读的全部方法**，否则断言失败点会被 try/catch 挪位。
- **验收**：`main.js` **43,046 → 27,763B**；`[SMOKE] PASS:` 整行逐字一致；`replay` 1~22 节全过；`check:size` 125 文件 PASS。
- **为什么没顺势移出豁免名单**：27,763B 距 20,000 还差约 7.8KB，需要再拆「数据加载 + 卡组选择」两块。硬挤到 19.xKB 看着达标，实际是**踩线**——下一个改动就破钩子，比留着豁免更糟。豁免名单的意义是「已知的技术债」，不是「必须今天清零」。
- **被否**：
  - 把 `parserEvents` 再按对局阶段拆成多个文件（mulligan / game / choice）——它们共享同一个 `state` 与推送函数，拆开只会让「一局怎么走」散成三处，反而更难追。
  - 让 `ipcHandlers` 自己 `require("electron")`——那样 `replay` 在纯 Node 下就加载不了这个模块，本节的两条硬断言（无 electron / 无 BrowserWindow）也无从谈起。
  - 把 25 条通道改成表驱动（`[{channel, handler}]`）——注册顺序不影响语义，但表驱动会让每个 handler 都多一层闭包，调试栈变深，收益不抵成本。

### D51 main.js 减负收尾：渲染态 / 记牌推送 / 卡组选择（2026-12-11）

- **问题**：D50 之后 `main.js` 剩 27,763B，剩下三块都是「一改就得翻主进程」的：`buildRendererState` 把主面板要的 20 个字段拼在一起（还夹着战术态与姿态）、`flushTrackerPush` 把 100ms 节流与三端分发混成 65 行、`selectDeckByCode` 三条入口的优先级散在三个函数里各写一遍。
- **方案**：各成一块，依赖全显式注入。`rendererState.js`（4.9KB）纯投影、不写状态；`trackerPush.js`（5.7KB）只管节流与分发；`deckSelection.js`（6.0KB）把三级优先级收到一处。
- **为什么 `rendererState` 用工厂而不是直接导出函数**：`buildRendererState` 要读 `state`、`CLASS_COLORS`、`SITE_ORIGIN` 与三个战术函数，直接导出就得在每个函数签名里重复一遍这六个依赖。工厂把依赖收在闭包里，导出仍是零参函数，`main.js` 的调用点一个字都不用改。
- **`trackerPush` 的核心不变量**：三端（偏差统计 / 教练 Prompt / 局后复盘）必须拿到**同一个 `tactical` 对象**，姿态只算一次。否则横幅说「抢血」而 Prompt 里写「保命」，7B 会照着 Prompt 走，玩家看到两张互相矛盾的卡。
- **节流的语义是「覆盖」不是「排队」**：窗口内多次触发只留一个定时器，到点补一帧**最新**状态。排队会让一局打出几百帧积压，而中间帧对玩家毫无价值。
- **`deckSelection` 的优先级**：手动 > Decks.log 精确匹配 > Power.log 职业+起手牌兜底。三者共用一个不变量——**手动覆盖之后自动匹配一律让路**；`DECKS_MATCH_TTL_MS=90000` 让 Decks.log 的结果在 CREATE_GAME 前后都有效，同时挡住过期的挡路。
- **`maybeApplyPowerFallback` 的四道让路**：手动覆盖 / 90 秒内有 Decks.log 匹配 / 已选卡组且职业一致 / 异步回来时 `gameSeq` 已变。前三条是「不该猜」，第四条是「猜完了但对局已经换了」。
- **验收**：`main.js` **27,763 → 17,565B**，并**正式从 `check-file-size.mjs` 的 `LEGACY_OVERSIZE` 摘除**——此后它与其他模块一样受 20,000B 硬约束。豁免名单从 4 个降到 3 个（`app.js` / `styles.css` / `deviationTracker.js`）。
- **测试**：新增第 `23` 节（19.4KB）。写的时候撞到一个真实口径：`buildTrackerState()` **不带**姿态（它是纯投影），姿态只在 `flushTrackerPush` 里挂——一开始按「快照带姿态」写断言直接失败，改成「快照不该自己挂姿态」才对。
- **被否**：
  - 把 `pushStateToRenderer` 一起搬进 `rendererState`——它要调 `syncSlotStrip`（贴牌条），而贴牌条在 `windowRestore`；搬进去会让两个模块互相引用。它留在 `main.js` 当装配层正合适。
  - 把 `recomputeMulliganAdvice` 搬进 `deckSelection`——`parserEvents` 与 `game:end` 也要调它，搬走会把依赖方向倒过来（事件模块反过来依赖卡组模块）。
  - 节流改用 `setInterval` 常驻——空转时也在跑，且「有变化才推」的语义会丢；`setTimeout` + 覆盖才是对的最小实现。
  - 三个模块合并成 `mainCore.js`——三者没有共享状态，合起来只是新的杂物间，且会立刻超过 15KB。

---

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
