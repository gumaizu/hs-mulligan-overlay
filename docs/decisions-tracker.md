# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。本文保留 D50 及以后。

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

### D50 main.js 减负第三刀：解析事件与 IPC 路由（2026-12-11）

- **问题**：D49 之后 `main.js` 剩 43,046B，其中两块是「一改就得翻主进程」的：`setupParserEvents` 近 300 行把 11 个解析事件、对局流转、结算四分支全揉在一起；`registerIpcHandlers` 180 行把 25 条通道与启动流程混着写。想知道「某个按钮点了走哪条路」或「某个事件谁在听」，都只能全文搜。
- **方案**：各成一块，依赖全显式注入。`parserEvents.js`（12.3KB）承接全部订阅与分发；`ipcHandlers.js`（8.6KB）把 `ipcMain`/`dialog`/`shell` 当参数收，25 条通道集中注册。`main.js` 只留两段装配包装。
- **为什么 `parserEvents` 的 ctx 有 11 个回调**：这块天生是「事件 → 一堆动作」的扇出，动作本身（推送、重算、兜底、投影）都是 `main.js` 的职责。把它们注入而不是让模块自己 require，是为了保持**单向依赖**：模块不知道谁实现了这些动作，只负责在正确时机调用。
- **为什么 `ipcHandlers` 的 ctx 也要传 `state`**：IPC 处理函数本质上就是「读写共享状态 + 调窗口」。把 `state` 拆成几十个独立参数会让签名比函数体还长；`state` 本来就是主进程的单一事实源，注入它不破坏可测性——测试里传一个普通对象即可。
- **测试为什么拆成两节**：合并版写出来 21,794B，直接破 20,000 红线。按「事件 / IPC」拆成 `21-main-events`（12.1KB）+ `22-main-ipc`（10.7KB），并把 `mkEmitter` / `mkSpy` 提到 `helpers.js` 复用——两节各自都能独立跑，失败时定位也更快。
- **踩到的坑**：`game:end` 的桩漏了 `parser.getBoardState`，而它被两层 `try/catch` 包着（记账与局后记录都不能影响主流程），结果测试报的是「`endGame` 没被调用」而不是「方法不存在」。**桩必须补齐被测代码会读的全部方法**，否则断言失败点会被 try/catch 挪位。
- **验收**：`main.js` **43,046 → 27,763B**；`[SMOKE] PASS:` 整行逐字一致；`replay` 1~22 节全过；`check:size` 125 文件 PASS。
- **为什么没顺势移出豁免名单**：27,763B 距 20,000 还差约 7.8KB，需要再拆「数据加载 + 卡组选择」两块。硬挤到 19.xKB 看着达标，实际是**踩线**——下一个改动就破钩子，比留着豁免更糟。豁免名单的意义是「已知的技术债」，不是「必须今天清零」。
- **被否**：
  - 把 `parserEvents` 再按对局阶段拆成多个文件（mulligan / game / choice）——它们共享同一个 `state` 与推送函数，拆开只会让「一局怎么走」散成三处，反而更难追。
  - 让 `ipcHandlers` 自己 `require("electron")`——那样 `replay` 在纯 Node 下就加载不了这个模块，本节的两条硬断言（无 electron / 无 BrowserWindow）也无从谈起。
  - 把 25 条通道改成表驱动（`[{channel, handler}]`）——注册顺序不影响语义，但表驱动会让每个 handler 都多一层闭包，调试栈变深，收益不抵成本。

