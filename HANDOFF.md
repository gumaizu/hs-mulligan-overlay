# HANDOFF.md (2026-12-11)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` 只剩行管线/实体表/块解析（`choiceParser` 选牌状态机 / `tagApplier` 落库 / `gameLifecycle` 结算 / `parserViews` 投影）；`trackerEngine` 的归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `lethalSearch`（有界 DFS）/ `lethalActions`（手牌→动作池）/ `playAdvisor`。
- **AI 教练**：`aiCoach`（守门/指纹/Prompt/解析/费用闸）+ `coachContext`（人设、攻守定位、AOE 预警、防复读）+ **`tacticalPosture`（D45 四态定调 + 防关键回合）** + `coachSteps`（steps 命令清洗）+ `cardDynamicState`（手牌差量：减费 / 身材 / 词条 / 拼装 / 附魔）+ `discoverCoach` + `cardTextIndex`（双源词库）+ `ollamaClient` / `coachController` + **`postgameReview`（局后复盘：局中记录 → 分歧筛选 → 单次请求）**。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- 测试：`scripts/replay/index.js` 编排 `sections/01..19`；新用例进对应分节，工具放 `helpers.js`，跨节状态走 `ctx`。冒烟在 `scripts/smoke/`（`index` 编排 + `fixtures` 夹具 + `stepsA/B/C`），`main.js` 只在 `--smoke-test` 时 require。
- **主进程模块**：`main.js` 只做启动 / 装配；`windowManager`（窗口几何与记牌窗 bounds）/ `logWatchers` / `hotkeys` / `windowRestore`（贴牌条落位）/ `parserEvents`（对局流转分发）/ `ipcHandlers`（IPC 通道表）/ `tray` / `coachController` / `ollamaClient` 各自独立，依赖全显式注入。

## 1. 近期核心改动（D50；更早见 §6）

**main.js 减负第三刀：解析事件与 IPC 路由各成一块（2026-12-11，D50）**

- `main.js` **43,046 → 27,763B**，只剩启动入口、数据加载与子模块装配。
- `src/main/parserEvents.js`（12.3KB）：11 个解析事件的订阅与对局流转分发（create / mulligan / discover / choice / end）全在一处；结算四分支（历史 / 偏差 / 局后 / 复盘）不再散落。
- `src/main/ipcHandlers.js`（8.6KB）：25 条 IPC 通道集中注册，`ipcMain`/`dialog`/`shell` 全注入。
- 测试拆两节（原计划合并一节会 21.8KB 破线）：`21-main-events`（12.1KB）+ `22-main-ipc`（10.7KB），共用 `helpers.mkEmitter` / `mkSpy`。
- **未移出豁免**：27.8KB 距 20,000 还差 ~7.8KB，需再拆「数据加载 + 卡组选择」；硬挤到 19.xKB 等于踩线，下一个改动就破钩子，不做。

**更早批次（D38–D49）**：日志监听 / 热键 / 贴牌条落位（D49）/ main.js 第一刀（D48）/ tidy 大扫除（D47）/ 敌方持续（D46）/ 战术定调（D45）/ 视觉（D44）/ 图标（D43）/ 斩杀搜索（D42）/ steps 协议（D41）/ 局后复盘（D40）/ 拼装解析（D39）/ 手牌三修（D38）——明细见 `handoff-archive-1.md`、`handoff-archive-2.md`，结论仍在生效。

## 2. 真实未闭环待办

- **`main.js` 27.1KB（豁免中）**：冒烟/托盘/日志/热键/贴牌条/事件/IPC 均已搬走；剩数据加载（`loadOnlineData` / `applyCardBaseStats` / `setupLocalDataWatcher`）、卡组选择（`selectDeckByCode` / `applyDecksLogMatch` / `maybeApplyPowerFallback`）与状态投影（`buildRendererState` / `buildTrackerState` / `flushTrackerPush`）。再拆两块才能进 20KB，**别硬挤到 19.xKB——那是踩线，下一个改动就破钩子**。`app.js` 45.6KB 同理。`playAdvisor.js` 19.4KB 距红线 591B，动它前先拆。
- **UI 真机目视**：贴牌条放大后会不会压横幅、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放时 `compact` 是否真切过去；奥秘候选 `+7` 会不会截断、三行同现时右窗高度是否可接受；姿态标签与「防关键回合」chip 同现会不会挤掉斩杀摘要；`【敌方持续】` 多一行后 7B 会不会被法强/奥秘带偏（对面 1 个奥秘就不敢铺场）。

- **7B 实战延迟未验证**：实测都是关掉炉石跑的（5.0GB/6G、`16%/84% CPU/GPU`），开游戏后 VRAM 争用可能把更多层推到 CPU，必要时改回 3b。
- **`tacticalPosture` 的阈值是手感值**：`MY_HP_DANGER=12` / `OPP_ATK_PRESSURE=6`（保命要 `敌场攻 ≥ 我场攻×2+5`）/ `TWO_TURN_LETHAL_RATIO=0.6` / `BURN_PER_MANA=1.6` 全是估值；`estimateBurn` 只认卡面写死的「造成 N 点伤害」与「冲锋」，带条件/随机/成长的一律不算（宁可少算）。偏了就调常量，别加特例分支。
- **兜底后 `reason` 与 `steps` 不同源**：步骤被换成本地版时理由仍是模型原话，可能对不上（只影响措辞）。
- **发现牌胜率的覆盖上限（已知边界）**：只查当前卡组（站点 A1 已扩到前 80 + 81~600 中 `≥30` 次），`30~99` 小样本档，`<30` 或查不到显示 `无统计`。两项待观测口径见 [`handoff-archive-1.md` §验收口径](./docs/handoff-archive-1.md)。
- **手牌差量依赖 `dbf-map` 补字段**：`applyCardBaseStats()` 只在 `loadOnlineData` 成功后执行，且只补 `atk`/`hp`；离线/拉取失败时 `5/6(原3/4)` 这类差量会静默不显示（`2费(原4费)` 不受影响，`cost` 本来就有）。
- **旧建议有效期**：新牌进手到结果回来（最长 12s）之间卡片仍显示上一条，玩家可能照着出牌；若觉得误导，改成轻量 `loading`。
- **复盘判据的已知边界**：`card:played` 只覆盖本地手牌→战场的打出，`attacksMade` 靠结算盘面 `numAttacksThisTurn > 0` 反推——攻击后死掉的随从会让 `pass` 误报；判据宁可偏严（少报）。复盘卡长在展开面板里，不点「收起」会一直停在展开态，直到下一局 `game:create` 自动清空。
- **斩杀搜索的覆盖面（已知边界）**：`lethalActions` 只认表里列出的牌（硬解 9 / AOE 4 / 法强 3 / Buff 4，直伤沿用 `lethalSolver` 表）；表外的发现牌 / 随机伤害 / 复制 / 减费爆发不建模，靠【斩杀警戒】让 7B 自己算——**警戒是提醒不是结论**，红卡仍以本地 `found:true` 为准。AOE 不折算打脸。`isNearLethal` 的 15 血 / 差 4 伤是手感值，偏了先调常量。

## 3. 关键坑点 / 红线

- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron 依赖；单文件 `≤ 20000` 字节。
- **复盘口径不许混进统计**：`deviationTracker` 的偏差率只算客观错（空过/白打币/该换没换/漏斩）；`postgameReview` 的「打法偏离」带主观色彩，**只用于局后讲故事，不许进任何胜率 / 偏差率口径**。反过来也别把偏差率塞进复盘 Prompt 当结论。
- **斩杀搜索宁可漏报，绝不误报**：`lethalSearch` 只在**真构造出一条能赢的线**时才 `found:true`，且必须给出可执行的中文步骤。任何「上界算够、实际打不出」一律判否——红卡玩家会照着打，错一次就废掉整个教练的可信度。预算耗尽（`aborted`）必须当「没找到」，不能当「不可能」写进 Prompt。
- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能「提示」，不能「改判」。
- **节流推送 + 立刻结束 = 最后一帧丢失**：对局结束才用得上的数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务/支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`，`showSlotStrip` 每次显示都要重申穿透。槽位张数对不上就不贴（`layoutFor` 返回 `null` 必须收起）。
- **空场反幻觉必须两侧都做**：出牌与发现是两条独立解析路径（`parseCoachResponse` / `parseDiscoverResponse`），只做一侧另一侧照样编「2费解场」。规则本体统一在 `coachContext.OPP_MINION_TALK_RE`，**Prompt 禁用语清单必须同步列全**（否则模型不知道不许说，理由被静默清空，玩家只看到推荐没理由）；发现侧空场写成 `空(无随从)`，且不传 `boardSnapshot` 就不拦（场面未知 ≠ 空场）。全文见 [`handoff-archive-2.md`](./docs/handoff-archive-2.md)。
- **`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN`**，没有 `GENERIC`；写错不报错、只是永远匹配不上。
- **附魔实体跟着被附魔的牌躺在 `HAND` 区**：不按 `CARDTYPE=ENCHANTMENT` 剔掉，`friendlyHand` / `handCount` 就会凭空多一张。手牌附魔只能靠 `tag=ATTACHED value=<目标ID>` 认，`tagApplier` 已落 `attachedTo`。
- **发现选牌不能用 `CountMax` 当选项数**（`CountMax=1` 却有 3 个选项），收尾只有「块结束」和「已攒够 3 个」。**发现块后面没有 GameState 行**：`WaitThenShowChoices` 之后要等玩家点完（实测 16 秒），「等下一条 GameState 再定稿」等于永不显示。
- **带 `cardId` 的选牌块属于本地玩家**（对手是 `UNKNOWN ENTITY`）；`DebugPrintGame` 的 `UNKNOWN HUMAN PLAYER` 反而是对手，容易看反——用 `SendChoices` 确认。
- **回溯复用实体 ID 时选牌括号里是旧值**：必须先用 `FULL_ENTITY - Updating` 更新实体表，并让 `tracked.cardId` 优先于行内 `cardId`。**触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会污染「已出」并白扣牌库。
- **`dbf-map` 的 `isDamage` 不能判 AOE**、**AOE 五类措辞**、召唤失调/`availableMana` 口径/日志 `tag` 噪声——全文见 [`handoff-archive-1.md` §日志解析坑点](./docs/handoff-archive-1.md)，改 `aoeSpec` / `powerParser` / `playAdvisor` 前必读。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖），迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE` 前缀，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **桌面 `.lnk` 必须有 `Arguments`，否则开的是 Electron 欢迎页**：Target 是 `...\electron.exe` 时 Electron 不拿「起始位置」当 app，必须显式传路径。改图标只动 `IconLocation`，别连带把参数删掉（2026-12-11 弄坏过一次）。`.lnk` 二进制格式、`0x20` 位与段落插入位置见 [`handoff-archive-2.md`](./docs/handoff-archive-2.md)。
- **其余仍在生效的旧规矩**：`logLocator` 按盘符枚举 `{C..G}:\Battle.net\Hearthstone\Logs`；`consumed` 与 `knownHand` 必须拆开（否则明牌被当已出），行数上限 活跃 ≤6 + 已出 ≤2 + `+N`，`oppDiscardCount` 只在 `cardId` 为空时计数；关键牌概率取整写进行内（穿透窗口弹不出 `title`）；原型锁定 `confidence !== low` 时建立、换原型需 `hits ≥ 3` 且高出 2。
- **「3 局全输 + 0 偏差」是设计边界不是 bug**：这四类判据解释不了输法（曲线 / 节奏 / 留牌），别再去「修」它。
- **【常驻规矩】文档自动滚动归档**：任何批次**在写文档前先量体积**——`HANDOFF.md > 15KB` 或 `docs/decisions-tracker.md > 16KB` 时，**无需询问用户、直接自动执行滚动归档**：把最早的已完结批次整段迁进对应 `*-archive-N.md`；若当前归档文件迁入后将超 18KB，则新建 `archive-(N+1).md` 并同步更新索引。腾出空间后再写本轮内容。收口汇报只写一句「已自动滚动归档 Dxx」，**不再提示用户手动归档**。（`HANDOFF.md` 的 12KB 是理想值，15KB 是强制归档线；钩子硬上限 20KB / 5000 token。）
- **`HANDOFF.md` 只写摘要**：明细先进 `docs/handoff-archive-*.md` 与 `docs/decisions-tracker*.md`。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~22 节全通过（`18i`~`22` 覆盖 D45 / D46 / D49 / D50 各批次）。细目见 `docs/handoff-archive-2.md`。
- `npm run smoke`：退出码 **0**，自动 `app.exit(0)`（图标解码 → 发现态/竖排/方案C/离线/斩杀置顶 → 复盘兜底卡片 → 收起）。**本机若已有实例在跑，热键项会报 `busy-nonfatal`，属正常**。
- `npm run check:size`：**PASS**，125 个文件全部 `≤ 20000` 字节（豁免 4 个历史超标文件见 §2：`app.js` 45.6KB / `main.js` 27.1KB / `styles.css` 22.0KB / `deviationTracker.js` 21.6KB）。`--all` 会跳过 `.workbuddy-ai/`（本机日志，不入库）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）、`deviation-log.jsonl` schema 2 共 7 条（0 偏差）。**赛制钉死标准**（D23）：狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `npm run gen:icons` 重生成 PNG/ICO 资产（纯 Node，无网络）
- 桌面 `.lnk` 配置与自检见 §3；等价命令 `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe "<项目绝对路径>" --smoke-test`
- `node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对，只打印不写盘
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **`docs/handoff-archive-1.md`**：D17–D40 明细（贴牌条 / 体积债 / 回溯 / 奥秘 / AI 教练 D29–D40）+ 日志解析坑点（含「拼装」Tag 特征）+ 批次表 A–N。
- **`docs/handoff-archive-2.md`**：D41–D49 明细（steps 协议 / 斩杀搜索 / 图标 / 视觉 / 战术定调 / 敌方持续 / tidy 与 `.lnk` / main.js 减负三刀）。
- **`docs/decisions-tracker.md`**：D50 决策全文（含被否方案）；`archive` D1–D23、`archive-2` D24–D32、`archive-3` D33–D38、`archive-4` D39–D41、`archive-5` D42–D44、`archive-6` D45–D48。
- 更早的一切查 `git log`。
