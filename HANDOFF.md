# HANDOFF.md (2026-12-13)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（**我方记牌窗 = 唯一控制面板** + 对手记牌窗 + 贴牌条）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。**主悬浮窗已于 D73 下线**。
- 渲染层文件：入口 `tracker.js`；面板 `trackerPanels` / `trackerRows` / `trackerCoach` / `statsView` / `auditView` / `setupView` / `deckPicker`；工具 `format`；贴牌条 `slotStrip.js`。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `.preview/cards.all.json` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` = 行管线 + 实体表 + 块解析（`choiceParser` / `tagApplier` / `gameLifecycle` / `parserViews`）；`trackerEngine` 的归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `lethalSearch`（有界 DFS）/ `lethalActions` / `planInputs` / `playAdvisor`。
- **AI 教练**：`aiCoach`（守门 / 指纹 / Prompt 拼装）+ `coachResponseParser`（响应解析 / 费用闸）+ `tradeoffLine`（取舍句协议）+ `fallbackSteps`（**D79 兜底具体线**）+ `lineComparator`（**D77 双路线对比**）+ `turnOrderRules`（**D78 顺序 / 保留**）+ `turnScoring` + `weightStore` / `weightLearner` + `judgeMode`（**D80 权重飞轮 / 短路 / 裁判**）+ `oppCounterSim`（**D81 2 层反推**）+ `turnSettle` / `tempoDiscipline`（**D82 结算原语 / 跳费纪律**）+ `preferenceCollector` + `coachContext`（人设、攻守定位、AOE 预警、防复读）+ `tacticalPosture`（四态定调 + 防关键回合 + **D75 攻防定位**）+ `deckProfile`（零手写卡组画像）+ `cardRoleTagger`（七标签）+ `discoverScorer`（发现情境打分）+ `handRetention`（**D76 手牌留存**）+ `handReadAdvisor`（**D76 读牌预警**）+ `coachSteps` + `cardDynamicState`（手牌差量）+ `discoverCoach` + `cardTextIndex`（三源词库）+ `deckPlaybook` + `coachProvider`（**D83 通道判定 / 请求拼装**）+ `cardLedger`（**D85 对局台账 / Prompt 摘要**）+ `coachController`。
- **离线复盘**：`replayAuditor`（三类错题）+ `replayAuditScan`（目录扫描 / 多文件汇总）→ CLI `npm run audit:replay` 与记牌窗「复盘最近对局」共用同一份。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- **样式**：`tracker.html` 按 `tracker.css`（外壳 / 记牌行）→ `tracker-panels.css`（战绩 / 设置 / 卡组 / 复盘）→ `coach-theme.css`（D44 主题，**必须最后**）；`slotStrip.html` 吃 `slotStrip.css`。
- 测试：`scripts/replay/index.js` 编排 `sections/01..50` + `25b`（28 已删）；冒烟在 `scripts/smoke/`（`index` + `fixtures` + `stepsA/B/C`），`main.js` 只在 `--smoke-test` 时 require。
- **主进程模块**：`main.js` 只做启动 / 数据加载 / 装配；`windowManager` / `logWatchers` / `hotkeys` / `windowRestore` / `parserEvents` / `ipcHandlers` / `rendererState` / `trackerPush` / `deckSelection` / `replayAudit` / `tray` / `coachController` / `coachDispatch` / `ollamaClient` / `geminiClient` 各自独立，依赖全显式注入。

## 1. 当前基线（D84 收尾，2026-12-13）

- **云端主决策链路已打通**：`COACH_PROVIDER=gemini` + `.env.local` 有效密钥 → `gemini-4-hydrogen`，实测 HTTP 200、端到端约 **3s**。账号已升到 **Gemini API 第 1 层级（付费）**，解除每日 20 次限流；`.env.local` 已换新密钥并验证可用（**密钥不进库、不进文档**）。
- **路由三分支**：① 简单回合 / 必杀 / 无分歧 → `judgeMode` 本地 JS 硬算短路，**0 次模型调用（0.0s）**；② 复杂分歧回合 → Gemini 云端裁判，只回 `pick/reason/tradeoff`，`steps` 仍复用 JS 路线；③ 云端超时（6s）/ 判废 / 未配密钥 → 自动降级本地硬算，发现侧再降本地 7B。
- **两条通道都已上云**：出牌建议（`coachController` → `coachDispatch` → `geminiClient.generateCoachAdvice`）与发现三选一（`coachDiscover` → `generateDiscoverAdvice`，D84），各自独立兜底、互不牵连。
- **对局台账已进 Prompt（D85）**：`core/cardLedger.js` 记「我方已出牌」（按 `entityId` 的 zone 迁移做增量状态机），牌库剩余量仍吃 `buildPlayerCards`、对手已出仍吃 `buildOpponentPlayedCards`；出牌与发现两条 Prompt 各多两行 `【牌库】` / `【已交】`，合计 ≤190 字，无数据 / 无词库 / 无初始卡组一律降级或整行省略。全文见 [`decisions-tracker`](./docs/decisions-tracker.md) D85。
- **D84 全文**见 [`decisions-tracker`](./docs/decisions-tracker.md)，更早批次见 §6。

## 2. 待办

### 2.1 下一步立即执行

- **D85 已闭环，不要重做**：`core/cardLedger.js` + 出牌 / 发现两条 Prompt 注入 + `51` / `51b` 两节测试；52 节全过 / `smoke` PASS / `check:size` 213 文件 0 豁免。
- **真机验收（唯一残留）**：进游戏打掉两张解牌，确认 `【牌库】剩N：…` 与 `【已交】我 …｜敌 …` 真的进了 Prompt；无初始卡组时应显示 `【已知牌】…（无完整牌库）`，绝不能出现「剩 N 张」。
- **然后开 D86**：见 2.2。

### 2.2 高分段路线图（D85 → D86 → D87）

四个核心决策已拍板，落到三步走，每步单独收口、单独跑三项基线：

- **D85 已闭环（2026-12-13）**：底层记牌与已交牌状态机 + Prompt 上下文注入（剩余牌库 / 双方已交关键牌）。全文见 [`decisions-tracker`](./docs/decisions-tracker.md) D85。
- **D86 下一步**：① 接入起手留牌（Mulligan）建议与开局定调；② 动态对局锚点 `game_plan_anchor`（这局到底在打什么，随局面改写）；③ AI 自定义关键回合触发器 `critical_triggers`；④ 简单回合的后台异步前瞻（读牌 + 下回合规划），不占当前回合的等待时间。
- **D87 再下一步**：关键回合切「云端自由规划 + 本地 `PlanValidator` 校验」——带报错重试 1 次，超时 / 烧绳直接降级本地硬算。

四个决策与三步的对应：Prompt 信息完整度 → D85（已落）；Mulligan 与开局定调 → D86；本地 / 云端分工与推理深度 → D87 只让关键回合付云端成本，其余仍走本地短路。

### 2.3 存量债（不阻塞）

- **体积债已清零（D54）**：全仓 0 豁免，剩下的只有**真机目视**（冒烟证不了像素）。
- **UI 真机目视**：贴牌条放大后压不压面板、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放 `compact` 是否真切过去；奥秘候选 `+7` 会不会截断、三行同现右窗高度；教练卡里必斩步骤与「防关键回合」同现会不会挤掉建议；复盘错题长句在窄窗里的换行。
- **7B 延迟（D56 实测）**：热态 4.4~6.4s；6GB 卡装不下 5.0GB → 16% 层在 CPU。开游戏后更慢，必要时切 3b（2.1GB / 100% GPU / 2.5s）。
- **阈值全是手感值**：`tacticalPosture` / `discoverScorer` / `handReadAdvisor` / `lineComparator` / `turnOrderRules` 逐项常量见 [`decisions-tracker`](./docs/decisions-tracker.md) 末尾「阈值台账」。偏了调常量，别加特例分支。
- **兜底后 `reason` 与 `steps` 不同源**：步骤被换成本地版时理由仍是模型原话（只影响措辞）。
- **已知边界**：发现牌胜率上限 / 手牌差量依赖 `dbf-map` / 旧建议 12s / 复盘判据偏严 / 斩杀搜索只认表内牌——见 [`archive-3` §附](./docs/handoff-archive-3.md)。

## 3. 关键坑点 / 红线

- **三条硬约束**：严禁写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron；单文件 `≤ 20000` 字节（0 豁免）。
- **面板 / 战术 / 复盘三个唯一入口（D73 / D71 / D69-D74）**：**不要再建第二个窗口**，战术只发玩家记牌窗，复盘只走离线 `audit:replay` 或记牌窗——三条原文见 [`archive-7`](./docs/handoff-archive-7.md)。
- **斩杀搜索宁可漏报，绝不误报**：`lethalSearch` 只在**真构造出一条能赢的线**时才 `found:true`，且必须给出可执行中文步骤；「上界算够、实际打不出」一律判否；预算耗尽（`aborted`）= 没找到 ≠ 不可能。
- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能提示，不能改判。
- **教练细则红线（D75–D83）已整卷迁出**：发现推荐不改静态胜率、读牌宁漏勿误、备选线不硬凑、保留惩罚只打非必杀非危急、实战止血三条、2 层反推只罚预期损失、跳费显式成步、**密钥绝不入库且云端只出主意不出手**——八条原文见 [`archive-7`](./docs/handoff-archive-7.md)，改教练链路前必读。
- **云端发现失败必须降级**（D84）：超时 / 判废回落本地 7B；`cancelInFlight()` 只取消**本次实际使用的客户端**（`ctrl._discoverClient`），换通道时额外取消旧客户端，不许卡 `loading`。
- **台账不另算一套口径**（D85）：牌库剩余量只认 `buildPlayerCards`，对手已出只认 `buildOpponentPlayedCards`，`cardLedger` 只做我方已出牌状态机；`displayTurn` 倒退（回溯）必须 `reset()`；衍生牌不进「已交」；没有卡牌文本索引就整行省略，绝不把二十张牌糊上去。
- **推演只跑一次**（D77）：`coachController` 先算 `turnSim`，同时喂给 `【最优推演】` 与 `【备选对比】`；两处各算一遍会出现「推演说 A、对比说 B」。
- **空场反幻觉必须两侧都做**：出牌与发现是两条独立解析路径（`parseCoachResponse` / `parseDiscoverResponse`），只做一侧另一侧照样编「2费解场」；规则本体在 `coachContext.OPP_MINION_TALK_RE`，**Prompt 禁用语清单必须同步列全**；不传 `boardSnapshot` 就不拦（场面未知 ≠ 空场）。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务 / 支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。
- **节流推送 + 立刻结束 = 最后一帧丢失**：终局数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`，每次 `showSlotStrip` 重申穿透；`layoutFor` 返回 `null` 必须收起。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存。本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE`，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **战绩仍走内存覆盖**：`match-history.json` 由 `endGame` 用内存 records 覆盖，迁移前先退出应用。
- **【常驻规矩】文档自动滚动归档**：`HANDOFF.md > 15KB` 或 `decisions-tracker.md > 16KB` 时**无需询问、直接执行**：最早已完结批次整段迁进 `*-archive-N.md`；迁入后超 18KB 则新建 `archive-(N+1)` 并更新索引。（12KB 理想 / 15KB 强制 / 钩子 20KB。）`HANDOFF.md` 只写摘要，明细进 `docs/handoff-archive-*.md`。
- **日志解析 / 选牌坑点已整体迁出**：`isDamage` 不判 AOE、`CountMax` 不是选项数、附魔实体躺在 `HAND`、`UNKNOWN HUMAN PLAYER` 是对手、回溯复用实体 ID 的旧括号值、`.lnk` 必须带 `Arguments`——逐条见 [`archive-1`](./docs/handoff-archive-1.md)、[`archive-3`](./docs/handoff-archive-3.md)、[`archive-6`](./docs/handoff-archive-6.md) 各卷 §附。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~51 + 25b/51b 共 **52 节**全通过（无 28 节），含 D84 `testCloudDiscover` 与 D85 台账两节。结尾 `reg.exe` 沙箱拦截为已知噪声。细目见归档 2/3/4/5/6。
- `npm run smoke`：退出码 **0**，PASS 行覆盖图标 / 留牌条 / 记牌器 / 奥秘 / 发现 / 建议 / 记牌窗战绩视图 / 复盘按钮 / 热键。**本机已有实例在跑时热键项报 `busy-nonfatal`，属正常**。
- `npm run check:size`：**PASS**，213 个文件全部 `≤ 20000` 字节，**豁免 0 个**；`--all` 跳过 `.workbuddy-ai/`（本机日志，不入库）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）。**赛制钉死标准**（D23）：狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `npm run gen:icons` 重生成 PNG/ICO 资产（纯 Node，无网络）；`node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对
- `npm run audit:replay [路径] [--json]` 离线复盘 Power.log
- 桌面 `.lnk` 配置与自检见 §3；等价命令 `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe "<项目绝对路径>" --smoke-test`
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **全量索引**：`handoff-archive-1..7` 与 `decisions-tracker-archive(-1..12)` 各卷覆盖范围见 [`archive-6` §附归档索引](./docs/handoff-archive-6.md)。
- [`docs/handoff-archive-7.md`](./docs/handoff-archive-7.md)：D75–D83 教练红线原文 + 三个唯一入口 + 决策全文入口（本卷新建）。
- [`docs/handoff-archive-6.md`](./docs/handoff-archive-6.md)：D73–D74 / D76 摘要 + 选牌 / 实体表坑点 + 归档索引。
- `docs/decisions-tracker.md`：当前卷（**D84 全文 + 阈值台账**）；D83 见 [`archive-15`](./docs/decisions-tracker-archive-15.md)、D80–D82 见 [`archive-14`](./docs/decisions-tracker-archive-14.md)、D77–D79 见 [`archive-13`](./docs/decisions-tracker-archive-13.md)。更早查 `git log`。
