# 决策记录归档 7：D50–D51（2026-12-11）

> 承接 [](./decisions-tracker-archive-6.md)。该卷已到 17.1KB，D50 放不下，按规矩新开本卷；D51 收尾时 `decisions-tracker.md` 需要腾位给 D52，D51 全文顺延进本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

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
