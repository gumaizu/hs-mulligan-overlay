# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D56 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。本文保留 D52 摘要与 D57。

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

### D57 Prompt 提智：把已有的卡牌效果真正喂进去 + 拆掉模板复读（2026-12-11）

- **问题**：真机对局里模型按牌名瞎编效果（「皎洁月光」硬套「保命防横扫」）。查下来**不是模型不听话，是三处喂料断了**。
- **断点一 · 发现三选一完全没喂效果**：`enrichDiscoverCandidates` 的签名是 `{ cardIdIndex, entities, deck }`——**没有 `cardTextIndex`**。它取文本靠 `c.text || meta.text`，而 `c` 来自 `choice:start`（payload 只有 `{entityId, zonePos, zone, cardId, entityName, isQuest, isSideQuest}`）、`meta` 来自线上 dbf-map（`buildCardIdIndex` 只建 `{dbfId, cardId, name, cost, type, isDamage, isQuest}`）——**两者都没有 `text` 字段**。于是 `rawText` 永远是空串，全部落到 `buildSynthesizedEffect`，每个候选都渲染成「通用牌」。
- **断点二 · 场上随从没有效果**：`formatMinionTags` 只输出 `3/3 名字(词条)`，光环/亡语/回合结束触发这类「不在身材上的信息」全丢。
- **断点三 · 模板复读**：发现 Prompt 也走 `buildMacroContextLine`，三选一里同样塞「留意横扫」；示例还预置「拿寒冰箭保命，下回合就能解」。小模型照抄成结论。
- **修法**：
  - `enrichDiscoverCandidates` 接 `cardTextIndex`，`rawText` 优先取 `getCardEffectText(cardId, cardTextIndex)`；`coachController.onDiscoverStart` 同步传下去。
  - `MAX_EFFECT_CHARS` 30 → **60**。实测三选一 Prompt 只有 436/1000 字，30 字会把「战吼：获得一个临时的法力水晶。如果你在本牌在你手中时消耗过4点法力值…」砍成「…消耗过…」，模型只能把后半句编出来。
  - `formatMinionTags` 为我方/敌方场上随从补 **≤30 字**效果（复用同一份索引）。
  - 一张牌一行的格式化整块拆到 `cardLineFormat.js`，`aiCoach` re-export 保持旧引用可用。理由与 D52 同一条：它只随「模型看得懂什么」变化，与守门/预算/压缩阶梯的变更频率不同。拆分顺带把 `aiCoach.js` 从 20,569B 拉回 16,990B。
  - `NORMAL_PROMPT_BUDGET` 950 → **1200**。950 时常规局面已经 968 字，D55 的习惯锚点每次都被预算守卫丢掉；1200 容得下场上随从效果，仍远低于 1600 压缩阶梯。
  - 预警去重：发现侧 `buildMacroContextLine({ includeWarning: false })` 只留定位；出牌侧若 `buildKeyTurnWarning` 有值，大局观也闭嘴——**同一回合最多一处，优先留更具体的「防关键回合」**。
  - 发现侧 tone 示例改中性（「这张能补伤害 / 这张太卡手」）。
  - 两侧各加一条硬规则：「效果以牌面给出的为准；标了 `[效果未知]` 或没写效果的牌，只谈费用、身材和类型，严禁自己编效果」。
- **`[效果未知]` 的判据**：索引查不到且类型必然是法术/武器/地标/英雄 → 标注；随从可能是白板，**分不清「白板」与「新卡缺数据」，宁少标不误标**。
- **顺带确认的两件事**：本地索引覆盖率 **7,430 / 7,497**（99.1%），未命中的 67 张全是白板随从，属正确行为；费伍德树人 `CATA_131` 的索引文本正确，模型说「多一个临时水晶」**不是编的，是卡面原文**。
- **数据新鲜度（未解决）**：「皎洁月光」两份本地源都查不到（8,342 张里连「皎」字都没有），`.preview` dump 时间 2026-12-03。这类新卡现在显式标 `[效果未知]`，要真看懂需刷新兄弟仓库 dump。
- **测试第 `30` 节（11.7KB）**：发现候选命中真实文本、缺卡标未知、场上随从带 ≤30 字效果、发现侧无横扫且示例中性、出牌侧「横扫」只出现 1 次、1200 预算下锚点可注入、`includeWarning:false` 只留定位。
- **被否**：
  - 把 `cardTextIndex` 塞进 `cardIdIndex` —— 后者是线上 dbf-map 的投影，混进本地数据会让「线上/本地」两套来源分不清，且 dbf-map 每次刷新都会丢。
  - 场上随从也给 60 字效果 —— 7 只随从 × 60 字会把 Prompt 顶到 1600 触发压缩阶梯，反而把效果全砍掉。
  - 随从缺文本也标 `[效果未知]` —— 白板随从会被误标成「信息缺失」，模型反而不敢拍怪。
  - 发现侧保留预警、只改示例 —— 预警是最强的模板信号，光改示例治不了复读。
  - 出牌侧删掉 `buildOppWarning` 只留 `buildKeyTurnWarning` —— 前者能吃到 `oppKeyCards` 里确认的解牌，更准；后者是职业模板。两者都要，只是不许同时出现。
  - 把 `NORMAL_PROMPT_BUDGET` 直接提到 1600 —— 等于取消常规预算，压缩阶梯失去意义。
