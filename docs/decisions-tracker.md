# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)；**D77 明细** → [`decisions-tracker-archive-13.md`](./docs/decisions-tracker-archive-13.md)。本文保留 D78。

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

### D78 跨回合规划（B）：核心组件保留权重 + 0 费跳费前置 + 信息牌前置（2026-12-12）

- **问题**：D77 解决了「为什么不走另一条线」，但推演本身还在犯两类低级错：① 把 8 费终结牌 / 组合技组件当普通白板凑费裸拍，五回合后才发现赢点早就交了；② 出牌顺序倒着打——幸运币 / 激活 / 伺机待发排在它要喂的法术**之后**（D68 复盘扫出来的典型错题），信息牌也常被压到最后一手。
- **方案**：新建 `turnOrderRules.js`（纯 Node，9,0xxB），只给 `turnSimulator` 补两条规则，自己不算分、不结算：
  - **保留权重**：核心牌来自 `deckProfile.topCards`（D75 已含 `playbook.coreCards` 人工覆盖层），配合锁来自 `playbooks.json` 的 `comboLocks`（`buildDeckProfile` 原样带出）。裸拍核心牌扣 `PENALTY_CORE=18`，拆配合（锁里只交一半）扣 `PENALTY_COMBO=12`，多张命中取 `max` 不叠乘、上限 `MAX_PENALTY=24`。
  - **三种豁免**（任一命中即 0 分）：① 这条线打死对手（`lethal`，终结牌当然该交）；② 危急防守（`myHp ≤ DANGER_HP=12` 或被对方场攻直接压死）；③ 该牌是解场牌（`REMOVAL`/`AOE`）且本回合确实解掉了随从（`boardKill > 0`）。
  - **出牌顺序委托 D64**：不另写排序器，调 `playAdvisor.sortPlayActions`（过牌/发现前置、法强减费源在伤害法术之前、同档费用升序），本模块只补两件它没有的事——0 费跳费**强制拉到最前**（追加最前档），爆牌闸从 10 收紧到 `HAND_ROOM=9`。
  - 七标签 → D60/D64 标记的映射只做一次：`VALUE_CHAIN → isDrawOrDiscover`、0 费跳费 → `isSpellPowerOrDiscount`、`FACE_DMG → isDamage`、`type==="HP" → isHeroPower`。
- **接线**：`buildOrderContext` 整回合只算一次（手牌数 / 危急判定 / 核心牌与配合锁），所有路线共享；`coachController` 把 `ctx.deckProfile` 与 `ctx.cardTextIndex` 透传给 `simulateFromTactical`。缺 `deckProfile` 时规则表为空 → 不排序、不扣分，老单测与 `replayAuditor` 完全不受影响。
- **踩到的坑**：
  - `constants.normalizeCardId` 会剥掉 `CORE_` 前缀（`CORE_BIG → BIG`），测试夹具别用这个前缀，否则断言与存储值对不上；cardId 与牌名**都要进表**（日志里两种都可能只给一个）。
  - 手牌数**未知**不等于「未满」：`sortPlayActions` 把 `handCount=0` 当未满照样前置，所以 `orderPlays` 在 `ctx.handSize == null` 时干脆不声明 `isDrawOrDiscover`，宁可不排也不猜。
  - 费用未知的牌（`simulateFromTactical` 里的随从常常没 `cost`）会被「同档费用升序」顶到最前，把 39 节「路线分歧」的推荐首步从「奥术智慧」变成随从——排序副本里给未知费用填 `99` 兜底，只影响这一层。
  - 保留惩罚**不能**叠乘：一条线同时裸拍两张核心牌时仍只扣 24，否则一条本来正确的线会被压到空过之下。
- **测试**：新增 45 节（规则表 cardId/牌名双命中与 ≥2 张才算锁 / 裸拍扣分与上限 / 配合锁拆半 vs 全交 / 必杀与危急双豁免 / 0 费跳费最前且端到端路线硬币先行 / 信息牌 <9 前置与 ≥9、未知不前置 / 缺省降级）。
- **验收**：`replay:test` 45 节全过；`smoke` PASS；`check:size` 182 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 在 `sortPlayActions` 里直接加「0 费跳费」档 —— 那是 D60/D64 三处共用的单点，`planTurnPlay` / `formatAltOption` 都会跟着变，为一个只在推演里需要的前置去改共用排序，收益不抵风险；改成在本模块追加最前档。
  - 给核心牌做「手牌留存加权」而不是扣分 —— 留存已在 D76 的读牌侧（对手视角），自己这侧扣分更直接：分数一降，`lineComparator` 自然会挑出「留组件线」当备选。
  - 危急判定复用 `tacticalPosture` 的阈值 —— 那里是四态定调用的，口径比「这回合会不会死」宽；`turnOrderRules` 只认 `血线 ≤12` 与 `敌场攻 ≥ 我血线` 两条硬线。

## 阈值台账（改数值先看这里，别在业务分支里加特例）

- `tacticalPosture`：`MY_HP_DANGER=12` / `OPP_ATK_PRESSURE=6`（保命要 `敌场攻 ≥ 我场攻×2+5`）/ `TWO_TURN_LETHAL_RATIO=0.6` / `BURN_PER_MANA=1.6`；攻防定位 `BEATDOWN_ROLE_THRESHOLD=2`（差 10 血 / 5 场攻 / 3 手牌各 ±1）。`estimateBurn` 只认卡面写死的「造成 N 点伤害」与「冲锋」。
- `discoverScorer.WEIGHTS`：四档局势权重 + 多标签衰减 + 三条硬红线。
- `handRetention.LONG_HELD_TURNS=4`；`handReadAdvisor`：`CURVE_WINDOW=1` / `BIG_COST=6` / `ENGINE_MIN_COST=4` / `COMBO_MIN_HELD=2` / `MAX_ALERTS=2`。
- `lineComparator`：`MIN_FACE_DMG=3` / `MIN_BOARD_KILL=3` / `HOLD_HAND_SPENT=1` / `HOLD_MANA_LEFT=2` / `INTENT_DISTANCE=1` / `MAX_BLOCK_CHARS=92`。
- `turnOrderRules`：`HAND_ROOM=9` / `DANGER_HP=12` / `PENALTY_CORE=18` / `PENALTY_COMBO=12` / `MAX_PENALTY=24`。
- `tradeoffLine`：`MAX_TRADEOFF_CHARS=40`；`turnSimulator`：`LETHAL_SCORE=100000` / `MAX_LINES=5` / `MAX_SUMMARY_CHARS=55`。
