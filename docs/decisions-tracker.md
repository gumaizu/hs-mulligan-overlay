# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D75 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。本文保留 D76。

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

### D76 高分段 AI 教练读牌：对手手牌留存与核心组件/返场预警（2026-12-12）

- **问题**：D75 解决了「我是谁、该攻还是该守」，但教练仍然看不见**对面手里捏着什么**。记牌窗只知道手牌张数，不知道那几张是刚抽的还是一直没打的——高分段最关键的一条信息恰恰是「他 T3 就留着的烈焰风暴，到现在还没出」。7B 更是完全靠脑补，常把「对面 5 张手牌」直接写成「对面手里有解」。
- **方案**：留存元数据与读牌拆成两层，都不碰渲染层：
  - `handRetention.js`（纯函数）：`readEntityRetention` 从 parser 实体读 `enteredTurn` / `fromMulligan` / `isCreated` / `createdBy`；`retentionOf` 补实时 `turnsInHand`；`syncHandRetention` **每帧按「当前还在 HAND 的实体」重建表**；`summarizeHandRetention` 出摘要（张数 / 起手 / 衍生 / 长捏 / 最长留存）。
  - `cardRowBuilder.buildOpponentHand` 新增 `currentTurn` / `retention` 入参，槽位追加 `enteredTurn` / `turnsInHand` / `fromMulligan` / `createdBy` / `cost`（渲染层不读，零 UI 改动）。
  - `trackerEngine` 维护 `this._oppHandRetention`，快照 `opponent.handRetention` 暴露摘要；`phase !== "IN_GAME"` 时连表一起清空。
  - `handReadAdvisor.js`（纯 Node）产 `{ alerts, expectBoardThreat, expectAoeThreat, summaryLine }`，最多 2 条。
- **触发口径**（宁可漏报，绝不误报）：
  - ① 长捏核心/返场牌：非衍生、非幸运币、`turnsInHand >= 4`，且命中「群解 / 资源引擎（≥4 费）/ 6 费起高费牌 / 对手画像 Top 核心牌」之一。分数 = 基础 10 + 核心 8 + 起手 6 + 群解 6 + 到费 8 + 留存溢出（上限 4）；**到费 = 费用正好等于 `nextMana(snap,"opp")` 或它 -1**，那才是「下回合真能打出来」。
  - ② 多张死捏：`>= 2` 张非衍生牌各捏 ≥4 回合，且对手速度是 `combo` / `control`——快攻对手长捏低费牌是卡手，不报。
  - ③ 原型未识别：认不出牌组就只给一句保守预警（「N 张牌捏了 4 回合以上，按随时返场准备」），**且不开返场豁免**——认不出就别假装知道。
  - 没有长捏牌时完全静默：`alerts = []`、`summaryLine = ""`，Prompt 里不留空行。
- **两处消费**：`aiCoach.buildCoachPrompt` 新增 `handReadLine`，插在 `【定位】` 之后、战术定调之前（`【读牌】…`）；`discoverScorer.scoreDiscoverOptions` 新增 `expectBoardThreat`，命中时**豁免红线③「对面空场纯解 -15」**——对面手里揣着群解，那张解牌正是为下回合准备的。`slotAdvisor` / `windowRestore` 把整份 `trackerSnapshot` 透传给发现侧。
- **为什么不用事件订阅做清理**：出牌 / 弃牌 / 洗回 / 重开都会改 `zone`，订阅要覆盖四类事件还得防漏；每帧按「当前 HAND 集合」重建是同一件事的幂等写法，天然不会残留幽灵条目。
- **踩到的坑**：
  - `lookupCardMeta` 的 `numericCost` 用 999 当「未知」哨兵（排序用），直接透出去会让读牌把未知费用当 999 费；`buildOpponentHand` 里必须 `numericCost < 999 ? numericCost : null`。
  - `summarizeHandRetention` 的 `longHeld` 把衍生牌也算进去，而读牌的 ① 要求「非衍生」——两边口径不同，读牌自己按手牌数组过滤，不复用摘要做判定。
  - 快照的 `boardSnapshot` 依赖 `trackerSnapshot` 自身，`windowRestore` 又先于 `trackerPush` 装配：读牌只能吃闭包延迟求值的那份快照，不能提前取。
  - 发现侧 `recommendScore` 只挂在**被推荐的那个槽位**上，其余槽位恒为 0；测豁免效果必须让那张牌真的被推荐，否则测的是 `bestIndex`。
- **测试**：新增 43 节（留存元数据 / 清理与摘要 / 快照透传与重置 / 已知原型命中 / 未知原型保守 / 组合技死捏 / 静默 / Prompt 顺序与字数 / 豁免扣分 / 贴牌条透传）。
- **验收**：`replay:test` 43 节全过；`smoke` PASS；`check:size` 176 文件全 ≤20,000B、豁免 0。
- **被否**：
  - 把 `turnsInHand` 直接渲染到对手手牌槽位 —— 记牌窗 5 个槽位宽度固定，多一个数字就要重排版式；本轮先只喂 Prompt 与打分（D1 信息克制）。
  - 用「手牌张数 > 4」当返场信号 —— 张数多只是没打，快攻 5 张手牌常常是卡手；留存回合才区分「捏着」与「刚抽到」。
  - 让 7B 自己从手牌张数推「他可能有解」 —— 这正是 D76 要掐掉的脑补；本地能给的结构化结论不该交给模型猜。
