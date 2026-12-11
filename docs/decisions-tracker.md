# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。本文保留 D52 摘要与 D55 及以后。

## 红线速查（D1–D16 一句话摘要，细节见归档）

- **D1 信息克制**：删比加值钱，只给改变出牌决策的信息；**D4** 三态（在手 / 未露面 / 已出）+ 一行汇总，不做概率云。
- **D9** 不确定写 `≤N`、只许「推测」（表里没有 ≠ 他没有）；**D10** 原型 `hits ≥ 3` 且高出 2 才换，不锁死也不裸重算。
- **D6/D11** 已出折叠（活跃 ≤6 / 已出 ≤2 / 其余 `+N`）；**D8** 明牌必须截断；**D13** 概率只进关键牌行且取整；**D15** 奥秘只计数不猜身份。

---

### D33–D37 已归档

AI 教练回合内新牌入脑静默重算（D33）、语气拟人化 + 温度 0.35（D34）、默认模型升 7B + 超时 10s（D35）、英雄技能降权 + 出牌步骤竖排（D36）、读牌面效果 + 自主方案 C（D37）——全文见 [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)。结论仍在生效。

### D24–D28 已归档

贴牌条窗口与槽位（D24）、发现选牌判据（D25）、面板去重（D26）、字号放大与 `compact` 降级（D27）、发现牌胜率与样本门槛（D28）——全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D29–D31 已归档

出牌建议 Phase 1 战局快照与 `tacticalEngine` 拆分（D29）、本机 Ollama 教练与 A/B 选择题（D30）、发现/抉择实时推荐（D31）——全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。结论仍在生效，操作红线见 `HANDOFF.md` §1。

### D32 已归档

输出防胡说（数字天书判废 / 理由在标点收尾）全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)；结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D39 黑暗帝国「拼装」随从解析与 Prompt 注入（已归档）

三 tag 互为兜底（`ASSEMBLED_MINION` / `CRAFTABLE_SECOND_HALF_DBID` 优先 / `4973`）→ 快照挂 `assembled` → `[拼装:组件名/效果]`，查不到降级 `[拼装]` 绝不塞牌号。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D40 局后关键分歧回合复盘（已归档）

局中轻量记录 → 四类分歧判定 → 3 条上限筛选 → 单次 18000ms 请求 → 本地兜底，**不进任何统计口径**。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D41 steps 操作命令协议 + 禁空打跳费牌 + 空场反幻觉（已归档）

`steps: string[]` 替代 `→` 拼接 / `coachSteps` 收任意形态 / 幸运币与激活改当费用来源且禁止白打 / 空场写「空(无随从)」并两道拦截解怪话术。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D45–D49 已归档

自主战术定调四态（D45）、敌方持续效果法强/奥秘/光环（D46）、项目大扫除与 `.lnk` 修复（D47）、main.js 减负第一刀（D48）、日志/热键/贴牌条三块独立（D49）——全文见 [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。结论仍在生效。

### D50 已归档

解析事件（`parserEvents`）与 IPC 路由（`ipcHandlers`）拆出，测试因合并版破线拆成两节——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D51 已归档

渲染态 / 记牌推送 / 卡组选择三块拆出，`main.js` 正式移出体积豁免——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D52 core 层清债：偏差报表聚合 / 出牌候选池（2026-12-11）

- **问题**：`deviationTracker.js` 22,092B、`playAdvisor.js` 19,409B，两个都在 `LEGACY_OVERSIZE` 豁免里。前者把「落库 / 状态机 / 报表聚合」混在一个类里，后者 325 行的 `planTurnPlay` 前 125 行全是「准备搜索输入」。D51 已把 `main.js` 移出豁免，这两个是最后的代码债（剩 `app.js` / `styles.css` 属渲染层，另案）。
- **方案**：`deviationReport.js`（5.8KB）只导出 `buildDeviationReport(records)` 等纯函数，`getReport()` 缩成一句；`planInputs.js`（7.0KB）导出 `buildPlanInputs(boardState, opts)`，把候选池构造整块搬走。
- **为什么按这条线切**：候选池「加一张牌就要改」，搜索选优「改口径才动」——两者变更频率差一个量级。混在一个函数里，每次加牌都得在 325 行里翻，且改动面覆盖到搜索逻辑，测试也跟着变脏。
- **搬家的第一原则是不改口径**：`deviationRate` 仍只算四类客观错，「留法力」仍只走 winrate 分组；`planTurnPlay` 的候选顺序（币/激活先当费用来源 → 任务牌单拎 → 费用未知跳过 → 技能追加在末尾）逐条保持原序。测试第 24 节的第 9 组专门钉这件事：`DeviationTracker.getReport()` 必须与 `buildDeviationReport(records)` 的 `JSON.stringify` **逐字节一致**。
- **验收**：`deviationTracker.js` 22,092 → **17,375B**、`playAdvisor.js` 19,409 → **14,470B**；`LEGACY_OVERSIZE` 从 3 项降到 2 项（只剩 `app.js` 45.6KB / `styles.css` 22.0KB）。
- **测试**：新增第 `24` 节（13.6KB）。报表 9 组（空样本给 null 而不是 0% / 偏差率不含留法力 / 两侧样本门槛 / topMissed 排序 / byTurn 上限 / recent 裁剪 / 脏数据 / 与 tracker 一致），候选池 9 组（币与激活 / 任务 / 未知费用 / 空位 / 技能 / 存活敌人 / 地标 / 端到端）。
- **踩到的坑**：
  - `buildDeviationReport` 主循环跳过了 falsy 记录，但 `recent` 用 `[...list].sort()` 排**原始数组**，null 照样进比较器 → `Cannot read properties of null (reading 'timestamp')`。修法是在入口统一 `.filter(Boolean)`，而不是给比较器加兜底。**同一个函数里「跳过脏数据」的逻辑只许有一处**，否则两处口径迟早分叉。
  - 两处断言本身写错了：脏数据组期望 `games === 2`（实际只有 1 条有效记录）、期望 `deviationRate === 0`（与第 1 组「无评估回合必须是 null」自相矛盾）；地标组夹具没给 `durability`，`calcDurability` 返回 0 于是全被跳过。**断言写错时先怀疑断言**——这三处都是测试的错，代码一直是对的。
- **被否**：
  - 把 `deviationReport` 做成 `DeviationTracker` 的方法集合（`this.buildReport()`）——那样仍然要 new 一个 tracker 才能测报表，边界问题原样保留。
  - 让 `planInputs` 顺手把「搜索后的选优」也包进去——那就成了换个名字的 `playAdvisor`，且会把变更频率高的部分和低的部分重新缝在一起。
  - 给 `recent` 的排序加 `(a && a.timestamp)` 兜底——治标：下一次有人写第二个 `[...list]` 又会踩同一个坑。

### D53–D54 已归档

渲染层 `app.js` 按视图拆六块（D53）、`styles.css` 按面板拆两块且豁免名单归零（D54）——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D55 正向稳健习惯记忆：只记做对的，不翻失误旧账（2026-12-11）

- **问题**：`deviationTracker` 记的全是「做错了什么」——空过、白打币、该换没换、漏斩。玩家打得好的一局，复盘卡上只有一句「本局无偏差」，正反馈为零。而「别翻旧账、只强化做对的」在行为设计上比纠错有效得多，尤其是新手：纠错会让人不敢出牌，正反馈才会形成习惯。
- **方案**：新建 `src/core/habitMemory.js`（10,581B，零 Electron），两本账彻底分开——偏差账本仍只算客观错，习惯账本只记正面。
  - 四类正向命中：`CLEAN_LETHAL`（干净斩杀）/ `DISCOVER_FIRST`（先找再打）/ `RESPECTED_PLAY_AROUND`（防住关键回合）/ `DISCIPLINED_DEFEND`（保命控场）。
  - 纯函数 `detectHabits(ctx)` / `detectTurnHabits(turn, ctx)` / `buildHabitAnchor(memory, currentContext)` + `HabitMemory` 负责落盘（`filePath` 外层显式注入，损坏或缺失一律回退空态，绝不抛）。
  - 记累计次数、最近命中时间，同类单局最多 1 次。
- **克制靠三道闸**：① 单局 `Set` 去重，同类只记一次；② 锚点仅在同类**累计 ≥ `ANCHOR_MIN_COUNT`(2) 次**时才有资格出现；③ 还必须**命中当前场景**，且只取次数最高的一类、只给**一句 `≤ MAX_ANCHOR_CHARS`(25) 字**的话。任一不满足返回空串，界面上不占位。
- **为什么锚点必须这么吝啬**：习惯提示是「加分项」，一旦高频出现就会退化成噪声，玩家会连带忽略姿态与斩杀警戒。宁可十局不提一次，也不能每局都提。
- **接入三处**：
  - `deviationTracker` 回合收口：新增 `onDiscoverStart()`，`onState` 透传 `keyTurnWarning`，`_openTurn` 额外记 `postureCode` / `keyTurn` / `minionsAtStart` / `sawDiscover` / `discoverBeforePlay`；`endGame` 里**在「有没有评估回合」早退之前**落盘（干净斩杀那局常常一个评估回合都没有）。
  - `trackerPush` 每帧算锚点（`resolveHabitAnchor`，按 `hasLethal` / DEFEND / `keyTurnWarning` / 手牌含发现或抽牌组 kinds）→ 出牌 Prompt 头部姿态之后插一行 `【习惯】`。
  - `panelViews.renderPostgame` 局后复盘卡「稳健亮点」区块，复用现有字阶与细线，零渐变零阴影；无命中整块不渲染。
- **Prompt 预算守卫**：`NORMAL_PROMPT_BUDGET = 950` 是硬线，锚点是加分项。`buildCoachPrompt` 里 `if (habitLine && prompt.length > NORMAL_PROMPT_BUDGET) prompt = prompt.replace(...)`——**宁可丢锚点，也绝不挤掉姿态与 steps 规则**。
- **验收**：`replay` 1~28 全过（新增第 28 节 17,215B）；`smoke` 的 `PASS` 行逐字一致；`check:size` 146 文件 PASS、豁免仍为 0（`deviationTracker` 19,381B、`aiCoach` 18,313B、`main.js` 18,891B 均在线上）。
- **测试**：四类识别与单局去重、累计门槛（1 次不给、2 次才给）、损坏 JSON 回退空态、950 预算两组临界夹具（紧凑盘面 864 → 881 证明「有空间就注入」；6 张手牌盘面 944 证明「空间不够就丢锚点」）、复盘卡有/无命中两态。
- **踩到的坑**：
  - `detectHabits(null)` 抛 `Cannot read properties of null (reading 'sawLethal')`——默认参数 `= {}` 挡不住**显式传 `null`**。改签名为 `detectHabits(ctx)`，函数体首行 `const c = ctx && typeof ctx === "object" ? ctx : {};` 再全量替换引用。
  - 判定逻辑一开始写在 `deviationTracker` 里，体积冲到 21,114B 直接破线。改由 `habitMemory` 导出 `detectTurnHabits` / `countEnemyKills`，tracker 内只剩一行循环，回到 19,381B。
  - 「无评估回合」早退把习惯吞了：`if (!cur.evaluatedTurns) return` 在落盘之前，而干净斩杀那局往往一个评估回合都没有。修法是把 `recordGame` 移到早退之前，返回值里带上 `habits`。
  - 锚点「从未注入」的假象（953 → 953）：常规测试盘面 base 已经 953 字，预算守卫每次都把锚点丢掉。**不是代码错，是夹具选错**——必须用「有余量」和「无余量」两组盘面分别证明。
  - 第 `27` 节「零膨胀」断言被 D55 新增的 569B 样式顶红。修法是把基线改成 `22494 + 569` 并在注释里登记增量，而不是放宽断言。
- **被否**：
  - 同时记失误、做「反向账本」——那就是第二套偏差统计，与「复盘口径不许混进统计」的红线直接冲突，还会让玩家重新回到「怕出错」的心态。
  - 锚点直接拼进 Prompt、不设预算守卫——常规盘面 953 字已贴线，锚点必然挤掉姿态或 steps 规则，本末倒置。
  - 复盘卡无命中时也渲染空区块占位——视觉上等于告诉玩家「这局没有亮点」，与「只记正面」的初衷相反。
  - 把习惯写进 `match-history.json`——那是战绩账本，混进去会让胜率口径跟着变。
  - 锚点放宽到「累计 1 次就提」——单次命中更可能是运气，不是习惯。
