# HANDOFF.md (2026-12-12)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（**我方记牌窗 = 唯一控制面板** + 对手记牌窗 + 贴牌条）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。**主悬浮窗已于 D73 下线**。
- 渲染层文件：入口 `tracker.js`；面板 `trackerPanels` / `trackerRows` / `trackerCoach` / `statsView` / `auditView` / `setupView` / `deckPicker`；工具 `format`；贴牌条 `slotStrip.js`。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `.preview/cards.all.json` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` = 行管线 + 实体表 + 块解析（`choiceParser` / `tagApplier` / `gameLifecycle` / `parserViews`）；`trackerEngine` 的归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `lethalSearch`（有界 DFS）/ `lethalActions` / `planInputs` / `playAdvisor`。
- **AI 教练**：`aiCoach`（守门 / 指纹 / Prompt 拼装）+ `coachResponseParser`（响应解析 / 费用闸）+ `tradeoffLine`（取舍句协议）+ `lineComparator`（**D77 双路线对比**）+ `coachContext`（人设、攻守定位、AOE 预警、防复读）+ `tacticalPosture`（四态定调 + 防关键回合 + **D75 攻防定位**）+ `deckProfile`（零手写卡组画像）+ `cardRoleTagger`（七标签）+ `discoverScorer`（发现情境打分）+ `handRetention`（**D76 手牌留存**）+ `handReadAdvisor`（**D76 读牌预警**）+ `coachSteps` + `cardDynamicState`（手牌差量）+ `discoverCoach` + `cardTextIndex`（三源词库）+ `deckPlaybook` + `ollamaClient` / `coachController`。
- **离线复盘**：`replayAuditor`（三类错题）+ `replayAuditScan`（目录扫描 / 多文件汇总）→ CLI `npm run audit:replay` 与记牌窗「复盘最近对局」共用同一份。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- **样式**：`tracker.html` 按 `tracker.css`（外壳 / 记牌行）→ `tracker-panels.css`（战绩 / 设置 / 卡组 / 复盘）→ `coach-theme.css`（D44 主题，**必须最后**）；`slotStrip.html` 吃 `slotStrip.css`。
- 测试：`scripts/replay/index.js` 编排 `sections/01..44` + `25b`（28 已删）；冒烟在 `scripts/smoke/`（`index` + `fixtures` + `stepsA/B/C`），`main.js` 只在 `--smoke-test` 时 require。
- **主进程模块**：`main.js` 只做启动 / 数据加载 / 装配；`windowManager` / `logWatchers` / `hotkeys` / `windowRestore` / `parserEvents` / `ipcHandlers` / `rendererState` / `trackerPush` / `deckSelection` / `replayAudit` / `tray` / `coachController` / `ollamaClient` 各自独立，依赖全显式注入。

## 1. 近期核心改动（D77；更早见 §6）

**D77**：双路线对比与强制取舍理由——`turnSimulator` 多回一份 `lines`（全部已结算路线 + 量化 `metrics`），`lineComparator` 按**意图四轴**（解场控场 / 抢脸压血 / 留牌防返场 / 全交节奏）挑出「意图明显不同」的 Line B，输出 `{ primary, alternative, diffSummary, promptBlock, fallbackTradeoff }`；必杀回合 / 唯一出牌一律静默。`aiCoach` 在 `【读牌】` 之后注入 `【备选对比】`，并要求模型多给一句 `tradeoff`（`取舍：不选…，因为…`）；模型漏写时 `coachController` 用纯规则句补齐，记牌窗教练卡独立一行展示。解析逻辑整体搬进 `coachResponseParser`（`aiCoach` 只 re-export）。见 [`decisions-tracker`](./docs/decisions-tracker.md) D77。

**D76**：高分段教练读牌——`handRetention` 手牌留存元数据（每帧按当前 HAND 重建）+ `handReadAdvisor` 长捏核心牌 / 组合技死捏预警 → `aiCoach` 注入 `【读牌】`，`discoverScorer` 用 `expectBoardThreat` 豁免空场纯解 -15——见 [`archive-6`](./docs/handoff-archive-6.md)。

**D75**：高分段教练地基——`deckProfile` 零手写卡组画像 + `tacticalPosture.deriveBeatdown` 攻防定位 + `cardRoleTagger` 七标签 + `discoverScorer` 跨职业发现情境打分 → 贴牌条「推荐 + 一句理由」——见 [`archive-12`](./docs/decisions-tracker-archive-12.md)。

**D72–D74**：托盘精简 / 主悬浮窗下线（记牌窗成唯一控制面板）/ 复盘最近对局——见 [`archive-5`](./docs/handoff-archive-5.md)、[`archive-6`](./docs/handoff-archive-6.md)。

**D38–D71**：Prompt 提智 / 三源卡表 / 攻略卡 / 推演三件套 / 离线复盘 / 四连瘦身——按批次见 §6 索引。

## 2. 真实未闭环待办

- **体积债已清零（D54）**：全仓 173 文件一律 `≤ 20,000B`、0 豁免。剩下的只有**真机目视**（冒烟证不了像素）。
- **UI 真机目视**：贴牌条放大后压不压面板、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放 `compact` 是否真切过去；奥秘候选 `+7` 会不会截断、三行同现右窗高度；记牌窗教练卡里必斩步骤与「防关键回合」同现会不会挤掉建议；复盘错题长句在窄窗里的换行。
- **7B 延迟（D56 实测）**：热态 4.4~6.4s；6GB 卡装不下 5.0GB → 16% 层在 CPU。开游戏后更慢，必要时切 3b（2.1GB / 100% GPU / 2.5s）。
- **`tacticalPosture` 阈值是手感值**：`MY_HP_DANGER=12` / `OPP_ATK_PRESSURE=6`（保命要 `敌场攻 ≥ 我场攻×2+5`）/ `TWO_TURN_LETHAL_RATIO=0.6` / `BURN_PER_MANA=1.6`；攻防定位 `BEATDOWN_ROLE_THRESHOLD=2`（差 10 血 / 5 场攻 / 3 手牌各 ±1）；发现权重在 `discoverScorer.WEIGHTS`；读牌阈值在 `handRetention.LONG_HELD_TURNS=4` + `handReadAdvisor`（`CURVE_WINDOW=1` / `BIG_COST=6` / `ENGINE_MIN_COST=4` / `COMBO_MIN_HELD=2` / `MAX_ALERTS=2`）；双路线意图门槛在 `lineComparator`（`MIN_FACE_DMG=3` / `MIN_BOARD_KILL=3` / `HOLD_HAND_SPENT=1` / `HOLD_MANA_LEFT=2` / `INTENT_DISTANCE=1` / `MAX_BLOCK_CHARS=92`）。`estimateBurn` 只认卡面写死的「造成 N 点伤害」与「冲锋」。偏了调常量，别加特例分支。
- **兜底后 `reason` 与 `steps` 不同源**：步骤被换成本地版时理由仍是模型原话（只影响措辞）。
- **已知边界**：发现牌胜率上限 / 手牌差量依赖 `dbf-map` / 旧建议 12s / 复盘判据偏严 / 斩杀搜索只认表内牌——见 [`archive-3` §附](./docs/handoff-archive-3.md)。

## 3. 关键坑点 / 红线

- **三条硬约束**：严禁写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron；单文件 `≤ 20000` 字节（0 豁免）。
- **面板唯一入口（D73）**：主悬浮窗已删，**不要再建第二个窗口**。战绩 / 设置 / 卡组只在我方记牌窗，视图切换**只切 `hidden`**——牌库列表与 AI 教练卡必须留在 DOM，切回来不许重渲染丢状态。IPC 一律 `panel:*`，推送 `panel:state` / `panel:view` / `coach:state` / `tactical:state` / `tracker:state`；`overlay:*` 与 `windowManager.send()` 已不存在。
- **战术展示唯一入口（D71）**：主窗不再有横幅（无 `#tacticalBar` / `#tacticalStepsBox` / `#miniTacticalBadge` / `#aiCoachBtn`）。`tactical` 只经 `sendTrackerSide("player", "tactical:state")` 发往玩家记牌窗，`buildPanelState()` 不许带 `tactical`。
- **复盘唯一入口（D69/D70/D74）**：局内无偏差统计 / 局后 AI 复盘卡 / 习惯提示；错题走离线 `npm run audit:replay` 或记牌窗「复盘最近对局」。渲染层不读盘、不调 Ollama。
- **斩杀搜索宁可漏报，绝不误报**：`lethalSearch` 只在**真构造出一条能赢的线**时才 `found:true`，且必须给出可执行中文步骤；「上界算够、实际打不出」一律判否；预算耗尽（`aborted`）= 没找到 ≠ 不可能。
- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能提示，不能改判。
- **发现推荐只做「情境最该拿」，不改静态胜率**（D75）：推荐是独立字段（`recommend` / `recommendReason`），`发现牌胜率` 原样保留；两条口径混进同一个排序会把「选到赢多少」与「现在能不能救命」都弄脏。
- **读牌宁可漏报，绝不误报**（D76）：没有 `turnsInHand >= 4` 的非衍生牌就完全静默（`alerts=[]`、`summaryLine=""`、Prompt 不留空行）；原型未识别时只给一句保守预警，**且不凭空开 `expectBoardThreat`**——认不出牌组就别假装知道对面在攒什么。留存表每帧按「当前 HAND 集合」重建，不订阅事件，杜绝幽灵条目。
- **备选线不硬凑、取舍句不许空**（D77）：必杀回合 / 主推线打死对手 / 所有路线只是「同一套牌换个顺序」时，`alternative` 必须是 `null`、`promptBlock` 必须是空串（Prompt 零字数）；反过来，一旦给出 `alternative`，教练卡就必须有一行 `取舍：不选…，因为…`——模型漏写由 `lineComparator.buildFallbackTradeoff` 补齐，绝不允许「有两条线却不说为什么不选」。取舍句拒收模板占位与术语（评分 / 权重 / 路径），理由必须落到血线 / 场攻 / 手牌 / 对手可能返场。
- **推演只跑一次**（D77）：`coachController` 先算 `turnSim`，同时喂给 `【最优推演】` 与 `【备选对比】`；两处各算一遍会出现「推演说 A、对比说 B」。
- **空场反幻觉必须两侧都做**：出牌与发现是两条独立解析路径（`parseCoachResponse` / `parseDiscoverResponse`），只做一侧另一侧照样编「2费解场」；规则本体在 `coachContext.OPP_MINION_TALK_RE`，**Prompt 禁用语清单必须同步列全**；不传 `boardSnapshot` 就不拦（场面未知 ≠ 空场）。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务 / 支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。
- **节流推送 + 立刻结束 = 最后一帧丢失**：终局数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`，每次 `showSlotStrip` 重申穿透；`layoutFor` 返回 `null` 必须收起。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存。本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE`，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **战绩仍走内存覆盖**：`match-history.json` 由 `endGame` 用内存 records 覆盖，迁移前先退出应用。
- **【常驻规矩】文档自动滚动归档**：`HANDOFF.md > 15KB` 或 `decisions-tracker.md > 16KB` 时**无需询问、直接执行**：最早已完结批次整段迁进 `*-archive-N.md`；迁入后超 18KB 则新建 `archive-(N+1)` 并更新索引。（12KB 理想 / 15KB 强制 / 钩子 20KB。）`HANDOFF.md` 只写摘要，明细进 `docs/handoff-archive-*.md`。
- **日志解析 / 选牌坑点已整体迁出**：`isDamage` 不判 AOE、AOE 五类措辞、召唤失调与 `availableMana` 口径、`ChoiceType` 只有 `GENERAL`/`MULLIGAN`、附魔实体躺在 `HAND`、`CountMax` 不是选项数、`UNKNOWN HUMAN PLAYER` 是对手、回溯复用实体 ID 的旧括号值、空场反幻觉两侧都要做、`.lnk` 必须带 `Arguments`——逐条见 [`archive-1` §日志解析坑点](./docs/handoff-archive-1.md)、[`archive-6` §附](./docs/handoff-archive-6.md)、[`archive-3` §附](./docs/handoff-archive-3.md)。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~44 + 25b 共 **44 节**全通过（无 28 节）。结尾 `reg.exe` 沙箱拦截为已知噪声。细目见归档 2/3/4/5/6。
- `npm run smoke`：退出码 **0**，PASS 行覆盖图标 / 留牌条 / 记牌器 / 奥秘 / 发现 / 建议 / 记牌窗战绩视图 / 复盘按钮 / 热键。**本机已有实例在跑时热键项报 `busy-nonfatal`，属正常**。
- `npm run check:size`：**PASS**，180 个文件全部 `≤ 20000` 字节，**豁免 0 个**（历史债 D51–D54 已清零；含 `docs/*.md` 归档卷）。`--all` 会跳过 `.workbuddy-ai/`（本机日志，不入库）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）。**赛制钉死标准**（D23）：狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `npm run gen:icons` 重生成 PNG/ICO 资产（纯 Node，无网络）；`node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对
- `npm run audit:replay [路径] [--json]` 离线复盘 Power.log
- 桌面 `.lnk` 配置与自检见 §3；等价命令 `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe "<项目绝对路径>" --smoke-test`
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **`docs/handoff-archive-1.md`**：D17–D40（贴牌条 / 体积债 / 回溯 / 奥秘 / AI 教练）+ 日志解析坑点 + 批次表 A–N。
- **`docs/handoff-archive-2.md`**：D41–D49（steps 协议 / 斩杀搜索 / 图标 / 视觉 / 战术定调 / 敌方持续 / tidy 与 `.lnk` / main.js 减负前两刀）。
- **`docs/handoff-archive-3.md`**（已满）：D50–D55 + **§附「已知边界与旧规矩」**。
- **`docs/handoff-archive-4.md`**：D55–D61 + **§附 D38–D55 批次索引**。
- **`docs/handoff-archive-5.md`**：D62–D72（胜率增益 / 必杀线 / 顺序铁律 / 推演 / 离线复盘 / 卡表 / 快照时机 / 四连瘦身）。
- **`docs/handoff-archive-6.md`**：D73–D74 / D76 摘要 + **§附选牌 / 实体表坑点**。
- **`docs/decisions-tracker.md`**：D77 决策全文（含被否）；`archive` D1–D23、`archive-2` D24–D32、`archive-3` D33–D38、`archive-4` D39–D41、`archive-5` D42–D44、`archive-6` D45–D49、`archive-7` D50–D54、`archive-8` D55–D57、`archive-9` D58–D62、`archive-10` D63–D69、`archive-11` D70–D73、`archive-12` D52/D74–D76 明细。
- 更早查 `git log`。
