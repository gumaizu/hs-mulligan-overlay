HANDOFF 归档 6：D73–D74 / D76 明细 + 选牌 / 实体表坑点（2026-12-12）

> 承接 [`handoff-archive-5.md`](./handoff-archive-5.md)。D74 收尾时该卷已 16,907B，再迁入 D74 会破 18KB，
> 按十进制口径把 D73 + D74 一起挪进本卷。2026-12-12 又一次纯文档滚动归档时，`HANDOFF.md` §3 的
> 选牌 / 实体表坑点整段迁入本卷 §附（`HANDOFF.md` 只留一行指针）。D77 写完后 `HANDOFF.md` 15,402B 破 15KB，
> 再把 D76 摘要整段迁入本卷末尾（`HANDOFF.md` §1 只留一行指针）。结论仍在生效，操作红线见 `HANDOFF.md` §3。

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

## 附：选牌 / 实体表坑点（D1–D41 期间发现，从 `HANDOFF.md` §3 迁入，全部仍在生效）

> `HANDOFF.md` §3 只留一行指针，原文在此。日志解析（`dbf-map` / AOE / 召唤失调 / `availableMana`）见
> [`handoff-archive-1.md` §日志解析坑点](./handoff-archive-1.md)，其余旧规矩见 [`archive-3` §附](./handoff-archive-3.md)。

**`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN`**

- 没有 `GENERIC`。写错不报错，只是永远匹配不上——表现为「选牌块永远解析不出来」，最难查。

**附魔实体跟着被附魔的牌躺在 `HAND` 区**

- 不按 `CARDTYPE=ENCHANTMENT` 剔掉，`friendlyHand` / `handCount` 就会凭空多一张。手牌附魔只能靠 `tag=ATTACHED value=<目标ID>` 认。

**发现选牌不能用 `CountMax` 当选项数**

- `CountMax=1` 却有 3 个选项。收尾只有「块结束」和「已攒够 3 个」两条判据。
- **发现块后面没有 GameState 行**，要等玩家点完（实测 16 秒）；「等下一条 GameState 再定稿」等于永不显示。

**带 `cardId` 的选牌块属于本地玩家**

- 对手的候选是 `UNKNOWN ENTITY`；而 `DebugPrintGame` 里的 `UNKNOWN HUMAN PLAYER` 反而是对手——很容易看反，用 `SendChoices` 确认。

**回溯复用实体 ID 时选牌括号里是旧值**

- 必须先用 `FULL_ENTITY - Updating` 更新实体表，并让 `tracked.cardId` 优先于行内 `cardId`。
- **触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**：不特判就会污染「已出」并白扣牌库。

**对手挂奥秘时日志不泄露 `cardId`**

- 只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务 / 支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。

**空场反幻觉必须两侧都做**

- 出牌与发现是两条独立解析路径（`parseCoachResponse` / `parseDiscoverResponse`），只做一侧另一侧照样编「2费解场」。
- 规则本体在 `coachContext.OPP_MINION_TALK_RE`，**Prompt 禁用语清单必须同步列全**；不传 `boardSnapshot` 就不拦（场面未知 ≠ 空场）。详见 [`handoff-archive-2.md`](./handoff-archive-2.md)。

**桌面 `.lnk` 必须有 `Arguments`**

- Target 是 `...\electron.exe` 时必须显式传项目路径，否则开的是 Electron 欢迎页；改图标只动 `IconLocation`（2026-12-11 弄坏过一次）。格式细节见 [`handoff-archive-2.md`](./handoff-archive-2.md)。

## D76 高分段 AI 教练读牌（摘要，全文见 `docs/decisions-tracker-archive-12.md`）

- `handRetention.js`：对手手牌留存元数据（`enteredTurn` / `turnsInHand` / `fromMulligan` / `createdBy` / `isCreated`），**每帧按「当前还在 HAND 的实体」重建**——出牌 / 弃牌 / 洗回 / 重开自然清理，不订阅事件；旧条目沿用原 `enteredTurn`，回手不重置。`summarizeHandRetention` 出快照摘要。
- `cardRowBuilder.buildOpponentHand` 加 `currentTurn` / `retention` 入参，槽位追加留存字段与 `cost`（渲染层不读，零 UI 改动）；`trackerEngine` 维护 `_oppHandRetention`，快照 `opponent.handRetention` 暴露摘要，非对局时连表清空。
- `handReadAdvisor.js`：① 长捏核心/返场牌（非衍生、`turnsInHand>=4`、命中群解 / 资源引擎≥4费 / 6费起 / 对手画像 Top 核心牌，费用落在 `nextMana(opp)` 或 -1 时加权）；② 多张死捏组合技（≥2 张 + 对手 combo/control）；③ 原型未识别只给一句保守预警且不开返场豁免；无长捏完全静默。输出 `{alerts, expectBoardThreat, expectAoeThreat, summaryLine}`。
- 接线：`coachController` 算好 → `aiCoach` 紧跟 `【定位】` 注入 `【读牌】`；`discoverScorer` 用 `expectBoardThreat` 豁免红线③「对面空场纯解 -15」；`slotAdvisor` / `windowRestore` / `trackerPush` 透传整份 `trackerSnapshot`。
- 测试：新增 43 节（10 组）。三项基线：replay 43 节 / smoke PASS / check:size 176 文件 0 豁免。
- 坑：`lookupCardMeta.numericCost` 用 999 当「未知」哨兵，透出去会把未知费用当 999 费；`summarizeHandRetention.longHeld` 含衍生牌，与读牌「非衍生」口径不同；发现侧 `recommendScore` 只挂在被推荐的槽位上。

## §附 历史归档索引（2026-12-12 自 `HANDOFF.md` §6 整段迁入）

- **`docs/handoff-archive-1.md`**：D17–D40（贴牌条 / 体积债 / 回溯 / 奥秘 / AI 教练）+ 日志解析坑点 + 批次表 A–N。
- **`docs/handoff-archive-2.md`**：D41–D49（steps 协议 / 斩杀搜索 / 图标 / 视觉 / 战术定调 / 敌方持续 / tidy 与 `.lnk` / main.js 减负前两刀）。
- **`docs/handoff-archive-3.md`**（已满）：D50–D55 + **§附「已知边界与旧规矩」**。
- **`docs/handoff-archive-4.md`**：D55–D61 + **§附 D38–D55 批次索引**。
- **`docs/handoff-archive-5.md`**：D62–D72（胜率增益 / 必杀线 / 顺序铁律 / 推演 / 离线复盘 / 卡表 / 快照时机 / 四连瘦身）。
- **`docs/handoff-archive-6.md`**（本卷）：D73–D74 / D76 摘要 + **§附选牌 / 实体表坑点 + 归档索引**。
- **`docs/handoff-archive-7.md`**（2026-12-13 新建）：D75–D83 教练红线原文 + 决策全文入口（D84 收尾时自 `HANDOFF.md` §3 迁入）。
- **`docs/decisions-tracker.md`**：当前卷，只留最近批次决策全文（含被否方案）；逐卷覆盖范围：`archive` D1–D23、`archive-2` D24–D32、`archive-3` D33–D38、`archive-4` D39–D41、`archive-5` D42–D44、`archive-6` D45–D49、`archive-7` D50–D54、`archive-8` D55–D57、`archive-9` D58–D62、`archive-10` D63–D69、`archive-11` D70–D73、`archive-12` D52/D74–D76 明细、`archive-13` D77–D79 明细、`archive-14` D80–D81 明细。
- 更早查 `git log`。

## D77 双路线对比与强制取舍理由（摘要，全文见 `decisions-tracker-archive-13.md`）

**D77**：双路线对比与强制取舍理由——`turnSimulator` 多回一份 `lines`（全部已结算路线 + 量化 `metrics`），`lineComparator` 按**意图四轴**（解场控场 / 抢脸压血 / 留牌防返场 / 全交节奏）挑出「意图明显不同」的 Line B，输出 `{ primary, alternative, diffSummary, promptBlock, fallbackTradeoff }`；必杀回合 / 唯一出牌一律静默。`aiCoach` 在 `【读牌】` 之后注入 `【备选对比】`，并要求模型多给一句 `tradeoff`（`取舍：不选…，因为…`）；模型漏写时 `coachController` 用纯规则句补齐，记牌窗教练卡独立一行展示。解析逻辑整体搬进 `coachResponseParser`（`aiCoach` 只 re-export）。见 [`decisions-tracker`](./docs/decisions-tracker.md) D77。

## D78 跨回合规划（B）摘要（全文见 `decisions-tracker-archive-13.md`）

**D78**：跨回合规划（B）——`turnOrderRules` 只给 `turnSimulator` 补两条纯规则：① **核心组件保留权重**（`deckProfile.topCards` + `comboLocks`；裸拍扣 `PENALTY_CORE=18`、拆配合扣 `PENALTY_COMBO=12`、上限 24；**必杀线 / 危急防守 / 真解场**三种自动豁免）；② **出牌顺序**（0 费跳费强制最前，修 D68 复盘扫出的跳费倒序；`VALUE_CHAIN` 信息牌仅手牌 <9 前置）。排序**委托 D64 `playAdvisor.sortPlayActions`**，只追加最前档并把爆牌闸收到 9，不另写一套。`deckProfile` 带出 `comboLocks`，`coachController` 透传画像与卡表文本，缺省一律降级。见 [`tracker-archive-13`](./docs/decisions-tracker-archive-13.md) D78。

## D79 实战止血（摘要，全文见 `decisions-tracker-archive-13.md`）

**D79**：实战止血——① **同名牌实体化**：`turnSimulator` 按 `entityId` 逐张扣牌，`playAdvisor` 组合签名不再按牌名去重（双愤怒 / 双横扫可连打），`【手牌】` 同名牌并成 `2费愤怒×2` 防小模型看漏；② **封堵纯技能误推**：`turnOrderRules` 保留名单收紧到 `cost>=6` 或 `comboLocks`，1–5 费体系牌不再被 D78 扣到输给空过，有适费手牌时纯技能路线吃空过扣分；③ **抽象空话拦截**：`coachResponseParser.hasConcreteStep` 要求 steps 出现真实牌名或具体交换，模型超时 / 判废由 `fallbackSteps` 直接渲染 Line A 具体牌名序列 + 交换目标。见 [`decisions-tracker`](./docs/decisions-tracker.md) D79。

## D80 权重自学习 + 裁判模式（摘要，全文见 `decisions-tracker-archive-14.md`）

**D80**：权重自学习 + 裁判模式——`weightStore` 按四原型分桶外置可学权重（斩杀置顶 / 合法性 / 防爆牌 / 技能空过仍硬编码），`turnScoring` 与 `discoverScorer` 按 `deckProfile.speed` 取桶；`judgeMode` 三态短路（必杀 / 无分歧 / 无牌可出）0 模型调用，有分歧时模型只回 `pick/reason/tradeoff`、steps 全复用 JS 路线；`preferenceCollector` 静默采集分歧样本（胜 1.0 / 败 0.4），`weightLearner` 纯 JS Pairwise + `[0.65×,1.35×]` 限幅 + 8:2 留出闸门，`npm run coach:learn`。见 [`decisions-tracker`](./docs/decisions-tracker.md) D80。

## D82 跳费纪律（摘要，全文见 `decisions-tracker.md` / 后续归档）

**D82**：跳费纪律——① **跳费步骤不再被吞**：`planAdvisor.buildPlan` 把幸运币/激活/伺机待发作为显式一步塞进 `plan.plays`，`turnSettle.applyPlay` 真加 1 费，兜底步骤按 `01 打出 幸运币 → 02 打出 X` 输出；② **逐步行费硬校验**：`tempoDiscipline.validateManaSequence` 从当前法力逐步验算，超费或费用未知整条线判非法；③ **交币机会成本** `-11`，交币只换来技能/纯空打加费牌按铁律 `-35`（必杀豁免）；④ **光环/Buff 窗口期**：空场裸开随从 Buff `-25`，光环开完手牌最低费 `> 法力+2` 断档 `-22`。见 [`decisions-tracker`](./docs/decisions-tracker.md) D82。

## D83 本地密钥 + 云端裁判（摘要，全文见 `decisions-tracker-archive-15.md`）

**D83**：本地密钥 + 云端裁判——`core/envLocal.js` 零依赖解析 `.env.local`（只补空缺、不覆盖已有变量，`.gitignore` 已挡 `.env*`）；`COACH_PROVIDER=gemini` + 有效 Key 走 Gemini OpenAI 兼容端点（`reasoning_effort:'low'`、6s 超时），空 Key / 中文占位符静默回退本地 7B；短路照旧 0 调用，云端方案必过 D82 行费闸门；状态栏区分 `本地硬算 / 本地 7B / Gemini 云端`。见 [`decisions-tracker`](./docs/decisions-tracker.md) D83。
