# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)。本文保留 D52 摘要、D64 与 D65。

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

### D64 出牌顺序铁律：过牌前置 / 爆牌闸 / 法强先手（2026-12-12）

- **问题**：7B 会先把随从/法术拍光再想过牌，或先打直伤后拍法强随从，白亏节奏与伤害。F62/战斗行虽给了结论，但本地备选方案 A/B 的动作顺序仍只按费用升序 + D60 技能末位，没有「先找牌 / 先铺增益」的硬规则。
- **改动集中单点**：只在 `playAdvisor.sortPlayActions` 扩展档位（三处调用共用，不新开排序处）：① D60 抽牌技能前置；② D64 过牌/发现前置（`handCount<10`）；③ D64 法强/减费源先于伤害法术；④ D60 普通技能末位；⑤ 同档费用升序。伤害法术用 sub 键在同档内后置一档半，仍在普通技能之前。
- **爆牌闸**：`handCount>=10` 时取消过牌前置，回落到普通档按费用走 —— 满手先打低费牌腾位，绝不为了「先过牌」再爆一张。handCount 从 `planTurnPlay` 经 `formatAltOption` 透传；挂任务分支按 `handCount-1` 计。
- **标记来源 = 白名单 + 现成 tag，不写泛正则**：`cardIdIndex`（dbf-map）只有 name/cost/type/isDamage/isQuest，**没有 text**（文本在独立 `cardTextIndex`，此处未引入）。过牌/发现只认四个已核实的确定中文名（奥术智慧 / 愤怒 / 滋养 / 远古雕文）；法强复用 `lethalActions.SPELL_POWER_BY_NAME`（导出它，零重复定义）+ 手牌实体 `spellPower>0` tag；减费只放符文秘银杖。新增必须先核实 text，禁止关键词猜。
- **范围克制**：只做排序标记 + 爆牌闸，**不动**攻击侧（`boardTrades` / `combatSolver.suggestBestTrades`），避免与 D63 战斗行打架；**不做**任务进度 / 克苏恩身材喂入 —— tagApplier 只有 QUEST/SIDEQUEST 布尔标记，无 QUEST_PROGRESS / 成长 tag，parserViews 只产 activeQuestCardIds，拿不到数字，按「拿不到就先不做」排除。
- **测试第 37 节**：未满前置、9 张仍未满、10 张取消前置且低费牌在前、法强/减费先于伤害法术、满手不改变法强先手、与 D60 技能末位/抽牌技能前置共存、planInputs 标记端到端透传（含满手分支）。
- **被否**：
  - 用 `/抽|发现|法强|减费/` 泛正则匹配卡名或文本 —— 会误伤「抽到后…」「法术伤害翻倍」这类描述，与斩杀同口径宁可漏不误报。
  - 让 `sortPlayActions` 自己读 `cardTextIndex` —— core 依赖注入边界被破坏；文本源没透传进来，白名单足够。
  - 复制一份法强卡表到 planInputs —— 与 lethalActions 漂移；改为导出同一张表。
  - 满手仍强行过牌前置 —— 会多爆一张，正是要治的病。
  - 顺手做「先 Buff 再攻击」—— 属攻击侧，与 D63 交换行冲突，留到实战验货后再定。

### D65 单回合局部推演（2026-12-12）

- **问题**：D63 给必杀线/交换结论，D64 给出牌顺序，但 3B/7B 仍要自己拼「出牌 + 攻击」的完整回合结局；常出现先打直伤后拍法强、该换怪却盲目走脸。需要一个本地算过的最优终局结论。
- **轻量引擎，不另起搜路**：新建 `core/turnSimulator.js`（零 Electron、零网络）。`simulateTurnLines` 从 `boardSnapshot` 克隆内存副本，对 3~5 条候选各跑一遍：扣法力 → 随从进场（含身材/嘲讽/法强）→ 直伤/AOE 结算 → 战斗阶段（trade 先过墙并换掉高攻残血怪 / face 走脸）。候选由 `simulateFromTactical` 从 `tactical.playSuggestion` 的 A/B/C 派生，不重新搜索组合，避免与 D63 战斗行、D64 排序打架。
- **复用优先**：直伤表与费用用 `lethalSolver.DIRECT_DAMAGE_BY_NAME`（导出项，零重复定义）；AOE 用 `aoeSpec.getAoeSpec(cardId)`；法强加成把**在场随从自带 sp 也计入**（快照 `me.spellPower` 只含英雄/光环，不含随从，曾导致横扫少算 2 点）；斩杀得 `LETHAL_SCORE=100000` 自然压倒一切，不自建第二套斩杀表。
- **评分阶梯**：敌方死亡 > 双方存活场面攻血差（嘲讽/高攻/法强加权）×12 > 压低敌方血线 ×1.5 > 法力利用率 ×4。交换会结算反击（攻方也可能阵亡），避免「白吃」过于乐观。
- **Prompt 注入**：`aiCoach.buildCoachPrompt` 新入参 `turnSim`（外部可预注入，缺省从 tactical 现算）。只在**没有【必杀线】**时注入一行 `【最优推演】…`（≤55 字、防御性截断）；位置在 combatLine 后、习惯/攻略前；1200 预算让位顺序 playbook → habit → simLine → combat → 姿态/steps 永不丢。实测固定规则文本 <1200，加分行丢完攻略即达标，推演通常保留。
- **测试第 38 节**：斩杀路线得分 ≥100000 压倒、法强横扫清 2 怪胜过来火球走脸、3/3 换 5/2 得分高于盲走脸、空/畸形候选不抛错、无 tactical 回退、Prompt 注入与必杀线让位、超预算先丢攻略且 steps/JSON schema 保留、超长摘要截断。
- **被否**：
  - 在 turnSimulator 里重写斩杀搜索 —— 与 lethalSolver 漂移；斩杀靠内存结算后敌方血甲≤0 自然触发。
  - 让推演替代 D63【必杀线】—— 能斩杀时 D63 已给硬结论，推演重复只会抢 Prompt 位置。
  - 泛化解析 `steps` 中文字符串当动作 —— 脆弱易错；改用结构化 `plan.plays`。
  - 满手/法力不足仍硬打 —— 法力不够的动作跳过，不判废整条路线。
  - 交换不结算反击 —— 3/3 撞 5/2 不该满血存活，否则交换分虚高误导模型。
