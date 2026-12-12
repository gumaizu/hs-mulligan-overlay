# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。本文保留 D77。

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

### D77 双路线对比与强制取舍理由（2026-12-12）

- **问题**：D65 的推演只回「最优那条」，玩家看到的是结论、不是判断过程。高分段真正难的不是「打哪张」，而是「为什么不走另一条」——尤其解场还是抢脸、全交还是留牌这两种取舍，走错了整局就歪了。7B 又只会复述主推线，从不解释被放弃的那条。
- **方案**：新增 `lineComparator.js`（纯 Node），复用 `turnSimulator` 的候选与评分，不重跑结算：
  - `turnSimulator` 侧只加两个能力：`lines` 数组（全部已结算路线按分降序，带 `metrics` 快照）与 `lineMetrics`（血线 / 场攻 / 随从数 / 剩余手牌与法力）；`applyPlay` 顺手把手牌副本扣一张，否则「留了几张牌」永远算不出来。
  - **意图四轴**：`board` 解场控场（解掉 ≥3 点敌方场攻）> `face` 抢脸压血（打到 ≥3 点脸且多于清场）> `hold` 留牌防返场（花 ≤1 张且留 ≥2 费）> `tempo` 全交节奏（都不极端）。轴不同即视为「战术意图明显不同」。
  - **备选筛选**：先按轴挑（保证 `解场 ↔ 抢脸`、`全交 ↔ 留牌` 这类真分歧），挑不到才退到量化差值（脸伤/4、清场/2、留牌/2、站场/2 取最大，≥1 才算实质分歧）。同签名（收尾策略 + 牌名多重集）先去重，所以「同一套牌换个顺序」不会被当成备选。
  - **静默三态**：`tactical.hasLethal`、主推线自己把对面打死、所有路线无实质分歧——任一成立即 `alternative = null`、`promptBlock = ""`，Prompt 一个字都不多。
- **注入与强制取舍**：`【备选对比】` 块紧跟 `【定位】`（D75）与 `【读牌】`（D76）之后，格式是 `A=解场控场(横扫+换场)：敌场攻0、敌血22、留牌2；B=抢脸压血(...)：…。差：A 少留 4 点敌方场攻、B 多打 6 点脸。`（≤92 字）。有备选时才追加一条约束：`steps` 之后必须给 `tradeoff` 字段，写「取舍：不选[备选线]，因为[具体理由]」，40 字内、平实人话。
- **取舍句三源收口**（`tradeoffLine.js`）：模型可能写在 `tradeoff` 字段、也可能混进 `steps` 某一条或 `reason` 里——统一抽取并从原处删掉（steps 只放操作命令）；模板占位（`不选[备选线]，因为[理由]`）与带术语（评分/权重/路径）的一律拒收。模型彻底漏写时，`coachController` 用 `lineComparator.buildFallbackTradeoff` 的纯规则句补齐，保证每个有备选线的回合都有理由可看。
- **兜底理由的优先级**（都不写评分）：备选是抢脸且主推真解了场 → 「对面还有 N 点场攻没解，先清场更稳」；备选是留牌且主推多花牌 → 「少打 N 张场面就压不住」；备选是解场而主推打了更多脸 → 「多打 N 点脸不如先把场站住」；其次读牌判定对面可能返场、我方是防守方；最后才是通用句。
- **顺手拆文件**：`aiCoach.js` 已 19,284B，塞不下取舍解析——把 `parseCoachResponse` / `planCostWithinBudget` / `COACH_PICKS` 整体搬进 `coachResponseParser.js`（口径逐条不变），`aiCoach` 只 re-export，旧引用与测试一行不用改；搬完 15,628B，再加 D77 的 schema 字段与两条注入仍有充足余量。
- **踩到的坑**：
  - 敌方场攻**不能**复用 `tacticalPosture.boardAttack`——那里按 `rem`（还能攻击几次）算，对手随从在我方回合 `rem` 恒为 0，会把威胁算成 0；对比器另写 `boardAtkOf` 只认身材。
  - `simulateFromTactical` 会给每条候选 × 两种收尾策略各跑一次，同一条线出现 4 次；不去重就会把「自己」当备选。
  - 推演只跑一次：`coachController` 先算 `turnSim` 再同时喂给 `【最优推演】` 与 `【备选对比】`，两处各算一遍会出现「推演说 A、对比说 B」。
- **测试**：新增 44 节（解场 vs 抢脸意图与差值 / 交资源 vs 留牌手牌差 / 必杀与唯一出牌静默 / Prompt 顺序与单路线零字数 / 取舍三源抽取与占位术语拒收 / 控制器兜底与模型原话优先 / 卡片独立一行）。
- **验收**：`replay:test` 44 节全过；`smoke` PASS；`check:size` 180 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 让模型自己列出两条线再打分 —— 1200 字预算里塞两条完整路线，7B 会把盘面细节全忘掉；本地算好只给它「A/B 各三个数字 + 一句差」，反而更好用。
  - 把备选线也写进 `steps` 当「方案 B」——那会把「一条命令一个元素」的协议弄脏，且玩家真正要的是「为什么」，不是第二份步骤。
  - 备选挑「第二高分」就完事 —— 第二高分常常只是同一条线换个出牌顺序，讲出来的取舍句是假问题；必须先过意图轴。
  - 取舍句直接由本地生成、完全不问模型 —— 模型看过盘面细节，理由能更贴（例如「他手里捏着群解」）；本地只做漏写时的兜底。
