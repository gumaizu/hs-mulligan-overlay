# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D28 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。本文保留 D29–D34。

## 红线速查（D1–D16 一句话摘要，细节见归档）

- **D1 信息克制**：删比加值钱，只给改变出牌决策的信息；**D4** 三态（在手 / 未露面 / 已出）+ 一行汇总，不做概率云。
- **D9** 不确定写 `≤N`、只许「推测」（表里没有 ≠ 他没有）；**D10** 原型 `hits ≥ 3` 且高出 2 才换，不锁死也不裸重算。
- **D6/D11** 已出折叠（活跃 ≤6 / 已出 ≤2 / 其余 `+N`）；**D8** 明牌必须截断；**D13** 概率只进关键牌行且取整；**D15** 奥秘只计数不猜身份。

---

### D24–D28 已归档

贴牌条窗口与槽位（D24）、发现选牌判据（D25）、面板去重（D26）、字号放大与 `compact` 降级（D27）、发现牌胜率与样本门槛（D28）——全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D29 本地实时出牌建议 Phase 1：完整战局快照 + `tacticalEngine` 拆分（2026-12-10）

- **目标**：补全 `Power.log` 盘面与资源字段，产出 `< 3KB` 精简 `boardSnapshot` 供后续本机 Ollama 3B/4B 复用；同时将超标豁免中的 `tacticalEngine.js`（35.9 KB）按职责拆回 `≤ 20 KB` 红线内并增强剧毒/复生/地标战术逻辑。
- **实现边界**：
  1. `powerParser.js` / `tagApplier.js` / `parserViews.js` 补齐 `DURABILITY`、`OVERLOAD_OWED`、对手可用/最大水晶、`opponentHeroPower`、`friendlyWeapon` / `opponentWeapon`、`friendlyLocations` / `opponentLocations`、以及 `LIFESTEAL` / `POISONOUS` / `REBORN` / `ELUSIVE` / `SILENCED` / `LOCATION_ACTION_COOLDOWN`；
  2. 新增 `src/core/boardSnapshot.js` 输出精简 `boardSnapshot`，通过 `trackerEngine.buildSnapshot({ boardState })` 挂载；
  3. 拆出 `src/core/lethalSolver.js`（剧毒过嘲讽与复生嘲讽求解）与 `src/core/playAdvisor.js`（剧毒/吸血/复生交换权重 + 地标占格扣除 `7 - minions - locations` + 就绪地标提醒不污染 `plan.plays`）；`tacticalEngine.js` 保留原导出契约并新增 `boardContext` 与 `buildBoardSnapshot` 转发，摘除 `LEGACY_OVERSIZE` 豁免；
  4. UI 复用 `#tacticalBar` / `#tacticalStepsBox`，在展开步骤顶部显示 `.tactical-context` 摘要行，不新增独立窗口；回归用例 `17-board-snapshot.js`。

### D30 本地实时出牌建议 Phase 2：本机 Ollama（`qwen2.5:3b`）教练（2026-12-10）

- **定位**：「本地规则算死账 + 本地模型当教练」——只要 `lethalSolver` 判定当前回合可斩杀，`shouldSkipAiCoach()` 一票否决直接跳过，**绝不调用 Ollama**，防止小模型漏斩或算错数。
- **架构拆分**（单文件 `≤ 20KB` / `src/core/` 零 Electron）：
  1. `src/core/aiCoach.js`：盘面指纹 `buildBoardSignature`、选择题型 Prompt 拼装 `buildCoachPrompt`（结合 `boardSnapshot` + `playAdvisor.alternatives` A/B 方案，硬控 `≤ 1200` 字符）、容错 JSON 解析与展示总字数 `≤ 60` 截断；
  2. `src/main/ollamaClient.js`：调用本机 `http://127.0.0.1:11434/api/generate`（`format` JSON Schema + `keep_alive: "10m"` + `num_ctx: 1024`），`AbortController` 6000ms 超时与新请求取消旧请求，超时/离线均静默回退；
  3. `src/main/coachController.js`：我方回合 600ms 防抖自动触发 + 手动按钮/`Alt+A` 触发 + 同盘面签名缓存；
  4. UI 复用 `#tacticalStepsBox` 内新增 `#aiCoachBox` 与设置抽屉 Ollama 配置项，零新增窗口；离线 mock 单测 `18-ai-coach.js`。
  5. **方案 1 增强（大局观 + 防复读）**：新增 `src/core/coachContext.js`，注入攻守角色定位（`inferTacticalRole`）与对手下回合费用段关键牌/AOE 预警（`buildOppWarning` 优先复用 `opponentPredictor.keyCards`、缺失回退职业曲线表）；`sanitizeCoachOrder()` 按实际手牌张数与可攻击随从数折叠小模型单张复读，并保留真 2 张手牌与「场上进攻 + 手牌打出」的合法同牌名步骤。

### D31 Phase 2 方案 2：「发现 / 抉择」实时 AI 推荐（2026-12-10）

- **选牌事件分轨**：`choiceParser.js` 保持原有 `discoverCards`（仅 3 张用于贴牌条）零回归，同时为 2~4 张 `ChoiceType=GENERAL`（发现/抉择/探底，严格排除 `MULLIGAN`）发射 `choice:start` / `choice:end`，并在 `TURN` 切换时强制清理。
- **模块与竞态优先级**：新增纯 Node `src/core/discoverCoach.js`（剥离 HTML 标签 `≤ 30` 字效果、复用 `coachContext` 大局观、Prompt `≤ 900` 字、整数 `pick` 范围校验、`num_predict: 64`）；`CoachController.onDiscoverStart()` 触发瞬间立即 `abort()` 在途普通出牌请求，选完后立即恢复原普通建议或斩杀展示；`#trackerCoachCard` 用亮青色 `#38bdf8` 区分发现态，离线测试见 `19-discover-coach.js`。

### D32 AI 教练输出防胡说：数字天书一律判废、理由在标点处收尾（2026-12-11）

- **问题（实战截图）**：`qwen2.5:3b` 在普通出牌建议里偶发把 `order` 写成 `"1-3-2-4-5-6"`——纯位置序号，玩家无法执行；`reason` 写到 30~40 字，被 `trimEllipsis` 从中间切断成半截 `...`。
- **判废三条（`sanitizeCoachOrder`）**：① 含连续数字链（`1-3-2`）；② 去掉数字/标点/空格后中文 `< 2` 字；③ 既未命中当前手牌名、场上随从名、地标名，也不含动作词（英雄技能/解/打脸/地标/空过/站场…）。任一命中 → **换成 `pick` 对应 `alternatives` 的本地中文步骤**，模型原文不展示。
- **为什么不「修补」模型文本**：3B 的序号是位置指代，起点是 0 还是 1、算不算英雄技能都不确定，没有牌名就还原不出可执行动作；而 `playAdvisor` 早就算过同一套方案，取它的 `steps` 是唯一有依据的文本。判据宁可偏严——误杀的代价只是「用本地推荐」，漏放的代价是玩家照着天书打。
- **兜底也受限**：`fallbackOrderFromAlternatives` 以 `MAX_ORDER_CHARS(22)` 为上界，先拼 3 步 → 再剥「打出 / 费用括号」压缩 → 仍超则退回 `summary`。上限原来写 24，比展示上限多 2 字，导致 23~24 字的兜底又被下游切出 `…`；现在该常量只在 `coachContext` 定义一处、`aiCoach` 引用。
- **`reason` 收尾**：`trimNatural()` 从尾部往前找 `。！？；，`，命中即在该处收（句末标点保留、逗号丢弃）；预算内找不到标点才退化成 `…`。`MAX_REASON_CHARS` 38 → 22，与 Prompt 里的「22 字内」对齐，卡片上稳定两行。
- **被否**：让模型「重写一遍」（3B 重试仍胡说，还多一次 6s 超时风险）；把序号映射成第 N 张手牌（序号语义不明，映射错比不显示更糟）；只在 UI 层过滤（`parseCoachResponse` 是唯一出口，放 UI 会漏掉缓存态与发现态）。
- **已知残留**：`order` 被换成本地步骤时，`reason` 仍是模型原话，可能和步骤对不上（只影响措辞，不影响可执行性）。连理由一起换等于放弃模型判断，暂不做。

### D33 AI 教练：回合内「过牌 / 发现 / 衍生新牌入脑」自动静默重算（2026-12-11）

- **问题**：教练原本只在**换回合**时算一次。回合内过牌、发现选完、衍生牌进手后，手牌已经变了，卡片还挂着上一条基于旧手牌的建议——玩家要么照旧打，要么手动按 Alt+A。
- **判定（`detectNewHandCards` / `hasNewKnownHandCard`，纯 Node）**：比对相邻两帧 `me.hand`，只有两种情况算增量：① 出现新的 `entityId`（抽牌 / 发现入牌 / 衍生）；② 同一实体从无 `cardId` 变有 `cardId`。**打牌只减不增，永不命中**——这条是防刷屏的根，不靠阈值。
- **基线**：换回合第一帧只记录、不判定（该帧本来就由 600ms 回合初触发负责）。另外 `!this._debounceTimer` 保证回合初那 600ms 窗口内抽到的牌不会另排一次重算，避免同一手牌算两遍。
- **防抖与去重**：新牌入脑后 500ms 合并防抖（连抽 2~3 张只发 1 次）；发起时 `OllamaClient` 先 `cancelInFlight()` 掐掉在途请求；盘面指纹仍参与去重，同手牌组合命中缓存不重发。
- **费用门槛**：`mana.avail > 0`，或新进手的牌是**已知 0 费**（幸运币 / 0 费衍生）。0 费空过且新牌要费时，重算也不会有新结论，白烧 3B 的 1~6s。
- **优先级**：斩杀仍由 `shouldSkipAiCoach()` 一票否决（红卡置顶、零 Ollama 调用）；发现弹窗期间 `onDiscoverStart` 清掉待发重算并冻结手牌基线，`onDiscoverEnd` 后新牌进手自然触发一次——这就是「发现完直接告诉你刚拿的牌怎么打」。
- **无闪烁**：静默重算走 `_execute({ silent: true })`，不推 `loading`，卡片保留上一条建议直到新结果回来再闪。UI 零改动、零新窗口。
- **被否**：按 `handCount` 变化触发（打牌也变，必然刷屏）；监听 `card:draw` 事件（`src/core` 拿不到，且衍生牌不走抽牌事件）；把重算塞进渲染层（`src/core` 之外无判定，且穿透窗口不该有业务逻辑）。
- **已知残留**：新牌到结果回来之间（最长 6s 超时）显示的是旧建议，可能误导；真机观察后再决定是否改成轻量 loading。

### D34 AI 教练语气拟人化：老哥人设 + 禁用套话 + 温度 0.35（2026-12-11）

- **问题**：实战里 `reason` 是「有效解决敌方威胁」「同时留有后续空间」这种客服腔，不像坐在旁边看牌的人在说话；玩家读它没有代入感，也不会因此改变出牌。
- **人设**：`coachContext.COACH_PERSONA` = 「坐在旁边看牌的炉石老哥，说大白话，用炉石黑话（解怪、抢脸、防扫场、防AOE、卡手、过牌、站场、偷鸡、贪、卖血）」。出牌与发现两个 Prompt **共用这一处常量**，改语气只改这里。
- **禁用套话**：`BANNED_TONE_PHRASES`（有效解决 / 减少敌方威胁 / 同时留有后续 / 合理利用 / 提升胜率）直接写进 Prompt。**不做后处理替换**——把「有效解决」换成「解掉」会把句子改成语病，模型重写一遍又可能改错结论，宁可只在前端约束。
- **两句范例**（只学语气，内容按本局重写）：出牌 `先把嘲讽过掉再铺，下回合防对面扫场 / 别解了直接抢脸，对面没奶`；发现 `拿火球留着偷鸡，7费太卡手 / 拿寒冰箭保命，下回合就能解`。范例是语气的锚，不是内容的锚，所以必须带「按本局重写」。
- **温度 0.15 → 0.35**：JSON Schema 已经锁住结构，抬高温度只影响措辞。实测同一盘面从「B方案利用4费火球术直接对嘲讽怪造成大量伤…」变成「先把嘲讽解了再打脸，留火球防对面AOE」。
- **顺带修的两处**（都是真实联调暴露的）：
  1. `order` 超长不再切半截：新增 `compactOrderStep` / `fitOrderText`，先剥「打出」/身材 `4/3`/费用括号、把「使用英雄技能：火焰冲击」归一成「英雄技能」，仍超才按 `→` 边界丢尾步并带 `…`。
  2. 模型把模板占位说明当理由返回（`"reason":"22字内一句大白话"`）时，`isPlaceholderReason()` 判空——卡片少一行理由，但不展示模板话。
  3. 发现 Prompt 原本被 `trimEllipsis` 压成一行（`\n` 变空格），改用 `clipText` 保留分段。
- **被否**：只调温度不改 Prompt（措辞仍客服腔）；范例用本地方案动态生成（等于把答案喂给模型，还会被照抄）；提高 `num_predict` 让它多说（卡片放不下，22 字是宽度决定的）。
- **已知残留**：3B 仍会偶发别扭语法（「先把迅猛龙先锋解掉海盗」），以及模仿范例句式（「拿X留着偷鸡」）；这是 3B 的表达上限，靠 Prompt 修不动，只能靠换模型。

### D35 AI 教练默认模型升级 `qwen2.5:7b` + 超时 10s（2026-12-11）

- **背景**：3B 的措辞和牌名质量到顶了（D34 已知残留），换 7B 是唯一不换架构就能提质量的路径。本机 RTX 3060 Laptop 6G，`ollama pull qwen2.5:7b`（4.7GB）。
- **实测（炉石未开，`num_ctx=1024`、`num_predict=96`、temp 0.35）**：
  - `ollama ps`：`5.0 GB`、`16%/84% CPU/GPU` —— **不是全 GPU**，约 1/6 层在 CPU。
  - 冷加载：**8851ms**（含权重加载），所以 6000ms 超时必然误杀，放宽到 **10000ms**。
  - 盘面变化的热延迟（5 个不同盘面）：min 889 / median **1049** / max **1494** ms；发现三选一 3 组：max 907ms。
  - **坑**：同一 Prompt 重复调用会命中 Ollama 的 prompt cache，测出 1.3s 的假快；实战每回合盘面都变，必须用不同盘面测，否则门禁结论是错的。
- **决策门禁**：热延迟 < 1.5s → 切换。实测 median 1.05s、max 1.49s，通过。
- **默认值与迁移**：`configStore.aiCoachModel` 改 7b；已落盘的旧默认 3b 靠 `aiCoachModelUpgraded7b` 标记**只迁一次**，用户手改回 3b 后不会被下次启动顶回去。设置抽屉仍可手改，属于「默认值」不是「锁死值」。
- **被否**：保持 6s 超时靠重试兜底（冷加载 8.8s，第一次必然失败且要等 6s 才降级，体验更差）；直接把 3b 删掉（6G 显存下 7B 不是所有场景都稳，留退路）；用 `gemma3:4b`（没到 2.5s 的失败线，没必要换一套语气基线）。
- **已知风险**：5.0GB/6G 已接近上限，开炉石后 VRAM 争用会把更多层推到 CPU，实战延迟会高于本次实测；真机觉得慢就在设置里改回 `qwen2.5:3b`。

### D36 英雄技能降权 + 出牌步骤竖排（2026-12-11）

- **问题（实战截图）**：① 有 2 费优质随从可打时，教练仍把英雄技能排进顺序里，等于用 2 费换 1 点伤害，白亏一张牌；② 出牌顺序是 `冰川裂片 → 寒冰箭 → 英雄技能` 这种横排箭头，在 260px 窄窗里要么被 `…` 切掉尾巴，要么读不出「先哪步后哪步」。
- **降权做法**（`playAdvisor`）：英雄技能从「按费用线性加分」改成三档定分：
  - `HERO_POWER_BASE_SCORE = 0.6`（原 1.6）——**严格低于同费手牌最低的 1.5**，所以只要手上还有能打的牌，组合分必然压过技能；
  - `HERO_POWER_FINISH_SCORE = 4.0 + cost·0.4`——技能伤害 ≥ 某只残血随从的剩余血量时给（补刀）；
  - `HERO_POWER_RACE_SCORE = 2.2 + cost·0.2`——`oppEffectiveHp <= 12` 时给（抢血 / 斩杀边缘）。
  - 三档之外的场景只剩 `curMana*3` 的费用项撑着：空手或全是打不出的高费牌时，技能仍会被选进「填费」，不会出现「有 8 费却建议空过」。
  - 上下文靠 `searchBestCombo` 新增 `survivingEnemyList` / `oppEffectiveHp` 传入（`planTurnPlay` 里从 `aliveEnemies` 减去已斩杀目标、从 `opponentHero` 算有效血量含护甲），4 处调用点同步补参。
  - Prompt 侧加一句「优先打高效手牌，非补刀或空过不要硬点英雄技能」——算分兜底，Prompt 只做一致性提醒，不承担判定。
- **竖排做法**：**协议不动**。JSON 与 `parseCoachResponse` 仍然用 `→` 连接，只在渲染层 `trackerCoach.renderOrder()` 按 `/\s*(?:→|->)\s*/` 拆成 `<div class="coach-order-step"><span class="coach-order-idx">1.</span><span>牌名</span></div>`。序号 `#94a3b8` 低饱和、牌名 13px/700 亮白、行距 1.28，`.coach-order-list` 用 `flex-direction: column`。`syncHeight()` 读 `offsetHeight` 自适应高度，不需要手工算行数。
- **上限 22 → 36**：横排 22 字是宽度逼出来的，竖排后每行只放一个牌名，36 字能容纳 3–4 步而不换行。`fitOrderText()` 同时改为**始终压缩**（原来只在超长时才 `compactOrderStep`），剥掉「打出」/身材 `4/3`/费用括号、把「使用英雄技能：火焰冲击」归一成「英雄技能」，保证每行都是纯牌名。
- **测试**：`18b` 加三条（同费有寒冰箭时不出现英雄技能 / 对手 12 血以下技能入选 / 空手时技能入选填费）；`18` 兜底上限断言改用导出的 `MAX_ORDER_CHARS`；smoke 断言 `#trackerCoachCard` 的 `.coach-order-step` 恰好 2 行且含「挂任务」「英雄技能」。
- **被否**：
  - 把英雄技能直接从候选里剔除——空手/卡手时它就是唯一能花的费，剔除会让教练建议「空过」；
  - 改 JSON 协议让模型直接输出数组——多一层结构模型更容易吐坏，且 `sanitizeCoachOrder` 的整条清洗链要重写；
  - 卡片整体加高——顶栏是贴边悬浮的，变高会盖住手牌；
  - 按字数硬切 `order`——会切出「寒冰…」这种半截牌名，必须按 `→` 边界丢整步。
