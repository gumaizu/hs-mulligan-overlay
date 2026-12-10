# HANDOFF.md (2026-12-11)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` 只剩行管线/实体表/块解析（`choiceParser` 选牌状态机 / `tagApplier` 落库 / `gameLifecycle` 结算 / `parserViews` 投影）；`trackerEngine` 的实体归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `playAdvisor`。
- **AI 教练**：`aiCoach`（守门/指纹/Prompt/解析/费用闸）+ `coachContext`（人设、攻守定位、AOE 预警、防复读、顺序清洗）+ `discoverCoach` + `cardTextIndex` + `ollamaClient` / `coachController`。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- 测试：`scripts/replay/index.js` 编排 `sections/01..19`；新用例进对应分节，工具放 `helpers.js`，跨节状态走 `ctx`（`18b` 由 18 调用）。

## 1. 近期核心改动（D35–D37；更早见 §6）

**AI 教练读懂手牌效果 + 自主方案 C（2026-12-11，D37）**

- **效果注入**：新增 `src/core/cardTextIndex.js` 读兄弟仓库 `deploy/output/card_texts.js`（627 张），键按 `normalizeCardId` 归一，值经 `stripCardText` 剥标签/`$` 后压到 22 字。**只读、零网络**；缺文件/坏文件降级成空 Map（教练退回只看身材），smoke 走空 Map 保持 hermetic。只给**打得起的牌**补效果：`handManaBudget()` = `mana.avail + (手牌有幸运币 ? 1 : 0)`，对 `cost <= budget` 的牌在牌名后追加 `：效果`；同一预算同时喂「补不补效果」和「方案 C 超没超费」。
- **Prompt 上限**：常规 `MAX_PROMPT_CHARS` 1200 → **1350**，极端 `MAX_PROMPT_CHARS_EXTREME` = **1600**；超 1350 先压缩（**砍效果文本**、保住场面与【备选】），仍超才 `clipText` 到 1600。新增「按牌面效果配合（过牌后花剩余法力、冻结高攻怪保命、战吼法术联动），别只看身材拍怪」。
- **方案 C**：Schema `pick` 枚举 `["A","B","C"]`（`custom` 兼容旧输出 → UI「微调」）。`planCostWithinBudget()` 按「order 点名的手牌各算一张」计费（编重复牌不重复计），英雄技能就绪也算费用；超费 → **静默回退方案 A 并清空理由**（否则「A 的步骤配 C 的说法」）。UI 标题 `AI 教练 · 自主方案 (x.xs)`。
- **`num_ctx` 1024 → 2048**（1024 会把【备选】截掉；`ollama ps` 仍 5.0GB，热延迟未变差）；**超时 10s → 12s**（冷加载实测 9.3s，10s 只剩 0.7s 余量）。
- **实测（7B）**：热延迟 0.8~1.5s；**9 次采样 0 次 pick C** —— 本地 A/B 已给出具体步骤，模型倾向在框架内微调。C 的价值是「模型真给出不同打法时不被判废」。
- **测试**：`18b` 四条（效果注入且打不起的牌不补 / 索引归一与降级 / C 合法+超费回退+幸运币容差 / `num_ctx=2048`）；smoke 断言 `pick:"C"` 标题含「自主方案」。

**英雄技能降权 + 出牌步骤竖排（2026-12-11，D36）**

- **算分**（`playAdvisor`）：英雄技能基础分 1.6 → **0.6**（同费手牌最低 1.5，严格低于手牌）；只有**能补刀**（技能伤害 ≥ 残血随从）或**对手 ≤12 血抢血期**才加分，其余靠 `curMana*3` 的费用项在没牌可打时填剩余法力。Prompt 同步加「非补刀或空过不要硬点英雄技能」。
- **竖排**：`trackerCoach.renderOrder()` 按 `→` / `->` 拆成 `1. 冰川裂片` 式竖排（序号 `#94a3b8`、牌名 13px/700 亮白、行距 1.28）；**协议不变**，只在渲染层拆。`MAX_ORDER_CHARS` 22 → **36**，`fitOrderText()` 改为**始终压缩**（剥「打出」/身材/费用括号、英雄技能归一）；`syncHeight()` 读 `offsetHeight` 自动变高。
- **测试**：`18b` 三条（同费优质手牌不点技能 / 残血抢血技能入选 / 空手填费）；smoke 断言 `.coach-order-step` 恰好 2 行。

**AI 教练默认模型升级 7B（2026-12-11，D35）**

- **默认**：`configStore.aiCoachModel` = `qwen2.5:7b`，`aiCoach.DEFAULT_OLLAMA_MODEL` 同步；`aiCoachModelUpgraded7b` 标记做**一次性迁移**（旧默认 3b → 7b，手改回 3b 后不会被再次覆盖）。设置抽屉仍可手改。
- **实测（3060 Laptop 6G，炉石未开）**：`ollama ps` 5.0GB、`16%/84% CPU/GPU`；冷加载 8.85s；**盘面变化**的热延迟 median 1049 / max 1494ms（同一 Prompt 重复测会命中 prompt cache 只有 1.3s，别拿那个数当结论）；发现三选一 max 907ms。
- **风险**：5.0GB 吃掉 6G 大半，开炉石后更多层被挤到 CPU，实战延迟会高于实测；觉得卡就在设置里改回 `qwen2.5:3b`。

## 2. 真实未闭环待办

- **UI 真机目视**：贴牌条放大后会不会压横幅、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放时 `compact` 档是否真的切过去；奥秘候选 `奥秘 3 爆炸符文 · 法术反制 · 复仇之像 +7` 会不会截断、三行同现时右窗高度是否可接受（92px 截断 / 行内 `%` 已确认）。
- **7B 实战延迟未验证**：实测都是关掉炉石跑的（5.0GB/6G、`16%/84% CPU/GPU`），开游戏后 VRAM 争用可能把更多层推到 CPU。留意卡片是否经常超时/变慢，必要时改回 3b。
- **兜底后 `reason` 与 `order` 不同源**：`order` 被换成本地步骤时理由仍是模型原话，可能对不上（只影响措辞）。根治等于放弃模型判断，暂不做。
- **静默重算的「旧建议有效期」要真机看**：新牌进手到新结果回来（最长 12s）之间卡片仍显示上一条建议，玩家可能照着出牌。若觉得误导，改成轻量 `loading`（推一次 `{status:"loading", silent}`，渲染层决定保留还是变灰）。
- **发现牌胜率的覆盖上限（已知边界）**：只查当前卡组 `发现牌胜率`（站点 A1 已扩到前 80 + 81~600 中 `≥30` 次），`30~99` 走小样本档，`<30` 或查不到显示 `无统计`。
- **两项待观测口径**（偏差模型 v3 扩类标准 / `boardRefresh` 被动观测 + 5 秒轮询）见 [`handoff-archive-1.md` §验收口径](./docs/handoff-archive-1.md)。
- **`main.js` 88.6KB（豁免中）**：`seedSmokeFixtureData` + `runSmokeTest` 约 35KB 可整体搬走；其余豁免 `app.js` / `deviationTracker.js` / `styles.css`。

## 3. 关键坑点 / 红线

- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron 依赖；单文件 `≤ 20000` 字节。
- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能「提示」，不能「改判」。
- **节流推送 + 立刻结束 = 最后一帧丢失**：对局结束才用得上的数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务/支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`，`showSlotStrip` 每次显示都要重申穿透。槽位张数对不上就不贴（`layoutFor` 返回 `null` 必须收起）。
- **`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN`**，没有 `GENERIC`；写错不报错、只是永远匹配不上。
- **发现选牌不能用 `CountMax` 当选项数**（`CountMax=1` 却有 3 个选项），收尾只有「块结束」和「已攒够 3 个」。**发现块后面没有 GameState 行**：`WaitThenShowChoices` 之后要等玩家点完（实测 16 秒），「等下一条 GameState 再定稿」等于永不显示。
- **带 `cardId` 的选牌块属于本地玩家**（对手是 `UNKNOWN ENTITY`）；`DebugPrintGame` 的 `UNKNOWN HUMAN PLAYER` 反而是对手，容易看反——用 `SendChoices` 确认。
- **回溯复用实体 ID 时选牌括号里是旧值**：必须先用 `FULL_ENTITY - Updating` 更新实体表，并让 `tracked.cardId` 优先于行内 `cardId`。**触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会污染「已出」并白扣牌库。
- **`dbf-map` 的 `isDamage` 不能判 AOE**、**AOE 文本五类措辞**、**生成物依赖 `.preview/cards.latest.json`**、召唤失调/`availableMana` 口径/日志 `tag` 噪声——全文见 [`handoff-archive-1.md` §日志解析坑点](./docs/handoff-archive-1.md)，改 `aoeSpec` / `powerParser` / `playAdvisor` 前必读。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖），迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE` 前缀，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **其余仍在生效的旧规矩**：`logLocator` 按盘符枚举 `{C..G}:\Battle.net\Hearthstone\Logs`（注册表是单点）；`consumed` 与 `knownHand` 必须拆开（否则明牌被当已出、`remaining` 归零后整行消失），行数上限 活跃 ≤6 + 已出 ≤2 + `+N`，`oppDiscardCount` 只在 `cardId` 为空时计数；关键牌概率取整写进行内（`title` 在穿透窗口里弹不出来）；原型锁定 `confidence !== low` 时建立、换原型需 `hits ≥ 3` 且高出 2、`phase !== IN_GAME` 清空。
- **「3 局全输 + 0 偏差」是设计边界不是 bug**：这四类判据解释不了输法（曲线 / 节奏 / 留牌），别再去「修」它。
- **`HANDOFF.md` 自身要瘦**：主文件目标 `≤ 12KB`（钩子上限 20KB），新批次只写摘要，明细先进 `docs/handoff-archive-*.md`。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~19 节全通过（`18` 防胡说 4 条 + Prompt 语气/长度；`18b` 新牌重算 6 组 + 模型迁移 + 英雄技能降权 + 手牌效果/方案 C/`num_ctx`；`19` 发现解析与抢占竞态）。
- `npm run smoke`：退出码 **0**，自动 `app.exit(0)`（含 `#trackerCoachCard` 发现态↔普通态、竖排 2 行、方案 C 标题、离线渲染、斩杀置顶）。
- `npm run check:size`：**PASS**，88 个文件全部 `≤ 20000` 字节（豁免中的 4 个历史超标文件见 §2）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）、`deviation-log.jsonl` schema 2 共 7 条（0 偏差）；那 7 局是旧进程写的，`boardRefresh` 一条都没有属正常，别当 bug 查。
- **赛制钉死标准**（D23）：`dataClient` 没有模式字段，狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对，只打印不写盘
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **`docs/handoff-archive-1.md`**：D17–D34 明细原文（贴牌条 / 体积债 / 可读性 / 回溯 / 奥秘 / AI 教练 D29–D34）+ 日志解析坑点 + 批次表 A–N。
- **`docs/decisions-tracker.md`**：D33–D37 决策全文（含被否方案）；`decisions-tracker-archive.md` D1–D23、`decisions-tracker-archive-2.md` D24–D32。
- 更早的一切查 `git log`。
