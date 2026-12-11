HANDOFF 归档 4：D55–D58 明细（2026-12-11）

> 承接 [`handoff-archive-3.md`](./handoff-archive-3.md)。该卷已到 17.6KB，D56 明细放不下，按规矩新开本卷；D57 收尾时 `HANDOFF.md` 再次顶线，D56 摘要压成指针、D57 明细顺延进本卷。同时把 §1 的「更早批次」索引整段迁入本卷。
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

---

**回合内实时重算（2026-12-11，D61；D62 收尾时从 `HANDOFF.md` §1 迁入）**

- **症状**：教练卡整回合只算一次，打牌 / 偏离计划 / 随从交换后建议停在过时局面（`_lastTurnKey` 整回合锁）。
- **新模块** `midturnReplan.js`（零 Electron）：`buildMidturnSignature`（法力 / 手牌 cardId:cost 稳定排序 / 双方随从血攻+rem / 技能 ready，**不含 turn**）；`hasPlayableAction`（可打牌 ∨ 技能 ∨ 可攻击随从；0 费牌在 0 费仍算可打）。
- **触发**：`_lastTurnKey` → `_lastMidturnSig`；签名变 → **700ms 防抖**合并连续日志（`midturnDelayMs`，未注入取 `handDelayMs`），换回合首帧仍走 `autoDelayMs`。到期若旧请求在飞先 `cancelInFlight()`，D56 `_runToken` 保证晚到 cancelled 不踩新状态。
- **两道守门**：无可用操作 → `skipped/no_action` 不刷模型；发现三选一活跃 → 暂缓，`_pendingReplan` 在 `onDiscoverEnd` 按最新手牌补一次。
- **无感刷新**：回合内 `silent` 保留上一条 ready 的 steps，只加 `refreshing:true`；`trackerCoach.js` 显示「更新中…」，`refreshing` 不进 flashKey（不闪）。换回合首帧仍推 loading。
- 测试第 34 节（11.5KB）：签名四要素、守门三类、打牌触发、事件合并、无操作跳过、发现让路、取消不留 loading；同步修 18b/19 夹具。

---

**Prompt 提智：把已有的卡牌效果真正喂进去 + 拆掉模板复读（2026-12-11，D57）**

- **症状**：真机对局里模型按牌名瞎编效果（「皎洁月光」硬套「保命防横扫」）。**不是模型不听话，是三处喂料断了。**
- **断点一 · 发现三选一完全没喂效果**：`enrichDiscoverCandidates` 的签名是 `{ cardIdIndex, entities, deck }`——**没有 `cardTextIndex`**。它取文本靠 `c.text || meta.text`：
  - `c` 来自 `choice:start`，payload 只有 `{entityId, zonePos, zone, cardId, entityName, isQuest, isSideQuest}`；
  - `meta` 来自线上 dbf-map，`buildCardIdIndex` 只建 `{dbfId, cardId, name, cost, type, isDamage, isQuest}`，**没有 `text` 字段**。
  - 两者都没有 → `rawText` 永远是 `""` → 全部落到 `buildSynthesizedEffect`，每个候选都渲染成「通用牌」。实测连索引里文本完整的费伍德树人、月光指引也全是「通用牌」。
- **断点二 · 场上随从没有效果**：`formatMinionTags` 只输出 `3/3 名字(词条)`。模型看得见「3/3 树人」却不知道它有战吼，光环/亡语/回合结束触发这类「不在身材上的信息」全部丢失。
- **断点三 · 模板复读**：发现 Prompt 也走 `buildMacroContextLine`，于是三选一里也塞了「留意横扫」；示例还预置了「拿寒冰箭保命，下回合就能解」。小模型直接照抄成结论。
- **修法**：
  - `enrichDiscoverCandidates` 接 `cardTextIndex`，`rawText` 优先取 `getCardEffectText(cardId, cardTextIndex)`；`coachController.onDiscoverStart` 同步传下去。
  - `MAX_EFFECT_CHARS` 30 → **60**。实测三选一 Prompt 只有 436/1000 字，30 字会把「战吼：获得一个临时的法力水晶。如果你在本牌在你手中时消耗过4点法力值…」砍成「…消耗过…」，模型只能把后半句编出来。
  - `formatMinionTags` 为我方/敌方场上随从补 **≤30 字**效果（复用同一份索引）。
  - 一张牌一行的格式化整块拆到 `cardLineFormat.js`（`handManaBudget` / `formatMinionTags` / `formatHandCard` / `buildHandText`），`aiCoach` re-export 保持旧引用可用 —— 它只随「模型看得懂什么」变化，与守门/预算/压缩阶梯的变更频率不同。拆分同时也把 `aiCoach.js` 从 20,569B 拉回 16,990B。
  - `NORMAL_PROMPT_BUDGET` 950 → **1200**。950 时常规局面已经 968 字（手牌全带效果 + 姿态 + 大局观），D55 的习惯锚点每次都被预算守卫丢掉；1200 既容得下场上随从效果，也仍远低于 1600 压缩阶梯。
  - 预警去重：发现侧 `buildMacroContextLine({ includeWarning: false })` 只留定位；出牌侧若 `buildKeyTurnWarning` 有值，大局观也闭嘴——**同一回合最多一处，优先留更具体的「防关键回合」**。
  - 发现侧 tone 示例改中性（「这张能补伤害 / 这张太卡手」）。
  - 两侧各加一条硬规则：「效果以牌面给出的为准；标了 `[效果未知]` 或没写效果的牌，只谈费用、身材和类型，严禁自己编效果」。
- **`[效果未知]` 的判据**：索引查不到，且类型必然是法术/武器/地标/英雄 → 标注；随从可能是白板（淡水鳄之类），**无法区分「白板」与「新卡缺数据」，宁少标不误标**。
- **顺带确认的两件事**：
  - 本地索引覆盖率 **7,430 / 7,497** 张可打牌（99.1%），未命中的 67 张全是白板随从，**属正确行为**；清洗残留 HTML / `{0}` / `$` 均为 0。
  - 费伍德树人 `CATA_131` 的索引文本是正确的「战吼：获得一个临时的法力水晶…」—— 模型说「多一个临时水晶」**不是编的，是卡面原文**。
- **数据新鲜度（未解决）**：「皎洁月光」在两份本地源里都查不到（8,342 张里连「皎」字都没有），`.preview` dump 时间 2026-12-03。这类新卡现在会显式标 `[效果未知]`，但要让模型真看得懂，得刷新兄弟仓库的 dump（只读消费，需手动跑爬虫）。
- **测试第 `30` 节（11.7KB）**：发现候选命中真实文本（不再「通用牌」）、缺卡标未知、场上随从带 ≤30 字效果、发现侧无横扫且示例中性、出牌侧「横扫」只出现 1 次、1200 预算下 D55 锚点可注入、`includeWarning:false` 只留定位。
- **被否**：
  - 把 `cardTextIndex` 塞进 `cardIdIndex`（后者是线上 dbf-map 的投影，混进本地数据源会让「线上/本地」两套来源分不清，且 dbf-map 每次刷新都会丢）。
  - 场上随从也给 60 字效果（7 只随从 × 60 字会把 Prompt 顶到 1600 触发压缩阶梯，反而把效果全砍掉）。
  - 随从缺文本也标 `[效果未知]`（白板随从会被误标成「信息缺失」，模型反而不敢拍怪）。
  - 发现侧保留预警、只改示例（预警是最强的模板信号，光改示例治不了复读）。
  - 出牌侧删掉 `buildOppWarning` 只留 `buildKeyTurnWarning`（前者能吃到 `oppKeyCards` 里确认的解牌，更准；后者是职业模板。两者都要，只是不许同时出现）。
  - 把 `NORMAL_PROMPT_BUDGET` 直接提到 1600（等于取消常规预算，压缩阶梯失去意义）。

**卡牌文本三源与清洗（2026-12-11，D58）**

- **最后一环**：D57 修了喂料，但索引只读 collectible（8,342 张）——「皎洁月光」`TLC_100t12/t22/t32` 是**非 collectible 衍生牌**（0 费，「你的下一个法术拥有法术伤害+1/+2/+4」），永远查不到，只能标 `[效果未知]`，模型于是自由发挥。
- **优先级反转**：旧 payload `card_texts.js` 当主源，把官方已改写的卡盖回旧文本，且自带 `&` 软换行与 `~GAMEPLAY ASPROXY` 占位（实测 97 条 `&` / 3 条 `~GAMEPLAY` 进了索引）。新顺序：`cards.all.json`（全量 36,803）→ `cards.latest.json`（collectible，老仓库回退）→ `card_texts.js`（只补前两源都缺的）。
- **索引** 6,652 → **30,695**（旧键一个没丢）；文本真正变了的只有 **17** 张（`&` 一清，其余 95 张就和官方一致了）。`EDR_001` 从错的「随机获取一张梦境牌」变成「随机将2张法师法术牌置入你的手牌」。
- **印刷值仍取 collectible**：全量在时用 `collectible === true` 从同一份 rows 筛（省掉 3.47MB 二次解析），筛不出来才回退 `cards.latest.json`；36,803 条全建会顶掉真卡数值。
- **清洗**：`&` 直接删；`~GAMEPLAY\b[\sA-Za-z0-9_-]*` 只删 ASCII 尾巴（`1~2点伤害` 这类区间不受影响）；顺带去掉了 `stripCardText` 末尾一次冗余的 `\s+` 归一。
- **代价**：启动 91ms → **~195ms**（10.27MB `JSON.parse` 占 130ms，31,617 条清洗 ~60ms）。要再降只能挪到窗口之后异步或加磁盘缓存，本轮不做。
- 测试第 `31` 节（9.1KB）：清洗与 `~` 区间不误伤、全量压子集压旧 payload、缺 all 回退 latest、官方两源全缺才用旧 payload、全量表按 `collectible` 筛印刷值、皎洁月光三张命中真实效果且不再标未知（空索引反向对照仍标）。

**卡组「高手攻略卡」按需注入（2026-12-11，D59）**

- **为什么**：3B/7B 只看得到盘面，不知道这套牌的赢法，拿到皎洁月光就随手打。攻略是**卡组层**知识，与姿态/牌面效果的变更频率不同，单独成模块。
- **新模块** `deckPlaybook.js`（零 Electron）：`loadPlaybooks(filePath)` 路径外层注入，缺文件/坏 JSON 回退 `[]`，不挡启动；`resolvePlaybookHints(playbooks, context)` 纯函数，按卡组名/原型关键词 + 职业命中，最多 **2 条**，优先级 `comboLocks`（**仅手牌真有那张牌才触发**）> `matchups`（对手职业键 / `DEFAULT`）> `winCondition`，整行硬顶 **90 字**。发现模式只取一句赢法，**≤35 字**，不给配合锁与对阵预警。
- **数据** `data/playbooks.json`（2.3KB）：2 份示例（月光德 / 控场法），顶部 `_说明` + `_字段规范` 写清字段；零配置启动即生效，照格式加卡组即可。
- **接入**：`main.js` 只注入路径与装配（resolver 另放 `playbookHint.js`，否则 main 破 20KB）；出牌走 `trackerPush`、发现走 `parserEvents`，共用同一个 resolver；`coachController` 只把 hint 放进 `_latestCtx` / `_activeDiscover`，状态机未动。
- **Prompt**：出牌插 1 行 `【卡组思路】` 在姿态之后、steps 规则之前，纳入 **1200** 预算；超预算**先丢攻略、再丢习惯锚点**，姿态与步骤规则永不让位（从 `header` 变量本身删，压缩阶梯不会加回来）。发现侧守 1000 字上限。
- 测试第 32 节（12.3KB）：加载回退、命中与未命中、配合锁手牌精确触发、对阵键与 DEFAULT、90/35 字硬顶、双 Prompt 注入、1200 预算让位、resolver 装配。

**英雄技能末位兜底（2026-12-11，D60）**

- **症状**：教练建议 `01 英雄技能 → 02 打出 纳拉雷克斯，龙群先锋`，理由编成「先激活纳拉雷克斯」。真因两条：本地 `playAdvisor` 的技能分 0.6 + `curMana*3.0` 打满奖励把技能当等价手牌凑费；`aiCoach` 的 steps 规则只说「非补刀别硬点技能」，**没约束位置**，7B 就把技能排到 01 位。
- **打分**：`HERO_POWER_BASE_SCORE` 0.6 → **0.35**（远低于最低手牌 1.5）；补刀/斩杀边缘仍给高分不变。
- **末位兜底闸**：`searchBestCombo` 的 dfs 里，普通技能（非补刀/抽牌）在「还有可出手牌且尚未选任何手牌」时不许占位——先摆手牌组合，技能只填剩余费用；无手牌/高费打不起/能补刀时照常可出。
- **排序**：三处 `sort` 收口到 `sortPlayActions`——抽牌/配合技能（生命分流、法力/激活类）**前置**，普通技能**强制末位**（费用升序不再能把 2 费技能顶到 01）。
- **Prompt**：steps 规则改成「普通英雄技能默认仅作余费兜底并排在出牌之后，除非需要抽牌或补刀解场」，**不新增行**以守 1200 预算。
- 测试第 33 节：基础分、抽牌前置/普通后置、随从排在技能前、有牌先出牌、兜底不误杀补刀、Prompt 位置硬约束。
