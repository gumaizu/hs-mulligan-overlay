决策台账归档 11：D70–D72 明细（2026-12-12）

> 承接 [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)（D63–D69，16,932B）。
> 该卷余量不足 1.1KB，D70 + D71 全文（合计约 5.3KB）迁入会破 18KB，按十进制口径新开本卷；D72 于同一批滚动迁入（主卷写 D73 后破 16KB）。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D70 功能瘦身：移除正向习惯记忆（2026-12-12）

- **问题**：D55/D69 留下的 `habitMemory.js`（`HabitMemory` / `HabitObserver` / `buildHabitAnchor`）用「累计 ≥2 次才说一句」的方式给建议，实际与 `playbooks.json` 的卡组核心赢法高度重叠；同时 `【习惯】` 占用 1200 字预算的一个让位档位，收益低、维护面大（落盘、观察器、事件订阅、Prompt 注入四处都要跟着改）。
- **删除**：`src/core/habitMemory.js` 整文件；`main.js` 不再 require / 初始化 / 持有 `habitMemory` 与 `habitObserver`；`parserEvents` 不再订阅 `card:played`（该事件唯一消费者是习惯观察器），`discover:start` 只同步贴牌条，`game:end` / `game:create` 不再结算或重置习惯；`trackerPush` 不再喂观察器、不再传 `habitAnchor`；`aiCoach` 删除 `habitAnchor` 入参、`【习惯】` 注入与预算让位档位，保留攻略 → 推演 → 战斗线的原顺序。
- **持久化**：不再读写 `habit-memory.json`；用户旧文件留在原处不主动删除，应用不再加载。
- **测试收口**：删除第 28 节与 `index.js` 入口；21 节事件覆盖从 10 降到 9，去掉习惯桩与异常断言；23 节去掉习惯观察器与「三端同源」，保留教练/横幅同源；30 / 35 / 36 / 38 节去掉 `habitAnchor` 与 `【习惯】` 断言，保留 1200 预算与攻略让位测试。
- **验收**：`replay:test` 1~39 中 38 节全过（无 28 节，结尾 `reg.exe` 为已知噪声）；`smoke` PASS，`hotkey=registered`；`check:size` 163 文件全 ≤20,000B、豁免 0。已自动滚动归档 D68 至 `decisions-tracker-archive-10.md`。
- **被否**：
  - 保留 `HabitObserver` 只当「正反馈」不进 Prompt —— 仍要维护观察器、事件与落盘，且与攻略卡重叠的问题没解决。
  - 把习惯文案并进 `playbooks.json` —— 攻略是卡组级静态知识，习惯是玩家级统计，两者生命周期不同，合并会让攻略文件变成动态账本。
  - 保留 `【习惯】` 但排到预算最后 —— 预算档位本身就是维护成本，且实测固定规则已接近 1200，留档只会增加截断分支。

### D71 功能瘦身：移除主窗独立战术横幅 UI（2026-12-12）

- **问题**：主悬浮窗的战术横幅（`tacticalView.js` + `#tacticalBar` / `#tacticalStepsBox` / `#miniTacticalBadge`）与玩家记牌窗的教练卡（`trackerCoach.js` 的 `#trackerCoachCard`）展示的是同一份 `tactical`：必斩红条、斩杀步骤、本地出牌建议、爆牌提示两边各画一遍。主窗那份还要自己维护折叠态（`tacticalStepsOpen`）、迷你徽标、AI 教练按钮与 175px 截断，是纯重复的渲染面。
- **取舍**：删 `src/renderer/tacticalView.js`；`index.html` 去掉迷你徽标、整条横幅与步骤抽屉、脚本引用；`domRefs.IDS` 去掉 `miniTacticalBadge` 与 8 个 `tactical*` / `aiCoachBtn` id；`app.js` 去掉 `createTacticalView` 装配、`renderTactical` / `setCoach` 调用与三处点击绑定；`styles-panels.css`（-3,121B）与 `coach-theme.css` 删掉全部 `.tactical-*` / `.mini-tactical-pill` 规则。
- **推送侧只砍主窗**：`trackerPush.flushTrackerPush()` 不再 `windowManager.send("overlay:tactical", …)`，只留 `sendTracker("tracker:state", …)` + `sendTrackerSide("player", "overlay:tactical", …)`；`buildRendererState()` 去掉 `tactical` 字段。**记牌窗与 AI 教练卡的供给一点没动**：`buildTrackerState()` 仍带 `tactical`，`withPosture()` 仍只算一次姿态，`aiCoach` 仍吃 `tactical` 出 Prompt。
- **核心零改动**：`tacticalPosture.js` / `tacticalEngine.js` / `combatSolver.js` / `turnSimulator.js` 一字未改，继续为 `aiCoach` 与离线 `replayAuditor` 供能。零新增窗口、零额外网络请求。
- **测试收口**：第 25 节删掉 `tacticalView` require、`names` 项与整段 `testTacticalView()`（6 组），标题与 PASS 行改为「格式化 / 节点表 / 起手卡」；第 23 节 `out.tactical` 断言改为「主窗投影不再带战术态」，flush 用例改为 `sendTracker` / `sendTrackerSide` 各 1 次且主窗 `send` 为 **0**；第 27 节 `.tactical-bar` 归属断言换成 `.recent-match-row`，`BASELINE_BYTES` 21,024 → 17,903。smoke 的 `stepsB` / `stepsC` 删掉徽标点击与横幅 DOM 断言，改为**反向守卫**（主窗不该再有这 5 个 id），出牌建议与必斩/爆牌改由玩家记牌窗教练卡断言，PASS 行同步。
- **验收**：`replay:test` 1~39 中 38 节全过（无 28 节，结尾 `reg.exe` 为已知噪声）；`smoke` PASS，`hotkey=registered`；`check:size` 162 文件全 ≤20,000B、豁免 0。已自动滚动归档 D69 至 `decisions-tracker-archive-10.md`。
- **被否**：
  - 保留横幅、只把 AI 教练卡砍掉 —— 教练卡是唯一带模型输出（steps / 理由 / 刷新）的展示，砍它等于砍功能；横幅才是纯重复。
  - 让横幅改成「只在主窗收起时显示」—— 仍要维护折叠态与双份 DOM，且玩家默认看的是记牌窗，收益为零。
  - 顺手删 `withPosture` / `tactical.posture` —— 姿态是 Prompt 的输入（`aiCoach` 自己也会算一份），删掉会动到教练口径，超出本批次范围。

### D72 功能瘦身：精简托盘菜单（2026-12-12）

- **问题**：托盘菜单 11 项里有 4 项是「同一件事的第三、第四个入口」或纯离线场景用不上的：
  ①「打开 hs-mulligan.pages.dev」—— 应用是纯本地运行（只读兄弟仓库 payload + 本地日志），跳浏览器对玩家没有任何帮助，还让 `tray.js` 白白依赖 `shell` 与 `SITE_ORIGIN`；
  ②「展开选牌面板」「收起为迷你条」—— 主窗自己就有 `#miniExpandBtn`「展开」和 `#collapseBtn`「收起」，Alt+M 走 `toggleVisibilityOrMode()`（不可见→展开 / 展开→迷你 / 迷你→展开）已经三态一把梭，托盘再放两条显式尺寸项等于把同一个动作拆成两个永远只能点中一个的菜单项；
  ③「切换留牌窗」文案含糊，与热键 `Alt+M` 的实际语义（显隐 + 尺寸）对不上。
- **取舍**：菜单收敛到 5 组 —— `显示 / 隐藏悬浮窗 (Alt+M)` → `切换记牌器显隐 (Alt+D)` → `显示我方牌库` / `显示对手记录`（checkbox）→ `锁定记牌器位置（鼠标穿透）`（checkbox）→ `刷新线上留牌数据` → `退出悬浮窗`。「切换留牌窗」改名为「显示 / 隐藏悬浮窗」并注明热键；两条尺寸项删除；「打开站点」删除，`setupTray` 的 `shell` / `SITE_ORIGIN` 依赖一并摘掉（`main.js` 里这两者仍被 `ipcHandlers` / `dataClient` / `rendererState` 用着，只从托盘入参里去掉）。
- **两侧 checkbox 为什么必须留**：玩家在记牌窗里点「×」（`hideTrackerSide`）之后，那一侧**只有托盘这两项能把窗口叫回来**；砍掉就变成单向操作，隐藏即永久丢失。
- **测试**：`scripts/replay` / `scripts/smoke` 原本没有任何托盘菜单项数量、文案或回调断言（第 22 节只桩了 `_refreshTrayMenu` 被 IPC 调用 1 次，仍成立）。新增一条源文本级守卫进第 22 节第 12 组：`tray.js` 不许再出现 `openExternal` / `SITE_ORIGIN` / `展开选牌面板` / `收起为迷你条` / `打开 hs-mulligan`，五个核心项文案必须都在，且 `main.js` 的 `setupTray(...)` 入参块不许再有 `shell` / `SITE_ORIGIN`。放第 22 节而非第 23 节是因为后者已 18.7KB，再加就贴 20KB 硬线。
- **验收**：`replay:test` 1~39 中 38 节全过（第 22 节 PASS 行加「托盘精简」，结尾 `reg.exe` 为已知噪声）；`smoke` PASS（`hotkey=registered`）；`check:size` 162 文件全 ≤20,000B、豁免 0。`tray.js` 4,404 → 4,021B。
- **被否**：
  - 保留「打开站点」改成「打开本地数据目录」—— 需求里没有这条，且新入口同样要引 `shell`，属于用新依赖换旧依赖。
  - 把「展开 / 收起」合并成一条动态文案的尺寸项 —— 与 `显示 / 隐藏悬浮窗` 在窗口可见时行为完全重叠，仍是死入口。
  - 顺手删「显示我方牌库 / 显示对手记录」—— 会砍掉隐藏侧的唯一恢复路径，属于功能回退而不是瘦身。
  - 把托盘菜单做成配置项（自定义显示哪些）—— 为 5 项菜单引入配置面与迁移成本，得不偿失。

### D73 架构瘦身：下线主悬浮窗，记牌窗兼任唯一控制面板（2026-12-12）

- **问题**：D69–D72 把偏差统计、局后复盘卡、习惯记忆、主窗战术横幅接连删掉之后，主悬浮窗只剩「起手卡片 + 卡组抽屉 + 设置抽屉 + 战绩抽屉」四块。而这三块抽屉在记牌窗里都有对应能力，主窗变成「要开两次才用得上」的第二入口：玩家实际只盯记牌窗，主窗常年迷你条挂着，点开还得先展开再点抽屉。两个窗口各自维护一套状态推送（`overlay:state` 与 `tracker:state` 双发），`windowManager` 里模式三态（mini/expanded）、`clampBounds`、`expandedHeight` 拖拽记忆全是为主窗服务的复杂度。
- **取舍**：**整窗下线**。`src/renderer/index.html` / `app.js` / `domRefs.js` / `mulliganView.js` / `panelViews.js` / `styles.css` / `styles-panels.css` 全删；`windowManager` 删 `create()` / `MINI_SIZE` / `EXPANDED_SIZE` / `clampBounds` / `getMode` / `setMode` / `setExpandedHeight` / `hide` / `toggleVisibilityOrMode` / `send` / `setModeChangeListener`，只留双侧记牌窗 + 贴牌条 + 新增 `openPlayerPanel(view)`。
- **记牌窗承接三视图**：`tracker.html` 顶部加 `#trackerViewNav`（`牌库` 默认 / `战绩` / `设置`，仅 `player` 侧显示），原牌库内容包进 `#trackerViewDeck`，战绩搬进 `#trackerViewStats`，设置 + 卡组切换 + AI 教练表单搬进 `#trackerViewSetup`。**切换只改 `hidden`**：牌库列表与 AI 教练卡始终留在 DOM，切回不重渲染、不丢状态（冒烟按 `#trackerList` 与 `#trackerCoachCard` 的 `innerHTML` 逐字节比对验证）。
- **拆文件防 20KB**：接线后 `tracker.js` 一度 18,478 → **19,985B**（只剩 15 字节）。把三个纯字符串函数（`esc` / `renderCardRows` / `renderThreatRows`）整段搬到新文件 `trackerRows.js`（UMD 导出，可 Node 直测），`tracker.js` 回落到 16,110B；面板逻辑独立成 `trackerPanels.js`（视图切换 + 事件绑定，9,416B），设置表单 `setupView.js`（2,833B）、卡组切换与错配 `deckPicker.js`（3,967B）各成一块，样式另起 `tracker-panels.css`（10,163B）。
- **卡组切换与错配提示不能丢**：这是脱机 / 识别偏差 / Decks.log 认错时唯一的手动兜底。设置页顶部保留卡组胶囊 + 抽屉（`#deckPickerBtn` / `#deckSearchInput` / `#deckListBox`），错配横幅 `#mismatchBanner` 挂在记牌窗顶部、**所有视图可见**，并给「切同职业热门」快捷按钮。
- **IPC 改名（`overlay:*` → `panel:*`）**：主窗窗口控制整批删除（`set-mode` / `toggle-pin` / `set-height` / `hide` / `open-external`），面板通道统一 `panel:get-state` / `select-deck` / `refresh-data` / `inspect-log-config` / `fix-log-config` / `choose-logs-dir`；推送改 `panel:state` / `panel:view` / `coach:state` / `tactical:state` / `tracker:state`。`preload` 摘掉 `setMode` / `togglePin` / `setContentHeight` / `hideWindow` / `openExternal` / `getState` / `onState`，新增 `getPanelState` / `onPanel` / `onView`。`rendererState.buildRendererState()` → `buildPanelState()`，删掉 `mode` / `pinned` / `hotkey` / `hotkeyRegistered` / `siteOrigin` / `mulliganAdvice` / `deckOverview` / `slotStrip` 八个只喂主窗的字段（每帧都算一遍的死负载）。
- **热键与托盘对齐**：`Alt+M` 删除（它唯一作用是切主窗，留着就是个什么都不做的系统级加速键），`DEFAULT_HOTKEYS.hotkey` 与 `state.hotkeyRegistered` 一并删，返回值收成 `{ trackerHotkey, aiCoachHotkey }`；托盘那条「显示 / 隐藏悬浮窗」换成「打开设置」→ `openPlayerPanel("setup")`（顺带把 `showPlayerTracker` 置 true、解锁 `trackerLocked`，再 `show()` + `focus()` + 发 `panel:view`），左键点图标同一条路径。
- **测试迁移**：第 20 节热键 3 只改 2 只（断言 `DEFAULT_HOTKEYS` 里没有 `hotkey`、返回值没有 `hotkey` 位）；第 21 节 `mulligan:start` / `mulligan:end` / `game:end` 的 `setMode` 断言全改「不许有 `setMode`」+ `pushPanelState` 计数；第 22 节通道清单 22 条改 17 条并加反向守卫（`overlay:*` 五条必须不存在、`preload` 六个旧 API 必须不存在、`main.js` 不许有 `windowManager.create()` / `htmlPath` / `setModeChangeListener` / `overlay:`）；第 25 节改测 `trackerRows` / `setupView` / `deckPicker` 并断言主窗七个文件已删；第 26 节收成纯战绩视图（`miniStatsBtn` 可缺省）；第 27 节样式守卫换宿主到 `tracker.html` 三表。冒烟 `stepsA` 删主窗 DOM 断言与 `getMode`，`stepsB/C` 的 `win` 全改玩家记牌窗、`overlay:ai-coach` 改 `coach:state`，战绩改在记牌窗点「战绩」页签验 KPI。
- **验收**：`replay:test` 38 节全过；`smoke` PASS（`Stats view in player tracker`）；`check:size` **161 文件**全 ≤20,000B、豁免 0（-7 主窗文件 +5 新文件）。
- **被否**：
  - 保留主窗只当「起手卡片」展示 —— 起手结论贴牌条已经逐张摆在卡牌正上方，主窗重复说一遍还挡选牌区（D24 早就为此做过去重）。
  - 把三视图做成三个独立窗口 —— 又回到「多窗口各自推状态」的老问题，且玩家要记三个位置。
  - 视图切换时卸载/重挂 DOM（`innerHTML` 重渲染）—— 实现简单，但会把 AI 教练卡与牌库滚动位置一起清掉，正是这次要保的东西。
  - 保留 `Alt+M` 改绑「打开设置」—— `Alt+D` 已经能叫回记牌窗，再占一个系统级组合只为切页签，不如托盘一项。
