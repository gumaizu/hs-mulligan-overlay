# HANDOFF.md (2026-12-11)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` 只剩行管线/实体表/块解析（`choiceParser` 选牌状态机 / `tagApplier` 落库 / `gameLifecycle` 结算 / `parserViews` 投影）；`trackerEngine` 的归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `playAdvisor`。
- **AI 教练**：`aiCoach`（守门/指纹/Prompt/解析/费用闸）+ `coachContext`（人设、攻守定位、AOE 预警、防复读、顺序清洗）+ `cardDynamicState`（手牌差量：减费 / 身材 / 词条 / 拼装 / 附魔）+ `discoverCoach` + `cardTextIndex`（双源：`card_texts.js` + `.preview/cards.latest.json`）+ `ollamaClient` / `coachController`。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- 测试：`scripts/replay/index.js` 编排 `sections/01..19`；新用例进对应分节，工具放 `helpers.js`，跨节状态走 `ctx`（`18b`/`18c`/`18d` 均由 18 循环调用）。

## 1. 近期核心改动（D38–D39；更早见 §6）

**黑暗帝国「拼装」随从解析 + Prompt 注入（2026-12-11，D39）**

- **为什么必须做**：拼装产物（如 鸭妈妈 `EDR_492`）的 `cardId` 不变，但**牌面效果被组件替换/叠加**。教练只按 `cardId` 查文本，就会按原卡规划，实际效果可能完全不同。
- **日志三 tag 互为兜底**（实测）：`ASSEMBLED_MINION=1`（是拼装产物）+ `CRAFTABLE_SECOND_HALF_DBID=126892`（组件 dbfId → 暮光神锤 `CORE_OG_031`）+ `4973=169`（组件实体 ID）。**dbfId 优先**——组件实体打出就离场，dbfId 一直印在产物身上。
- **链路**：`tagApplier` 落 `assembledMinion`/`craftableSecondHalfDbId`/`assembledComponentId` → `parserViews` 挂 `assembled{dbId, componentId, componentCardId}`（手牌 + 场上随从）→ `compactAssembled()` 用 `dbfIdIndex` 反查 `{dbId, cardId, name}` → `formatCardDynamicState()` 输出 `[拼装:暮光神锤/亡语：召唤一个4…]`。
- **降级**：查不到就输出 `[拼装]`，**绝不塞牌号**（`CORE_OG_031` 对模型没意义），但保留「这牌是拼出来的」这条信息。`MAX_DYNAMIC_STATE_CHARS` 25 → **30**（拼装标注单独就 20 字）。
- **`text` 在格式化层补**：快照只带 `{dbId, cardId, name}`；`buildBoardSnapshot` 跑在 `trackerEngine` 里拿不到 `cardTextIndex`，硬透传会让 core 反向依赖文本库。
- **测试**：新增 `sections/18d-ai-coach-assembled.js`（18c 加完就 20.1KB 破线，拆出守红线）。

**AI 教练手牌三修：拆步 / 效果完整度 / 动态状态（2026-12-11，D38）**

- **带逗号卡名不再被切碎**：`sanitizeCoachOrder` 拆步前先 `protectCommasInNames()`，把落在**完整牌名**（手牌 / 可攻击随从 / 地标）内的 `,`/`，` 换成哨兵 `\u0001`/`\u0002`，拆完还原。逗号兜底仍保留（模型偶尔用「，」连步骤），但 `伊瑟拉，翡翠守护巨龙` 永远是一步。渲染层 `renderOrder()` 本来就只按箭头拆，未改。
- **效果 22 → 58 字 + 全手牌注入**：`MAX_HAND_EFFECT_CHARS` 22 → **58**（22 字会把「消耗过 4 点法力值」这类触发条件整段砍掉）；`stripCardText` 另剥 `（还剩{0}点！）` 占位。`formatHandCard` 改为**给所有已知手牌补效果**（打不起的牌也可能是「先减费再打」的配合），`budget` 只决定压缩优先级；新增 `buildHandText(..., "all"|"playable"|"none")` 三档。Prompt 加「效果里写了触发条件就照做」。
- **数据源双轨**：主源 `card_texts.js`（627 张，覆盖不全）+ 兜底 `.preview/cards.latest.json`（8342 张，**只补缺的**，`text` 按 `@` 取第一段）。实测命中 **627 → 6652 张**，启动多花 ~120ms。`loadCardTextIndex` 返回 `{map, baseStats, ...}`；印刷身材由 `applyCardBaseStats()` 在 `loadOnlineData` 后补进 `dbf-map`（只补缺字段）。
- **Prompt 上限**：1350 → **1600**，极端 1600 → **1800**。超 1600 两级阶梯：①只砍「当前法力打不起」的效果；②效果全砍 + 压场面；最后 `clipText` 到 1800。实测满场满手（10×58 字）约 1500 字，**通常不触发**，纯安全阀。
- **手牌动态状态**：`tagApplier` 补 `ATTACHED`；`parserViews` 按 `CARDTYPE=ENCHANTMENT && ATTACHED=<目标ID>` 归堆挂 `enchantments`，并把附魔实体**剔出手牌区**。`compactHandCard` 增出 `atk`/`hp`/词条/`base{cost,atk,hp}`/`enchantments`。新纯函数 `formatCardDynamicState()` 只输出差量：`2费(原4费)`、`5/6(原3/4)`、`[圣盾/嘲讽]`、`[强化:黑暗之赐]`（附魔解析不出中文名就退化成 `[强化]`，绝不塞牌号），整体压 25 字，**无变化返回空串**。
- **测试**：新增 `sections/18c-ai-coach-state.js` 10 组；`18b` 第 9 组断言**反转为「打不起也要补效果」**。

**AI 教练读懂手牌效果 + 自主方案 C（2026-12-11，D37）**

- **效果注入**：`cardTextIndex` 读 `card_texts.js`（键归一 `CORE_` 前缀，值剥标签/`$`），只读零网络、缺文件降级空 Map。`handManaBudget()` = `mana.avail + (手牌有幸运币 ? 1 : 0)`，同一预算同时喂「效果注入优先级」和「方案 C 超没超费」。
- **方案 C**：Schema `pick` 枚举 `["A","B","C"]`（`custom` 兼容旧输出 → UI「微调」）。`planCostWithinBudget()` 按「order 点名的手牌各算一张」计费，英雄技能就绪也算；超费 → **静默回退 A 并清空理由**（否则「A 的步骤配 C 的说法」）。UI 标题 `AI 教练 · 自主方案 (x.xs)`。
- **`num_ctx` 1024 → 2048**（1024 会把【备选】截掉；`ollama ps` 仍 5.0GB）；**超时 10s → 12s**（冷加载 9.3s）。**实测（7B）**：热延迟 0.8~1.5s；**9 次采样 0 次 pick C** —— 本地 A/B 已给具体步骤，模型倾向框架内微调；C 的价值是「模型真给出不同打法时不被判废」。

## 2. 真实未闭环待办

- **UI 真机目视**：贴牌条放大后会不会压横幅、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放时 `compact` 是否真切过去；奥秘候选 `+7` 会不会截断、三行同现时右窗高度是否可接受（92px 截断 / 行内 `%` 已确认）。
- **7B 实战延迟未验证**：实测都是关掉炉石跑的（5.0GB/6G、`16%/84% CPU/GPU`），开游戏后 VRAM 争用可能把更多层推到 CPU，必要时改回 3b。
- **兜底后 `reason` 与 `order` 不同源**：`order` 被换成本地步骤时理由仍是模型原话，可能对不上（只影响措辞）。根治等于放弃模型判断，暂不做。
- **静默重算的「旧建议有效期」要真机看**：新牌进手到新结果回来（最长 12s）之间卡片仍显示上一条建议，玩家可能照着出牌。若觉得误导，改成轻量 `loading`（推一次 `{status:"loading", silent}`，渲染层决定保留还是变灰）。
- **发现牌胜率的覆盖上限（已知边界）**：只查当前卡组（站点 A1 已扩到前 80 + 81~600 中 `≥30` 次），`30~99` 小样本档，`<30` 或查不到显示 `无统计`。**两项待观测口径**（偏差 v3 扩类 / `boardRefresh` 被动观测）见 [`handoff-archive-1.md` §验收口径](./docs/handoff-archive-1.md)。
- **手牌差量依赖 `dbf-map` 补字段**：`applyCardBaseStats()` 只在 `loadOnlineData` 成功后执行，且只补 `atk`/`hp`；离线/拉取失败时 `5/6(原3/4)` 这类差量会静默不显示（`2费(原4费)` 不受影响，`cost` 本来就有）。
- **`main.js` 89.8KB（豁免中）**：`seedSmokeFixtureData` + `runSmokeTest` 约 35KB 可整体搬走；其余豁免 `app.js` / `deviationTracker.js` / `styles.css`。

## 3. 关键坑点 / 红线

- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron 依赖；单文件 `≤ 20000` 字节。
- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能「提示」，不能「改判」。
- **节流推送 + 立刻结束 = 最后一帧丢失**：对局结束才用得上的数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务/支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`，`showSlotStrip` 每次显示都要重申穿透。槽位张数对不上就不贴（`layoutFor` 返回 `null` 必须收起）。
- **`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN`**，没有 `GENERIC`；写错不报错、只是永远匹配不上。
- **附魔实体跟着被附魔的牌躺在 `HAND` 区**：不按 `CARDTYPE=ENCHANTMENT` 剔掉，`friendlyHand` / `handCount` 就会凭空多一张。手牌附魔只能靠 `tag=ATTACHED value=<目标ID>` 认，`tagApplier` 已落 `attachedTo`。
- **发现选牌不能用 `CountMax` 当选项数**（`CountMax=1` 却有 3 个选项），收尾只有「块结束」和「已攒够 3 个」。**发现块后面没有 GameState 行**：`WaitThenShowChoices` 之后要等玩家点完（实测 16 秒），「等下一条 GameState 再定稿」等于永不显示。
- **带 `cardId` 的选牌块属于本地玩家**（对手是 `UNKNOWN ENTITY`）；`DebugPrintGame` 的 `UNKNOWN HUMAN PLAYER` 反而是对手，容易看反——用 `SendChoices` 确认。
- **回溯复用实体 ID 时选牌括号里是旧值**：必须先用 `FULL_ENTITY - Updating` 更新实体表，并让 `tracked.cardId` 优先于行内 `cardId`。**触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会污染「已出」并白扣牌库。
- **`dbf-map` 的 `isDamage` 不能判 AOE**、**AOE 五类措辞**、召唤失调/`availableMana` 口径/日志 `tag` 噪声——全文见 [`handoff-archive-1.md` §日志解析坑点](./docs/handoff-archive-1.md)，改 `aoeSpec` / `powerParser` / `playAdvisor` 前必读。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖），迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE` 前缀，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **其余仍在生效的旧规矩**：`logLocator` 按盘符枚举 `{C..G}:\Battle.net\Hearthstone\Logs`；`consumed` 与 `knownHand` 必须拆开（否则明牌被当已出），行数上限 活跃 ≤6 + 已出 ≤2 + `+N`，`oppDiscardCount` 只在 `cardId` 为空时计数；关键牌概率取整写进行内（穿透窗口弹不出 `title`）；原型锁定 `confidence !== low` 时建立、换原型需 `hits ≥ 3` 且高出 2。
- **「3 局全输 + 0 偏差」是设计边界不是 bug**：这四类判据解释不了输法（曲线 / 节奏 / 留牌），别再去「修」它。
- **【常驻规矩】文档自动滚动归档**：任何批次**在写文档前先量体积**——`HANDOFF.md > 15KB` 或 `docs/decisions-tracker.md > 16KB` 时，**无需询问用户、直接自动执行滚动归档**：把最早的已完结批次整段迁进对应 `*-archive-N.md`；若当前归档文件迁入后将超 18KB，则新建 `archive-(N+1).md` 并同步更新索引。腾出空间后再写本轮内容。收口汇报只写一句「已自动滚动归档 Dxx」，**不再提示用户手动归档**。（`HANDOFF.md` 的 12KB 是理想值，15KB 是强制归档线；钩子硬上限 20KB / 5000 token。）
- **`HANDOFF.md` 只写摘要**：明细先进 `docs/handoff-archive-*.md` 与 `docs/decisions-tracker*.md`。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~19 节全通过（`18` 防胡说 4 条 + Prompt 语气/长度；`18b` 新牌重算 + 模型迁移 + 英雄技能降权 + 手牌效果/方案 C/`num_ctx`；**`18c` D38 十组**：逗号拆步 / 效果上限 / 全手牌注入 / 阶梯压缩三档 / 双源补全与降级 / 差量纯函数 / 日志级附魔挂载与离场清理；**`18d` D39 五组**：三 tag 落库 / dbfId 反查 / 拼装标注与 30 字上限 / 缺词库降级 / Prompt 注入；`19` 发现解析与抢占竞态）。
- `npm run smoke`：退出码 **0**，自动 `app.exit(0)`（含 `#trackerCoachCard` 发现态↔普通态、竖排 2 行、方案 C 标题、离线渲染、斩杀置顶）。
- `npm run check:size`：**PASS**，93 个文件全部 `≤ 20000` 字节（豁免中的 4 个历史超标文件见 §2）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）、`deviation-log.jsonl` schema 2 共 7 条（0 偏差）；那 7 局是旧进程写的，`boardRefresh` 一条都没有属正常。**赛制钉死标准**（D23）：`dataClient` 没有模式字段，狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对，只打印不写盘
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **`docs/handoff-archive-1.md`**：D17–D35 明细原文（贴牌条 / 体积债 / 可读性 / 回溯 / 奥秘 / AI 教练 D29–D35）+ 日志解析坑点（含「拼装」机制 Tag 特征）+ 批次表 A–N。
- **`docs/decisions-tracker.md`**：D38–D39 决策全文（含被否方案）；`decisions-tracker-archive.md` D1–D23、`archive-2` D24–D32、`archive-3` D33–D37。
- 更早的一切查 `git log`。
