# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D47 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。本文保留 D48 及以后。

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

### D45–D47 已归档

自主战术定调四态（D45）、敌方持续效果法强/奥秘/光环（D46）、项目大扫除与 `.lnk` 修复（D47）——全文见 [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。结论仍在生效。

### D48 main.js 减负：冒烟夹具与托盘菜单拆出（2026-12-11）

- **问题**：`main.js` 99,384B（约 24.8K token），是仓库最大单文件债，已登记豁免。里面塞了三类完全不同的东西：应用生命周期与 IPC 编排、托盘菜单与图标、以及**只在 `--smoke-test` 下才跑的 1,100 行冒烟夹具与断言**。后两类占了 52%，却让每次读主进程都要为它们付 token。
- **方案**：① 冒烟整体搬到 `scripts/smoke/`（`index.js` 编排 + `fixtures.js` 夹具数据 + `stepsA/B/C.js` 原三段），`main.js` 按需 require；② `setupTray` 抽到 `src/main/tray.js`。**零业务逻辑改动**，对外行为与既有断言完全一致。
- **为什么冒烟要拆成 4 个文件而不是 1 个**：原 `runSmokeTest` 有 1,100 行，整段搬进单文件必然再破 20KB 钩子。按「编排 / 夹具数据 / 三段断言」切，每段 13~17KB，都在线内，且以后加断言只需动对应 `stepsX`。
- **为什么冒烟不留在主进程用 `if (isSmokeTest)` 分支包**：那样每读主进程都得跳过一大段；拆出去后主进程只留 3 行 require，且 `--smoke-test` 之外的路径根本不加载这些文件。
- **为什么 `tray.js` 用 deps 注入而不是直接 require Electron**：`tray.js` 里 `Menu`/`Tray`/`nativeImage`/`shell` 如果自己 require，就没法在无 Electron 环境（replay 测试）里引用；注入后它跟 `windowManager` 一样是纯参数化模块。`flushTrackerPush` / `loadOnlineData` 同理——它们是 `main.js` 的闭包状态，只能传。
- **踩过的坑**：
  - 切分点差两行（`registerIpcHandlers` 实际收尾在 1384 而非 1385）→ 删多了两个花括号 → `SyntaxError: Unexpected token '}'`。靠 `git checkout` 后逐行确认修回。
  - 冒烟搬走后**连环 6 个 `ReferenceError`**（依次 `fs` / `inspectLogConfig` / `flushTrackerPush` / `screen` / `win` / `pWin` / `completeIdx`）：原代码全靠主进程模块级变量与闭包，搬走后一个都不在。统一改成显式注入（`ctx` 里带 `screen` / `helpers`）或 `ctx.shared` 跨段传递。
- **验收**：`[SMOKE] PASS:` 整行与拆分前**逐字一致**（13 项断言一条没少），`replay:test` 全绿，`check:size` PASS。`main.js` **99,384 → 47,610B（-52%）**。
- **被否**：
  - 顺手把 `main.js` 拆到 20KB 以内——剩下的 47.6KB 是窗口/生命周期/IPC 编排，互相咬得很紧，硬拆会把一条调用链拉成三跳；按「日志监听 / 热键 / 窗口恢复」分批拆更稳，属后续批次。
  - 冒烟夹具改用 JSON 存（`fixtures/*.json`）——夹具里含大量函数与时间线构造，JSON 表达不了，反而要写一层解释器。
  - 把 `stepsA/B/C` 合并成一个 `steps.js`——合并后 44KB，直接破线。
  - 托盘用 `process.platform` 分支各写一份——现有一份已覆盖，加分支只增复杂度。
