# 决策归档 15：D83 零依赖 `.env.local` + Gemini 云端裁判（2026-12-13）

> 承接 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。D84 收尾时主卷已 15,994B，写入 D84 会破 16KB；archive-14 已 14,896B，再迁 D83 会破 18KB，按十进制口径新开本卷。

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
