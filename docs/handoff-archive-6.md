HANDOFF 归档 6：D73–D74 明细（2026-12-12）

> 承接 [`handoff-archive-5.md`](./handoff-archive-5.md)。D74 收尾时该卷已 16,907B，再迁入 D74 会破 18KB，
> 按十进制口径把 D73 + D74 一起挪进本卷。结论仍在生效，操作红线见 `HANDOFF.md` §3。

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

### D74 记牌窗「复盘最近对局」：离线复盘一键入口（2026-12-12）

- **抽扫描层**：新建 `src/core/replayAuditScan.js`（纯 Node），把原来只长在 `scripts/audit-replay.js` 里的「找 .log → 逐文件 `auditPowerLog` → 累加」搬出来，CLI 与 UI 共用同一份实现，数字才可能逐字一致。CLI 只剩参数解析与打印，`--json` 字段名不变。
- **行为变化**：收集改为**按 mtime 从新到旧**并上限 12 个文件（`MAX_FILES`）——入口叫「复盘最近对局」，拿到最新日志才算成立；Power.log 几十 MB，全扫会让按钮像卡死。CLI 也吃同一顺序（此前是 readdir 自然序，纯属偶然）。
- **主进程**：`src/main/replayAudit.js` 的 `createReplayAudit({ state, smokeTest, watchFile })` 负责收集目录（`watcherStatus` / `decksWatcherStatus` / `logsLocator` / `configStore.customLogsDir` / `--watch-file` 所在目录，去重、现算不缓存）与懒加载一次本地卡表索引；`main.js` 只 `const { auditReplay } = createReplayAudit(...)` 后注入 `registerIpcHandlers`。**冒烟模式直接返回空目录**，既不去查注册表/进程（沙箱会拦 `reg.exe`），也不扫用户真实日志。
- **IPC**：`panel:audit-replay`。`ipcHandlers` 里再包一层 try/catch，把「抛错」与「未装配」都收成 `ok:false` 的同一形状（`reason: no-logs / no-turns / error / unavailable` + 中文 `message` + 全零 `summary`），渲染层永远拿得到可渲染对象。`preload` 暴露 `auditReplay()`。
- **渲染**：新模块 `src/renderer/auditView.js`（加载态 / 空态提示 / 摘要 + Top 错题 / 收起展开）。摘要照 `formatReport()` 措辞：`复盘：N 局 / M 个我方回合 · 漏斩杀 a · 顺序可优化 b · 路线分歧 c`；无错题给「未发现高价值复盘点，本批回合打得干净。」。`trackerPanels.js` 只加接线（9,416 → 10,227B），`tracker.js` 一字未动（16,110B）。
- **样式**：`tracker-panels.css` 加 `.audit-bar` / `.audit-result` / `.audit-summary` / `.audit-issues` / `.audit-tag` / `.audit-file` / `.audit-clean`（+1,883B），零阴影零渐变、1px 发丝线分隔；第 27 节基线登记 24,909 → 26,792。
- **测试**：22 节通道 17 → 18 条 + 四分支（空目录 / 无错题 / 有错题 / 抛错与未装配）；39 节加扫描层（mtime 排序、`auditFiles` 与 `scanReplayLogs` 同口径、`no-logs` / `no-turns`、`maxFiles`、冒烟模式不碰真实目录）；新增 `25b-audit-view.js` 专测渲染（加载清旧结果 / 空态 / 摘要与列表 / 收起展开不丢内容，因为塞进 25 节会把该文件顶到 22KB）。
- **验收**：`replay:test` 39 节全过（含新增 25b）；`smoke` PASS（`Audit replay (没有找到 Power.log…)`，走空态分支）；`check:size` 165 文件 0 豁免。
