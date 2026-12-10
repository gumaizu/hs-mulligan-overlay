# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)。本文保留 D45 及以后。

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

### D45 自主战术定调：四态 + 两回合叫杀 + 防关键回合（2026-12-11）

- **问题**：`inferTacticalRole` 只会给一句中文定位（保血解场/主动抢血/控场防返场），颗粒太粗——「血 10 但对面空场」和「血 28 但对面 15 场攻」都给「保血解场」；而且这条定位只在【大局观】里出现，7B 读到第 5 条规则时早忘了。更关键的是没有「我这两回合能不能收」这个概念：明明 10 场攻 + 手里火球够杀，模型还在换怪。
- **方案**：新增 `core/tacticalPosture.js`，本地把局面压成**四态**：`DEFEND 保命` / `TWO_TURN_LETHAL 叫杀` / `RACE 抢血` / `TEMPO 运营`。四态各自对应一句「这回合第一优先级」，放在出牌 Prompt 的 header 第 2 行（紧跟人设、先于所有 steps 规则）——7B 一次只记得住一句，位置比措辞重要。
- **两回合叫杀的口径**（用户选定「明面伤 + 下回合预估」）：本回合明面伤 ≥ 敌有效血 60%，且 `明面伤 + 下回合可补直伤 ≥ 敌有效血`。不建模对手回血/叠甲/嘲讽，因为那会让判定变成「猜」，而这只是定调不是斩杀结论——真斩杀仍归 `lethalSearch` 的 `found:true`。
- **优先级顺序踩过的坑**：第一版把「对面残血抢脸」放在「两回合叫杀」之前，导致 `10 场攻 + 火球 6 vs 16 血`（标准叫杀）被判成抢血。现在顺序是 **保命 → 叫杀 → 抢血 → 运营**，且抢血内部先判「对手反杀线」再判「对面残血」——已经叫杀的回合不能被「对面血少」抢走。
- **保命阈值改过一次**：原 `敌场攻 ≥ 我场攻 + 3` 会把 `8 vs 12` 这种还能换回来的场面判成保命，7B 于是整回合只解场不敢抢。改成 `≥ 我场攻×2 + 5`，只抓真正压不住的局。
- **`estimateBurn` 排序改过一次**：原按「便宜优先」装预算，4 费预算时先塞 2 费寒冰箭(3) 就塞不下 4 费火球(6)，算出 3 伤 → 漏叫杀。改成**伤害高的先装**：装不下两张时，宁可只算一张高伤。
- **防关键回合**：与 `coachContext.buildOppWarning` 分工——那条讲「具体某张解牌」（明牌在手的暴风雪），这条讲「这个职业这个费用段的固定回合」（法师 6 费必防烈焰风暴）。两者互补，都在 Prompt 里，但发现 Prompt 只留姿态（1000 字预算）。
- **测试**：`18i-tactical-posture.js` 九组。写测试时撞到三个既有实现口径，都记在这里免得下轮再踩：① `compactHero` 的 `Number(h.health) || 30` 会把 0 血兜成 30，验「对手已死」只能直接喂快照形态；② `snap.mana.oppMax` 为 0 时下回合法力回落到 `我方 max + 1`，测职业模板要显式设 `oppMax`；③ 常规 Prompt 的 950 字预算很紧，姿态文案每态必须压在 30 字内（初版 60+ 字把 Prompt 顶到 954）。
- **被否**：
  - 加手动切换姿态的按钮——用户明确要求「无手动切换」，且实战中切按钮本身就是分心；
  - 让 7B 自己判断姿态——多一轮推理、多一次请求，且四态判定是纯数值，本地算更稳；
  - 把姿态写进 `tacticalEngine`——那是数值引擎（场攻/斩杀/费用），姿态是「怎么用这些数值」的语义层，混进去会让 `evaluateBoard` 变成什么都管；
  - 两回合叫杀建模对手回血/嘲讽——变成猜，且与「定调不是结论」的定位冲突；
  - 姿态标签用「守势/竞速/节奏」等术语——字长会挤掉横幅里的预警文字，两字最省。
