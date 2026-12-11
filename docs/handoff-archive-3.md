# HANDOFF 归档 3：D50–D53 明细（2026-12-11）

> 承接 [`handoff-archive-2.md`](./handoff-archive-2.md)。该卷已到 16.8KB，D50 明细放不下，按规矩新开本卷；D51–D53 收尾时 `HANDOFF.md` 顶到 15KB 强制线，明细顺延进本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

**main.js 减负第三刀：解析事件与 IPC 路由各成一块（2026-12-11，D50）**

- `main.js` **43,046 → 27,763B**，只剩启动入口、数据加载与子模块装配。
- **`src/main/parserEvents.js`（12.3KB）**：`setupParserEvents(ctx)` 承接 11 个解析事件的订阅与对局流转分发（`tracker:update` / `card:played` / `hero:power-used` / `mulligan:start|end` / `discover:start|end` / `choice:start|end` / `game:create|end`）+ Decks.log 的 `deck:selected`。ctx 注入 11 个回调（`applyDecksLogMatch` / `flushTrackerPush` / `scheduleTrackerPush` / `recomputeMulliganAdvice` / `resolveSlotStripData` / `syncSlotStrip` / `pushStateToRenderer` / `maybeApplyPowerFallback` / `buildTrackerState` / `buildTacticalState`）。
- **为什么 ctx 有 11 个回调**：这块天生是「事件 → 一堆动作」的扇出，动作本身都是 `main.js` 的职责。注入而不是让模块自己 require，是为了保持**单向依赖**：模块不知道谁实现了这些动作，只负责在正确时机调用。
- **`src/main/ipcHandlers.js`（8.6KB）**：`registerIpcHandlers(ctx)` 把 25 条通道集中注册，`ipcMain` / `dialog` / `shell` 全当参数收。逐字段白名单在 `ai-coach:update-config`（渲染层多传的键一律丢弃），外链只放行 `http/https`。
- **测试为什么拆两节**：合并版写出来 21,794B，直接破 20,000 红线。按「事件 / IPC」拆成 `21-main-events`（12.1KB）+ `22-main-ipc`（10.7KB），并把 `mkEmitter` / `mkSpy` 提到 `scripts/replay/helpers.js` 复用（7.9 → 8.9KB）。
- **踩到的坑**：`game:end` 的桩漏了 `parser.getBoardState`，而它被两层 `try/catch` 包着（记账与局后记录都不能影响主流程），结果测试报的是「`endGame` 没被调用」而不是「方法不存在」。**桩必须补齐被测代码会读的全部方法**，否则断言失败点会被 try/catch 挪位。
- **为什么当时没移出豁免**：27,763B 距 20,000 还差约 7.8KB，需要再拆「数据加载 + 卡组选择」两块。硬挤到 19.xKB 看着达标，实际是**踩线**——下一个改动就破钩子，比留着豁免更糟。豁免名单的意义是「已知的技术债」，不是「必须今天清零」。
- **被否**：
  - 把 `parserEvents` 再按对局阶段拆成多个文件（mulligan / game / choice）——它们共享同一个 `state` 与推送函数，拆开只会让「一局怎么走」散成三处，反而更难追。
  - 让 `ipcHandlers` 自己 `require("electron")`——那样 `replay` 在纯 Node 下就加载不了这个模块，两条硬断言（无 electron / 无 BrowserWindow）也无从谈起。
  - 把 25 条通道改成表驱动（`[{channel, handler}]`）——注册顺序不影响语义，但表驱动会让每个 handler 都多一层闭包，调试栈变深，收益不抵成本。

---

**main.js 减负收尾：渲染态 / 记牌推送 / 卡组选择（2026-12-11，D51）**

- `main.js` **27,763 → 17,565B**，**已正式移出 `LEGACY_OVERSIZE` 豁免**，此后与其他模块一样受 20,000B 硬约束。累计 99,384 → 17,565（-82%）。豁免名单 4 → 3。
- **`src/main/rendererState.js`（4.9KB）**：`buildRendererState` / `buildTacticalState` / `withPosture` / `summarizeDeckList`。纯投影，不写状态。
- **`src/main/trackerPush.js`（5.7KB）**：100ms 节流合并 + 三端分发，`PUSH_INTERVAL_MS=100`。核心不变量是**三端（偏差 / 教练 / 复盘）拿到同一份 `tactical`**，姿态只算一次——否则横幅说「抢血」而 Prompt 写「保命」，7B 会照 Prompt 走。节流语义是「覆盖」不是「排队」：窗口内多次触发只留一个定时器，到点补最新一帧。
- **`src/main/deckSelection.js`（6.0KB）**：手动 > Decks.log 精确匹配 > Power.log 职业+起手牌兜底，`DECKS_MATCH_TTL_MS=90000`。三条入口共用一个不变量：**手动覆盖之后自动匹配一律让路**；`maybeApplyPowerFallback` 另有四道让路（手动覆盖 / 90 秒内已有匹配 / 已选且职业一致 / 异步回来 `gameSeq` 已变）。
- **测试第 `23` 节（19.4KB）**：三模块零 Electron + 渲染态组装与必斩让位 + 节流合并与三端同源 + 三级优先级。踩到的坑：`buildTrackerState()` **不带**姿态（它是纯投影），姿态只在 `flushTrackerPush` 里挂——按「快照带姿态」写断言会直接失败。
- **被否**：把 `pushStateToRenderer` 搬进 `rendererState`（它要调 `syncSlotStrip`，会和 `windowRestore` 互相引用）；把 `recomputeMulliganAdvice` 搬进 `deckSelection`（`parserEvents` 与 `game:end` 也要调，依赖方向会倒过来）；节流改 `setInterval` 常驻（空转也跑，且丢掉「有变化才推」）；三模块合并成 `mainCore.js`（无共享状态，只是新杂物间且立刻超 15KB）。

---

**core 层清债：偏差报表聚合 / 出牌候选池（2026-12-11，D52）**

- `src/core/deviationTracker.js` **22,092 → 17,375B**、`src/core/playAdvisor.js` **19,409 → 14,470B**，两者移出 `LEGACY_OVERSIZE`。
- **`src/core/deviationReport.js`（5.8KB）**：`buildDeviationReport(records)` 纯函数吃 records 吐报表，`deviationTracker.getReport()` 缩成一句调用。**报表口径一字未改**：`deviationRate` 只算客观错（空过 / 白打币 / 该换没换 / 漏斩），「留法力」只走 winrate 分组。
- **`src/core/planInputs.js`（7.0KB）**：`buildPlanInputs(boardState, opts)` 把 `planTurnPlay` 前 125 行「准备输入」（手牌分类 / 币与激活当费用来源 / 技能候选 / 空位 / 存活敌人 / 地标与换怪步骤）整块搬走，搜索与选优留在原处。
- **为什么按这条线切**：候选池「加一张牌就要改」，搜索选优「改口径才动」——两者变更频率差一个量级，混在一起每次加牌都得在 325 行里翻。
- **测试第 `24` 节（13.6KB）**：报表 9 组 + 候选池 9 组，其中第 9 组钉死「`DeviationTracker.getReport()` 必须与 `buildDeviationReport(records)` 逐字节一致」。
- **踩到的坑**：① `buildDeviationReport` 主循环跳过 falsy 记录，但 `recent` 用 `[...list].sort()` 排**原始数组**，null 照样进比较器 → `Cannot read properties of null (reading 'timestamp')`。修法是入口统一 `.filter(Boolean)`，而不是给比较器加兜底——**同一个函数里「跳过脏数据」的逻辑只许有一处**。② 三处断言本身写错了（期望 `games===2` 实为 1、期望 `deviationRate===0` 与「无评估回合必须 null」自相矛盾、地标夹具缺 `durability` 被 `calcDurability<=0` 全过滤）。**断言错时先怀疑断言**——这三处代码一直是对的。
- **被否**：把 `deviationReport` 做成 tracker 的方法集合（仍要 new 一个 tracker 才能测报表）；让 `planInputs` 顺手把搜索后的选优也包进去（那就是换个名字的 `playAdvisor`）；给 `recent` 排序加 `(a && a.timestamp)` 兜底（治标，下一个 `[...list]` 又会踩）。

---

**渲染层大债清零：`app.js` 按视图拆六块并移出豁免（2026-12-11，D53）**

- `src/renderer/app.js` **46,707 → 15,901B**，已从 `LEGACY_OVERSIZE` 摘除。
- 按「一块 DOM 一个文件」切，而不是按「工具 / 状态 / 渲染」分层切：视觉改动几乎总是只动一块面板，按 DOM 切能把改动面关在一个文件里；按技术分层切，改一个面板要同时碰三个文件。
- 六块：`format.js`（2.4KB）纯函数格式化 / `domRefs.js`（2.6KB）70 个 id 收成一张表 / `mulliganView.js`（5.2KB）起手卡与空闲总览 / `tacticalView.js`（7.4KB）横幅与步骤抽屉 / `statsView.js`（13.7KB）战绩与偏差 / `panelViews.js`（6.7KB）卡组与设置与复盘。
- **状态放哪**：只在某个面板内有意义的状态跟着面板走（`latestTactical` / `tacticalStepsOpen` / `latestDeviation` / `activeTab`），跨面板的（`latestState`、三个抽屉开关、`gridOverride`）留在入口。于是「必斩时姿态让位」「留手样本不足不给数字」都只有一处实现。
- **注入方式**：一律走工厂入参；`isDrawerOpen` 传函数而非布尔——抽屉开合后布尔值就失效了。
- **兼容红线**：`index.html` 只在 `app.js` 前插六条 `<script>`（工具 → 节点表 → 视图 → 入口），DOM 选择器、`coach-theme.css` 类名与冒烟断言文本一字未动。
- **测试第 `25` / `26` 节**（11.9KB + 10.8KB）：合并版 23.0KB 破线才拆两节；假元素桩 `mkEl` / `mkEls` 提到 `helpers.js`。
- **踩到的坑**：① `pad2(null)` 的既有行为是 `"00"`（`String("").padStart(2,"0")`），拆分时「看着不优雅」差点顺手改掉——**搬家批次不许顺手改行为**，测试现在钉着它；② 步骤抽屉展开态在 `tacticalView` 内部，测试忘复位会串组；③ `statsView.setTab()` 依赖上一份 stats 缓存，没先 `renderMatchStats` 就切页签什么都不画。
- **被否**：让子模块自己摸 `window.hsOverlay`（入口就说不清谁会改主进程状态）；`domRefs` 直接用全局 `document`（测试得拖进整个 jsdom）；把 `render()` 编排拆进 `layout.js`（只是把「谁负责什么」藏得更深）；同一批把 `styles.css` 也拆了（纯 CSS 要逐面板真机目视，验证手段不匹配，另案）。
