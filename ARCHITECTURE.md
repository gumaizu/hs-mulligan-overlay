# ARCHITECTURE.md — 架构与开发规范速查

> 轻量架构地图；视觉规范 `DESIGN.md`，协作铁律 `AGENTS.md`。
> 定位：Windows PC 端炉石传说本地悬浮窗（Electron + CommonJS）；除用户配置的云端教练（Gemini/Ollama）外无额外网络请求，零外挂点击，不改游戏进程/内存。

## 1. 分层与依赖方向

| 层 | 目录 | 约束 |
| --- | --- | --- |
| 核心逻辑 | `src/core/` | 纯 Node/JS 纯函数与业务，**严禁 `require("electron")`**，可被 Node 测试直接加载 |
| 主进程 | `src/main/` | Electron 生命周期、窗口、IPC、日志监听；依赖可注入（`state`/`ctrl`/`ctx`），便于无窗口测试 |
| 主窗口 | `src/hub/` | 圣光罗盘主窗（`hub.html`/`hub.js`/`hub.css`/`hubPreload.js`/`hubWindowControls.js`），由 `hubBootstrap.js`/`hubWindow.js`/`hubIpc.js` 装配 |
| 渲染层 | `src/renderer/` | 左右双侧记牌窗（`tracker.*`）与贴牌条（`slotStrip.*`）；**禁止随意新增独立窗口** |
| 脚本与测试 | `scripts/` | 体积门禁、离线复盘 CLI、冒烟、分节回归测试（`scripts/replay/`） |

依赖方向只允许 `renderer → main(IPC) → core`，`core` 不反向依赖上层。

## 2. 端到端数据流

```
Power.log + LoadingScreen.log
  │ logWatcher / logLocator / logConfig / logSyncGate（防抖门控）
  ▼
powerParser（事件流）→ boardSnapshot（规范化盘面快照）+ gameLifecycle / turnSettle（对局/回合边界）
  ▼
turnIntelligence.js —— 单帧战术情报总线
  buildTurnIntelligence(snapshot, context) + createTurnIntelligenceCache()
  context：oppClass / oppPlayed / oppMaxMana / cardTextIndex / secretState / trackerSnapshot / rawCandidates|candidates|simResult / oppNextMana
  聚合：
   ├─ oppDeckInferencer   卡组反推（topArchetype / confidence / remainingKeyCards）
   ├─ secretTracker + secretFrameDiff + secretSpec   奥秘排除、帧差分、探针顺序与提示
   ├─ lethalFinder        斩杀预检（有奥秘时附 secretProbeHint）
   ├─ turnSimulator / turnSimCandidates   候选路线评分（annotateSimCandidates）
   └─ oppClapbackEvaluator + standardDeathrattleEffects   1-Ply 反打、复生/亡语残局残值、AOE 折价
  输出 { oppDeck, secrets, lethal, candidates, meta:{ fingerprint, cacheHit, computeMs } }
  缓存按 gameSeq 失效、容量 4
  │
  ├─ trackerPush.js（100ms 节流 IPC）→ tracker:state 推送双侧记牌窗与贴牌条
  ├─ freePlanCoach.js（决胜档 maybeRunFreePlan）→ freePlan.js 组装 prompt
  │    → 云端 Gemini generateFreePlan；失败/超时/未配置由 playAdvisor + fallbackSteps 毫秒级本地保底
  └─ promptContextPacker.js：packEnrichedPromptBlocks() 打包机制/候选分差/记忆/卡组/奥秘/警告块
  ▼
对局结束（blunderWiring.js + postGameHindsightReview.js）
  createHindsightCollector 采集整局快照/出牌 → 本地硬失误门禁 replayAuditor.js
  只认三类硬失误：missed_lethal / order_issue / line_divergence（节奏类软指责过滤）
  → extractTurningPoints 取 Top2-3 转折点 → buildHindsightPrompt 脱敏 BattleTag/路径
  → 每局最多 1 次 Gemini 深度复盘 → 单次上帝视角复盘卡片（state.lastPostGameReview）
  → 无 Key/网络异常静默降级本地硬失误卡片；冒烟模式不联网
```

## 3. 核心模块职责索引

### 3.1 `src/core/`

- **日志与盘面**：`powerParser.js`（事件解析）、`parserViews.js`、`entityScan.js`、`tagApplier.js`、`boardSnapshot.js`（盘面规范化）、`boardSignature.js`、`boardTrades.js`、`logConfig.js`/`logWatcher.js`/`logLocator.js`、`gameLifecycle.js`、`turnSettle.js`、`cardNormalize.js`/`cardMeta.js`/`cardTextIndex.js`、`dataClient.js`/`localDataSource.js`、`deckDetector.js`、`matchHistory.js`。
- **战术与推演**：`turnIntelligence.js`（情报总线）、`turnSimulator.js`/`turnSimCandidates.js`/`turnScoring.js`、`oppClapbackEvaluator.js`、`standardDeathrattleEffects.js`、`lethalFinder.js`/`lethalSolver.js`/`lethalSearch.js`/`lethalActions.js`、`combatSolver.js`/`combatInsights.js`、`tacticalEngine.js`/`tacticalPosture.js`、`turnOrderRules.js` + `turnOrderRuleData.js`（静态规则表）、`playAdvisor.js`、`planValidator.js`/`planValidatorHelpers.js`/`fullPlanGuard.js`、`planStepReuser.js`、`midturnReplan.js`、`lineComparator.js`/`planDiff.js`/`tradeoffLine.js`、`threatAlert.js`、`secretTracker.js`/`secretFrameDiff.js`/`secretSpec.js`/`secretAdvisor.js`、`oppDeckInferencer.js`/`oppCounterSim.js`/`opponentPredictor.js`、`discoverScorer.js`/`discoverCoach.js`。
- **教练与计划**：`freePlan.js`（prompt/计划结构）、`planCoach.js`、`coachContext.js`/`coachProvider.js`/`coachResponseParser.js`/`coachSteps.js`、`criticalTrigger.js`、`gamePlan.js`、`deckPlaybook.js`/`deckProfile.js`、`handReadAdvisor.js`/`handRetention.js`、`fallbackSteps.js`、`promptContextPacker.js`、`aiCoach.js`、`judgeMode.js`、`preferenceCollector.js`/`weightLearner.js`/`weightStore.js`。
- **赛后复盘**：`postGameHindsightReview.js`、`replayAuditor.js` + `replayAuditRules.js`（静态规则表）、`replayAuditScan.js`、`blunderDetector.js`/`blunderAlert.js`/`blunderSyncClient.js`。
- **其他**：`constants.js`、`envLocal.js`、`throttle.js`/`combatThrottle.js`、`cardLedger.js`/`cardLineFormat.js`/`cardRowBuilder.js`、`choiceParser.js`/`choiceSlots.js`/`slotAdvisor.js`、`aoeSpec.js`/`oppEffect.js`/`opponentDetector.js`/`opponentRadarClient.js`/`metaFeedClient.js`、`cardRoleTagger.js`/`standardDeckArchetypes.js`/`standardTokenFallback.js`/`tokenCardFallback.js`/`cardDynamicState.js`/`tempoDiscipline.js`。

### 3.2 `src/main/`

- **入口与窗口**：`main.js`（应用生命周期）、`windowManager.js`/`windowRestore.js`、`hubBootstrap.js`/`hubWindow.js`/`hubIpc.js`、`tray.js`、`hotkeys.js`、`preload.js`、`ipcHandlers.js`、`rendererState.js`。
- **日志与数据**：`logWatchers.js`/`logSyncGate.js`/`parserEvents.js`、`configStore.js`、`dataSync.js`、`deckSelection.js`、`playbookHint.js`。
- **推送与教练**：`trackerPush.js`（节流推送 + 情报总线消费）、`freePlanCoach.js`（决胜档云端计划 + 本地保底）、`mulliganCoach.js`、`coachWiring.js`/`coachController.js`/`coachDispatch.js`/`coachExecute.js`/`coachResult.js`/`coachDiscover.js`/`coachTelemetry.js`、`coachClients.js`/`ollamaClient.js`/`geminiClient.js`。
- **局末复盘**：`blunderWiring.js`（采集与局末接线）、`replayAudit.js`（离线复盘主进程装配）。

### 3.3 `src/renderer/`

- **左右双侧记牌窗与贴牌条**：`tracker.html`/`tracker.js`/`trackerRows.js`/`trackerPanels.js`/`trackerCoach.js`、`tracker.css`/`tracker-panels.css`、`slotStrip.html`/`slotStrip.js`/`slotStrip.css`、`format.js`、`coach-theme.css`。
- **选牌/设置/统计/复盘视图**：`setupView.js`、`deckPicker.js`、`statsView.js`、`auditView.js`、`hindsightReviewView.js`。

### 3.4 `scripts/`

- **体积门禁**：`check-size.mjs`（唯一实现：`MAX_BYTES=20000`、`WARN_BYTES=16000`、`sizeClass`/`isSkipped`/`run`）、`check-file-size.mjs`（兼容转交，供 `.git/hooks/pre-commit` 调用）。
- **复盘 CLI**：`audit-replay.js`、`audit/`、`audit-real-logs.js`。
- **冒烟**：`smoke/`（Electron 启动自检并 `app.exit(0)`）。
- **分节回归测试**：`replay/index.js`（自动发现 `sections/*.js`，按数字前缀升序执行；`HELPER_FILES` 排除 `18b/c/d` 子模块）、`replay/helpers.js`（公共断言/路径/数据夹具）、`replay/helpers/`（按主题拆分的盘面/日志/教练/反打/推送夹具，单文件 ≤10,000 B）、`replay/sections/`（每节导出 async 测试函数）、`fixtures/`（脱敏日志样例，勿随意刷新 mtime）。
- **数据生成**：`gen-deathrattle-effects.mjs`、`gen-aoe-spec.js`、`gen-secret-spec.js`、`gen-icons.js`（应用图标）、`gen-icon.js`（圣光罗盘 PNG/ICO）、`gen-standard-decks.mjs`、`gen-standard-tokens.mjs`。

## 4. 体积红线与门禁规范

- **单文件硬上限 20,000 B**：`npm run check:size` 与 pre-commit 钩子共同拦截，超限拒绝提交；提交前按功能拆分。
- **16,000 B 软预警**：16,001–20,000 B 进入预警清单（`[check-size] 预警：N 个文件…`）；新改动不得把文件推入预警区，存量逐步拆瘦；新增辅助/测试文件目标 ≤10,000 B。
- **行尾统一 LF**：`.gitattributes` 锁定 `* text=auto eol=lf`、`*.bat text eol=crlf`；禁止 CRLF 提交（会虚增字节并触发门禁）。
- **规则单点**：同一业务规矩/阈值只保留一处；静态规则表抽到独立数据模块（`turnOrderRuleData.js`、`replayAuditRules.js`），对外导出保持向后兼容。
- **禁止顺手改动的高危/锁体积文件**（需单独立项评审）：
  `src/main/main.js`、`src/core/metaFeedClient.js`、`src/core/combatInsightsGuide.js`、`scripts/replay/sections/64-combat-insights.js`、`src/core/playAdvisor.js`、`scripts/replay/sections/53b-free-plan.js`、`src/core/turnSettle.js`、`src/main/coachController.js`、`src/core/boardSnapshot.js`、`src/core/powerParser.js`、`src/core/turnSimulator.js`、`src/core/freePlan.js`、`.env.local`，以及兄弟仓库 `../HearthPilot`（含 `hearthstone-firestone-scraper`）内任何文件。
- **测试纪律**：
  - 新功能/修 Bug 必补脱敏用例到 `scripts/replay/sections/`；测试数量与顺序保持稳定。
  - 公共夹具放 `scripts/replay/helpers/`，禁止在 `sections/` 新增 `b/c/d` 半截节文件（既有 `18b/c/d` 除外）。
  - 测试使用临时目录，不得污染真实 `match-history.json`、`deviation-log.jsonl` 或炉石 `log.config`。
  - 拆瘦测试只允许抽取夹具/断言辅助，不得删减任何现有断言。

### 三道必跑门禁（每次代码改动完成后）

```bash
npm run check:size
npm run replay:test
env -u ELECTRON_RUN_AS_NODE npm run smoke
```

> `smoke` 前须清除 `ELECTRON_RUN_AS_NODE`；脚本自动 `app.exit(0)`。
