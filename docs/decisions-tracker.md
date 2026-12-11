# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。本文保留 D51 及以后。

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

### D45–D50 已归档

自主战术定调四态（D45）、敌方持续效果法强/奥秘/光环（D46）、项目大扫除与 `.lnk` 修复（D47）、main.js 减负第一刀（D48）、日志/热键/贴牌条三块独立（D49）——全文见 [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。结论仍在生效。

### D50 已归档

解析事件（`parserEvents`）与 IPC 路由（`ipcHandlers`）拆出，测试因合并版破线拆成两节——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D51 main.js 减负收尾：渲染态 / 记牌推送 / 卡组选择（2026-12-11）

- **问题**：D50 之后 `main.js` 剩 27,763B，剩下三块都是「一改就得翻主进程」的：`buildRendererState` 把主面板要的 20 个字段拼在一起（还夹着战术态与姿态）、`flushTrackerPush` 把 100ms 节流与三端分发混成 65 行、`selectDeckByCode` 三条入口的优先级散在三个函数里各写一遍。
- **方案**：各成一块，依赖全显式注入。`rendererState.js`（4.9KB）纯投影、不写状态；`trackerPush.js`（5.7KB）只管节流与分发；`deckSelection.js`（6.0KB）把三级优先级收到一处。
- **为什么 `rendererState` 用工厂而不是直接导出函数**：`buildRendererState` 要读 `state`、`CLASS_COLORS`、`SITE_ORIGIN` 与三个战术函数，直接导出就得在每个函数签名里重复一遍这六个依赖。工厂把依赖收在闭包里，导出仍是零参函数，`main.js` 的调用点一个字都不用改。
- **`trackerPush` 的核心不变量**：三端（偏差统计 / 教练 Prompt / 局后复盘）必须拿到**同一个 `tactical` 对象**，姿态只算一次。否则横幅说「抢血」而 Prompt 里写「保命」，7B 会照着 Prompt 走，玩家看到两张互相矛盾的卡。
- **节流的语义是「覆盖」不是「排队」**：窗口内多次触发只留一个定时器，到点补一帧**最新**状态。排队会让一局打出几百帧积压，而中间帧对玩家毫无价值。
- **`deckSelection` 的优先级**：手动 > Decks.log 精确匹配 > Power.log 职业+起手牌兜底。三者共用一个不变量——**手动覆盖之后自动匹配一律让路**；`DECKS_MATCH_TTL_MS=90000` 让 Decks.log 的结果在 CREATE_GAME 前后都有效，同时挡住过期的挡路。
- **`maybeApplyPowerFallback` 的四道让路**：手动覆盖 / 90 秒内有 Decks.log 匹配 / 已选卡组且职业一致 / 异步回来时 `gameSeq` 已变。前三条是「不该猜」，第四条是「猜完了但对局已经换了」。
- **验收**：`main.js` **27,763 → 17,565B**，并**正式从 `check-file-size.mjs` 的 `LEGACY_OVERSIZE` 摘除**——此后它与其他模块一样受 20,000B 硬约束。豁免名单从 4 个降到 3 个（`app.js` / `styles.css` / `deviationTracker.js`）。
- **测试**：新增第 `23` 节（19.4KB）。写的时候撞到一个真实口径：`buildTrackerState()` **不带**姿态（它是纯投影），姿态只在 `flushTrackerPush` 里挂——一开始按「快照带姿态」写断言直接失败，改成「快照不该自己挂姿态」才对。
- **被否**：
  - 把 `pushStateToRenderer` 一起搬进 `rendererState`——它要调 `syncSlotStrip`（贴牌条），而贴牌条在 `windowRestore`；搬进去会让两个模块互相引用。它留在 `main.js` 当装配层正合适。
  - 把 `recomputeMulliganAdvice` 搬进 `deckSelection`——`parserEvents` 与 `game:end` 也要调它，搬走会把依赖方向倒过来（事件模块反过来依赖卡组模块）。
  - 节流改用 `setInterval` 常驻——空转时也在跑，且「有变化才推」的语义会丢；`setTimeout` + 覆盖才是对的最小实现。
  - 三个模块合并成 `mainCore.js`——三者没有共享状态，合起来只是新的杂物间，且会立刻超过 15KB。
