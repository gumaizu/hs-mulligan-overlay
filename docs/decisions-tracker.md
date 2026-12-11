# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D68 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)。本文保留 D52 摘要、D69 与 D70。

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

### D55 已归档

正向稳健习惯记忆：四类正面命中 / 两本账分离 / 三道闸锚点 / Prompt 950 预算守卫 / 复盘卡「稳健亮点」——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。**D70 已整体移除，仅留历史记录。**

### D56 已归档

教练卡「思考中…」残留（`_runToken` + 取消回退 + 发现顺序）+ 冷启动预热与超时分档 15s/25s——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。结论仍在生效。

### D57 已归档

Prompt 提智：发现候选接 `cardTextIndex` / 场上随从补 ≤30 字效果 / 缺卡标 `[效果未知]` / 预警去重（同回合最多一处）/ `NORMAL_PROMPT_BUDGET` 1200 / 格式化拆出 `cardLineFormat.js` ——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。结论仍在生效。

### D58 已归档

卡牌文本三源与清洗（`cards.all.json` → `cards.latest.json` → `card_texts.js`；非 collectible 衍生牌入库；`&` / `~GAMEPLAY` 清零；索引 6,652 → 30,695；启动 91ms → ~195ms）——全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。


### D59 已归档

卡组高手攻略卡按需注入（`deckPlaybook` / `playbooks.json` / 最多 2 条 90 字 / 发现侧 35 字 / 1200 预算让位）——全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。


### D60 已归档

英雄技能末位兜底（`playAdvisor` 基础分 0.35 + 末位兜底闸 + `sortPlayActions` 抽牌前置/普通后置；`aiCoach` 位置硬约束）——全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。

### D61 已归档

回合内实时重算（签名 / 防抖 / 双守门 / 无感刷新）全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。


### D69 功能瘦身：复盘入口统一（2026-12-12）

- **问题**：局内 `deviationTracker` + `deviationReport` 做客观偏差统计，局中 `postgameReview` 做局后复盘卡，与 D66–D68 的 `npm run audit:replay` 三类错题重叠；三套口径并存会让玩家不知道信谁，也持续吃掉主进程 / 渲染层维护面。
- **取舍**：删除 `src/core/deviationTracker.js` / `deviationReport.js` / `postgameReview.js`；清理 `main.js`、`parserEvents`、`trackerPush`、IPC、preload，以及渲染层战绩抽屉的偏差页签与复盘卡 UI / 样式。`matchHistory` 的基础胜负与对局历史保留；`replayAuditor.js`、`scripts/audit-replay.js`、`npm run audit:replay` 一字未动，成为唯一复盘入口。
- **保留正向习惯记忆**：D55 的「只记做对了什么」不是偏差账本。观测点抽到 `habitMemory.HabitObserver`（`onState` / `onCardPlayed` / `onDiscoverStart` / `endGame` / `reset`），`parserEvents` 与 `trackerPush` 只喂它；`HabitMemory.recordGame` 与 `buildHabitAnchor` 与出牌 Prompt 锚点保持原样。**（D70 已整体移除，本条仅留历史。）**
- **测试收口**：删除 replay 的 `10a` / `10b` / `18e` 三节并同步 `index.js`；`21` / `22` / `23` / `24` / `26` / `27` / `28` 节 stub 改为 `habitObserver` 或战绩专用；smoke 删除偏差报表 DOM 与局后复盘卡断言，PASS 行同步。第 39 节离线复盘测试完整保留。
- **验收**：`replay:test` 1~39 全过（结尾 `reg.exe` 沙箱拦截为已知噪声）；`smoke` PASS，`hotkey=registered`；`check:size` 165 文件全 ≤20,000B、豁免 0。已自动滚动归档 D67 至 `decisions-tracker-archive-10.md`。
- **被否**：
  - 只删复盘卡、留偏差统计当「统计」—— 两套复盘入口仍并存，口径继续打架。
  - 把 `HabitObserver` 塞回 `deviationTracker` —— D69 要删的正是那本「做错了什么」的账，复用会把旧口径带回来。
  - 把离线 CLI 改成 IPC / 窗口调用 —— 等于重新引入主进程耦合，违背零新增窗口、零额外网络的离线原则。

### D70 功能瘦身：移除正向习惯记忆（2026-12-12）

- **问题**：D55/D69 留下的 `habitMemory.js`（`HabitMemory` / `HabitObserver` / `buildHabitAnchor`）用「累计 ≥2 次才说一句」的方式给建议，实际与 `playbooks.json` 的卡组核心赢法高度重叠；同时 `【习惯】` 占用 1200 字预算的一个让位档位，收益低、维护面大（落盘、观察器、事件订阅、Prompt 注入四处都要跟着改）。
- **删除**：`src/core/habitMemory.js` 整文件；`main.js` 不再 require / 初始化 / 持有 `habitMemory` 与 `habitObserver`；`parserEvents` 不再订阅 `card:played`（该事件唯一消费者是习惯观察器），`discover:start` 只同步贴牌条，`game:end` / `game:create` 不再结算或重置习惯；`trackerPush` 不再喂观察器、不再传 `habitAnchor`；`aiCoach` 删除 `habitAnchor` 入参、`【习惯】` 注入与预算让位档位，保留攻略 → 推演 → 战斗线的原顺序。
- **持久化**：不再读写 `habit-memory.json`；用户旧文件留在原处不主动删除，应用不再加载。
- **测试收口**：删除第 28 节与 `index.js` 入口；21 节事件覆盖从 10 降到 9，去掉习惯桩与异常断言；23 节去掉习惯观察器与「三端同源」，保留教练/横幅同源；30 / 35 / 36 / 38 节去掉 `habitAnchor` 与 `【习惯】` 断言，保留 1200 预算与攻略让位测试。
- **验收**：`replay:test` 1~39 中 38 节全过（无 28 节，结尾 `reg.exe` 为已知噪声）；`smoke` PASS，`hotkey=registered`；`check:size` 163 文件全 ≤20,000B、豁免 0。已自动滚动归档 D68 至 `decisions-tracker-archive-10.md`。
- **被否**：
  - 保留 `HabitObserver` 只当「正反馈」不进 Prompt —— 仍要维护观察器、事件与落盘，且与攻略卡重叠的问题没解决。
  - 把习惯文案并进 `playbooks.json` —— 攻略是卡组级静态知识，习惯是玩家级统计，两者生命周期不同，合并会让攻略文件变成动态账本。
  - 保留 `【习惯】` 但排到预算最后 —— 预算档位本身就是维护成本，且实测固定规则已接近 1200，留档只会增加截断分支。
