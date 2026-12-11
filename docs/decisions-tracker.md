# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。本文保留 D52 摘要与 D55 及以后。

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

### D52 core 层清债：偏差报表聚合 / 出牌候选池（2026-12-11）

- **问题**：`deviationTracker.js` 22,092B、`playAdvisor.js` 19,409B，两个都在 `LEGACY_OVERSIZE` 豁免里。前者把「落库 / 状态机 / 报表聚合」混在一个类里，后者 325 行的 `planTurnPlay` 前 125 行全是「准备搜索输入」。D51 已把 `main.js` 移出豁免，这两个是最后的代码债（剩 `app.js` / `styles.css` 属渲染层，另案）。
- **方案**：`deviationReport.js`（5.8KB）只导出 `buildDeviationReport(records)` 等纯函数，`getReport()` 缩成一句；`planInputs.js`（7.0KB）导出 `buildPlanInputs(boardState, opts)`，把候选池构造整块搬走。
- **为什么按这条线切**：候选池「加一张牌就要改」，搜索选优「改口径才动」——两者变更频率差一个量级。混在一个函数里，每次加牌都得在 325 行里翻，且改动面覆盖到搜索逻辑，测试也跟着变脏。
- **搬家的第一原则是不改口径**：`deviationRate` 仍只算四类客观错，「留法力」仍只走 winrate 分组；`planTurnPlay` 的候选顺序（币/激活先当费用来源 → 任务牌单拎 → 费用未知跳过 → 技能追加在末尾）逐条保持原序。测试第 24 节的第 9 组专门钉这件事：`DeviationTracker.getReport()` 必须与 `buildDeviationReport(records)` 的 `JSON.stringify` **逐字节一致**。
- **验收**：`deviationTracker.js` 22,092 → **17,375B**、`playAdvisor.js` 19,409 → **14,470B**；`LEGACY_OVERSIZE` 从 3 项降到 2 项（只剩 `app.js` 45.6KB / `styles.css` 22.0KB）。
- **测试**：新增第 `24` 节（13.6KB）。报表 9 组（空样本给 null 而不是 0% / 偏差率不含留法力 / 两侧样本门槛 / topMissed 排序 / byTurn 上限 / recent 裁剪 / 脏数据 / 与 tracker 一致），候选池 9 组（币与激活 / 任务 / 未知费用 / 空位 / 技能 / 存活敌人 / 地标 / 端到端）。
- **踩到的坑**：
  - `buildDeviationReport` 主循环跳过了 falsy 记录，但 `recent` 用 `[...list].sort()` 排**原始数组**，null 照样进比较器 → `Cannot read properties of null (reading 'timestamp')`。修法是在入口统一 `.filter(Boolean)`，而不是给比较器加兜底。**同一个函数里「跳过脏数据」的逻辑只许有一处**，否则两处口径迟早分叉。
  - 两处断言本身写错了：脏数据组期望 `games === 2`（实际只有 1 条有效记录）、期望 `deviationRate === 0`（与第 1 组「无评估回合必须是 null」自相矛盾）；地标组夹具没给 `durability`，`calcDurability` 返回 0 于是全被跳过。**断言写错时先怀疑断言**——这三处都是测试的错，代码一直是对的。
- **被否**：
  - 把 `deviationReport` 做成 `DeviationTracker` 的方法集合（`this.buildReport()`）——那样仍然要 new 一个 tracker 才能测报表，边界问题原样保留。
  - 让 `planInputs` 顺手把「搜索后的选优」也包进去——那就成了换个名字的 `playAdvisor`，且会把变更频率高的部分和低的部分重新缝在一起。
  - 给 `recent` 的排序加 `(a && a.timestamp)` 兜底——治标：下一次有人写第二个 `[...list]` 又会踩同一个坑。

### D53–D54 已归档

渲染层 `app.js` 按视图拆六块（D53）、`styles.css` 按面板拆两块且豁免名单归零（D54）——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D55 已归档

正向稳健习惯记忆：四类正面命中 / 两本账分离 / 三道闸锚点 / Prompt 950 预算守卫 / 复盘卡「稳健亮点」——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。结论仍在生效。

### D56 教练卡「思考中…」永久残留 + 冷启动超时（2026-12-11）

- **问题**：真机对局时教练卡一直停在「AI 教练 · 思考中...」，底下本地兜底建议照常刷新（它走 tactical 推送，与 coach 状态无关，所以看起来像「模型还在算」）。查下来是**两个互不相干的原因**同时成立。
- **原因一 · 状态机**：`_execute` 拿到 `res.status === "cancelled"` 就静默 `return`，`_state` 里的 `loading` 原样留着；`onDiscoverStart` 又把 `cancelInFlight()` 写在合法性判断**之前**——一次「1 张牌的选择」（`cards.length < 2`）会先把在飞的出牌请求打掉，然后自己直接 return，没有任何人接盘。`onDiscoverEnd` 清掉 `_discoverState` 后，`getState()` 回落到的正是那条残留的 `loading`。
- **为什么不会自愈**：`_lastTurnKey` 已记下本回合，`onBoardUpdate` 不再触发；手牌增量重算又被 `_handRecomputeWorthIt`（0 费时只认 0 费新牌）挡掉 —— 于是整回合卡死，下一回合才可能恢复。
- **原因二 · 环境**（实测）：`ollama ps` 初次为空（未常驻）；冷启动首个请求 **72,347ms**（`load_duration` 36.7s）；热态 150 token / 1169 token prompt 为 4.4~6.4s；`SIZE 5.0GB / PROCESSOR 16%/84% CPU/GPU` —— 6GB 卡空闲 4,548 MiB 装不下 5.0GB，**必然有 16% 的层甩到 CPU**。`num_ctx` 降到 1024 只省约 250MB，仍不够；能 100% GPU 的只有 3B（`SIZE 2.1GB / 100% GPU`，热态 2.5s）。
- **修法一 · 状态机防残留**：
  - `_execute` 增加 `_runToken` 自增令牌（只在真正发请求时推进，缓存命中 / 跳过不算）。`cancelled` 且令牌仍是自己时，回落到该 signature 的缓存 `ready` 或 `{status:"idle"}` 并正常发事件；令牌过期说明新请求已接管，不许踩它的状态。
  - `onDiscoverStart` 把 `cancelInFlight()` 移到 guard 之后：确认是合法发现（2~4 张）再打断出牌请求。
  - `onDiscoverEnd` 清掉 `_discoverState` 后，若 `_state.status === "loading"` 就地置 `idle`。
- **修法二 · 预热与保活**：新增 `OllamaClient.warmup()`（`prompt:"ok"` / `num_predict:1` / `keep_alive:"30m"` / `num_ctx:2048` / 90s 超时，**任何失败一律静默**）；在**应用启动数据加载完**与 **`game:create`** 各异步触发一次（不 await、不阻塞对局），把 36~72s 的加载藏进起手换牌那 30~60 秒空窗。`keep_alive` 由 `10m` 提到 `30m`（一局可能打超过 10 分钟）。预热用的 `num_ctx` 必须与常规请求一致，否则 Ollama 会按不同上下文再加载一遍。
- **修法三 · 超时分档**：`DEFAULT_TIMEOUT_MS` 12s → **15s**；未预热（`!this._warmed`）的首次请求给 **25s**（`COLD_TIMEOUT_MS`），预热命中或跑完一次真实请求后回到 15s。`configure()` 换模型时复位 `_warmed`。
- **为什么超时态回退没坏**：实测 12s 超时会在 12,020ms 返回 `{status:"timeout"}` → 映射成 `{status:"offline", reason:"timeout"}` → 卡片渲染「AI 超时」+ 重试。**漏的不是超时态，是「被取消」这条路径。**
- **测试第 `29` 节（12.6KB）**：取消后不留 loading、非法选择不误杀在飞请求、过期取消不踩新状态、预热三种失败（抛错 / 5xx / 无 fetch）静默与失败后可重试、15s/25s 分档与显式 timeoutMs 优先、请求体 `keep_alive` 与 `num_ctx` 一致。
- **被否**：
  - 渲染层加「loading 超过 N 秒就本地降级」的计时器 —— 治标，且会在真的慢（而非卡死）时误报；状态机修好后属于冗余。
  - 把 `DEFAULT_TIMEOUT_MS` 直接拉到 30s —— 冷启动仍是 72s，救不了；且热态超时会把「模型真挂了」拖成半分钟无反馈。分档才是对的。
  - 开局前用 `/api/tags` 代替 `/api/generate` 做预热 —— `/api/tags` 不加载权重，`checkHealth()` 一直就是这么做的，等于没预热。
  - 靠降 `num_ctx` 让 7B 全进显存 —— 差 450MB，降上下文只省约 250MB，仍然混合推理；真要全 GPU 只能换 3B。
  - 预热用 `await` 串进启动流程 —— 会把 36~72s 的加载变成启动卡顿，本末倒置。
