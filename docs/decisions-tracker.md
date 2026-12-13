# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)；**D77–D79 明细** → [`decisions-tracker-archive-13.md`](./docs/decisions-tracker-archive-13.md)；**D80 明细** → [`decisions-tracker-archive-14.md`](./docs/decisions-tracker-archive-14.md)。本文保留 D81。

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
- `weightLearner`：`CLAMP_LOW=0.65` / `CLAMP_HIGH=1.35` / `MIN_SAMPLES=12` / `HOLDOUT_RATIO=0.2` / `EPOCHS=240` / `LEARNING_RATE=0.35` / `L2=0.03`；`preferenceCollector`：胜 `1.0` / 败 `0.4`。
- `judgeMode`：`MAX_JUDGE_REASON=25` / `MAX_JUDGE_PROMPT=520`；`lineComparator.MAX_BLOCK_CHARS=120`。
- `oppCounterSim`：`MAX_COUNTER_PENALTY=90` / `LETHAL_RISK_BASE=70` / `TRADE_VALUE_RATE=4` / `AOE_PER_MINION=8` / `SINGLE_CORE_BASE=8` / `ALL_IN_MULTIPLIER=1.5` / `AOE_FEAR_HIGH=0.65` / `AOE_FEAR_BASE=0.25`；权重 `simCounterRisk` / `simAoeFear` 默认 1.0。
- `tradeoffLine`：`MAX_TRADEOFF_CHARS=40`；`turnSimulator`：`LETHAL_SCORE=100000` / `MAX_LINES=5` / `MAX_SUMMARY_CHARS=55`。

### D79 已归档

高分段 AI 教练实战止血（同名牌实体化 / 封堵纯技能误推 / 空话拦截）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。

### D80 已归档

权重自学习飞轮 + 裁判模式 + 简单回合短路——全文见 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。结论仍在生效。

### D81 纯本地 2 层反推（Expected Minimax）：反杀 / 白吃 / AOE 清场预期（2026-12-13）

- **问题**：1 层推演只看「我打完这回合场面多好」，于是「贪脸不留墙」「铺满打空手牌」这类线永远虚高——对手下回合一个反杀或一张群解，前面攒的优势一次性清零。真机复盘里最典型的两类错就是「明明会被反杀还在抢脸」和「铺满被 7 费群解」。
- **方案**：新增 `oppCounterSim.js`（纯 Node）。对 1 层去重后的 **Top-5** 路线，用「我方走完这条线之后的盘面 + 对手下回合法力 / 手牌数 / 原型速度 / D76 群解预警」再算一层预期损失：
  - **反手 A 被反杀**：对手存活随从视为下回合全动（`rem=1`），叠加直伤缓冲（快攻每张 2 点、combo 1.5、其余 1，快攻再 +2，上限 9）；嘲讽血量按「吸收多少伤害」抵扣，穿透后 ≥ 我方剩余血量即判 `lethalRisk = 70 + 溢出`。这是**铁律**，不乘任何可学习系数。
  - **反手 A2 白吃交换**：对手怪能吃我方怪且自身存活（`foe.atk >= my.hp && foe.hp > my.atk`）时，按被吃随从的场面价值（攻 + 半血）折算 `tradeLoss`。
  - **反手 B 群解**：`oppNextMana >= 4 && oppHandCount >= 2` 时按费用档虚拟群解（4–5 费打 2 / 6–7 费打 3 / 8 费+打 4），被清随从数 ×8 + 场面价值，再乘风险系数：`expectAoeThreat` 或对手 control/combo → 0.65，其余 0.25；我方 ≥3 只且手牌 ≤1（打空）再 ×1.5，让「留牌防清场」反超「无脑铺满」。
  - **反手 C 单核**：只剩一只 ≥5 攻随从且对面有费有牌时，按原型给 8 分左右的单解折损。
  - 总惩罚封顶 90，避免一条线被扣穿。
- **输出与接线**：`{ counterPenalty, lethalRisk, aoeLoss, tradeLoss, counterRiskTag }`（标签 15 字内，如「下回合有被反杀风险」「7费易吃群解」）。`turnSimulator` 对 Top-5 计算后 **最终分 = 1 层分 − 惩罚** 并重排，路线对象多带 `baseScore` / `counterPenalty` / `counterRiskTag` / `lethalRisk` / `aoeLoss` / `tradeLoss`。
- **权重与限幅**：`simCounterRisk` / `simAoeFear` 进 `weightStore`（各桶默认 1.0），并在 `weightLearner.clampWeights` 的 `GUARDED_KEYS` 里一起夹到 `[0.65×, 1.35×]`；它们不参与梯度（没有对应特征维），只受保护。`lethalRisk` 完全不进表。
- **透传**：`lineComparator` 的 `decorate` 带出 `counterRiskTag`，`describeLine` 在路线后追加 `（标签）`，`MAX_BLOCK_CHARS` 92 → 120 给标签留位（裁判 Prompt 仍有 520 字总闸）。7B 裁判因此能直接写「取舍：不选抢脸，因为下回合会被反杀」。
- **安全降级**：`opts.oppContext` 缺省时整条链路 0 惩罚、标签空串——老单测与 `replayAuditor` 行为不变。
- **踩到的坑**：
  - `turnSimulator` 已 18KB，2 层反推必须独立成模块；路线要带 `postBoard` 才能算，所以 `lineMetrics` 之外又补了存活随从明细（`aliveOf`）。
  - 反推必须排在**去重之后**的 Top-K 上，否则同一套牌换个顺序会重复扣分、把正确线压死。
  - AOE 折算系数初版 6 分/只时，铺满线仍能靠 1 层分优势赢；调到 8 分/只 + 打空 ×1.5 才真正翻盘（手感值，台账可查）。
  - 必杀线要在 `simulateOppCounter` 入口直接返回零，不能靠「对手血量为 0 所以算不出」这种隐式路径。
- **测试**：新增 48 节（反杀重罚翻盘架墙线 + 嘲讽抵扣 / 7 费群解预警压低铺满线且高警戒权重大于基础 / 必杀线 0 惩罚 / 标签透传对比块与裁判 Prompt 且守字数 / 缺省上下文 0 惩罚 / 两个折算系数限幅）。
- **验收**：`replay:test` 48 节全过；`smoke` PASS；`check:size` 196 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 让 2 层反推跑满所有路线 —— 候选 × 收尾策略本来就有 10 条，全跑一遍收益极低；Top-5 足够覆盖「贪脸 / 铺满 / 留牌」三类分歧。
  - 把 `lethalRisk` 也乘学习系数 —— 被反杀是硬输，不该因为「这版本偏进攻」就被学轻。
  - 直接读对手手牌真实内容 —— 日志里对手手牌是未知的，只能按「有牌 + 原型」估爆发，越界就是编数据。
