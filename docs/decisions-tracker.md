# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)；**D77 / D78 明细** → [`decisions-tracker-archive-13.md`](./docs/decisions-tracker-archive-13.md)。本文保留 D79。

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

### D75 已归档

高分段 AI 教练地基（零手写卡组画像 / 攻防定位 / 跨职业发现打分）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

### D76 已归档

高分段 AI 教练读牌（对手手牌留存 / 长捏核心牌 / 组合技死捏预警）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

### D77 已归档

高分段 AI 教练双路线对比（意图四轴 / 量化差值 / 静默三态 / 强制取舍句三源收口）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。

### D78 已归档

高分段 AI 教练跨回合规划（核心组件保留权重 / 0 费跳费前置 / 信息牌前置）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。

## 阈值台账（改数值先看这里，别在业务分支里加特例）

- `tacticalPosture`：`MY_HP_DANGER=12` / `OPP_ATK_PRESSURE=6`（保命要 `敌场攻 ≥ 我场攻×2+5`）/ `TWO_TURN_LETHAL_RATIO=0.6` / `BURN_PER_MANA=1.6`；攻防定位 `BEATDOWN_ROLE_THRESHOLD=2`（差 10 血 / 5 场攻 / 3 手牌各 ±1）。`estimateBurn` 只认卡面写死的「造成 N 点伤害」与「冲锋」。
- `discoverScorer.WEIGHTS`：四档局势权重 + 多标签衰减 + 三条硬红线。
- `handRetention.LONG_HELD_TURNS=4`；`handReadAdvisor`：`CURVE_WINDOW=1` / `BIG_COST=6` / `ENGINE_MIN_COST=4` / `COMBO_MIN_HELD=2` / `MAX_ALERTS=2`。
- `lineComparator`：`MIN_FACE_DMG=3` / `MIN_BOARD_KILL=3` / `HOLD_HAND_SPENT=1` / `HOLD_MANA_LEFT=2` / `INTENT_DISTANCE=1` / `MAX_BLOCK_CHARS=92`。
- `turnOrderRules`：`HAND_ROOM=9` / `DANGER_HP=12` / `CORE_MIN_COST=6` / `PENALTY_CORE=18` / `PENALTY_COMBO=12` / `MAX_PENALTY=24` / `HERO_ONLY_PENALTY=12`。
- `tradeoffLine`：`MAX_TRADEOFF_CHARS=40`；`turnSimulator`：`LETHAL_SCORE=100000` / `MAX_LINES=5` / `MAX_SUMMARY_CHARS=55`。

### D79 实战止血：同名牌独立结算 / 封堵纯技能误推 / 抽象空话拦截（2026-12-12）

- **问题**：真机复盘里三件事一起把教练带沟里——① 手里两张同名牌在 Prompt 里各占一条，7B 把第二条当重复项忽略，推演侧又被组合搜索按「牌名+费用」去重，双愤怒 / 双横扫连打推不出来；② D78 的裸拍扣分把 4–5 费体系随从也算了进去，一扣就把「正常出牌」压到「只点英雄技能」之下；③ 模型失败时只回错误态，或输出「优先解场 / 稳住血线 / 合理分配费用」这类没有任何牌名的空话，玩家拿不到可执行步骤。
- **同名牌按实体**：`turnSimulator.cloneState` 给手牌副本带上 `entityId`（`c.id || c.entityId`），`consumeHand` 先按实体 ID 找那一张，找不到才退回牌名 / `cardId`；`simulateFromTactical` 把 `p.id` 透传成 `entityId`。上游 `playAdvisor.searchBestCombo` 的 `seenAtDepth` 与 `comboSignature` 从 `${cardId||name}:${cost}` 改成 `实体 id:费用`——那才是真正的去重源头，只改 `turnSimulator` 没用。Prompt 侧 `cardLineFormat.buildHandText` 按牌名分组，同名牌并成 `2费愤怒×2`：既省字数又让小模型看见数量。展示合并与推演分实体是两件事，互不干扰。
- **保留名单收紧**：`turnOrderRules.buildRetentionRules` 只把 `cost >= CORE_MIN_COST=6` 的 `topCards` 放进核心集合；1–5 费过渡怪即使被画像点名也不扣裸拍。低费核心若真该留，走 `playbooks.comboLocks` 的拆配合路径（D78 已有），不在这里叠加。
- **纯技能空过扣分**：新增纯函数 `heroOnlyPenalty(plays, boardSnapshot)`——仅当整条线都是 `type==="HP"`、且手牌里有 `0 < cost <= 当前法力` 的非技能牌时扣 `HERO_ONLY_PENALTY=12`；没牌可出时不罚，避免误伤被迫空过。放在 `turnOrderRules` 而不是 `turnSimulator`，后者已 19KB，塞不下。
- **具体性硬校验**：`coachResponseParser.hasConcreteStep(steps, boardSnapshot)` 在「有可出手牌或有可攻击随从」时要求 steps 至少命中一个真实牌名（手牌 / 我方场 / 敌方场），或写出带身材的具体交换（`解 3/2`）；全是抽象空话直接返回 `null` 判废。场面未知不拦，口径同空场反幻觉。
- **判废兜底**：新模块 `fallbackSteps.buildFallbackSteps(turnSim, tactical)` 把 Line A 的 `bestLine.plays` 翻成「打出 X」/「点英雄技能」，再从 `tactical.playSuggestion.steps` 补回带目标的交换命令。`coachController` 在模型 `offline`/`timeout`/`error`/`invalid_format` 且兜底步骤非空时，直接发 `status:"ready"`、`pick:"A"`、`fallback:true` 的具体线；只有连 Line A 都没有才保留原错误态。
- **Prompt 减负**：把两条最长的规则行压紧，同时补上「steps 每一步必须写出具体牌名或随从名，禁止『优先解场/稳住血线/合理分配费用』这类空话」。`【定位】`/`【读牌】`/`【备选对比】` 三块的**前缀与顺序不动**——它们是测试与 7B 的定位锚点，冗余从相邻指令行里削。
- **踩到的坑**：
  - `playAdvisor` 原 19,560B，改完只剩 440B；`turnSimulator` 加实体判定直接破 20,291B——所有新增判定都挪进 `turnOrderRules` / 新模块，别再往这两个文件塞。
  - `buildHandText` 只按牌名分组（展示口径），不能按 `cardId`：同一张牌的普通版与衍生版名字相同却可能费用不同，合并后再标 `×2` 会把费用差抹掉；真要区分就保留两条。
  - Prompt 一改长度，32 节的 1200 临界夹具与 36 节的战斗行夹具全部失准；修夹具而不是回退规则，但「steps 每条一句直白操作命令」「按牌面效果配合」「除非需要抽牌或补刀解场」这些协议关键词被测试钉死，必须原样保留。
  - 纯技能扣分不能只看 `plays.length===1`，双技能 / 技能+空动作都要覆盖：`every(type==="HP")` 才稳。
- **测试**：新增 46 节（两张愤怒逐张扣费打脸且 Prompt 标 ×2 + `planTurnPlay` 仍给两条 / ≤5 费不进核心名单且正常出牌压过纯技能 / 有牌时纯技能吃 12 分与无牌时不罚 / 空话判废与真实牌名放行 / 控制器判废后 ready + 具体牌名与交换目标）。
- **验收**：`replay:test` 46 节全过；`smoke` PASS（本机已有实例时 `hotkey=busy-nonfatal` 属正常）；`check:size` 185 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 把「只点技能」直接判废整条路线 —— 万一手里真一张都打不起那是唯一合法动作；改成只在有适费手牌时扣分。
  - 让模型自己在失败时补一句「我在做什么」—— 判废恰恰说明它输出不可信，本地硬算的比它编的更可执行。
  - 把同名牌在 Prompt 里拆成 `愤怒(1/2)` 加序号 —— 7B 对这种标注照样看成一张，不如直接写 `×2` 直观。
  - 为同名牌去重去改 D64 的 `sortPlayActions` —— 那个单点三处共用，风险远大于收益（D78 已否过一次）。
