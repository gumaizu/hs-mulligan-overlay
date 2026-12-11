# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D61 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。本文保留 D52 摘要、D62 与 D63。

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

正向稳健习惯记忆：四类正面命中 / 两本账分离 / 三道闸锚点 / Prompt 950 预算守卫 / 复盘卡「稳健亮点」——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。结论仍在生效。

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

### D62 本地 Firestone 抽到/发现胜率增益接入（2026-12-12）

- **问题**：Firestone 单卡统计（`抽到胜率(%)` / `抽到胜率增益(%)` / `发现胜率(%)` / `胜率增益(%)`）早已随 `mulligan_data.js` 落进 `state.dataClient.decks`，但 `playAdvisor` 一点不吃，`discoverCoach` 只读了发现胜率、把增益丢了。7B 于是只看牌面，不知道这张牌在本卡组抽到后到底赢不赢。
- **为什么不直接加权主分**：`curMana*3.0` 的节奏分与斩杀/解场分差远大于统计波动；把百分比直接塞进 `scoreComboItem` 会让「高胜率牌」压过明显该先做的解场或该守的 D60 技能末位闸。所以统计只做近分决策的 tie-break。
- **归一化**：`slotAdvisor.buildDeckCardStatsIndex(deck)` 从 `先后手留牌` 取单卡行，先/后手按 `抽到次数` 加权合并（缺一方取另一方），`CORE_` 前缀归一；合并后 `< 30` 次视为无统计。输出 `{ drawnGames, drawnWr, drawnImpact, mulliganWr, mulliganImpact }`。`rendererState` 按卡组对象身份缓存，100ms 推送不重算；零请求、零读盘。
- **有界 tie-break**：`cardStatsTieBreak` 把 `drawnImpact` 按 0.04/pp 换算并限幅到 `[-0.3, +0.4]`；`searchBestCombo` 只在 `|分差| <= 0.5` 时让统计说话，英雄技能直接不查表。斩杀、补刀、解场与 D60 末位兜底闸保持原样。
- **极简标签**：`|drawnImpact| >= 2.0%` 才在步骤与 `plan.plays[].statNote` 附 `+5.7%抽到` / `-3.2%抽到`（≤8 字）。它走 `tactical.steps` 进 Prompt 的【备选】，仍守 1200 字预算，超预算先丢攻略/习惯，姿态与 steps 规则不让位。
- **发现侧**：`lookupDeckDiscoverRate` 补读 `胜率增益(%)`，沿用 `slotAdvisor.DISCOVER_IMPACT_MIN_N = 300` 门槛；`enrichDiscoverCandidates` 把 `(发现57%)` 升级为 `(发现57% +2.3%)`，负号照实，60 字效果上限与 1000 字发现 Prompt 预算不变。
- **测试第 35 节**：先后手加权与 `CORE_` 归一、小样本过滤、限幅与近分选高增益、D60 末位闸/补刀不被统计破坏、高/低增益标签、发现正负增益与 200 次低样本、1200 预算守卫。
- **被否**：
  - 把 `drawnImpact` 直接乘系数加进 `scoreComboItem` —— 会越过斩杀/解场分差，属于「统计压过场面」，不可接受。
  - 让英雄技能也吃单卡统计 —— 技能没有 `抽到次数` 语义，且 D60 刚把普通技能压成兜底，不能开这个口。
  - 把整张统计表或 Top-N 列表塞进 Prompt —— 7B 会复读数字，1200 预算也会被吃光。
  - 在 `playAdvisor` 里直接读 `mulligan_data.js` —— 破坏 core 的依赖注入边界；数据已经在 `state.dataClient.decks`，上层透传即可。
  - 发现增益沿用 30 次门槛 —— 30 次的增益纯噪声；胜率可看 100 次，增益必须 300 次。

### D63 纯本地必杀线与最优随从交换（2026-12-12）

- **问题**：3B/7B 会把「3 场攻 + 寒冰箭」加错，也会把打不死的高攻随从当白吃推荐。D42 已有真斩杀搜索，但结果只在 `tactical` 里，没直接变成 Prompt 里的硬结论；随从交换仍让模型自己心算。
- **真值源不另起炉灶**：新建 `core/combatSolver.js`（零 Electron）。`detectLethal` 优先吃 `boardSnapshot.tactical.hasLethal/maxTotalDamage/lethalSteps`；没有 tactical 时把快照还原成 raw board 交给 `tacticalEngine.evaluateBoard`，复用 lethalSolver 的直伤表、法强、英雄技能与有界过墙 DFS。summary 限 45 字，`>= 敌方血甲` 才算，`差 1 血` 判否。
- **交换价值**：`suggestBestTrades` 只推本地能证明赚的：白吃（我方存活且击杀）、残血/低攻换高攻或嘲讽、活着破圣盾。目标攻击力照常反击；换不掉还白送一律不出。最多 2 条、总长 ≤55 字；已斩杀时直接返回空串，避免把模型带去多余解场。
- **Prompt 优先级**：`aiCoach` 在姿态行后注入 `【必杀线】...优先走斩杀路线，勿多余解场。`；否则注入 `【推荐交换】...`。1200 超线时先丢 `【卡组思路】` 与 `【习惯】`，再让战斗行，最后才走既有 1600/1800 压缩梯度；姿态与 steps 规则永不丢。
- **测试第 36 节**：3 场攻 + 寒冰箭（1 法强）斩 7 / 8 血判否、5 攻清墙 + 3 攻收脸、墙都没清掉不算、白吃、残血换 6/2 嘲讽、活着破盾、2/3 撞 5/5 与破盾白送均空、两条上限、必杀/交换双注入与两档预算守卫。
- **被否**：
  - 在 Prompt 里写「你自己算一下场攻和法术伤害」——正是本次要治的病。
  - `combatSolver` 自建第二套斩杀表 —— 会和 lethalSolver 漂移；复用 evaluateBoard 才只有一个真值源。
  - 简单把「全场攻 + 全场直伤」相加，不看攻击次数 —— 撞墙会消耗攻击次数，实测一张 5/2 撞完 2 血墙后不能再用同一张牌收脸；必须让有界过墙搜索算。
  - 推荐「先撞一下没换掉」的亏血交换 —— 模型会照做，白给节奏，宁可不提。
  - 已斩杀还塞推荐交换 —— 会诱导模型先解场，D63 的收益全丢。
