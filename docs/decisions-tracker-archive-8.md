决策记录归档 8：D55–D57（2026-12-11）

> 承接 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。D55 全文并进该卷会到 18.7KB（超 18KB 上限），按规矩新开本卷；D57 收尾时 D56 全文顺延进本卷。
> 结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D55 正向稳健习惯记忆：只记做对的，不翻失误旧账（2026-12-11）

- **问题**：`deviationTracker` 记的全是「做错了什么」——空过、白打币、该换没换、漏斩。玩家打得好的一局，复盘卡上只有一句「本局无偏差」，正反馈为零。而「别翻旧账、只强化做对的」在行为设计上比纠错有效得多，尤其是新手：纠错会让人不敢出牌，正反馈才会形成习惯。
- **方案**：新建 `src/core/habitMemory.js`（10,581B，零 Electron），两本账彻底分开——偏差账本仍只算客观错，习惯账本只记正面。
  - 四类正向命中：`CLEAN_LETHAL`（干净斩杀）/ `DISCOVER_FIRST`（先找再打）/ `RESPECTED_PLAY_AROUND`（防住关键回合）/ `DISCIPLINED_DEFEND`（保命控场）。
  - 纯函数 `detectHabits(ctx)` / `detectTurnHabits(turn, ctx)` / `buildHabitAnchor(memory, currentContext)` + `HabitMemory` 负责落盘（`filePath` 外层显式注入，损坏或缺失一律回退空态，绝不抛）。
  - 记累计次数、最近命中时间，同类单局最多 1 次。
- **克制靠三道闸**：① 单局 `Set` 去重，同类只记一次；② 锚点仅在同类**累计 ≥ `ANCHOR_MIN_COUNT`(2) 次**时才有资格出现；③ 还必须**命中当前场景**，且只取次数最高的一类、只给**一句 `≤ MAX_ANCHOR_CHARS`(25) 字**的话。任一不满足返回空串，界面上不占位。
- **为什么锚点必须这么吝啬**：习惯提示是「加分项」，一旦高频出现就会退化成噪声，玩家会连带忽略姿态与斩杀警戒。宁可十局不提一次，也不能每局都提。
- **接入三处**：
  - `deviationTracker` 回合收口：新增 `onDiscoverStart()`，`onState` 透传 `keyTurnWarning`，`_openTurn` 额外记 `postureCode` / `keyTurn` / `minionsAtStart` / `sawDiscover` / `discoverBeforePlay`；`endGame` 里**在「有没有评估回合」早退之前**落盘（干净斩杀那局常常一个评估回合都没有）。
  - `trackerPush` 每帧算锚点（`resolveHabitAnchor`，按 `hasLethal` / DEFEND / `keyTurnWarning` / 手牌含发现或抽牌组 kinds）→ 出牌 Prompt 头部姿态之后插一行 `【习惯】`。
  - `panelViews.renderPostgame` 局后复盘卡「稳健亮点」区块，复用现有字阶与细线，零渐变零阴影；无命中整块不渲染。
- **Prompt 预算守卫**：`NORMAL_PROMPT_BUDGET = 950` 是硬线，锚点是加分项。`buildCoachPrompt` 里 `if (habitLine && prompt.length > NORMAL_PROMPT_BUDGET) prompt = prompt.replace(...)`——**宁可丢锚点，也绝不挤掉姿态与 steps 规则**。
- **验收**：`replay` 1~28 全过（新增第 28 节 17,215B）；`smoke` 的 `PASS` 行逐字一致；`check:size` 146 文件 PASS、豁免仍为 0（`deviationTracker` 19,381B、`aiCoach` 18,313B、`main.js` 18,891B 均在线上）。
- **测试**：四类识别与单局去重、累计门槛（1 次不给、2 次才给）、损坏 JSON 回退空态、950 预算两组临界夹具（紧凑盘面 864 → 881 证明「有空间就注入」；6 张手牌盘面 944 证明「空间不够就丢锚点」）、复盘卡有/无命中两态。
- **踩到的坑**：
  - `detectHabits(null)` 抛 `Cannot read properties of null (reading 'sawLethal')`——默认参数 `= {}` 挡不住**显式传 `null`**。改签名为 `detectHabits(ctx)`，函数体首行 `const c = ctx && typeof ctx === "object" ? ctx : {};` 再全量替换引用。
  - 判定逻辑一开始写在 `deviationTracker` 里，体积冲到 21,114B 直接破线。改由 `habitMemory` 导出 `detectTurnHabits` / `countEnemyKills`，tracker 内只剩一行循环，回到 19,381B。
  - 「无评估回合」早退把习惯吞了：`if (!cur.evaluatedTurns) return` 在落盘之前，而干净斩杀那局往往一个评估回合都没有。修法是把 `recordGame` 移到早退之前，返回值里带上 `habits`。
  - 锚点「从未注入」的假象（953 → 953）：常规测试盘面 base 已经 953 字，预算守卫每次都把锚点丢掉。**不是代码错，是夹具选错**——必须用「有余量」和「无余量」两组盘面分别证明。
  - 第 `27` 节「零膨胀」断言被 D55 新增的 569B 样式顶红。修法是把基线改成 `22494 + 569` 并在注释里登记增量，而不是放宽断言。
- **被否**：
  - 同时记失误、做「反向账本」——那就是第二套偏差统计，与「复盘口径不许混进统计」的红线直接冲突，还会让玩家重新回到「怕出错」的心态。
  - 锚点直接拼进 Prompt、不设预算守卫——常规盘面 953 字已贴线，锚点必然挤掉姿态或 steps 规则，本末倒置。
  - 复盘卡无命中时也渲染空区块占位——视觉上等于告诉玩家「这局没有亮点」，与「只记正面」的初衷相反。
  - 把习惯写进 `match-history.json`——那是战绩账本，混进去会让胜率口径跟着变。
  - 锚点放宽到「累计 1 次就提」——单次命中更可能是运气，不是习惯。

---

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

### D57 Prompt 提智：把已有的卡牌效果真正喂进去 + 拆掉模板复读（2026-12-11）

- **问题**：真机对局里模型按牌名瞎编效果（「皎洁月光」硬套「保命防横扫」）。查下来**不是模型不听话，是三处喂料断了**。
- **断点一 · 发现三选一完全没喂效果**：`enrichDiscoverCandidates` 的签名是 `{ cardIdIndex, entities, deck }`——**没有 `cardTextIndex`**。它取文本靠 `c.text || meta.text`，而 `c` 来自 `choice:start`（payload 只有 `{entityId, zonePos, zone, cardId, entityName, isQuest, isSideQuest}`）、`meta` 来自线上 dbf-map（`buildCardIdIndex` 只建 `{dbfId, cardId, name, cost, type, isDamage, isQuest}`）——**两者都没有 `text` 字段**。于是 `rawText` 永远是空串，全部落到 `buildSynthesizedEffect`，每个候选都渲染成「通用牌」。
- **断点二 · 场上随从没有效果**：`formatMinionTags` 只输出 `3/3 名字(词条)`，光环/亡语/回合结束触发这类「不在身材上的信息」全丢。
- **断点三 · 模板复读**：发现 Prompt 也走 `buildMacroContextLine`，三选一里同样塞「留意横扫」；示例还预置「拿寒冰箭保命，下回合就能解」。小模型照抄成结论。
- **修法**：
  - `enrichDiscoverCandidates` 接 `cardTextIndex`，`rawText` 优先取 `getCardEffectText(cardId, cardTextIndex)`；`coachController.onDiscoverStart` 同步传下去。
  - `MAX_EFFECT_CHARS` 30 → **60**。实测三选一 Prompt 只有 436/1000 字，30 字会把「战吼：获得一个临时的法力水晶。如果你在本牌在你手中时消耗过4点法力值…」砍成「…消耗过…」，模型只能把后半句编出来。
  - `formatMinionTags` 为我方/敌方场上随从补 **≤30 字**效果（复用同一份索引）。
  - 一张牌一行的格式化整块拆到 `cardLineFormat.js`，`aiCoach` re-export 保持旧引用可用。理由与 D52 同一条：它只随「模型看得懂什么」变化，与守门/预算/压缩阶梯的变更频率不同。拆分顺带把 `aiCoach.js` 从 20,569B 拉回 16,990B。
  - `NORMAL_PROMPT_BUDGET` 950 → **1200**。950 时常规局面已经 968 字，D55 的习惯锚点每次都被预算守卫丢掉；1200 容得下场上随从效果，仍远低于 1600 压缩阶梯。
  - 预警去重：发现侧 `buildMacroContextLine({ includeWarning: false })` 只留定位；出牌侧若 `buildKeyTurnWarning` 有值，大局观也闭嘴——**同一回合最多一处，优先留更具体的「防关键回合」**。
  - 发现侧 tone 示例改中性（「这张能补伤害 / 这张太卡手」）。
  - 两侧各加一条硬规则：「效果以牌面给出的为准；标了 `[效果未知]` 或没写效果的牌，只谈费用、身材和类型，严禁自己编效果」。
- **`[效果未知]` 的判据**：索引查不到且类型必然是法术/武器/地标/英雄 → 标注；随从可能是白板，**分不清「白板」与「新卡缺数据」，宁少标不误标**。
- **顺带确认的两件事**：本地索引覆盖率 **7,430 / 7,497**（99.1%），未命中的 67 张全是白板随从，属正确行为；费伍德树人 `CATA_131` 的索引文本正确，模型说「多一个临时水晶」**不是编的，是卡面原文**。
- **数据新鲜度（未解决）**：「皎洁月光」两份本地源都查不到（8,342 张里连「皎」字都没有），`.preview` dump 时间 2026-12-03。这类新卡现在显式标 `[效果未知]`，要真看懂需刷新兄弟仓库 dump。
- **测试第 `30` 节（11.7KB）**：发现候选命中真实文本、缺卡标未知、场上随从带 ≤30 字效果、发现侧无横扫且示例中性、出牌侧「横扫」只出现 1 次、1200 预算下锚点可注入、`includeWarning:false` 只留定位。
- **被否**：
  - 把 `cardTextIndex` 塞进 `cardIdIndex` —— 后者是线上 dbf-map 的投影，混进本地数据会让「线上/本地」两套来源分不清，且 dbf-map 每次刷新都会丢。
  - 场上随从也给 60 字效果 —— 7 只随从 × 60 字会把 Prompt 顶到 1600 触发压缩阶梯，反而把效果全砍掉。
  - 随从缺文本也标 `[效果未知]` —— 白板随从会被误标成「信息缺失」，模型反而不敢拍怪。
  - 发现侧保留预警、只改示例 —— 预警是最强的模板信号，光改示例治不了复读。
  - 出牌侧删掉 `buildOppWarning` 只留 `buildKeyTurnWarning` —— 前者能吃到 `oppKeyCards` 里确认的解牌，更准；后者是职业模板。两者都要，只是不许同时出现。
  - 把 `NORMAL_PROMPT_BUDGET` 直接提到 1600 —— 等于取消常规预算，压缩阶梯失去意义。

