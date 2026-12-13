# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)；**D77–D79 明细** → [`decisions-tracker-archive-13.md`](./docs/decisions-tracker-archive-13.md)。本文保留 D80。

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
- `judgeMode`：`MAX_JUDGE_REASON=25` / `MAX_JUDGE_PROMPT=520`。
- `tradeoffLine`：`MAX_TRADEOFF_CHARS=40`；`turnSimulator`：`LETHAL_SCORE=100000` / `MAX_LINES=5` / `MAX_SUMMARY_CHARS=55`。

### D79 已归档

高分段 AI 教练实战止血（同名牌实体化 / 封堵纯技能误推 / 空话拦截）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。

### D80 权重自学习飞轮 + 裁判模式（Judge-Model）+ 简单回合短路（2026-12-13）

- **问题**：D78/D79 之后教练的判断力够用，但三个结构性问题还在：① 手感常数散在 `turnSimulator` / `discoverScorer` 里，玩家实际怎么选完全没被记录，系统不会从对局里变强；② 简单回合（必杀 / 只有一条路 / 手里没牌）也要等一次 7B 推理，慢且纯属浪费；③ 复杂回合让 7B 重写 `steps`，它算错费、漏同名牌、写抽象空话的老毛病只能事后拦，拦不干净。
- **权重外置**：新增 `weightStore.js`（纯 Node）——按 `aggro / tempo / combo / control` + `default` 五桶存一份扁平权重，覆盖推演侧的 `simBoardDiff` / `simFacePressure` / `simManaEff` / 随从身材与法强嘲讽系数、保留惩罚 `retainCorePenalty` / `retainComboPenalty` / `retainMaxPenalty`，以及发现侧四档标签权重与 `discQuestBonus`；外加 5 个偏好系数 `prefFace` / `prefBoard` / `prefHold` / `prefMana` / `prefPresence`（默认 1.0 = 中性）。
  - **不进表**：斩杀置顶 `LETHAL_SCORE`、合法性校验（法力不够的动作跳过）、防爆牌红线、英雄技能空过惩罚——这些是铁律，学习器碰不到。
  - 读取口径：文件缺失 / JSON 损坏 / 字段不全 → 逐项回退默认（缺哪个补哪个，没给的分桶整体默认），所以没跑过学习器的机器与旧单测行为完全一致。
  - 写盘：`saveWeightsWithBackup` 先复制 `.bak` 再写新版本；`rollbackWeights` 只从 `.bak` 恢复，绝不删当前文件。
  - 接入：`turnSimulator` 打分拆到新模块 `turnScoring.js`（它自己也快 20KB 了），按 `opts.deckProfile.speed` 取桶；`discoverScorer` 把四档标签权重改成 `DISC_KEYS` 映射 + `buildTagWeights`，`slotAdvisor` 传 `deckProfile.speed`；`turnOrderRules` 的保留系数与 `prefHold` 相乘。
- **简单回合短路**：`judgeMode.shortCircuitReason` 三态——`tactical.hasLethal` / `lineComparator.alternative === null` / 手牌无牌可出，任一命中就 0 模型调用，直接发 `status:"ready"` + `fallbackSteps` 硬算具体线，带 `shortCircuit:true` 与 `shortReason`。
- **裁判模式**：有 Line A/B 实质分歧时切精简 Prompt（`buildJudgePrompt`）——只留【定位】【读牌】+ 对比块 + 一行局面，不喂手牌效果文本、不带负向禁令清单，整段 ≤520 字；输出协议压到 `{"pick":"A"|"B","reason":"25字内","tradeoff":"取舍：…"}`，schema 用 `JUDGE_JSON_SCHEMA`。**`steps` 100% 由 `buildFallbackSteps(turnSim, tactical, lineId)` 从选定路线（A 或 B）生成**，模型再也碰不到牌序。模型超时 / 格式异常 / 选中的线取不到步骤 → 无缝落回 Line A 兜底。
- **偏好采集**：`preferenceCollector.js`（纯 Node）——回合内 `recordTurn` 记候选线签名与归一化特征（`face` / `board` / `hold` / `mana` / `presence`，全部 0..1）；回合结束 `observeTurn` 用实际牌名多重集比对：命中 Line A 记「采纳」不产样本，命中别的线则生成 `winnerFeatures > loserFeatures` 样本；对局结束 `finishGame` 按胜负加权（胜 1.0 / 败 0.4）追加 JSONL。全程 try/catch，写盘失败静默。
- **学习器**：`weightLearner.js` 纯 JS Pairwise 逻辑回归——`sigmoid(w·(x_win − x_lose))`，梯度 `lr*(g*diff − l2*(w−default))`。三道护栏：① L2 回拉默认值；② 所有系数夹在默认值 `[0.65×, 1.35×]`；③ 确定性 8:2 留出，只有新权重在 20% 校验集上一致率**严格更高**且样本数 ≥12 才落盘，否则输出 `no_holdout_gain` / `not_enough_samples` 拒绝覆盖。CLI `npm run coach:learn` 支持 `--dry-run` / `--rollback` / `--dir`。
- **踩到的坑**：
  - `coachController` 加短路与裁判后直接 21.9KB 破线——把「短路 / 裁判 / 全量」三态派发整体拆进 `src/main/coachDispatch.js`，控制器回到 19.9KB；顺手把攻防定位与读牌计算（`buildCoachSignals`）也搬过去。
  - `turnSimulator` 也只剩 300B 余量，打分与量化拆成 `turnScoring.js` 才装得下权重读取。
  - 短路一上线，`18 / 18b / 44 / 46` 里那些「应请求 1 次」的控制器夹具全部变成 0 次——它们考的是触发与缓存，必须注入一份「留牌 vs 抢脸」的固定推演让分歧成立，而不是回退短路规则。
  - 裁判模式下 `buildBoardSignature` 缓存仍然按盘面算，同一盘面重复请求直接命中缓存，不会再跑一次裁判。
- **测试**：新增 47 节（权重缺失/损坏/缺字段回退 + 读写与 `.bak` 回滚 / 短路三态 0 调用 / 裁判只取 pick-reason-tradeoff 且 steps 复用 JS 牌名 / 偏好采集采纳与分歧 + 胜负 1.0-0.4 + JSONL 字段 / 学习器收敛与 `[0.65,1.35]` 限幅 + 无提升与样本不足两道拒绝）。
- **验收**：`replay:test` 47 节全过；`smoke` PASS；`check:size` 193 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 让学习器直接改 `simBoardDiff` 这类业务常数 —— 数值语义不同（有的是分/点，有的是乘数），混在一个梯度里必然学歪；改成只学 5 个无量纲偏好系数，再由它们乘到对应成份上。
  - 裁判模式仍让模型输出 `steps` 再校验 —— 那等于把 D79 的拦截重做一遍；直接不给它写步骤的机会最干净。
  - 短路条件加上「剩余法力为 0」 —— 0 费牌与英雄技能仍可行动，会误判成空过。
