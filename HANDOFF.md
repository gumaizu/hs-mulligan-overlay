# HANDOFF.md (2026-12-11)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` 只剩行管线/实体表/块解析（`choiceParser` 选牌状态机 / `tagApplier` 落库 / `gameLifecycle` 结算 / `parserViews` 投影）；`trackerEngine` 的归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `playAdvisor`。
- **AI 教练**：`aiCoach`（守门/指纹/Prompt/解析/费用闸）+ `coachContext`（人设、攻守定位、AOE 预警、防复读、顺序清洗）+ `cardDynamicState`（手牌差量：减费 / 身材 / 词条 / 拼装 / 附魔）+ `discoverCoach` + `cardTextIndex`（双源：`card_texts.js` + `.preview/cards.latest.json`）+ `ollamaClient` / `coachController` + **`postgameReview`（局后复盘：局中记录 → 分歧筛选 → 单次请求）**。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- 测试：`scripts/replay/index.js` 编排 `sections/01..19`；新用例进对应分节，工具放 `helpers.js`，跨节状态走 `ctx`（`18b`/`18c`/`18d` 均由 18 循环调用）。

## 1. 近期核心改动（D38–D40；更早见 §6）

**局后关键分歧回合复盘（2026-12-11，D40）**

- **单开一条链路**：`deviationTracker` 只判客观错并算比率，解释不了「按自己思路打但和当时建议不一样」。复盘要「建议 vs 实际」这种主观判据，故独立成 `src/core/postgameReview.js`，**不参与任何统计口径**（红线见 §3）。
- **局中只记录**：`flushTrackerPush` 每 100ms 喂 `{boardSnapshot, tactical, coachState}`，每回合存一行盘面简报 + 当时建议 + 实际打出的牌。**建议按签名 `T<原始回合>|` 校验**——静默重算不推 loading，旧回合 `ready` 会滞留，不校验就会把上一回合的建议算到这一回合头上。
- **分歧四类**（每回合只取一条，按序判）：`missed_lethal` / `pass`（有建议却没打牌、没点技能、没攻击）/ `core_missed`（建议第一步没打）/ `off_plan`（打的牌和建议全对不上且建议≥2 步）。
- **筛选**：`漏斩 > 中后期高费（T≥6 且≥6 费）> 前期`，同档靠后优先，去重后最多 **3 条**；无分歧直接返回空，调用方静默跳过、零请求。
- **赢局不算漏斩**：先被「对手回合开始」收口的回合带 `gameEnded=false`，`endGame` 按 `result === "win"` 清掉最后一回合的 `missed_lethal`。
- **局后一次请求**：独立超时 **18000ms**（不占出牌时间），Schema 锁 `{turns:[{turn,diff,takeaway}]}`；解析只认给过的回合号（编造一律丢弃），`diff` 40 字 / `takeaway` 30 字。
- **失败静默降级**：超时 / 离线 / 不合格 → 用记录里的「建议 / 实际」拼本地版（`source:"local"`，标题标「本地」），不弹错、不阻塞下一局。
- **UI**：复用主悬浮窗（零新增窗口）。有复盘就不缩回迷你条，面板顶部出「局后复盘 · 负 / 本地」卡片（T 号 + 建议 vs 实际 + 30 字要点），「收起」清状态并缩回迷你条；下一局 `game:create` 自动清空。

**黑暗帝国「拼装」随从解析 + Prompt 注入（2026-12-11，D39）**

- **为什么必须做**：拼装产物（如 鸭妈妈 `EDR_492`）的 `cardId` 不变，但**牌面效果被组件替换/叠加**。教练只按 `cardId` 查文本，就会按原卡规划，实际效果可能完全不同。
- **日志三 tag 互为兜底**（实测）：`ASSEMBLED_MINION=1`（是拼装产物）+ `CRAFTABLE_SECOND_HALF_DBID=126892`（组件 dbfId → 暮光神锤 `CORE_OG_031`）+ `4973=169`（组件实体 ID）。**dbfId 优先**——组件实体打出就离场，dbfId 一直印在产物身上。
- **链路**：`tagApplier` 落 `assembledMinion`/`craftableSecondHalfDbId`/`assembledComponentId` → `parserViews` 挂 `assembled{dbId, componentId, componentCardId}`（手牌 + 场上随从）→ `compactAssembled()` 用 `dbfIdIndex` 反查 `{dbId, cardId, name}` → `formatCardDynamicState()` 输出 `[拼装:暮光神锤/亡语：召唤一个4…]`。
- **降级**：查不到就输出 `[拼装]`，**绝不塞牌号**（`CORE_OG_031` 对模型没意义），但保留「这牌是拼出来的」这条信息。`MAX_DYNAMIC_STATE_CHARS` 25 → **30**（拼装标注单独就 20 字）。
- **`text` 在格式化层补**：快照只带 `{dbId, cardId, name}`；`buildBoardSnapshot` 跑在 `trackerEngine` 里拿不到 `cardTextIndex`，硬透传会让 core 反向依赖文本库。
- **测试**：新增 `sections/18d-ai-coach-assembled.js`（18c 加完就 20.1KB 破线，拆出守红线）。

**AI 教练手牌三修：拆步 / 效果完整度 / 动态状态（2026-12-11，D38）**

- 明细见 [`handoff-archive-1.md` §D38](./docs/handoff-archive-1.md)：逗号拆步占位保护 / 效果 22→58 字 + 全手牌注入 / 双源词库 627→6652 张 / `formatCardDynamicState()` 只输出差量 / 附魔实体剔出 `friendlyHand`。

## 2. 真实未闭环待办

- **UI 真机目视**：贴牌条放大后会不会压横幅、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放时 `compact` 是否真切过去；奥秘候选 `+7` 会不会截断、三行同现时右窗高度是否可接受（92px 截断 / 行内 `%` 已确认）。
- **7B 实战延迟未验证**：实测都是关掉炉石跑的（5.0GB/6G、`16%/84% CPU/GPU`），开游戏后 VRAM 争用可能把更多层推到 CPU，必要时改回 3b。
- **兜底后 `reason` 与 `order` 不同源**：`order` 被换成本地步骤时理由仍是模型原话，可能对不上（只影响措辞）。根治等于放弃模型判断，暂不做。
- **静默重算的「旧建议有效期」要真机看**：新牌进手到新结果回来（最长 12s）之间卡片仍显示上一条建议，玩家可能照着出牌。若觉得误导，改成轻量 `loading`（推一次 `{status:"loading", silent}`，渲染层决定保留还是变灰）。
- **发现牌胜率的覆盖上限（已知边界）**：只查当前卡组（站点 A1 已扩到前 80 + 81~600 中 `≥30` 次），`30~99` 小样本档，`<30` 或查不到显示 `无统计`。**两项待观测口径**（偏差 v3 扩类 / `boardRefresh` 被动观测）见 [`handoff-archive-1.md` §验收口径](./docs/handoff-archive-1.md)。
- **手牌差量依赖 `dbf-map` 补字段**：`applyCardBaseStats()` 只在 `loadOnlineData` 成功后执行，且只补 `atk`/`hp`；离线/拉取失败时 `5/6(原3/4)` 这类差量会静默不显示（`2费(原4费)` 不受影响，`cost` 本来就有）。
- **`main.js` 89.8KB（豁免中）**：`seedSmokeFixtureData` + `runSmokeTest` 约 35KB 可整体搬走；其余豁免 `app.js` / `deviationTracker.js` / `styles.css`。
- **复盘判据的已知边界**：`card:played` 只覆盖本地玩家手牌→战场的打出，`attacksMade` 靠结算盘面上 `numAttacksThisTurn > 0` 反推——随从攻击后死掉的回合会被判成「没攻击」，`pass` 可能误报；判据宁可偏严（少报一条），不追求覆盖率。
- **局后会自动展开主面板**：复盘卡片长在展开面板里，缩成迷你条等于没给看，所以有复盘时不自动收起；不点「收起」会一直停在展开态，直到下一局 `game:create` 自动清空。

## 3. 关键坑点 / 红线

- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron 依赖；单文件 `≤ 20000` 字节。
- **复盘口径不许混进统计**：`deviationTracker` 的偏差率只算客观错（空过/白打币/该换没换/漏斩）；`postgameReview` 的「打法偏离」带主观色彩，**只用于局后讲故事，不许进任何胜率 / 偏差率口径**。反过来也别把偏差率塞进复盘 Prompt 当结论。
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

- `npm run replay:test`：退出码 **0**，1~19 节全通过（`18` 防胡说 4 条 + Prompt 语气/长度；`18b` 新牌重算 + 模型迁移 + 英雄技能降权 + 手牌效果/方案 C/`num_ctx`；**`18c` D38 十组**：逗号拆步 / 效果上限 / 全手牌注入 / 阶梯压缩三档 / 双源补全与降级 / 差量纯函数 / 日志级附魔挂载与离场清理；**`18d` D39 五组**：三 tag 落库 / dbfId 反查 / 拼装标注与 30 字上限 / 缺词库降级 / Prompt 注入；**`18e` D40 十二组**：三类分歧判定 + 优先级与 3 条上限 + 无分歧静默跳过 + 赢局不误判漏斩 + 旧签名不串回合 + 只攻击不打牌不算空过 + Prompt 拼装 + 严格解析（编造回合丢弃 / 超长截断 / 垃圾返回 null）+ 本地兜底 + 控制器降级·收起·下一局清空 + 同回合去重；`19` 发现解析与抢占竞态）。
- `npm run smoke`：退出码 **0**，自动 `app.exit(0)`（含 `#trackerCoachCard` 发现态↔普通态、竖排 2 行、方案 C 标题、离线渲染、斩杀置顶；**D40 起**再跑一遍「记录漏斩 → 离线 stub → 本地兜底卡片」，断言 `#postgameCard` 可见、标题带「本地」、有 T 号条目，点「收起」后卡片隐藏且缩回迷你条）。
- `npm run check:size`：**PASS**，95 个文件全部 `≤ 20000` 字节（豁免中的 4 个历史超标文件见 §2）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）、`deviation-log.jsonl` schema 2 共 7 条（0 偏差）；那 7 局是旧进程写的，`boardRefresh` 一条都没有属正常。**赛制钉死标准**（D23）：`dataClient` 没有模式字段，狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对，只打印不写盘
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **`docs/handoff-archive-1.md`**：D17–D37 明细原文（贴牌条 / 体积债 / 可读性 / 回溯 / 奥秘 / AI 教练 D29–D37）+ 日志解析坑点（含「拼装」机制 Tag 特征）+ 批次表 A–N。
- **`docs/decisions-tracker.md`**：D38–D40 决策全文（含被否方案）；`decisions-tracker-archive.md` D1–D23、`archive-2` D24–D32、`archive-3` D33–D37。
- 更早的一切查 `git log`。
