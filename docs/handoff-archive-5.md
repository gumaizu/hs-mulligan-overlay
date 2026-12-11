HANDOFF 归档 5：D62–D73 明细（2026-12-12）

> 承接 [`handoff-archive-4.md`](./handoff-archive-4.md)。D63 收尾时 `handoff-archive-4.md` 已到 17,321B，D62 明细迁入会破 18KB，按十进制口径新开本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

**本地 Firestone 抽到/发现胜率增益接入（2026-12-12，D62；从 `HANDOFF.md` §1 迁入）**

- **数据闸**：`slotAdvisor.buildDeckCardStatsIndex` 从当前卡组 `先后手留牌` 按 `抽到次数` 加权合并先/后手，`抽到次数 >= 30` 才入索引；只读中文落盘键，零请求、零读盘。`rendererState` 按卡组对象身份缓存，100ms 推送不重复归一化。
- **出牌**：`planTurnPlay` 新增可选 `cardStats`；`tacticalEngine` 两处调用透传。统计只在 `|分差| <= 0.5` 的近分决策做 `[-0.3,+0.4]` 有界 tie-break，英雄技能不吃统计，D60 末位兜底/补刀/斩杀不变。
- **标签**：`|drawnImpact| >= 2.0%` 才在步骤与 `plan.plays[].statNote` 附 `+5.7%抽到` 一类短标签；1200 预算守卫仍先丢攻略/习惯，姿态与 steps 规则不让位。
- **发现**：`discoverCoach.lookupDeckDiscoverRate` 补读 `胜率增益(%)`，≥300 次才把 `(发现57%)` 升级成 `(发现57% +2.3%)`（负号照实），60 字效果上限不变。
- 测试第 35 节：归一化/阈值、有界 tie-break、D60 闸不破、高/低增益标签、发现正负增益与小样本、1200 预算。

**纯本地必杀线 + 最优随从交换（2026-12-12，D63）**

- **斩杀真值**：`combatSolver.detectLethal` 优先吃 `boardSnapshot.tactical`；缺时还原 raw board 交 `tacticalEngine.evaluateBoard`（复用 lethalSolver 表/法强/技能/过墙）。summary ≤45 字，差 1 血判否。
- **交换硬算**：`suggestBestTrades` 只推白吃、残血换高威胁/嘲讽、活着破盾；白送不出，≤2 条/55 字，斩杀时不出。
- **Prompt**：姿态行后注入 `【必杀线】` 或 `【推荐交换】`；1200 超线先丢攻略/习惯再让战斗行，姿态与 steps 永不丢。
- 测试第 36 节：无墙/过墙斩杀、差 1 血不误报、白吃/小换大/破盾、白送拒绝、双 Prompt 与预算梯度。

### D64 出牌顺序铁律明细（从 `HANDOFF.md` §1 迁入）

**出牌顺序铁律（2026-12-12，D64）**

- `sortPlayActions` 单点扩档：抽牌技能前置 → 过牌/发现前置（`handCount<10`）→ 法强/减费先于伤害法术 → 普通技能末位 → 同档费用升序；满手（`>=10`）取消过牌前置先腾位。handCount 经 `formatAltOption` 透传。
- 标记只用白名单 + 现成 tag（**不写泛正则**）：过牌/发现认四个确定中文名，法强复用 `lethalActions.SPELL_POWER_BY_NAME` + `spellPower>0`，减费只放符文秘银杖。不动攻击侧；任务进度/克苏恩身材无 tag 排除。测试第 37 节。

### D65 单回合局部推演明细（从 `HANDOFF.md` §1 迁入）

**单回合局部推演（2026-12-12，D65）**

- 新建 `core/turnSimulator.js`：内存克隆快照跑 3~5 条「出牌+攻击」候选，按回合末场面评分选最优；复用 lethalSolver 直伤表/aoeSpec/在场法强，斩杀得分 100000 压倒。
- 评分：敌方死亡 > 场面攻血差(嘲讽/高攻加权) > 压血 > 法力利用率；交换算反击。`aiCoach` 入参 `turnSim`，无必杀线时注入 `【最优推演】`(≤55字)，守 1200 预算。测试第 38 节。

### D66 离线复盘错题本明细（2026-12-12）

- `core/replayAuditor.js`：`PowerLogParser.feedLine` 吃日志，`card:played` 拿玩家出牌、`getBoardState()` 拿 raw board；TURN 变化切回合、回合初克隆快照、我方 controller 用首张牌兜底（isMyTurn 在 fixture 不可靠）。
- 三类错题：漏斩杀（本地可斩但回合末敌未死）、顺序（后过牌 / 先伤害后法强）、路线分歧（推演首步 ≠ 实打首牌）；复用 D63 斩杀判与 D65 turnSimulator，白名单识别不泛匹配。
- `scripts/audit-replay.js` 挂 `npm run audit:replay`，支持文件/目录/--json，默认扫本机日志与 fixtures；空/损坏日志安全回退。测试第 39 节。

### D66 离线复盘摘要（从 `HANDOFF.md` §1 迁入）

**离线复盘错题本（2026-12-12，D66）**

- `core/replayAuditor.js` 复用 PowerLogParser 逐回合跑三件套，抓漏斩杀/顺序/路线分歧三类错题；`npm run audit:replay <日志|目录> [--json]` 打印中文错题本。纯离线不调 Ollama。测试第 39 节，明细见 [`archive-5`](./docs/handoff-archive-5.md)。

### D67 离线复盘接入本地卡表索引明细（2026-12-12）

- `cardTextIndex.buildCardIdIndexFromLocal()`：复用 resolve/readRows，从 cards.all.json → cards.latest.json → card_texts.js 三源构建 `cardIdIndex`（name/cost/type、归一 id），零网络；卡表缺失时返回空 Map 不抛。
- `scripts/audit-replay.js` 构建索引传入 `auditPowerLog`；`replayAuditor` 已把索引透传 evaluateBoard / detectLethal / buildBoardSnapshot / simulateFromTactical。
- 第 39 节补：带真实索引时 evaluateBoard 产生效 playSuggestion（结构化 plan.plays）、端到端检出真实分歧、无索引降级不抛。

### D67 摘要（从 `HANDOFF.md` §1 迁入）

**D67**：离线复盘接入本地卡表索引（`buildCardIdIndexFromLocal` 三源零网络，CLI 传 `cardIdIndex` 给三件套）——明细见 [`archive-5`](./docs/handoff-archive-5.md)。

### D68 复盘快照时机修正摘要（2026-12-12）

- `extractTurns` 逐行 feed，在 feedLine 前抓 prevRaw + `manaOfPlayer`（从 parser.players 算真实法力），首张 card:played 时用其覆盖法力定死回合初快照；空过回合用 fallbackByTurn 兜底。
- 空过护栏：引擎建议空过/summary 含空过时报 line_divergence 一律拦下，杜绝快照残缺假阳性。第 39 节补合成日志（法力0→满费6+抽牌→出首牌）验证满费+抽牌后快照。

### D69 功能瘦身：回收两套重叠复盘（2026-12-12）

- **删除**：`core/deviationTracker.js`、`core/deviationReport.js`、`core/postgameReview.js`；主进程不再存 `deviationTracker` / `postgameTracker`，`parserEvents` 的 `card:played` / `discover:start` 只喂习惯观测，`game:end` 只写 `matchHistory` + `habitObserver.endGame`，`game:create` reset 习惯观测。
- **接口与 UI**：`ipcHandlers` / `preload` 摘掉 `deviation:get` / `deviation:clear` / `postgame:dismiss`；`coachController` / `ollamaClient` 摘掉局后复盘请求链；`app.js` / `statsView.js` / `domRefs.js` / `index.html` 摘掉偏差页签与复盘卡；`styles.css` / `coach-theme.css` / `styles-panels.css` 同步删样式。
- **保留**：`habitMemory.HabitObserver` 承接 D55 正向习惯观测（`recordGame` / `buildHabitAnchor` 不改）；`matchHistory` 基础战绩保留；`replayAuditor.js` / `scripts/audit-replay.js` / `npm run audit:replay` 完整不动。
- **测试**：replay 删除 10a / 10b / 18e 三节，21 / 22 / 23 / 24 / 26 / 27 / 28 节改 stub 与断言；smoke 删除偏差报表与局后卡断言；第 39 节离线复盘测试保留。三项基线全绿，165 文件 0 豁免。

### D70 功能瘦身：移除正向习惯记忆（2026-12-12）

- **删除**：`src/core/habitMemory.js` 整文件（`HabitMemory` / `HabitObserver` / `buildHabitAnchor` / 四类判定 / 落盘）。`main.js` 去掉 require、state 字段、`resolveHabitAnchor` 与初始化；`parserEvents` 去掉 `card:played` 订阅及 `discover:start` / `game:end` / `game:create` 的习惯分支；`trackerPush` 去掉观察器与 `habitAnchor` 透传。
- **Prompt**：`aiCoach.buildCoachPrompt` 删除 `habitAnchor` 入参与 `【习惯】` 行，预算让位只保留「攻略 → 推演 → 战斗线」，姿态与 steps 永不让位。`coachController` 不再经 `_latestCtx` 透传习惯字段。
- **测试**：删除 `scripts/replay/sections/28-habit-memory.js` 与入口；21 节事件覆盖 10→9；23 节去掉习惯观察器与三端同源；30 / 35 / 36 / 38 节去掉 `habitAnchor` / `【习惯】` 断言，保留 1200 预算与攻略让位。smoke 无习惯断言，保持原样。
- **验收**：`replay:test` 38 节全过（无 28 节）；`smoke` PASS（`hotkey=registered`）；`check:size` 163 文件 0 豁免。

### D71 功能瘦身：移除主窗独立战术横幅 UI（2026-12-12）

- **删除**：`src/renderer/tacticalView.js` 整文件（`renderTactical` / `syncAiCoachBtn` / `toggleSteps` / `openStepsForCurrent`）。`index.html` 去掉 `#miniTacticalBadge`、`#tacticalBar`、`#tacticalStepsBox` 与 `tacticalView.js` 脚本引用；`domRefs.IDS` 去掉 `miniTacticalBadge` 与 `tacticalBar` / `tacticalPosture` / `tacticalSummaryText` / `tacticalWarnings` / `aiCoachBtn` / `tacticalStepsToggle` / `tacticalStepsBox` / `tacticalStepsList` 共 9 个 id。
- **渲染层**：`app.js` 去掉 `createTacticalView` 装配、`render()` 里的 `tactical.setCoach` / `tactical.renderTactical`、以及迷你徽标 / 步骤开关 / AI 教练按钮三处点击绑定；订阅尾部收成 `api.onState` + `api.getState`。
- **样式**：`styles-panels.css` 删掉 `.mini-tactical-pill*` / `.tactical-bar*` / `.tactical-summary` / `.tactical-warnings` / `.tactical-warning-chip*` / `.tactical-steps-btn*` / `.tactical-steps-box` / `.tactical-context` / `.tactical-reason` / `.tactical-step-item` / `.tactical-step-idx` / `.tactical-bar-actions`（22,464 → 17,903B 合计）；`coach-theme.css` 从容器 / 按钮 / 步骤 / 理由四组选择器里摘掉 `.tactical-*`，并整段删掉 `.tactical-bar` / `.tactical-warning-chip` / `.mini-tactical-pill` / `.tactical-posture[data-posture]` 主题规则。
- **推送侧只砍主窗**：`trackerPush.flushTrackerPush()` 不再 `windowManager.send("overlay:tactical", tactical)`，只留 `sendTracker("tracker:state")` + `sendTrackerSide("player", "overlay:tactical")`；`rendererState.buildRendererState()` 去掉 `tactical` 字段，`withPosture()` 的注释改为「给教练与玩家记牌卡用」。`preload` 的 `overlay:tactical` 通道保留（玩家记牌窗在用）。
- **核心零改动**：`tacticalPosture.js` / `tacticalEngine.js` / `combatSolver.js` / `turnSimulator.js` 一字未改；`buildTrackerState()` 仍带 `tactical`，`aiCoach` 与离线 `replayAuditor` 照旧吃它。
- **测试**：25 节删 `tacticalView` require / `names` 项 / 整段 `testTacticalView()`（6 组），标题与 PASS 行改「格式化 / 节点表 / 起手卡」，`app.js` 拼装守卫正则由 `tactical-step-item` 换成 `coach-order-step`；23 节 `out.tactical` 断言改「主窗投影不再带战术态」，flush 用例改为 `sendTracker` / `sendTrackerSide` 各 1 次且主窗 `send` 为 0，PASS 行改「教练/记牌窗同源」；27 节 `.tactical-bar` 归属断言换 `.recent-match-row`，`BASELINE_BYTES` 21,024 → 17,903。smoke `stepsB` / `stepsC` 删徽标点击与横幅 DOM 断言，改反向守卫（主窗不该有这 5 个 id），出牌建议与必斩/爆牌改由玩家记牌窗 `#trackerCoachCard` 断言，`index.js` PASS 行同步。
- **验收**：`replay:test` 38 节全过（无 28 节，`reg.exe` 为已知噪声）；`smoke` PASS（`hotkey=registered`）；`check:size` 162 文件 0 豁免。

### D72 功能瘦身：精简托盘菜单（2026-12-12）

- **删掉的三项**：「打开 hs-mulligan.pages.dev」（纯本地运行，跳浏览器无意义，还让 `tray.js` 依赖 `shell` 与 `SITE_ORIGIN`）、「展开选牌面板」、「收起为迷你条」（主窗已有 `#miniExpandBtn` / `#collapseBtn`，Alt+M 的 `toggleVisibilityOrMode()` 本身就是三态切换，托盘再放显式尺寸项只是同一动作的重复入口）。
- **保留的 5 组**：`显示 / 隐藏悬浮窗 (Alt+M)` → `切换记牌器显隐 (Alt+D)` → `显示我方牌库` / `显示对手记录`（checkbox）→ `锁定记牌器位置（鼠标穿透）`（checkbox）→ `刷新线上留牌数据` → `退出悬浮窗`。原「切换留牌窗」改名为「显示 / 隐藏悬浮窗」并标热键，语义与 `toggleVisibilityOrMode()` 对齐。
- **两侧 checkbox 必须留**：记牌窗里点「×」走 `hideTrackerSide` 之后，只有托盘这两项能把那一侧叫回来；删掉就是「隐藏即永久消失」。
- **依赖收窄**：`main.js` 的 `setupTray(state, {...})` 去掉 `shell` / `SITE_ORIGIN` 两个入参（两者仍被 `ipcHandlers` / `dataClient` / `rendererState` 使用，常量与 import 都保留）。`tray.js` 4,404 → 4,021B。
- **测试**：replay / smoke 原本没有托盘菜单项数量、文案或回调断言（第 22 节只桩 `_refreshTrayMenu` 被 IPC 调 1 次）。新增第 22 节第 12 组源文本守卫：`tray.js` 不许出现 `openExternal` / `SITE_ORIGIN` / `展开选牌面板` / `收起为迷你条` / `打开 hs-mulligan`，五个核心项文案必须都在，`setupTray(...)` 入参块不许有 `shell` / `SITE_ORIGIN`。第 22 节 PASS 行加「托盘精简」。
- **验收**：`replay:test` 38 节全过（无 28 节，`reg.exe` 为已知噪声）；`smoke` PASS（`hotkey=registered`）；`check:size` 162 文件 0 豁免。

### D73 架构瘦身：下线主悬浮窗，记牌窗兼任唯一控制面板（2026-12-12）

- **为什么**：D69–D72 连删偏差统计 / 局后复盘卡 / 习惯记忆 / 主窗战术横幅之后，主悬浮窗只剩四块抽屉，而记牌窗都能做；两窗各维护一套状态推送（`overlay:state` 与 `tracker:state` 双发），`windowManager` 的模式三态 / `clampBounds` / 拖拽高度记忆全为主窗而设。
- **删除**：`src/renderer/index.html` / `app.js` / `domRefs.js` / `mulliganView.js` / `panelViews.js` / `styles.css` / `styles-panels.css`；`windowManager` 删 `create()` / `MINI_SIZE` / `EXPANDED_SIZE` / `MIN_EXPANDED_HEIGHT` / `MAX_EXPANDED_HEIGHT` / `clampBounds` / `getMode` / `setMode` / `setExpandedHeight` / `hide` / `toggleVisibilityOrMode` / `send` / `setModeChangeListener` / `htmlPath`，新增 `openPlayerPanel(view)`。
- **记牌窗三视图**：`#trackerViewNav`（`牌库` 默认 / `战绩` / `设置`，仅 player 侧），原牌库内容进 `#trackerViewDeck`，战绩进 `#trackerViewStats`，设置 + 卡组切换 + AI 教练进 `#trackerViewSetup`；切换只改 `hidden`，牌库列表与教练卡始终在 DOM（冒烟比 `innerHTML` 逐字节相等）。
- **拆文件防 20KB**：`tracker.js` 峰值 19,985B（剩 15B）→ 把 `esc` / `renderCardRows` / `renderThreatRows` 搬到 `trackerRows.js`（UMD，可 Node 直测）后回落 16,110B；另建 `trackerPanels.js`（9,416B 视图切换 + 绑定）、`setupView.js`（2,833B）、`deckPicker.js`（3,967B）、`tracker-panels.css`（10,163B）。
- **卡组兜底**：设置页顶部卡组胶囊 + 抽屉（`#deckPickerBtn` / `#deckSearchInput` / `#deckListBox`），错配横幅 `#mismatchBanner` 全视图可见 + 「切同职业热门」快捷按钮。
- **IPC 改名**：`overlay:set-mode` / `toggle-pin` / `set-height` / `hide` / `open-external` 删除；面板通道 `panel:get-state` / `select-deck` / `refresh-data` / `inspect-log-config` / `fix-log-config` / `choose-logs-dir`；推送 `panel:state` / `panel:view` / `coach:state` / `tactical:state` / `tracker:state`。`preload` 摘掉 `setMode` / `togglePin` / `setContentHeight` / `hideWindow` / `openExternal` / `getState` / `onState`，新增 `getPanelState` / `onPanel` / `onView`。`buildRendererState()` → `buildPanelState()`，删 `mode` / `pinned` / `hotkey` / `hotkeyRegistered` / `siteOrigin` / `mulliganAdvice` / `deckOverview` / `slotStrip`。
- **热键 / 托盘**：`Alt+M` 与 `DEFAULT_HOTKEYS.hotkey` / `state.hotkeyRegistered` 删除，`registerHotkeys` 返回 `{ trackerHotkey, aiCoachHotkey }`；托盘那条换「打开设置」→ `openPlayerPanel("setup")`（置 `showPlayerTracker`、解锁 `trackerLocked`、`show()` + `focus()` + 发 `panel:view`），左键点图标同路径。
- **测试**：20 节热键 3→2 只；21 节三处 `setMode` 改反向断言 + `pushPanelState` 计数；22 节通道 22→17 条并加主窗下线守卫；25 节改测 `trackerRows` / `setupView` / `deckPicker` + 断言主窗七文件已删；26 节收成纯战绩视图；27 节样式守卫换宿主到 `tracker.html` 三表（并把 HTML 注释先剥掉再测顺序，避免注释里的 `coach-theme` 造成假阳性）。smoke `stepsA` 删主窗 DOM / `getMode`，`stepsB/C` 的 `win` 改玩家记牌窗、`overlay:ai-coach` 改 `coach:state`，战绩改点「战绩」页签验 KPI + 切回牌库比对 `innerHTML`。
- **验收**：`replay:test` 38 节全过；`smoke` PASS（`Stats view in player tracker`）；`check:size` **161 文件** 0 豁免（-7 主窗 +5 新文件）。已自动滚动归档 D72 至 `decisions-tracker-archive-11.md`。
