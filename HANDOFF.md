# HANDOFF.md (2026-12-11)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗；`app.js` 只装配，视图在 `format` / `domRefs` / `mulliganView` / `tacticalView` / `statsView` / `panelViews`）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `.preview/cards.all.json` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` 只剩行管线/实体表/块解析（`choiceParser` 选牌状态机 / `tagApplier` 落库 / `gameLifecycle` 结算 / `parserViews` 投影）；`trackerEngine` 的归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `lethalSearch`（有界 DFS）/ `lethalActions`（手牌→动作池）/ `planInputs`（候选池）/ `playAdvisor`（打分选优）；偏差报表聚合在 `deviationReport`；**习惯账本在 `habitMemory`（与 `deviationTracker` 的偏差账本分开，只记正面）**。
- **AI 教练**：`aiCoach`（守门/指纹/Prompt/解析/费用闸）+ `coachContext`（人设、攻守定位、AOE 预警、防复读）+ **`tacticalPosture`（D45 四态定调 + 防关键回合）** + `coachSteps`（steps 清洗）+ `cardDynamicState`（手牌差量：减费/身材/词条/拼装/附魔）+ `discoverCoach` + `cardTextIndex`（三源词库）+ `deckPlaybook`（卡组攻略）+ `ollamaClient` / `coachController` + **`postgameReview`（局后复盘：局中记录 → 分歧筛选 → 单次请求）**。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- **样式**：`index.html` 按 `styles.css`（基础 / 主窗 / 起手卡 / 抽屉 / 复盘 / 空闲总览）→ `styles-panels.css`（战绩 / 战术横幅 / 偏差复盘）→ `coach-theme.css`（D44 主题，**必须最后**）加载；记牌窗 `tracker.html` 只吃 `coach-theme.css`。
- 测试：`scripts/replay/index.js` 编排 `sections/01..36`；新用例进对应分节，工具放 `helpers.js`，跨节状态走 `ctx`。冒烟在 `scripts/smoke/`（`index` 编排 + `fixtures` 夹具 + `stepsA/B/C`），`main.js` 只在 `--smoke-test` 时 require。
- **主进程模块**：`main.js` 只做启动 / 数据加载 / 装配；`windowManager`（窗口几何）/ `logWatchers` / `hotkeys` / `windowRestore`（贴牌条落位）/ `parserEvents`（对局流转分发）/ `ipcHandlers`（IPC 通道表）/ `rendererState`（渲染态投影）/ `trackerPush`（100ms 节流推送）/ `deckSelection`（三级卡组优先级）/ `tray` / `coachController` / `ollamaClient` 各自独立，依赖全显式注入。

## 1. 近期核心改动（D67；更早见 §6）

**D67**：离线复盘接入本地卡表索引（`buildCardIdIndexFromLocal` 三源零网络，CLI 传 `cardIdIndex` 给三件套）——明细见 [`archive-5`](./docs/handoff-archive-5.md)。

**D66**：离线复盘错题本（`replayAuditor` + `npm run audit:replay`）——明细见 [`archive-5`](./docs/handoff-archive-5.md)。

**D65**：单回合推演（`turnSimulator` 选最优终局 / `【最优推演】` 注入）——明细见 [`archive-5`](./docs/handoff-archive-5.md)。

**D64**：出牌顺序铁律（`sortPlayActions` 单点扩档 / 满手爆牌闸 / 白名单标记不泛正则）——明细见 [`archive-5`](./docs/handoff-archive-5.md)。

**D63**：纯本地必杀线与最优随从交换（`combatSolver` 复用 lethalSolver 过墙搜索 / 白吃·以小换大·破盾交换 / 双 Prompt 注入与预算让位）——明细见 [`archive-5`](./docs/handoff-archive-5.md)。

**D62**：本地 Firestone 抽到/发现胜率增益接入——明细见 [`archive-5`](./docs/handoff-archive-5.md)。

**D61**：回合内实时重算（签名 / 防抖 / 双守门 / 无感刷新）——明细见 [`archive-4`](./docs/handoff-archive-4.md)。

**D60**：英雄技能末位兜底（`playAdvisor` 基础分 0.35 + 末位兜底闸 + `sortPlayActions` 抽牌前置/普通后置，`aiCoach` 位置硬约束）——明细见 [`archive-4`](./docs/handoff-archive-4.md)。

**D59**：卡组高手攻略卡按需注入（`deckPlaybook` + `playbooks.json`，命中后最多 2 条 / 90 字；发现侧 1 句 35 字）——明细见 [`archive-4`](./docs/handoff-archive-4.md)。

**D58**：卡牌文本三源与清洗（`cards.all.json` 优先 + 非 collectible 衍生牌入库 + `&` / `~GAMEPLAY` 清零）——明细见 [`archive-4`](./docs/handoff-archive-4.md)。

**D57**：Prompt 提智（发现候选接 `cardTextIndex` / 场上随从补效果 / 缺卡标 `[效果未知]` / 预警去重 / 预算 1200）——明细见 [`archive-4`](./docs/handoff-archive-4.md)。

**D55 / D56**：正向习惯记忆（四类命中 + 三道闸锚点 + 复盘卡亮点）/ 教练卡残留与预热（`_runToken` + `warmup` + 超时 15s/25s）——同上。

**更早批次（D38–D55）**：索引见 [`archive-4` §附](./docs/handoff-archive-4.md)。

## 2. 真实未闭环待办

- **体积债已清零（D54）**：全仓 160 文件一律 `≤ 20,000B`、0 豁免。剩下只有**真机目视**：下面那条 UI 清单 + `styles-panels.css` 三块在 125%/150% 缩放下的观感（冒烟证不了像素）。
- **UI 真机目视**：贴牌条放大后压不压横幅、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放 `compact` 是否真切过去；奥秘候选 `+7` 会不会截断、三行同现右窗高度；姿态标签与「防关键回合」chip 同现会不会挤掉斩杀摘要；复盘卡「稳健亮点」与标题同现会不会挤成两行。

- **7B 延迟（D56 实测）**：热态 4.4~6.4s；6GB 卡装不下 5.0GB → 16% 层在 CPU。开游戏后更慢，必要时设置抽屉里切 3b（2.1GB / 100% GPU / 2.5s）。
- **`tacticalPosture` 的阈值是手感值**：`MY_HP_DANGER=12` / `OPP_ATK_PRESSURE=6`（保命要 `敌场攻 ≥ 我场攻×2+5`）/ `TWO_TURN_LETHAL_RATIO=0.6` / `BURN_PER_MANA=1.6` 全是估值；`estimateBurn` 只认卡面写死的「造成 N 点伤害」与「冲锋」，带条件/随机/成长的一律不算。偏了就调常量，别加特例分支。
- **习惯锚点的门槛也是手感值（D55）**：`ANCHOR_MIN_COUNT=2`（累计两次才敢提）/ `MAX_ANCHOR_CHARS=25`（一句、不啰嗦）——偏了先调常量，别加特例分支，也别为「多提一次」放宽到 1。
- **兜底后 `reason` 与 `steps` 不同源**：步骤被换成本地版时理由仍是模型原话，可能对不上（只影响措辞）。
- **已知边界**：发现牌胜率上限 / 手牌差量依赖 `dbf-map` / 旧建议 12s / 复盘判据偏严 / 斩杀搜索只认表内牌（**警戒是提醒不是结论**）——见 [`archive-3` §附](./docs/handoff-archive-3.md)。

## 3. 关键坑点 / 红线

- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron 依赖；单文件 `≤ 20000` 字节。
- **复盘口径不许混进统计**：`deviationTracker` 的偏差率只算客观错（空过/白打币/该换没换/漏斩）；`postgameReview` 的「打法偏离」带主观色彩，**只用于局后讲故事，不许进任何胜率 / 偏差率口径**，反之亦然。
- **斩杀搜索宁可漏报，绝不误报**：`lethalSearch` 只在**真构造出一条能赢的线**时才 `found:true`，且必须给出可执行的中文步骤。任何「上界算够、实际打不出」一律判否——红卡玩家会照着打，错一次就废掉整个教练的可信度。预算耗尽（`aborted`）必须当「没找到」，不能当「不可能」写进 Prompt。
- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能「提示」，不能「改判」。
- **节流推送 + 立刻结束 = 最后一帧丢失**：对局结束才用得上的数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务/支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`，`showSlotStrip` 每次显示都要重申穿透。槽位张数对不上就不贴（`layoutFor` 返回 `null` 必须收起）。
- **空场反幻觉必须两侧都做**：出牌与发现是两条独立解析路径（`parseCoachResponse` / `parseDiscoverResponse`），只做一侧另一侧照样编「2费解场」；规则本体在 `coachContext.OPP_MINION_TALK_RE`，**Prompt 禁用语清单必须同步列全**；不传 `boardSnapshot` 就不拦（场面未知 ≠ 空场）。见 [`archive-2`](./docs/handoff-archive-2.md)。
- **`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN`**，没有 `GENERIC`；写错不报错、只是永远匹配不上。
- **附魔实体跟着被附魔的牌躺在 `HAND` 区**：不按 `CARDTYPE=ENCHANTMENT` 剔掉，`friendlyHand` / `handCount` 就会凭空多一张。手牌附魔只能靠 `tag=ATTACHED value=<目标ID>` 认。
- **发现选牌不能用 `CountMax` 当选项数**（`CountMax=1` 却有 3 个选项），收尾只有「块结束」和「已攒够 3 个」；**发现块后面没有 GameState 行**，要等玩家点完（实测 16 秒），「等下一条 GameState 再定稿」等于永不显示。
- **带 `cardId` 的选牌块属于本地玩家**（对手是 `UNKNOWN ENTITY`）；`DebugPrintGame` 的 `UNKNOWN HUMAN PLAYER` 反而是对手，容易看反——用 `SendChoices` 确认。
- **回溯复用实体 ID 时选牌括号里是旧值**：必须先用 `FULL_ENTITY - Updating` 更新实体表，并让 `tracked.cardId` 优先于行内 `cardId`。**触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会污染「已出」并白扣牌库。
- **改 `aoeSpec` / `powerParser` / `playAdvisor` 前必读**：`dbf-map` 的 `isDamage` 不判 AOE、AOE 五类措辞、召唤失调 / `availableMana` 口径 / 日志 `tag` 噪声——全文见 [`archive-3` §日志解析坑点](./docs/handoff-archive-3.md)。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖），迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE` 前缀，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **桌面 `.lnk` 必须有 `Arguments`，否则开的是 Electron 欢迎页**：Target 是 `...\electron.exe` 时必须显式传路径；改图标只动 `IconLocation`（2026-12-11 弄坏过一次）。格式细节见 [`handoff-archive-2.md`](./docs/handoff-archive-2.md)。
- **其余仍在生效的旧规矩**（`logLocator` 盘符枚举、`consumed`/`knownHand` 拆分、行数上限、原型锁定条件等）——见 [`archive-3` §其余旧规矩](./docs/handoff-archive-3.md)。
- **「3 局全输 + 0 偏差」是设计边界不是 bug**：这四类判据解释不了输法（曲线 / 节奏 / 留牌），别再去「修」它。
- **【常驻规矩】文档自动滚动归档**：写文档前先量体积——`HANDOFF.md > 15KB` 或 `decisions-tracker.md > 16KB` 时**无需询问、直接执行**：最早的已完结批次整段迁进 `*-archive-N.md`；迁入后超 18KB 则新建 `archive-(N+1).md` 并更新索引，收口只写「已自动滚动归档 Dxx」。（12KB 理想 / 15KB 强制 / 钩子 20KB。）
- **`HANDOFF.md` 只写摘要**：明细先进 `docs/handoff-archive-*.md` 与 `docs/decisions-tracker*.md`。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~39 节全通过（`18i`~`39` 覆盖 D45 / D46 / D49~D67）。细目见归档 2/3/4/5。
- `npm run smoke`：退出码 **0**，PASS 行覆盖图标/留牌条/记牌器/奥秘/发现/建议/统计/复盘/热键。**本机已有实例在跑时热键项报 `busy-nonfatal`，属正常**。
- `npm run check:size`：**PASS**，171 个文件全部 `≤ 20000` 字节，**豁免 0 个**（历史债 D51–D54 已清零）。`--all` 会跳过 `.workbuddy-ai/`（本机日志，不入库）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）、`deviation-log.jsonl` schema 2 共 7 条（0 偏差）。**赛制钉死标准**（D23）：狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `npm run gen:icons` 重生成 PNG/ICO 资产（纯 Node，无网络）
- 桌面 `.lnk` 配置与自检见 §3；等价命令 `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe "<项目绝对路径>" --smoke-test`
- `node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对，只打印不写盘
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **`docs/handoff-archive-1.md`**：D17–D40 明细（贴牌条 / 体积债 / 回溯 / 奥秘 / AI 教练 D29–D40）+ 日志解析坑点 + 批次表 A–N。
- **`docs/handoff-archive-2.md`**：D41–D49 明细（steps 协议 / 斩杀搜索 / 图标 / 视觉 / 战术定调 / 敌方持续 / tidy 与 `.lnk` / main.js 减负前两刀）。
- **`docs/handoff-archive-3.md`**（已满）：D50–D55 明细 + **§附「已知边界与旧规矩」**（含解析事件与 IPC 路由、渲染态 / 记牌推送 / 卡组选择、core 层清债、`app.js` 拆六块、`styles.css` 拆两块、习惯账本）。
- **`docs/handoff-archive-4.md`**：D55–D61 明细（残留三修 + 预热超时 + Prompt 提智 + 卡牌三源清洗 + 卡组攻略卡 + 英雄技能末位兜底 + 回合内实时重算）+ **§附 D38–D55 批次索引**。
- **`docs/handoff-archive-5.md`**：D62 明细（抽到/发现胜率增益、归一化、有界 tie-break、提示标签）+ D63 明细（必杀线/交换）+ D64 明细（顺序铁律）。
- **`docs/decisions-tracker.md`**：D66 决策全文（含被否）；`archive` D1–D23、`archive-2` D24–D32、`archive-3` D33–D38、`archive-4` D39–D41、`archive-5` D42–D44、`archive-6` D45–D49、`archive-7` D50–D54、`archive-8` D55–D57、`archive-9` D58–D62、`archive-10` D63–D65。
- 更早查 `git log`。
