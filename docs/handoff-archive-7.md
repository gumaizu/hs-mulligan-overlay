HANDOFF 归档 7：教练红线明细（D75–D83）+ 三个唯一入口 + D84 收尾基线（2026-12-13）

> 承接 [`handoff-archive-6.md`](./handoff-archive-6.md)。本卷 2026-12-13 新建：`HANDOFF.md` 要写入
> D84 收尾基线与四个待定架构决策，按十进制口径（15KB 强制归档）先把 §3 的八条教练红线原文整段迁到这里，
> `HANDOFF.md` §3 只留一行指针。规则全部仍在生效，改教练链路前按编号回查。
> 同日 D85 收尾时 `HANDOFF.md` 15,129B 再破 15KB，又把「面板 / 战术 / 复盘」三个唯一入口整段迁入本卷 §附二。
> D86 收尾时再破一次，把 D84（云端发现降级）与 D85（台账口径）两条红线迁入 §附三。

## §附 教练红线明细（D75–D83，自 HANDOFF.md §3 迁入，原文）

**发现推荐只做「情境最该拿」，不改静态胜率**（D75）

- 推荐是独立字段（`recommend` / `recommendReason`），`发现牌胜率` 原样保留；两条口径混进同一个排序会把「选到赢多少」与「现在能不能救命」都弄脏。

**读牌宁可漏报，绝不误报**（D76）

- 没有 `turnsInHand >= 4` 的非衍生牌就完全静默（`alerts=[]`、`summaryLine=""`、Prompt 不留空行）；原型未识别时只给一句保守预警，**且不凭空开 `expectBoardThreat`**——认不出牌组就别假装知道对面在攒什么。
- 留存表每帧按「当前 HAND 集合」重建，不订阅事件，杜绝幽灵条目。

**备选线不硬凑、取舍句不许空**（D77）

- 必杀回合 / 主推线打死对手 / 所有路线只是「同一套牌换个顺序」时，`alternative` 必须是 `null`、`promptBlock` 必须是空串（Prompt 零字数）。
- 反过来，一旦给出 `alternative`，教练卡就必须有一行 `取舍：不选…，因为…`——模型漏写由 `lineComparator.buildFallbackTradeoff` 补齐，绝不允许「有两条线却不说为什么不选」。
- 取舍句拒收模板占位与术语（评分 / 权重 / 路径），理由必须落到血线 / 场攻 / 手牌 / 对手可能返场。

**保留惩罚只做「非必杀 + 非危急」那一档**（D78）

- 血线 `≤12` 或被对方场攻压死时 `urgent` 直接归零，必杀线与「真解掉了随从的解场牌」同样豁免——教练宁可少扣，也不能在要命的时候劝人留牌。
- 顺序侧只允许加两件事（0 费跳费最前、信息牌 <9 前置），别再往 `turnOrderRules` 里塞第二套排序。

**实战止血红线**（D79）

- 核心保留惩罚只打 `cost>=6` 或配合锁，中低费体系牌一律不扣；有适费手牌时「只点英雄技能」必须判负。
- 模型失败兜底必须是**具体牌名 + 交换目标**的具体线，禁止退回「优先解场 / 稳住血线 / 合理分配费用」这类空话；同名牌按实体逐张结算，Prompt 写 `牌名×N`。

**2 层反推只罚「预期损失」，不猜具体牌**（D81）

- `lethalRisk` 是铁律（被反杀必重罚），不吃 `simCounterRisk` / `simAoeFear`；群解按费用档虚拟估算，不做「他手里一定有横扫」的断言；没有 `oppContext` 时全部 0 惩罚，旧行为不变。

**跳费不许隐式加费、不许默认 0 费**（D82）

- 跳费牌必须在 `plays` 里显式成一步；未知 `cost` 按不可打出处理，整条线直接判非法，不靠 `applyPlay` 静默跳过；交币只为刷满法力利用率要扣机会成本。

**密钥绝不入库、绝不打印；云端只出主意不出手**（D83）

- `.env*` 已进 `.gitignore`，日志统一过 `redactSecret`，空 Key / 中文占位符一律当没配。
- 必杀与唯一解仍本地秒出，云端方案必过 D82 行费闸门，超费拦回 Top-1——宁可少一条建议，也不给打不出来的线。

## §附 决策全文入口

- D75 / D76 → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)
- D77 / D78 / D79 → [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)
- D80 / D81 / D82 → [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)
- D83 → [`decisions-tracker-archive-15.md`](./decisions-tracker-archive-15.md)
- D84（当前卷）→ [`decisions-tracker.md`](./decisions-tracker.md)

## §附 三个「唯一入口」红线（自 HANDOFF.md §3 迁入，2026-12-13）

> D85 收尾时 `HANDOFF.md` 15,129B 破 15KB，按十进制口径把这三条整段迁入；§3 只留一行指针。

**面板唯一入口（D73）**：主悬浮窗已删，**不要再建第二个窗口**。战绩 / 设置 / 卡组只在我方记牌窗，视图切换**只切 `hidden`**——牌库列表与 AI 教练卡必须留在 DOM，切回来不许重渲染丢状态。IPC 一律 `panel:*`，推送 `panel:state` / `panel:view` / `coach:state` / `tactical:state` / `tracker:state`；`overlay:*` 与 `windowManager.send()` 已不存在。

**战术展示唯一入口（D71）**：主窗不再有横幅（无 `#tacticalBar` / `#tacticalStepsBox` / `#miniTacticalBadge` / `#aiCoachBtn`）。`tactical` 只经 `sendTrackerSide("player", "tactical:state")` 发往玩家记牌窗，`buildPanelState()` 不许带 `tactical`。

**复盘唯一入口（D69/D70/D74）**：局内无偏差统计 / 局后 AI 复盘卡 / 习惯提示；错题走离线 `npm run audit:replay` 或记牌窗「复盘最近对局」。渲染层不读盘、不调 Ollama / Gemini。

## §附 云端发现降级（D84）与台账口径（D85）（自 HANDOFF.md §3 迁入，2026-12-13）

> D86 收尾时 `HANDOFF.md` 破 15KB，两条整段迁入；§3 只留一行指针。

**云端发现失败必须降级**（D84）：超时 / 判废回落本地 7B；`cancelInFlight()` 只取消**本次实际使用的客户端**（`ctrl._discoverClient`），换通道时额外取消旧客户端，不许卡 `loading`。

**台账不另算一套口径**（D85）：牌库剩余量只认 `buildPlayerCards`，对手已出只认 `buildOpponentPlayedCards`，`cardLedger` 只做我方已出牌状态机；`displayTurn` 倒退（回溯）必须 `reset()`；衍生牌不进「已交」；没有卡牌文本索引就整行省略，绝不把二十张牌糊上去。

## §附 D85 基线摘要与 D87 决胜档红线（自 HANDOFF.md 迁入）

**D85 基线摘要**：对局台账已进 Prompt（`core/cardLedger.js` 记我方已出牌，按 `entityId` 的 zone 迁移做增量状态机），牌库剩余量仍吃 `buildPlayerCards`、对手已出仍吃 `buildOpponentPlayedCards`；出牌与发现两条 Prompt 各多两行 `【牌库】` / `【已交】`，合计 ≤190 字，无数据 / 无词库 / 无初始卡组一律降级或整行省略。

**D87 决胜档红线**：必杀 / 本地短路回合永不升决胜档；简单回合与 D83 普通分歧路由不变。云端自由规划步骤必须过 `PlanValidator` 全部仿真校验（手牌实体、重复、费用含硬币、7 格、嘲讽 / 潜行 / 新随从冲锋突袭、英雄技能），失败带精确中文原因重试最多 1 次，总预算 ≤12s；仍失败 / 超时 / 令牌已变一律静默交回 D83 本地兜底，绝不把非法步骤推给玩家。核心逻辑全在新文件，`coachController.js` 与 `main.js` 只留极简接线。

## §附 高分段路线图 D85 → D87（自 HANDOFF.md §2.2 迁入，2026-12-18）

> 收口时 `HANDOFF.md` 15,068B 破 15KB，按十进制口径整段迁入；§2 只留一行指针。

- **D85 已闭环**：对局台账（剩余牌库 / 双方已交牌）进 Prompt。
- **D86 已闭环**：起手留牌 + `game_plan_anchor` + `critical_triggers` + 简单回合后台前瞻。
- **D87 已闭环**：关键回合切「云端自由规划 + 本地 `PlanValidator` 校验」，带报错重试 1 次，超时 / 烧绳降级本地硬算。触发器（D86 已落）就是「哪些回合算关键」的判据。
