# 决策记录归档 8：D55（2026-12-11）

> 承接 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。D55 全文并进该卷会到 18.7KB（超 18KB 上限），按规矩新开本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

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
