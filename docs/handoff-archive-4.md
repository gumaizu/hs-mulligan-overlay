# HANDOFF 归档 4：D55–D56 明细（2026-12-11）

> 承接 [`handoff-archive-3.md`](./handoff-archive-3.md)。该卷已到 17.6KB，D56 明细放不下，按规矩新开本卷；同时把 `HANDOFF.md` §1 的 D55 摘要与「更早批次」索引整段迁入本卷，只留一行指针。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

**教练卡「思考中…」永久残留 + 冷启动超时（2026-12-11，D56）**

- **症状**：真机对局时教练卡一直停在「AI 教练 · 思考中...」，底下本地兜底建议照常刷新（它走 tactical 推送，与 coach 状态无关，所以看起来像「模型还在算」）。
- **原因一 · 状态机**：`_execute` 拿到 `res.status === "cancelled"` 就静默 `return`，`_state` 里的 `loading` 原样留着；`onDiscoverStart` 又把 `cancelInFlight()` 写在合法性判断**之前**——一次「1 张牌的选择」（`cards.length < 2`）会先把在飞的出牌请求打掉，然后自己直接 return，没有任何人接盘。`onDiscoverEnd` 清掉 `_discoverState` 后，`getState()` 回落到的正是那条残留的 `loading`。
- **为什么一直不恢复**：`_lastTurnKey` 已记下本回合，`onBoardUpdate` 不再触发；手牌增量重算又被 `_handRecomputeWorthIt`（0 费时只认 0 费新牌）挡掉 —— 于是整回合卡死，下一回合才可能自愈。
- **原因二 · 环境**（实测数据）：`ollama ps` 初次为空（未常驻）；冷启动首个请求 **72,347ms**（`load_duration` 36.7s）；热态 150 token / 1169 token prompt 为 4.4~6.4s；`SIZE 5.0GB / PROCESSOR 16%/84% CPU/GPU` —— RTX 3060 Laptop 6GB 空闲 4,548 MiB 装不下 5.0GB，**必然有 16% 的层甩到 CPU**。把 `num_ctx` 降到 1024 只省约 250MB，仍不够；能 100% GPU 的只有 3B（实测 `SIZE 2.1GB / 100% GPU`，热态 2.5s）。
- **修法一 · 状态机防残留**：
  - `_execute` 增加 `_runToken` 自增令牌（只在真正发请求时推进，缓存命中 / 跳过不算）。`cancelled` 且令牌仍是自己时，回落到该 signature 的缓存 `ready` 或 `{status:"idle"}` 并正常发事件；令牌过期说明新请求已接管，不许踩它的状态。
  - `onDiscoverStart` 把 `cancelInFlight()` 移到 guard 之后：确认是合法发现（2~4 张）再打断出牌请求。
  - `onDiscoverEnd` 清掉 `_discoverState` 后，若 `_state.status === "loading"` 就地置 `idle`。
- **修法二 · 预热与保活**：`OllamaClient.warmup()`（`prompt:"ok"` / `num_predict:1` / `keep_alive:"30m"` / `num_ctx:2048` / 90s 超时，**任何失败一律静默**）；在**应用启动数据加载完**与 **`game:create`** 各异步触发一次（不 await、不阻塞对局），把 36~72s 的加载藏进起手换牌那 30~60 秒空窗。`keep_alive` 由 `10m` 提到 `30m`（一局可能打超过 10 分钟，掉回冷启动就前功尽弃）。预热用的 `num_ctx` 必须与常规请求一致，否则 Ollama 会按不同上下文再加载一遍。
- **修法三 · 超时分档**：`DEFAULT_TIMEOUT_MS` 12s → **15s**；未预热（`!this._warmed`）的首次请求给 **25s**（`COLD_TIMEOUT_MS`），预热命中或跑完一次真实请求后回到 15s。`configure()` 换模型时复位 `_warmed`（换模型等于换权重）。
- **为什么超时态回退没坏**：实测 12s 超时会在 12,020ms 返回 `{status:"timeout"}` → `_execute` 映射成 `{status:"offline", reason:"timeout"}` → 卡片渲染「AI 超时」+ 重试。**漏的不是超时态，是「被取消」这条路径。**
- **测试第 `29` 节（12.6KB）**：取消后不留 loading、非法选择不误杀在飞请求、过期取消不踩新状态、预热三种失败（抛错 / 5xx / 无 fetch）静默与失败后可重试、15s/25s 分档与显式 timeoutMs 优先、请求体 `keep_alive` 与 `num_ctx` 一致。
- **被否**：
  - 渲染层加「loading 超过 N 秒就本地降级」的计时器 —— 治标，且会在真的慢（而非卡死）时误报；状态机修好后属于冗余。
  - 把 `DEFAULT_TIMEOUT_MS` 直接拉到 30s —— 冷启动仍是 72s，救不了；且热态超时会把「模型真挂了」拖成半分钟无反馈。分档才是对的。
  - 开局前用 `/api/tags` 代替 `/api/generate` 做预热 —— `/api/tags` 不加载权重，`checkHealth()` 一直就是这么做的，等于没预热。
  - 靠降 `num_ctx` 让 7B 全进显存 —— 差 450MB，降上下文只省约 250MB，仍然混合推理；真要全 GPU 只能换 3B。
  - 预热用 `await` 串进启动流程 —— 会把 36~72s 的加载变成启动卡顿，本末倒置。

---

## 附：D38–D55 批次索引（D56 收尾时从 `HANDOFF.md` §1 迁入）

- **D55** 正向稳健习惯记忆：四类正面命中 / 两本账分离 / 三道闸锚点 / Prompt 950 预算守卫 / 复盘卡「稳健亮点」。明细见 [`handoff-archive-3.md`](./handoff-archive-3.md)。
- **D54** 样式拆两块与体积豁免归零 / **D53** 渲染层拆六块 / **D52** core 层清债 / **D51** 渲染态·记牌推送·卡组选择 / **D50** 解析事件与 IPC 路由 —— 见 [`handoff-archive-3.md`](./handoff-archive-3.md)。
- **D49** 日志监听·热键·贴牌条落位 / **D48** main.js 第一刀 / **D47** tidy 大扫除 / **D46** 敌方持续 / **D45** 战术定调 / **D44** 视觉 / **D43** 图标 / **D42** 斩杀搜索 / **D41** steps 协议 —— 见 [`handoff-archive-2.md`](./handoff-archive-2.md)。
- **D40** 局后复盘 / **D39** 拼装解析 / **D38** 手牌三修 —— 见 [`handoff-archive-1.md`](./handoff-archive-1.md)。
