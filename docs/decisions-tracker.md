# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。本文保留 D74–D75。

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

### D52 已归档

core 层最后两项体积债（`deviationReport` 纯函数 / `planInputs` 候选池）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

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
### D74 已归档

记牌窗「复盘最近对局」一键入口（`panel:audit-replay` / `replayAuditScan` / `auditView`）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

### D75 高分段 AI 教练地基：零手写卡组画像 / 攻防定位 / 跨职业发现打分（2026-12-12）

- **问题**：教练的宏观层一直是手写词表——速度靠 `inferDeckStyle` 猜卡组名，发现三选一只看「本卡组发现牌胜率」，跨职业牌一律 `无统计`。高分段对局里，同一张牌在不同局势下的价值差一个量级（4 费烈焰风暴在 10 血是救命牌、在 30 血对空场是废牌），静态胜率给不出这个结论。
- **方案**：新增三个纯 Node 模块，全部只吃本地数据：
  - `cardRoleTagger.js`：用 `cardTextIndex` 的文本 + 费用 + 类型实时打 7 个标签（`FACE_DMG` / `AOE` / `REMOVAL` / `SURVIVE` / `TAUNT` / `VALUE_CHAIN` / `CHEAP_SPELL`），支持多标签；「抉择」牌标 `chooseOne` 并拆分支。
  - `deckProfile.js`：卡组代码 + dbf 映射画曲线（缺代码退回 `先后手留牌`），按「≤2 费占比 / 平均费用 / 6+ 费占比 / 原型词」判 `aggro` / `tempo` / `combo` / `control`；Top 核心牌按「起手增益 > 高费终结 > 引擎」自动排。`playbooks.json` 的 `speed` / `coreCards` 只是可选覆盖层，没有也照跑。
  - `discoverScorer.js`：四档局势权重（危急防守 / 叫杀抢血 / 控场资源 / 均势过渡）+ 多标签衰减 `W1 + 0.35*W2 + min(5, 其余)` + 任务协同 +20 + 死亡威胁校验 + 手牌时效修正 + 三条硬红线。
- **攻防定位（Who's the Beatdown）**：`tacticalPosture.deriveBeatdown` 用速度矩阵（±2）+ 血量差 / 场面差 / 手牌差（各 ±1）定调 `aggressor` / `defender` / `even`，分差不到 ±2 一律均势；`buildBeatdownLine` 产出「【定位】我方进攻方，优先抢节奏施压」，由 `coachController` 算好、`aiCoach` 放在 Prompt 最顶部（人设之后、战术定调之前）。
- **发现打分口径**：
  - 危急防守 = 血 ≤12 / 对面场攻 ≥ 半血 / 对面 ≥3 随从 / 明面伤害（场攻 + 英雄技能）≥ 我方血甲；
  - 叫杀 = 对面 ≤15 血或我方进攻方；控场 = 我方防守方且场面安全；其余均势；
  - 死亡威胁下 `SURVIVE` 只对「回血/叠甲量 ≥ 距斩杀线缺口」或免疫/全冻保留权重，小回血连时效分也不给；
  - 时效只在「手牌缺适费牌」时给：当回合可用 +20、下回合适费 +15；危急/叫杀下当回合可用的 AOE/SURVIVE/TAUNT/FACE_DMG 例外 +35；
  - 卡手 `cost > nextMax+2` 扣 20（控场除外）；红线：直伤 ≥ 敌血且当回合可用 → 999「直伤斩杀」、手牌 ≥9 抽牌/多衍生 -30、对面空场纯解 -15。
- **为什么不用模型打分**：三选一只有 120ms 窗口，7B 单次延迟 4~6s；纯规则能在本地立刻给出可解释结论，模型只负责措辞与例外微调。规则错了能单测钉住，模型错了只能看运气。
- **踩到的坑**：
  - `estimateBurn` 的 `cardTextIndex` 取法只认 `{text}` 对象，而生产传的是 `Map<id, string>`，直伤估算一直静默为 0；D75 顺手兼容两种形态（旧测试桩不变）。
  - 「先后手留牌」是同一套牌的两个视角，直接相加会把 10 张牌算成 20 张；改成先手打底、后手只补缺。
  - 假保命牌会被「时效例外 +35」救回来：死亡威胁下先把 `SURVIVE` 权重归零还不够，时效加分也必须一起掐掉。
  - 空场纯 AOE 会被红线③扣 15，写权重测试时必须给对面留随从，否则测的是「空场惩罚」而不是权重排序。
  - 中文抽牌量词是「一张/两张」不是数字，`\d` 正则全部漏匹配；`抽\s*(?:\d+|[一二两三四五六七八九十])?\s*张牌` 才吃得住真实牌面。
- **测试**：新增 40（画像 / 速度 / 核心牌 / 攻防定位 / `estimateBurn` 兼容）、41（七标签 / 抉择分支 / 多标签）、42（四档局势 / 衰减 / 抉择单分支 / 任务协同 / 死亡威胁 / 时效 / 卡手 / 三条红线 / 跨职业 / 贴牌条 / Prompt 顶部注入）三节。
- **验收**：`replay:test` 42 节全过；`smoke` PASS；`check:size` 172 文件全 ≤20,000B、豁免 0。主卷按十进制口径先归档 D52 至 `archive-12`（14,808 → 11,453B），再写入本条。
- **被否**：
  - 给每个职业写一份发现权重表 —— 又回到手写卡表，新卡/新职业一进就过期；标签 + 局势权重与职业无关。
  - 用 LLM 给三选一打分 —— 120ms 窗口等不起，且同一手牌两次打分可能不一样，玩家没法信任。
  - 直接改 `发现牌胜率` 的排序 —— 静态胜率是「这张牌被选到时赢了多少」，与「现在这张牌能不能救命」不是一个问题，混在一起会把两个口径都弄脏。
  - 把攻防定位做成第二个 `tactical` 字段推给渲染层 —— 本轮只服务 Prompt；没有 UI 需求就不新增窗口状态（D73 的面板唯一入口不变）。
