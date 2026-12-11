# HANDOFF 归档 3：D50 明细（2026-12-11）

> 承接 [`handoff-archive-2.md`](./handoff-archive-2.md)。该卷已到 16.8KB，D50 明细放不下，按规矩新开本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

**main.js 减负第三刀：解析事件与 IPC 路由各成一块（2026-12-11，D50）**

- `main.js` **43,046 → 27,763B**，只剩启动入口、数据加载与子模块装配。
- **`src/main/parserEvents.js`（12.3KB）**：`setupParserEvents(ctx)` 承接 11 个解析事件的订阅与对局流转分发（`tracker:update` / `card:played` / `hero:power-used` / `mulligan:start|end` / `discover:start|end` / `choice:start|end` / `game:create|end`）+ Decks.log 的 `deck:selected`。ctx 注入 11 个回调（`applyDecksLogMatch` / `flushTrackerPush` / `scheduleTrackerPush` / `recomputeMulliganAdvice` / `resolveSlotStripData` / `syncSlotStrip` / `pushStateToRenderer` / `maybeApplyPowerFallback` / `buildTrackerState` / `buildTacticalState`）。
- **为什么 ctx 有 11 个回调**：这块天生是「事件 → 一堆动作」的扇出，动作本身都是 `main.js` 的职责。注入而不是让模块自己 require，是为了保持**单向依赖**：模块不知道谁实现了这些动作，只负责在正确时机调用。
- **`src/main/ipcHandlers.js`（8.6KB）**：`registerIpcHandlers(ctx)` 把 25 条通道集中注册，`ipcMain` / `dialog` / `shell` 全当参数收。逐字段白名单在 `ai-coach:update-config`（渲染层多传的键一律丢弃），外链只放行 `http/https`。
- **测试为什么拆两节**：合并版写出来 21,794B，直接破 20,000 红线。按「事件 / IPC」拆成 `21-main-events`（12.1KB）+ `22-main-ipc`（10.7KB），并把 `mkEmitter` / `mkSpy` 提到 `scripts/replay/helpers.js` 复用（7.9 → 8.9KB）。
- **踩到的坑**：`game:end` 的桩漏了 `parser.getBoardState`，而它被两层 `try/catch` 包着（记账与局后记录都不能影响主流程），结果测试报的是「`endGame` 没被调用」而不是「方法不存在」。**桩必须补齐被测代码会读的全部方法**，否则断言失败点会被 try/catch 挪位。
- **为什么当时没移出豁免**：27,763B 距 20,000 还差约 7.8KB，需要再拆「数据加载 + 卡组选择」两块。硬挤到 19.xKB 看着达标，实际是**踩线**——下一个改动就破钩子，比留着豁免更糟。豁免名单的意义是「已知的技术债」，不是「必须今天清零」。
- **被否**：
  - 把 `parserEvents` 再按对局阶段拆成多个文件（mulligan / game / choice）——它们共享同一个 `state` 与推送函数，拆开只会让「一局怎么走」散成三处，反而更难追。
  - 让 `ipcHandlers` 自己 `require("electron")`——那样 `replay` 在纯 Node 下就加载不了这个模块，两条硬断言（无 electron / 无 BrowserWindow）也无从谈起。
  - 把 25 条通道改成表驱动（`[{channel, handler}]`）——注册顺序不影响语义，但表驱动会让每个 handler 都多一层闭包，调试栈变深，收益不抵成本。
