# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)；**D45–D49 已归档** → [`decisions-tracker-archive-6.md`](./decisions-tracker-archive-6.md)；**D50–D54 已归档** → [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)；**D55–D57 已归档** → [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)；**D58–D62 已归档** → [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)；**D63–D69 已归档** → [`decisions-tracker-archive-10.md`](./decisions-tracker-archive-10.md)；**D70–D73 已归档** → [`decisions-tracker-archive-11.md`](./decisions-tracker-archive-11.md)；**D52 / D74–D76 明细** → [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)；**D77–D79 明细** → [`decisions-tracker-archive-13.md`](./docs/decisions-tracker-archive-13.md)；**D80–D82 明细** → [`decisions-tracker-archive-14.md`](./docs/decisions-tracker-archive-14.md)。本文保留 D83。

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

### D52 已归档

core 层最后两项体积债（`deviationReport` 纯函数 / `planInputs` 候选池）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

### D53–D54 已归档

渲染层 `app.js` 按视图拆六块（D53）、`styles.css` 按面板拆两块且豁免名单归零（D54）——全文见 [`decisions-tracker-archive-7.md`](./decisions-tracker-archive-7.md)。结论仍在生效。

### D55 已归档

正向稳健习惯记忆：四类正面命中 / 两本账分离 / 三道闸锚点 / Prompt 950 预算守卫 / 复盘卡「稳健亮点」——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。**D70 已整体移除，仅留历史记录。**

### D56 已归档

教练卡「思考中…」残留（`_runToken` + 取消回退 + 发现顺序）+ 冷启动预热与超时分档 15s/25s——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。结论仍在生效。

### D57 已归档

Prompt 提智：发现候选接 `cardTextIndex` / 场上随从补 ≤30 字效果 / 缺卡标 `[效果未知]` / 预警去重（同回合最多一处）/ `NORMAL_PROMPT_BUDGET` 1200 / 格式化拆出 `cardLineFormat.js` ——全文见 [`decisions-tracker-archive-8.md`](./decisions-tracker-archive-8.md)。结论仍在生效。

### D58 已归档

卡牌文本三源与清洗（`cards.all.json` → `cards.latest.json` → `card_texts.js`；非 collectible 衍生牌入库；`&` / `~GAMEPLAY` 清零；索引 6,652 → 30,695；启动 91ms → ~195ms）——全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。


### D59 已归档

卡组高手攻略卡按需注入（`deckPlaybook` / `playbooks.json` / 最多 2 条 90 字 / 发现侧 35 字 / 1200 预算让位）——全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。


### D60 已归档

英雄技能末位兜底（`playAdvisor` 基础分 0.35 + 末位兜底闸 + `sortPlayActions` 抽牌前置/普通后置；`aiCoach` 位置硬约束）——全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。

### D61 已归档

回合内实时重算（签名 / 防抖 / 双守门 / 无感刷新）全文见 [`decisions-tracker-archive-9.md`](./decisions-tracker-archive-9.md)。结论仍在生效。
### D74 已归档

记牌窗「复盘最近对局」一键入口（`panel:audit-replay` / `replayAuditScan` / `auditView`）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

### D75 已归档

高分段 AI 教练地基（零手写卡组画像 / 攻防定位 / 跨职业发现打分）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

### D76 已归档

高分段 AI 教练读牌（对手手牌留存 / 长捏核心牌 / 组合技死捏预警）——全文见 [`decisions-tracker-archive-12.md`](./decisions-tracker-archive-12.md)。结论仍在生效。

### D77 已归档

高分段 AI 教练双路线对比（意图四轴 / 量化差值 / 静默三态 / 强制取舍句三源收口）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。

### D78 已归档

高分段 AI 教练跨回合规划（核心组件保留权重 / 0 费跳费前置 / 信息牌前置）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。

### D80 已归档

权重自学习飞轮 + 裁判模式 + 简单回合短路——全文见 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。结论仍在生效。

### D81 已归档

纯本地 2 层反推（反杀 / 白吃 / AOE 清场预期）——全文见 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。结论仍在生效。

### D82 已归档

跳费步骤显式化 / 逐步行费硬校验 / 交币机会成本与空打铁律 / 光环窗口期——全文见 [`decisions-tracker-archive-14.md`](./decisions-tracker-archive-14.md)。结论仍在生效。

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

## 阈值台账（改数值先看这里，别在业务分支里加特例）

- `tacticalPosture`：`MY_HP_DANGER=12` / `OPP_ATK_PRESSURE=6`（保命要 `敌场攻 ≥ 我场攻×2+5`）/ `TWO_TURN_LETHAL_RATIO=0.6` / `BURN_PER_MANA=1.6`；攻防定位 `BEATDOWN_ROLE_THRESHOLD=2`（差 10 血 / 5 场攻 / 3 手牌各 ±1）。`estimateBurn` 只认卡面写死的「造成 N 点伤害」与「冲锋」。
- `discoverScorer.WEIGHTS`：四档局势权重 + 多标签衰减 + 三条硬红线。
- `handRetention.LONG_HELD_TURNS=4`；`handReadAdvisor`：`CURVE_WINDOW=1` / `BIG_COST=6` / `ENGINE_MIN_COST=4` / `COMBO_MIN_HELD=2` / `MAX_ALERTS=2`。
- `lineComparator`：`MIN_FACE_DMG=3` / `MIN_BOARD_KILL=3` / `HOLD_HAND_SPENT=1` / `HOLD_MANA_LEFT=2` / `INTENT_DISTANCE=1` / `MAX_BLOCK_CHARS=92`。
- `turnOrderRules`：`HAND_ROOM=9` / `DANGER_HP=12` / `CORE_MIN_COST=6` / `PENALTY_CORE=18` / `PENALTY_COMBO=12` / `MAX_PENALTY=24` / `HERO_ONLY_PENALTY=12`。
- `weightLearner`：`CLAMP_LOW=0.65` / `CLAMP_HIGH=1.35` / `MIN_SAMPLES=12` / `HOLDOUT_RATIO=0.2` / `EPOCHS=240` / `LEARNING_RATE=0.35` / `L2=0.03`；`preferenceCollector`：胜 `1.0` / 败 `0.4`。
- `judgeMode`：`MAX_JUDGE_REASON=25` / `MAX_JUDGE_PROMPT=520`；`lineComparator.MAX_BLOCK_CHARS=120`。
- `coachProvider`：`CLOUD_TIMEOUT_MS=6000` / `DEFAULT_GEMINI_MODEL=gemini-4-hydrogen` / 密钥最短 16 字符；`coachResult` 闸门只在 `engine==="gemini"` 时按手牌费用复核。
- `tempoDiscipline`：`COIN_OPPORTUNITY_PENALTY=11` / `COIN_WASTE_PENALTY=35` / `BUFF_NO_TARGET_PENALTY=25` / `AURA_GAP_PENALTY=22` / `AURA_GAP_SLACK=2`。
- `oppCounterSim`：`MAX_COUNTER_PENALTY=90` / `LETHAL_RISK_BASE=70` / `TRADE_VALUE_RATE=4` / `AOE_PER_MINION=8` / `SINGLE_CORE_BASE=8` / `ALL_IN_MULTIPLIER=1.5` / `AOE_FEAR_HIGH=0.65` / `AOE_FEAR_BASE=0.25`；权重 `simCounterRisk` / `simAoeFear` 默认 1.0。
- `tradeoffLine`：`MAX_TRADEOFF_CHARS=40`；`turnSimulator`：`LETHAL_SCORE=100000` / `MAX_LINES=5` / `MAX_SUMMARY_CHARS=55`。

### D79 已归档

高分段 AI 教练实战止血（同名牌实体化 / 封堵纯技能误推 / 空话拦截）——全文见 [`decisions-tracker-archive-13.md`](./decisions-tracker-archive-13.md)。结论仍在生效。
