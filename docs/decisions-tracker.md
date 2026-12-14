# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)；**D77–D79 明细** → [`decisions-tracker-archive-13.md`](./docs/decisions-tracker-archive-13.md)；**D80–D82 明细** → [`decisions-tracker-archive-14.md`](./docs/decisions-tracker-archive-14.md)；**D83–D86 明细** → [`decisions-tracker-archive-15.md`](./docs/decisions-tracker-archive-15.md)。本文保留 **D87 全文 + 阈值台账**。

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

### D87 决胜档：云端自由规划 + 本地 PlanValidator + 报错重试 1 次（2026-12-13）

- **问题**：D83 的裁判只在本地生成的 A/B 里挑，仍然受启发式剪枝上限约束；D86 给了整局锚点与关键回合触发器，却还没有「关键回合跳出候选池」的通道。云端直接写步骤又会产生幻觉（打不出的牌、越墙打脸、格子上限），所以必须配一个本地硬校验器。
- **路由不动**：`criticalTrigger.js` 先守门——必杀 / 非我方回合 / 无可打手牌一律不进决胜档；`MODE_SHORT` 本地 0.0s 保持短路；普通分歧继续 D83 裁判。**只有「非短路 + 命中关键条件」才升级**。条件有两类：D86 `critical_triggers` 的自然语言映射（对手到 N 费、我方 ≤N 血、斩杀组件、清场预警），以及通用高危（有效血量 ≤12、对手残血且近似跨回合斩杀、5 费 ≥2 可打牌且有 A/B 分歧、3 随从面对清场威胁且有分歧）。看不懂的自定义触发器一律不猜。
- **自由规划协议**：`geminiClient.generateFreePlan` 用 `reasoning_effort:"low"`、单次 10s；`core/freePlan.js` 要求结构化 `{steps:[{kind:"play|attack|hero_power", name, entityId, target, useCoin, reason}], reason}`，Prompt 完整带入手牌实体 id、双方随从 id / 攻血 / 嘲讽 / 潜行 / 可攻次数、D85 台账、D86 锚点与前瞻。
- **本地校验**（`core/planValidator.js`）：按当前快照逐步仿真——手牌存在、同实体重复、费用（当前 cost 为准，`useCoin` 补 1 费）、随从 7 格、攻击次数、嘲讽越墙、潜行不可指向、刚下随从无冲锋不能打脸 / 无突袭不能打随从、英雄技能已用或费用不足。失败返回**精确中文原因**，如「第2步费用不足：剩余2费无法打出3费奥术智慧」，并整条判废，绝不把半成品步骤交给渲染层。
- **纠错重试**：只在校验失败且总预算仍有 ≥1.8s 时重发一次，Prompt 的【上次错误】原样带回中文原因；仍失败 / 超时 / 异常 / 令牌已变 → 返回 `false`，交回原 D83 路径兜底。客户端层不自动重试，两次请求合计 ≤12s。只有校验通过的步骤才进 `_cache` 并推 ready 状态，标 `freePlan:true` / `retried` / `criticalReasons`。
- **体积**：核心逻辑全在新文件（`criticalTrigger` / `planValidator` / `freePlan` / `freePlanCoach`）；`coachController.js` 只加 1 个 require 与 1 个 `maybeRunFreePlan` 分支，19,720B；`geminiClient.js` 只加一个薄方法。
- **测试**：53 节测触发器与 `PlanValidator`（合法多步 / 不存在 / 重复 / 超费 / 满格 / 嘲讽 / 潜行 / 新随从 / 硬币）；53b 节测 Prompt 完整性、JSON 解析、首次通过、纠错重试成功、重试仍失败 / 超时 / 异常降级、非关键零请求、迟到响应作废。全程 mock，零真实网络。
- **验收**：`replay:test` 56 节全过；`smoke` PASS；`check:size` 225 文件 0 豁免。
- **被否**：① 云端步骤直接进 UI——幻觉会推给玩家；② 失败后原 Prompt 原样重发——没有新信息，只是再烧一次额度；③ 让 D86 后台前瞻复用主客户端——单飞客户端会把在飞请求掐掉（D86 已踩过）。

## 阈值台账（改数值先看这里，别在业务分支里加特例）

- `tacticalPosture`：`MY_HP_DANGER=12` / `OPP_ATK_PRESSURE=6`（保命要 `敌场攻 ≥ 我场攻×2+5`）/ `TWO_TURN_LETHAL_RATIO=0.6` / `BURN_PER_MANA=1.6`；攻防定位 `BEATDOWN_ROLE_THRESHOLD=2`（差 10 血 / 5 场攻 / 3 手牌各 ±1）。`estimateBurn` 只认卡面写死的「造成 N 点伤害」与「冲锋」。
- `discoverScorer.WEIGHTS`：四档局势权重 + 多标签衰减 + 三条硬红线。
- `handRetention.LONG_HELD_TURNS=4`；`handReadAdvisor`：`CURVE_WINDOW=1` / `BIG_COST=6` / `ENGINE_MIN_COST=4` / `COMBO_MIN_HELD=2` / `MAX_ALERTS=2`。
- `lineComparator`：`MIN_FACE_DMG=3` / `MIN_BOARD_KILL=3` / `HOLD_HAND_SPENT=1` / `HOLD_MANA_LEFT=2` / `INTENT_DISTANCE=1` / `MAX_BLOCK_CHARS=92`。
- `turnOrderRules`：`HAND_ROOM=9` / `DANGER_HP=12` / `CORE_MIN_COST=6` / `PENALTY_CORE=18` / `PENALTY_COMBO=12` / `MAX_PENALTY=24` / `HERO_ONLY_PENALTY=12`。
- `weightLearner`：`CLAMP_LOW=0.65` / `CLAMP_HIGH=1.35` / `MIN_SAMPLES=12` / `HOLDOUT_RATIO=0.2` / `EPOCHS=240` / `LEARNING_RATE=0.35` / `L2=0.03`；`preferenceCollector`：胜 `1.0` / 败 `0.4`。
- `judgeMode`：`MAX_JUDGE_REASON=25` / `MAX_JUDGE_PROMPT=520`；`lineComparator.MAX_BLOCK_CHARS=120`。
- `coachProvider`：`CLOUD_TIMEOUT_MS=6000` / `DEFAULT_GEMINI_MODEL=gemini-4-hydrogen` / 密钥最短 16 字符；`coachResult` 闸门只在 `engine==="gemini"` 时按手牌费用复核。
- `tempoDiscipline`：`COIN_OPPORTUNITY_PENALTY=11` / `COIN_WASTE_PENALTY=35` / `BUFF_NO_TARGET_PENALTY=25` / `AURA_GAP_PENALTY=22` / `AURA_GAP_SLACK=2`。
- `oppCounterSim`：`MAX_COUNTER_PENALTY=90` / `LETHAL_RISK_BASE=70` / `TRADE_VALUE_RATE=4` / `AOE_PER_MINION=8` / `SINGLE_CORE_BASE=8` / `ALL_IN_MULTIPLIER=1.5` / `AOE_FEAR_HIGH=0.65` / `AOE_FEAR_BASE=0.25`；权重 `simCounterRisk` / `simAoeFear` 默认 1.0。
- `gamePlan`（D86）：`MAX_ANCHOR_CHARS=60` / `MAX_PLAN_CHARS=40` / `MAX_TRIGGERS=4` / `MAX_TRIGGER_CHARS=24`；`planCoach`：`MAX_MULLIGAN_PROMPT_CHARS=900` / `MAX_MULLIGAN_REASON_CHARS=14` / `MAX_LOOKAHEAD_PROMPT_CHARS=700`；`geminiClient`：`MULLIGAN_TIMEOUT_MS=8000` / `LOOKAHEAD_TIMEOUT_MS=6000`。
- `criticalTrigger`（D87）：`LOW_HP_TRIGGER=12`（=`constants.CRITICAL_HP`，与 `turnOrderRules.DANGER_HP` 同一处） / `NEAR_LETHAL_RATIO=0.6` / `BIG_TURN_MANA=5` / `BIG_TURN_PLAYABLE=2` / `CROWD_BOARD_COUNT=3` / `CROWD_AOE_MANA=5`。`freePlan`（D87）：`FREE_PLAN_TIMEOUT_MS=10000` / `FREE_PLAN_TOTAL_BUDGET_MS=18000` / `FREE_PLAN_MIN_RETRY_MS=1800` / `MAX_FREE_PROMPT_CHARS=2800` / `MAX_ACTIONS=6`；`planValidator`：`MAX_BOARD=7` / `DEFAULT_HERO_POWER_COST=2`；重试最多 1 次，推理深度 `low`。
- `cardLedger`（D85）：`MAX_DECK_NAMES=7` / `MAX_PLAYED_NAMES=5` / `MAX_NAME_CHARS=7` / `MAX_LINE_CHARS=95`；「已交牌」只认 `AOE` / `REMOVAL` / `FACE_DMG` / `SURVIVE` / `VALUE_CHAIN` 五标签，`isCreated` 一律排除。
- `tradeoffLine`：`MAX_TRADEOFF_CHARS=40`；`turnSimulator`：`LETHAL_SCORE=100000` / `MAX_LINES=5` / `MAX_SUMMARY_CHARS=55`。

### D79 已归档

高分段 AI 教练实战止血（同名牌实体化 / 封堵纯技能误推 / 空话拦截）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。
