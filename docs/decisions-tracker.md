# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。本文保留 D52 摘要与 D58。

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

### D58 卡牌文本三源与清洗：让衍生牌拿得到效果、让官方文本压过旧 payload（2026-12-11）

- **问题**：D57 修好喂料后，真机仍会把「皎洁月光」当保命牌。查下去是**数据源**的两个洞。
- **洞一 · 只读 collectible**：`cards.latest.json` 是 `cards.collectible.json` 的副本（8,342 张），而「皎洁月光」是 `TLC_100t12/t22/t32` 三张**非 collectible 衍生牌**（0 费法术，set `THE_LOST_CITY`，效果「你的下一个法术拥有法术伤害+1/+2/+4」），根本不在里面。查不到就标 `[效果未知]`，模型于是自由发挥。全量 `cards.json`（36,803 张）里才有它。
- **洞二 · 旧 payload 压过官方**：`card_texts.js`（627 张，12-01 抓的）被当主源，`.preview` 只补缺，官方已改写的 105 张卡仍用旧文本；旧 payload 还自带 `&` 软换行与 `~GAMEPLAY ASPROXY <SET> <ID>` 内部占位——实测 97 条 `&` / 3 条 `~GAMEPLAY` 真的进了索引。
- **修法一 · 三源优先级**：`cardTextIndex` 改为 `cards.all.json`（官方全量）→ `cards.latest.json`（collectible，老仓库回退）→ `card_texts.js`（只补前两源都缺的）。数据文件用 `curl` 直接下载覆盖，**不改爬虫代码、不提交爬虫仓库**。
- **修法二 · 印刷值仍只取 collectible**：`baseStats` 是给「5/6(原3/4)」差量用的。全量在时用 `collectible === true` 从同一份 rows 里筛（实测与 `cards.collectible.json` 逐 id 相同，8,342 = 8,342，差 0 条），省掉 3.47MB 二次解析；筛不出来才回退读 `cards.latest.json`。36,803 条全建一遍既慢，又会用衍生牌数值顶掉真卡。
- **修法三 · 清洗**：`stripCardText` 补 `&`（直接删，中文不需要空格）与 `~GAMEPLAY\b[\sA-Za-z0-9_-]*`（只删这段 ASCII 尾巴，`造成1~2点伤害` 这种区间不受影响）。顺带去掉末尾一次冗余的 `\s+` 归一——`stripCardText` 已经归一过，再走 `trimEllipsis` 是白跑。
- **结果**：索引 6,652 → **30,695**（旧键一个没丢）；清洗后残留 `&` / `~GAMEPLAY` 均为 **0**；文本真正变了的只有 **17** 张——`&` 一清，另外 95 张就和官方一致了。`EDR_001` 从错的「战吼：随机获取一张梦境牌」变成「战吼：随机将2张法师法术牌置入你的手牌」；`JAIL_504t` / `BE_013t3` 旧文本里拼接重复的变体（「…造成5点伤害。0…造成20点伤害」）也没了。皎洁月光三张全部命中真实效果。
- **代价**：启动 91ms → **~195ms**（10.27MB `JSON.parse` 占 130ms，31,617 条清洗 ~60ms），这一段在窗口创建前同步跑。要再降只有两条路：挪到窗口之后异步加载，或按 mtime 缓存一份瘦索引到 userData——都会引入新的失效/竞态面，本轮不做，先记账。
- **测试第 `31` 节（9.1KB）**：`&` / `~GAMEPLAY` 清洗且 `1~2点伤害` 不误伤、全量压子集压旧 payload、缺 all 回退 latest、官方两源全缺才用旧 payload、全量表按 `collectible` 筛印刷值、皎洁月光三张命中真实效果且手牌行不再标未知（空索引反向对照仍标未知）。
- **被否**：
  - 把 `cards.json` 改名覆盖 `cards.latest.json` —— 兄弟仓库的 `/discover` 与卡牌弹窗按 8,342 张的 collectible 结构消费，换全量表会把它们喂进一堆衍生牌；新增 `cards.all.json` 才互不影响。
  - 全量当唯一源、删掉 collectible 分支 —— 老仓库没有 `cards.all.json`，删了就退化成空索引。
  - 印刷值也从全量表建 —— 36,803 个对象常驻，且衍生牌数值可能顶掉真卡（拼装组件的印刷值不是它自己的）。
  - `&` 换成空格 —— 中文里会变成「亡语： 召唤」，多一个空格既难看又占 Prompt 预算。
  - 用 `~[^。]*` 整段删 `~` 之后的内容 —— 会把「造成1~2点伤害」这类区间砍掉半句。
  - 加磁盘瘦索引缓存（mtime 校验）—— 能让稳态启动回到 30ms，但要处理失效、半写、userData 清理三件事，收益只有 100ms，先不做。
