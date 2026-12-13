# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)；**D77–D79 明细** → [`decisions-tracker-archive-13.md`](./docs/decisions-tracker-archive-13.md)；**D80–D81 明细** → [`decisions-tracker-archive-14.md`](./docs/decisions-tracker-archive-14.md)。本文保留 D82。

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
- `tempoDiscipline`：`COIN_OPPORTUNITY_PENALTY=11` / `COIN_WASTE_PENALTY=35` / `BUFF_NO_TARGET_PENALTY=25` / `AURA_GAP_PENALTY=22` / `AURA_GAP_SLACK=2`。
- `oppCounterSim`：`MAX_COUNTER_PENALTY=90` / `LETHAL_RISK_BASE=70` / `TRADE_VALUE_RATE=4` / `AOE_PER_MINION=8` / `SINGLE_CORE_BASE=8` / `ALL_IN_MULTIPLIER=1.5` / `AOE_FEAR_HIGH=0.65` / `AOE_FEAR_BASE=0.25`；权重 `simCounterRisk` / `simAoeFear` 默认 1.0。
- `tradeoffLine`：`MAX_TRADEOFF_CHARS=40`；`turnSimulator`：`LETHAL_SCORE=100000` / `MAX_LINES=5` / `MAX_SUMMARY_CHARS=55`。

### D79 已归档

高分段 AI 教练实战止血（同名牌实体化 / 封堵纯技能误推 / 空话拦截）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。

### D80 已归档

权重自学习飞轮 + 裁判模式 + 简单回合短路——全文见 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。结论仍在生效。

### D81 已归档

纯本地 2 层反推（反杀 / 白吃 / AOE 清场预期）——全文见 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。结论仍在生效。

### D82 跳费步骤不被吞 + 跳费机会成本 + 光环/Buff 窗口期断档（2026-12-13）

- **问题**：真机后手 1 费「幸运币 + 2 费优质随从」，教练只写「打出随从」不写硬币，玩家照着点根本打不出来；根因是 `planInputs` 把硬币当**费用来源**（`hasCoin` / `tempManaNames`）而不是一张牌，`playAdvisor.buildPlan` 只把 `useCoin` 当布尔标记，`plan.plays` 里没有硬币；`turnSimulator` 于是少 1 费，`fallbackSteps` 也只按 `plays` 渲染，整步被吞。
- **跳费显式化**：`buildPlan(plays, useCoin, tradeSteps, cardStats, tempManaName)` 在 `useCoin` 时把跳费牌 `unshift` 成 `plan.plays[0]`（`{name, cost:0, isTempMana:true}`）；`simulateFromTactical` 透传 `isTempMana`；`turnSettle.applyPlay` 命中跳费牌时 **真的 `state.mana += 1`** 再返回「跳费+1」，不再只扣 0 费。兜底步骤因此天然是 `01 打出 幸运币 → 02 打出 X`。
- **逐步行费硬校验**：`tempoDiscipline.validateManaSequence(plays, startMana)` 从当前法力起算，跳费牌先 +1、普通牌扣费；任何一步 `cost > mana` 返回 `over_budget`，费用缺失/非数字返回 `unknown_cost`。`turnSimulator` 在结算前对每条线跑一遍，非法线**整条跳过**（不再像以前那样由 `applyPlay` 静默跳过单步、留下半条假路线）。
- **未知费用**：`planInputs` 原本就 `cost === null` 直接 `continue`，本次把口径写死到校验器——手牌缺 `cost` 不入选、候选线缺 `cost` 判非法，绝不默认 0 费。
- **交币机会成本**：`coinOpportunityPenalty` 分三档——① 路线里出现跳费牌，但除加费牌与英雄技能外**没打出任何实质牌**（`激活→技能` / 纯空打加费牌）→ 铁律重罚 `COIN_WASTE_PENALTY=35`；② 换来站场随从或解场牌 → 免；③ 其余（交币只多打一张小牌）→ `COIN_OPPORTUNITY_PENALTY=11`。必杀线一律豁免。
- **「保留手牌空过」基线**：`simulateFromTactical` 发现计划里含跳费牌时，追加一条 `{hold:true, plays:[]}` 基线（`turnSimulator` 给空出牌路线算 0 分，但**不放进 `lines` 输出**）。这样「交激活只点技能」被 -35 扣成负分后必然输给「保留激活空过」，玩家看到的是空过而不是白交跳费。规划层本身也拒绝交币只点技能（`searchBestCombo.validCoinUse` 要求币后必须打出非技能牌）。
- **光环 / Buff 窗口期**：`auraWindowPenalty` 按「手牌能不能接上」判，不误伤纯跳费：
  - 牌名或牌面含「光环」：空场且手牌其余牌最低费 `minOtherCost > 当前法力 + 2` → `AURA_GAP_PENALTY=22`（开完接不上牌，窗口期白开）；场上有随从或本回合下了怪则免。
  - 依赖随从的 Buff（`使一个/所有随从获得…`、`+N/+N`，排除跳费/抽牌/发现/召唤）：空场且本回合不下怪 → `BUFF_NO_TARGET_PENALTY=25`。
- **接线**：`turnSimulator` 打分改为 `1 层分 − 保留 − 技能空过 − 交币 − 光环窗口`；为守住 20KB，把 `applyPlay` / `applyAttack` / `consumeHand` 整体拆进新模块 `turnSettle.js`（口径逐条不变）。
- **踩到的坑**：
  - `toPlanItem` 之前丢掉了 `type`，推演里「随从」根本不出场，`hasRealPayoff` 判不出站场；补 `type` 后硬币豁免才正确生效。
  - 测试夹具里硬币只有 `entityName` 没有 `name`，跳费识别失败；`isTempManaPlay` 补 `isCoinCard` 兜底，夹具也补 `name`。
  - 逐步行费一上线，39 节审计夹具（棋盘上的 `3/3` 没有 `cost`）与 45 节（8 费核心牌配 5 费法力）直接被判非法线——修夹具而不是放宽规则，同时给 `3/3` 一个合理费用以免被费用升序顶到首步。
- **测试**：新增 49 节（硬币显式 01/02 且随从真站场 / 光环断档重罚到负分且交币扣机会成本 / 有 2 费衔接不误伤 + Buff 空场重罚 / 逐步行费拦截超费与未知费用 / 缺省 cost 不进方案 / 交激活只点技能 -35 且保留空过胜出）。
- **验收**：`replay:test` 49 节全过；`smoke` PASS；`check:size` 199 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 在 `turnSimulator` 里给硬币「隐式 +1 费」而不进 `plays` —— 推演分数对了，但玩家看到的步骤仍然没有硬币，问题只是从分数搬到 UI。
  - 超费时只跳过该步保留其余 —— 那会产出「牌序看起来能打、实际打不出」的假路线，比不给建议更糟。
  - 光环一律重罚 —— 有随从站场或手牌能接上时开光环是对的，必须按窗口期判而不是按牌型判。
