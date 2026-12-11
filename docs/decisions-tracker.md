# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D48 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。本文保留 D49 及以后。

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

### D45–D48 已归档

自主战术定调四态（D45）、敌方持续效果法强/奥秘/光环（D46）、项目大扫除与 `.lnk` 修复（D47）、main.js 减负第一刀（D48）——全文见 [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)。结论仍在生效。

### D49 main.js 减负第二刀：日志监听 / 全局热键 / 贴牌条落位（2026-12-11）

- **问题**：D48 把 `main.js` 砍到 47.6KB 后，剩下的大块里还混着三件与「主进程编排」无关的事：① `setupLogWatcher` 里写着「哪个文件用 250ms、哪个用 300ms、Decks.log 要从哪个锚点开始读」；② `registerHotkey` 三只热键全inline 在编排里；③ `syncSlotStrip` 把「该贴什么」和「贴到屏幕哪儿」揉成 96 行。这三块都是**有明确输入输出、不依赖 Electron 生命周期**的逻辑，却是最常被改动的地方——每次微调轮询节奏都要翻主进程。
- **方案**：按三条边界各成一块，依赖全显式注入：
  - `src/main/logWatchers.js`（4.2KB）：定位策略（`--watch-file` / 自定义目录 / 盘符枚举）、轮转与截断判定、增量行分发集中一处；`main.js` 只告诉它「用哪个目录」和「轮转后要重算什么」。
  - `src/main/hotkeys.js`（2.9KB）：三只热键逐个注册，`DEFAULT_HOTKEYS` 也搬进来，`unregisterHotkeys` 收 `will-quit`。
  - `src/main/windowRestore.js`（4.8KB）：`createWindowRestore(ctx)` 返回 `resolveSlotStripData` / `syncSlotStrip`，把「该贴什么」与「贴哪儿」一起封起来。
- **为什么不把主窗/记牌窗的 bounds 恢复也搬进 `windowRestore`**：那部分已经在 `windowManager.js`（`clampTrackerBounds` / `clampBounds` / `findDisplayForPoint`），再搬一份就是**同一条规矩两处实现**。`windowRestore` 只接管仍留在 `main.js` 的那一半（贴牌条），模块头注释里写清了这个边界。
- **为什么 `main.js` 还留两行包装**：`resolveSlotStripData` / `syncSlotStrip` 在 `main.js` 内有 10+ 处调用点（`pushStateToRenderer`、`mulligan:start` 的 `stripWillShow` 等）。保留同名包装比逐个改调用点风险小，且包装本身零业务判断。
- **热键隔离为什么要逐个 try/catch**：`globalShortcut.register` 遇到被占用的加速键会抛。原实现就是三只各包一层——**任一只失败不能让其余两只一起死**，这是「各管各的」的全部意义。拆出来时把这段语义写进了注释，免得以后有人「优化」成一个循环。
- **`registerOne` 为什么返回 `Boolean()`**：`register()` 在部分环境返回 `undefined`，直接赋给状态位会让 `state.hotkeyRegistered` 变成 undefined；冒烟里 `? "registered" : "busy-nonfatal"` 结果虽相同，但状态位应当是明确的 true/false。
- **验收**：`main.js` **47,610 → 43,046B**；`[SMOKE] PASS:` 整行仍逐字一致（`hotkey=registered` 不变）；新增 `replay` 第 `20` 节（15.6KB），用桩覆盖三块，其中一条硬断言是**源码里不许出现 `require("electron")`**——这是「无 Electron 环境可安全引用」唯一可自动验证的形式。
- **踩过的坑**：那条硬断言第一版写成「不许出现 `BrowserWindow` 字样」，结果被 `windowRestore.js` 注释里解释边界的一句话误伤。断言收紧成 `new BrowserWindow` / `from "electron"`——**断言要盯代码，不要盯词**。
- **顺手修的**：`check:size --all` 会扫到 `.workbuddy-ai/memory/*.md`（本机 agent 日志，`.gitignore` 已排除、从不入库），日志一长就把钩子顶红。加入 `PREFIX_SKIP`——它与「代码文件体积」这条规矩无关，且 `--all` 与 pre-commit 的口径本来就该一致（后者只看暂存区）。
- **被否**：
  - 把 `setupLocalDataWatcher` 也塞进 `logWatchers`——它监听的是兄弟仓库的 payload 目录、服务的是 `loadOnlineData`，与「日志文件轮转」不是一回事，混进去会让模块名说谎。
  - 三个模块合成一个 `mainHelpers.js`——三块没有任何共享状态，合起来只会变成新的杂物间。
  - 把 `state` 整个换成更细的参数逐项传——调用点太多且 `state` 本来就是主进程的单一事实源，逐项传会让签名膨胀到十几行，反而更难读。
  - `windowRestore` 里缓存上一帧的 `display.bounds`——显示器分辨率/缩放随时可能变，每次重读 `getPrimaryDisplay()` 才是对的（这个调用本身很便宜）。

