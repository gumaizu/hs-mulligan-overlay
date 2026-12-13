# 决策归档 15：D83 云端裁判 / D84 发现三选一上云 / D85 对局台账（2026-12-13）

> 承接 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。D84 收尾时主卷已 15,994B，写入 D84 会破 16KB；archive-14 已 14,896B，再迁 D83 会破 18KB，按十进制口径新开本卷。
> D85 收尾时主卷 14,524B，再写 D85 会破 16KB，按同一条规矩把 D84 整段迁入本卷（D83 全文在前）。
> D86 收尾时主卷 15,990B，再写 D86 会破 16KB，把 D85 一并迁入本卷。

### D83 零依赖 `.env.local` + Gemini 云端裁判（保留本地硬闸门）（2026-12-13）

- **问题**：本地 7B 到顶（16% 层落 CPU、热态 4.4~6.4s），换强模型只能走云端；密钥要么敲命令行（重启就丢）要么硬编码（必进 git），而云端模型不认我们的盘面口径，照样给「2 费打火球」这种打不出来的线。
- **零依赖加载**：`core/envLocal.js`（纯 Node，只用原生 `fs`）——`parseEnvText` 按行解析 `KEY=VALUE`，跳空行/注释/无等号行，兼容 `export KEY=`；`loadEnvFile` **只补空缺**（已有非空值保留并记入 `kept`），文件缺失/读失败静默（`loaded:false`，绝不挡启动）。`main.js` 顶部一行 `loadLocalEnv()`。
- **防泄漏**：`.gitignore` 显式加 `.env` / `.env.local` / `.env.*.local`；`.env.local.example` 入库作模板（`COACH_PROVIDER=gemini` / `GEMINI_API_KEY=请替换为你复制的AIza密钥` / `COACH_MODEL=gemini-4-hydrogen`），`.env.local` 由它复制生成。
- **通道判定**（`core/coachProvider.js`，纯函数）：`resolveProviderConfig(env)` → `{provider, requested, configured, reason, apiKey, model, url, timeoutMs}`。`isUsableKey`：非空、无中文、不命中占位符正则（`请替换|替换为|你的|填入|密钥|placeholder|your_key|changeme|xxxx`）、长度 ≥16；不满足则 `provider` 回落 `ollama` 且 `apiKey` 清空——无效密钥绝不往下游传。
- **请求形状**：`generativelanguage.googleapis.com/v1beta/openai/chat/completions` + `Authorization: Bearer <key>`，body `{model, messages, temperature:0.35, reasoning_effort:"low", response_format:{type:"json_object"}}`；`extractGeminiContent` 认字符串与分段数组。
- **客户端**（`main/geminiClient.js`）：与 `OllamaClient` 同一契约（`{ok,status,advice,latencyMs,model,engine}`），6s AbortController 超时 → `timeout`；缺 key 直接 `not_configured` 且**不发请求**；错误信息过 `redactSecret`。
- **接线**：`CoachController` 新增可选 `cloudClient`，`_activeClient()` / `_activeEngine()` 每次按 env 判定；`_cancelInFlight()` 取消两条通道；发现三选一仍走本地 7B。
- **硬闸门**（`main/coachResult.js`）：结果统一进 `applyCoachResult` —— ① 选定路线 `plays` 过 D82 `validateManaSequence`（法力字段两种形态都认，都取不到就跳过）；② **云端**自拟 steps 再按手牌费用过 `planCostWithinBudget`，超费 → `gateBlocked` 并换 `buildFallbackSteps` 的 Top-1 合法线；连合法线都没有返回 `null`（宁可不给建议）。本地 7B 费用口径不动（D79 parser 已管方案 C）。
- **UI**：状态带 `engine`（`local`/`ollama`/`gemini`）+ `engineLabel`；`trackerCoach.js` 用 `coach-meta` 渲染三档标签，**以本条状态自带 `engine` 为准**（缓存里的本地硬算不被通道覆盖）。
- **体积**：`coachController` 已 19.9KB 顶线，顺带拆出 `coachDiscover.js`（发现三选一，`ctrl` 首参）、`coachResult.js`（收口 + 闸门）、`coachClients.js`（装配 + env），`main.js` 回到 19.5KB。
- **踩到的坑**：
  - 用 `str.index` 找 `if (res.ok && res.advice)` 做尾部替换，命中了**发现**段同名代码，一次删 294 行；改用 `rindex`。
  - `planCostWithinBudget` 只认 `snap.mana.avail`，日志侧给的是 `me.mana.avail`，合法方案被误判超费（29/34 节连挂）→ 加 `withManaView` 归一。
  - 费用闸对本地 7B 也开时，34 节「2 费打火球」被拦成错误态；改为只对云端收紧。
  - `.gitignore` 写 `.env` 挡不住 `.env.local`（不按前缀匹配），必须显式写全。
- **测试**：新增 50 节（env 解析/不覆盖/缺文件静默 · 占位符与缺 Key 回退 · URL+Bearer+`reasoning_effort`+脱敏 · 缺 Key 不发请求 + 超时降级 · 云端超费线被拦换 Top-1 · 引擎标签）。
- **验收**：`replay:test` 50 节全过；`smoke` PASS；`check:size` 208 文件 0 豁免；`git status` 无 `.env.local`。
- **被否**：引 `dotenv`（为一个 `KEY=VALUE` 解析多一个依赖不值）；密钥进 `config.json`（会进备份同步，泄漏面更大）；云端接管发现（短请求延迟不可控，3 张候选 7B 够用）。

### D84 发现三选一接入 Gemini 云端通道（2026-12-13）

- **问题**：D83 把云端限定为「裁判」，`coachDiscover.js` 写死 `ctrl.ollamaClient.generateDiscoverAdvice`。真机换了有效 53 位密钥、出牌裁判已走 Gemini 后，触发发现仍显示「AI 发现 · 未连接」——根因是发现请求发给本机 11434，与密钥无关。
- **`geminiClient.generateDiscoverAdvice`**：补全实现，与 `generateCoachAdvice` 共用 `_requestJson`（Bearer + `reasoning_effort:"low"` + 6s AbortController 超时），解析沿用 `core/discoverCoach.parseDiscoverResponse`（候选数 / 空场反幻觉 / 理由截断口径与本地 7B 完全一致），不再保留 `not_configured` 空壳。
- **`coachDiscover` 按通道取客户端**：`clientOf(ctrl)` 统一走 `ctrl._activeClient()`（`COACH_PROVIDER=gemini` 且密钥有效 → `geminiClient`，否则本地 7B）；`startDiscover` / `endDiscover` 的 `cancelInFlight()` 也只取消**本次实际使用的客户端**（记在 `ctrl._discoverClient`），换通道时额外取消旧客户端，避免误伤另一条通道的在飞请求。
- **降级不卡死**：云端返回 `ok:false`（超时 / 网络错 / 非法 JSON / `not_configured`）且不是 `cancelled` 时，自动改调本地 7B；延迟累计两段，状态 `engine` 标成实际出结果的通道。即便本地也没连上，也只是显示「未连接」，绝不会把悬浮窗留在 `loading`。`cancelled` 或发现已被别处接管时直接退出，不覆盖新状态。
- **拆分与体积**：`geminiClient` 6.5KB、`coachDiscover` 约 5.4KB，仍远低于 20KB；本批没有新增文件，`check:size` 仍为 208 文件 0 豁免。
- **坑**：`generateDiscoverAdvice` 返回的是 `{ok, status, advice, latencyMs, model}`，不是 `advice` 本身——单测第一版直接读 `result.pick` 误判失败。
- **测试**：50 节补 `testCloudDiscover`：Mock fetch 验 OpenAI 体 + `reasoning_effort` + Bearer + `parseDiscoverResponse` 回真实牌名；控制器层验 gemini 通道只打云端不打本地 7B、状态 ready/pick/engine；云端超时后再验本地兜底被调用一次、延迟累计、engine 降为本地。
- **验收**：`replay:test` 50 节全过；`smoke` PASS；`check:size` 208 文件 0 豁免。
- **被否**：发现侧整体砍掉本地 7B 只留云端 —— 弱网 / 云端限流时玩家连三选一建议都没有；保留本地兜底更符合「零外挂、能本地就本地」的定位。

### D85 对局台账：已出牌状态机 + 剩余牌库 / 双方已交牌 Prompt 注入（2026-12-13）

- **问题**：云端裁判只看得见「现在」——手牌、场面、血线，不知道我方牌库还剩几张解、对手交了几张群解，「还要不要留解」「能不能拖」全靠猜。
- **只补缺的那一块**：对手已出牌早有权威口径 `buildOpponentPlayedCards`（全表扫描、幂等），再写一套增量版只会多一个「两个数对不上」的 bug 源；我方已出牌此前完全没记（`outOfDeckOriginal` 把在手上 / 在场上 / 进墓地混在一起）。所以 `core/cardLedger.js` 的状态机**只做我方已出牌**。
- **状态机口径**：按 `entityId` 存上一帧 `{zone, cardId}`，只认 `HAND → PLAY / SECRET`（与 `card:played` 同口径）；`HAND → GRAVEYARD` 是弃牌 / 爆牌，不算打出；`DECK → PLAY` 是拉出来的，也不算「从手里打」。硬币与对手实体不计，同名牌按 `cardId` 合并成 `count`。
- **回溯安全**：`displayTurn` 倒退一律 `reset()`——重放会把同一张牌再走一遍迁移，宁可丢掉重放前的历史，也不把一张牌算两次；`FULL_ENTITY - Updating` 换牌面时按新实体处理，不结算那次迁移。
- **牌库行不重算**：剩余列表直接吃 `buildPlayerCards` 的结果（初始构筑 − 离库 + 洗入），`cardLedger` 只负责挑牌与压缩。同一条口径只留一处，数字才和记牌窗一致。
- **两行摘要**：`【牌库】剩9：横扫x1 火球术x2 …另3种`（关键牌优先、同费按费用升序、剩余 0 剔除、超 7 种折叠）；`【已交】我 寒冰箭x2｜敌 横扫x2 奉献x1`（只认群解 / 单解 / 直伤 / 保命 / 资源五类，**衍生牌不算**——发现出来的解牌不消耗牌库那一张，算进去会虚报「他解牌用完了」）。
- **降级**：无初始卡组 / 中途接入 → `【已知牌】…（无完整牌库，只记已见）`，绝不出现「剩 N 张」这种确定性措辞；没有卡牌文本索引 → 已交行整行省略（认不出关键牌就别说话）；一条信息都没有 → 空串，Prompt 一个字都不加。
- **注入点**：出牌 Prompt 在【手牌】之后、【备选】之前；发现 Prompt 在【场面】之后、【候选】之前。两行合计 ≤190 字，远低于 200 token 目标。出牌侧超 1200 预算时台账排在让位链**最后**（攻略 → 推演 → 战斗硬算 → 台账），steps 规则与姿态永不让位。
- **顺手修掉的坑**：`buildCoachPrompt` 的压缩阶梯原先按 `bodyLines[0..3]` / `[5]` 取下标，插一行就整体错位（D46 已经踩过一次）；这次改成先命名再拼数组，后续再加行不会再错。
- **裁判模式不注入**：`buildJudgePrompt` 只有 520 字预算、只让模型在 A/B 之间选，两条线的步骤都由本地给——加台账纯属烧 token。
- **测试**：拆两节防 20KB 红线——51 节测状态机与两行摘要（首帧不结算 / 同落点不重复 / 回手再打 / 硬币与对手不计 / 换牌面跳过 / 回溯重置 / 降级 / 上限 / 截断），51b 测接线与 Prompt（快照透传、抽牌扣库、打出计次、IDLE 清空、注入位置、空串零字数、预算让位、候选完整保留）。
- **验收**：`replay:test` 52 节全过；`smoke` PASS；`check:size` 213 文件 0 豁免。
- **被否**：① 给对手也写一套增量状态机——与现有权威口径重复，必出两个数；② 把台账挂在 `opponent` 快照下——层级错位（真踩了一次），渲染层也不该读教练字段；③ 无词库时列出所有已出牌——认不出关键牌，白烧 token 还误导。
