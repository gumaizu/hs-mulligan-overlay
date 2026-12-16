"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { FIXTURES_DIR } = require("./helpers");

// 分节执行：第 1~10 节各自一个模块，按顺序跑，跨节状态放在 ctx 里。
const SECTIONS = [
  require("./sections/01-parser"),
  require("./sections/02-log-config"),
  require("./sections/03-data-index"),
  require("./sections/04-decks-log"),
  require("./sections/05-tracker"),
  require("./sections/06a-opponent"),
  require("./sections/06b-opponent-hand"),
  require("./sections/07-stats"),
  require("./sections/08a-tactical"),
  require("./sections/08b-tactical-board"),
  require("./sections/09-replay-preview"),
];
const testLocalDataSource = require("./sections/11-local-data");
const testAoeSpec = require("./sections/12-aoe");
const testSecretSpec = require("./sections/13-secret-spec");
const testChoiceSlots = require("./sections/14-slots");
const testDiscover = require("./sections/15-discover");
const testDiscoverRewind = require("./sections/16-discover-rewind");
const testBoardSnapshot = require("./sections/17-board-snapshot");
const testAiCoach = require("./sections/18-ai-coach");
const testCoachSteps = require("./sections/18f-coach-steps");
const testLethalSearch = require("./sections/18g-lethal-search");
const testLethalWatch = require("./sections/18h-lethal-watch");
const testTacticalPosture = require("./sections/18i-tactical-posture");
const testOppEffect = require("./sections/18j-opp-effect");
const testDiscoverCoach = require("./sections/19-discover-coach");
const testMainModules = require("./sections/20-main-modules");
const testMainEvents = require("./sections/21-main-events");
const testMainIpc = require("./sections/22-main-ipc");
const testMainStatePushDeck = require("./sections/23-main-state-push-deck");
const testCoreDebt = require("./sections/24-core-debt");
const testRendererModules = require("./sections/25-renderer-modules");
const testAuditViewSection = require("./sections/25b-audit-view");
const testRendererViewModules = require("./sections/26-renderer-views");
const testStyleSplit = require("./sections/27-style-split");
const testCoachTimeout = require("./sections/29-coach-timeout");
const testCoachPromptQuality = require("./sections/30-coach-prompt-quality");
const testCardTextSource = require("./sections/31-card-text-source");
const testDeckPlaybook = require("./sections/32-deck-playbook");
const testHeroPowerOrder = require("./sections/33-hero-power-order");
const testMidturnReplan = require("./sections/34-midturn-replan");
const testCardStatsWeight = require("./sections/35-card-stats-weight");
const testCombatSolver = require("./sections/36-combat-solver");
const testPlayOrderRules = require("./sections/37-play-order-rules");
const testTurnSimulator = require("./sections/38-turn-simulator");
const testReplayAuditor = require("./sections/39-replay-auditor");
// D75：高分段 AI 教练地基（零手写卡组画像 / 攻防定位 / 功能打标 / 跨职业发现打分）
const testDeckProfile = require("./sections/40-deck-profile");
const testCardRoleTagger = require("./sections/41-card-role-tagger");
const testDiscoverScorer = require("./sections/42-discover-scorer");
// D76：高分段 AI 教练读牌（对手手牌留存 / 长捏核心牌 / 组合技死捏预警）
const testHandRead = require("./sections/43-hand-read");
// D77：双路线对比（Line A vs Line B）与强制取舍理由
const testDualLine = require("./sections/44-dual-line");
const testCrossTurnOrder = require("./sections/45-cross-turn-order");
const testCombatFixes = require("./sections/46-combat-fixes");
const testJudgeAndLearner = require("./sections/47-judge-and-learner");
const testOppCounterSim = require("./sections/48-opp-counter-sim");
const testCoinAuraWindow = require("./sections/49-coin-and-aura-window");
const testGeminiProvider = require("./sections/50-gemini-provider");
const testCardLedger = require("./sections/51-card-ledger");
const testLedgerPrompt = require("./sections/51b-ledger-prompt");
const testGamePlan = require("./sections/52-game-plan");
const testPlanController = require("./sections/52b-plan-controller");
const testCriticalValidator = require("./sections/53-critical-validator");
const testFreePlan = require("./sections/53b-free-plan");
const testCoachTelemetry = require("./sections/54-coach-telemetry");
const testStartupPerf = require("./sections/55-startup-perf");
const testStutterPerf = require("./sections/56-stutter-perf");
// 57: P1/P2 实战合集修复（贴牌条无数据 + 发现上下文补齐）
const testP1P2Fixes = require("./sections/57-p1-p2-fixes");
// 58: 黑暗之赐 / 发现候选附加效果解析、回溯清附魔与手牌强化标注
const testDarkGiftEnchantments = require("./sections/58-dark-gift-enchantments");
// 59: 任务牌进度/条件注入 + 任务法调优 + 对手发现过滤
const testQuestAndOppChoice = require("./sections/59-quest-and-opp-choice");
// 60: 全通道完整牌面原文透传 + 0 费与皮肤幸运币防回退 + 无意义交币硬拦截
const testFullTextAndCoinGuard = require("./sections/60-full-text-and-coin-guard");
const testSecretDefenseMulligan = require("./sections/61-secret-defense-mulligan");
const testTokenUsage = require("./sections/62-token-usage");
const testMetaFeed = require("./sections/63-meta-feed");
const testCombatInsights = require("./sections/64-combat-insights");
const testCombatInsightsGuide = require("./sections/64b-combat-insights-guide");
const testOpponentRadar = require("./sections/65-opponent-radar");
const testBlunderLoop = require("./sections/66-blunder-loop");
const testHeraldLethalAndZee = require("./sections/67-herald-lethal-and-zee");
const testRouteBSpeedAndAbort = require("./sections/68-route-b-speed-and-abort");
const testP0OppManaFallbackTokens = require("./sections/69-p0-oppmana-fallback-tokens");
const testDarkGiftAoeAndDecision = require("./sections/70-dark-gift-aoe-and-decision");
const testRoutingAndThrottle = require("./sections/70b-routing-and-throttle");
const testStandardTokensAndParserHardening = require("./sections/71-standard-tokens-and-parser-hardening");
const testPromptProtocolEnrichment = require("./sections/72-prompt-protocol-enrichment");
const testPlanReuseAndLethal = require("./sections/73-plan-reuse-and-lethal");
const testCoinRetentionAndSynergyOrder = require("./sections/74-coin-retention-and-synergy-order");
const testOppDeckInference = require("./sections/75-opp-deck-inference");
const testPostGameHindsightReview = require("./sections/76-post-game-hindsight-review");
const testPostGameReviewUiWiring = require("./sections/77-post-game-review-ui-wiring");
const testSecretTrackerAndLogSync = require("./sections/78-secret-tracker-and-log-sync");
const testClapbackAndDeathrattleEval = require("./sections/79-clapback-and-deathrattle-eval");

async function runTests() {
  const ctx = {};
  for (const section of SECTIONS) {
    await section(ctx);
  }

  // 11: 本地兄弟仓库数据源（双源自动选新 + 抓取完自动刷新）
  await testLocalDataSource();
  await testAoeSpec();
  // 13: 奥秘规格表（生成物）+ 候选集排序
  await testSecretSpec();
  // 14: 选牌贴牌条的槽位几何
  await testChoiceSlots();
  // 15: 发现选牌解析 + 贴牌条数据
  await testDiscover();
  // 16: 回溯刷新发现选牌 + 纯本卡组发现胜率（无全服兜底）
  await testDiscoverRewind();
  // 17: Phase 1 完整盘面字段解析 + boardSnapshot + 拆分战术引擎回归
  await testBoardSnapshot();
  // 18: Phase 2 本机 Ollama AI 教练离线单测
  await testAiCoach();
  // 18f: D41 steps 操作命令协议（空格连牌拆分 / 空场反幻觉 / 旧 order 兼容）
  await testCoachSteps();
  // 18g: D42 有界 DFS 过墙斩杀搜索（圣盾/复生过墙、顺序斩杀、预算退出、斩杀警戒与找牌）
  await testLethalSearch();
  // 18h: D42 斩杀警戒（isNearLethal 三类触发）+ 出牌/发现 Prompt 的斩杀找牌注入
  await testLethalWatch();
  // 18i: D45 自主战术定调（四态判定 / 两回合叫杀 / 防关键回合 / 双 Prompt 透传）
  await testTacticalPosture();
  // 18j: D46 敌方持续效果（对手法强 / 奥秘候选 / 光环随从）进出牌与发现 Prompt
  await testOppEffect();
  // 19: Phase 2 方案 2：「发现 / 抉择」实时 AI 推荐与抢占竞态离线单测
  await testDiscoverCoach();
  // 20: D49 主进程三块边界模块（日志监听 / 全局热键 / 贴牌条落位）——零 Electron 依赖与桩测
  await testMainModules();
  // 21: D50 解析事件（对局流转分发）
  await testMainEvents();
  // 22: D50 IPC 路由（通道清单与输入校验）
  await testMainIpc();
  // 23: D51 渲染态 / 记牌推送 / 卡组选择
  await testMainStatePushDeck();
  // 24: D52 core 层清债（偏差报表聚合 / 出牌候选池）
  await testCoreDebt();
  // 25: D53 渲染层拆分（格式化 / 节点表 / 四块视图）
  await testRendererModules();
  // 25b: D74 记牌窗「复盘最近对局」结果渲染（加载 / 空 / 有错题 / 收起）
  await testAuditViewSection();
  // 26: D53 渲染层拆分（战绩视图 / 页签 / 量高）
  await testRendererViewModules();
  // 27: D54 样式拆分（链接顺序 / 归属 / 零膨胀）
  await testStyleSplit();
  // 29: D56 教练卡防残留（取消 / 非法选择 / 令牌）+ 冷启动预热与超时分档
  await testCoachTimeout();
  // 30: D57 Prompt 质量（效果喂料 / 未知标注 / 预警去重 / 预算）
  await testCoachPromptQuality();
  // 31: D58 卡牌文本源与清洗（全量衍生牌 / preview 优先 / & 与 ~GAMEPLAY）
  await testCardTextSource();
  // 32: D59 卡组攻略卡（命中 / 配合锁 / 对阵 / 90 字 / 双 Prompt 注入与预算让位）
  await testDeckPlaybook();
  // 33: D60 英雄技能末位兜底（基础分 / 抽牌前置普通后置 / Prompt 位置硬约束）
  await testHeroPowerOrder();
  // 34: D61 回合内实时重算（签名 / 防抖 / 双守门 / 无感刷新）
  await testMidturnReplan();
  // 35: D62 单卡抽到/发现胜率增益（归一化 / 有界 tie-break / 极简标签 / 预算）
  await testCardStatsWeight();
  // 36: D63 本地必杀线与最优交换（过墙 / 差1血 / 交换价值 / Prompt 预算）
  await testCombatSolver();
  // 37: D64 出牌顺序铁律（过牌前置 / 爆牌闸 / 法强先手 / 技能末位共存）
  await testPlayOrderRules();
  // 38: D65 单回合局部推演（斩杀 / 清场 / 交换 / 回退 / Prompt 预算）
  await testTurnSimulator();
  // 39: D66 Power.log 离线复盘（三类错题 / 不误报 / 异常回退 / CLI）
  await testReplayAuditor();
  // 40: D75 零手写卡组画像 + 攻防定位（曲线 / 速度 / 核心牌 / Who's the Beatdown）
  await testDeckProfile();
  // 41: D75 卡牌功能打标（七标签 / 抉择分支 / 多标签并存）
  await testCardRoleTagger();
  // 42: D75 跨职业发现情境打分（四档权重 / 衰减 / 死亡威胁 / 时效 / 三条红线）
  await testDiscoverScorer();
  // 43: D76 读牌（留存元数据 / 长捏核心牌 / 组合技死捏 / Prompt 顺序 / 返场豁免）
  await testHandRead();
  // 44: D77 双路线对比（意图轴 / 量化差值 / 静默兜底 / 取舍句抽取与兜底 / 卡片渲染）
  await testDualLine();
  // 45: D78 跨回合规划（核心组件保留权重 / 0 费跳费前置 / 信息牌 <9 前置）
  await testCrossTurnOrder();
  // 46: D79 实战止血（同名牌实体化 / 技能空过 / 空话拦截与 Line A 兜底）
  await testCombatFixes();
  // 47: D80 权重自学习 + 裁判模式 + 简单回合短路
  await testJudgeAndLearner();
  // 48: D81 2 层反推（反杀 / 白吃 / AOE 清场预期）
  await testOppCounterSim();
  // 49: D82 跳费步骤 / 机会成本 / 光环窗口期
  await testCoinAuraWindow();
  // 50: D83 .env.local + Gemini 云端裁判（保留本地硬闸门）
  await testGeminiProvider();
  // 51: D85 对局台账（我方已出牌状态机 / 剩余牌库摘要 / 双方已交牌）
  await testCardLedger();
  // 51b: D85 台账接线与 Prompt 注入（出牌 / 发现两条通道 + 预算让位）
  await testLedgerPrompt();
  // 52: D86 锚点状态机 + 留牌 / 前瞻两套 Prompt 与解析
  await testGamePlan();
  // 52b: D86 留牌接线 / 后台前瞻防重入 / 两条 Prompt 注入位置
  await testPlanController();
  // 53: D87 决胜档判定 / PlanValidator 硬拦截 / 自由规划纠错重试与降级
  await testCriticalValidator();
  await testFreePlan();
  // 54: 实战诊断日志（JSONL 写入 / 脱敏 / 轮转 / 容错 / 三节点埋点）
  await testCoachTelemetry();
  // 55: 启动卡顿优化（locateLogsDir 短路 / 卡表签名缓存 / 跳过冗余 7B 预热 / 消除双算）
  await testStartupPerf();
  await testStutterPerf();
  // 57: P1 贴牌条「无数据」修复（注入 fetch / 异步同步后重算）+ P2 发现来源牌 / 实时费用 / 剩余法力 / 手牌
  await testP1P2Fixes();
  // 58: 黑暗之赐 / 发现候选附加效果解析、回溯清附魔与手牌强化标注
  await testDarkGiftEnchantments();
  // 59: 任务牌进度/条件注入 + 任务法调优 + 对手发现过滤
  await testQuestAndOppChoice();
  // 60: 全通道完整牌面原文透传 + 0 费与皮肤幸运币防回退 + 无意义交币硬拦截
  await testFullTextAndCoinGuard();
  // 61: D93 敌方奥秘透出 + 防过墙双向算术 + mulligan 超时放宽
  await testSecretDefenseMulligan();
  // 62: D96 Token 被动计量（双键名 / 缺省归零 / 四通道行形状 / 云端透出）
  await testTokenUsage();
  // 63: meta-feed.json 拉取缓存 / 原型匹配 / 起手提示卡与云端 Prompt 注入
  await testMetaFeed();
  // 64: 实战日志胜局聚合 / 黑话校验 / combat-insights.json 导出
  await testCombatInsights();
  // 64b: 打法提炼过审率优化 / 简称锚点 / 分级挽救与诊断日志
  await testCombatInsightsGuide();
  // 65: 对手原型雷达识别 + 下回合定点威胁预警
  await testOpponentRadar();
  // 66: 二期闭环（严苛档错斩/伏笔抓捕 + 离线补传队列 + 同对局回流提醒）
  await testBlunderLoop();
  // 67: 萨满兆示加攻斩杀 + 兹伊5/5修正 + 避让对手抽牌战吼 + 被动技能过滤 + 抓捕日志
  await testHeraldLethalAndZee();
  // 68: 路线B 0.1s本地保底无感改判 + 4处Abort竞态修复 + 砍超时瀑布 + Prompt瘦身 + 全通道遥测
  await testRouteBSpeedAndAbort();
  // 69: P0 对手满费绑定 / 保底步骤去重与防误判 / 衍生牌与0费兜底 / D83幻觉拦截与假改判 / 抓捕落盘
  await testP0OppManaFallbackTokens();
  // 70: 黑暗之赐全链路 / 对称AOE自伤与牌序 / 高压禁空过与兹伊5/5
  await testDarkGiftAoeAndDecision();
  // 70b: 路由纠偏 / freePlan微操与体积 / 纯攻击云端节流
  await testRoutingAndThrottle();
  // 71: 标准37.2.2衍生牌字典 / CHANGE_ENTITY / DebugPrintOptions / 锁手与休眠附魔 / 发现布局防护
  await testStandardTokensAndParserHardening();
  // 72: Prompt结构化协议块 / 权威状态标记 / 候选分差 / 端到端free_plan脱敏
  await testPromptProtocolEnrichment();
  // 73: 回合内动作序列复用（planReused）/ 独立斩杀前置预检 / 发现 [可斩杀]
  await testPlanReuseAndLethal();
  // 74: 手牌/幸运币留存资产估值 / 真实 CARDRACE 种族联动牌序
  await testCoinRetentionAndSynergyOrder();
  // 75: 标准37.2.2对手卡组概率推演 / 剩余关键牌反推 / Prompt与推送接线
  await testOppDeckInference();
  // 76: 赛后复盘重构（本地硬失误门禁 / 上帝视角转折点 / 单次 Gemini / 降级）
  await testPostGameHindsightReview();
  // 77: 上帝视角赛后复盘接线（脱敏投影 / 异步补推与新局清理 / 独立卡片渲染与关闭去重）
  await testPostGameReviewUiWiring();
  // 78: 敌方奥秘候选排除预警 + 切局/动画尾门控（D98）
  await testSecretTrackerAndLogSync();
  // 79: 对手下回合反打推演 + 亡语/复生残局 + 奥秘实战状态差分（D99）
  await testClapbackAndDeathrattleEval();

  console.log("\n=== ALL REPLAY TESTS PASSED ===");
}

async function runStream(variant = "coin") {
  const filename =
    variant === "first" ? "sample_first_mulligan.log" : "sample_coin_mulligan.log";
  const srcPath = path.join(FIXTURES_DIR, filename);
  const lines = fs.readFileSync(srcPath, "utf8").split(/\r?\n/).filter(Boolean);

  const tmpPath = path.join(os.tmpdir(), "hs-mulligan-replay-Power.log");
  fs.writeFileSync(tmpPath, "", "utf8");

  console.log(`[REPLAY STREAM] 目标模拟日志: ${tmpPath}`);
  console.log(`[REPLAY STREAM] 请在另一个终端运行以下命令连接实时悬浮窗：`);
  console.log(`  npx electron . --watch-file "${tmpPath}"\n`);
  console.log("3 秒后开始逐行写入（创建对局 -> 弹出选牌 -> 停留 6 秒 -> 确认换牌自动收起）...");

  await new Promise((r) => setTimeout(r, 3000));

  for (const line of lines) {
    if (line.includes("SendChoices")) {
      console.log("  -> 选牌卡片已展示，6 秒后模拟点击「确认换牌」...");
      await new Promise((r) => setTimeout(r, 6000));
    }
    fs.appendFileSync(tmpPath, line + "\r\n", "utf8");
    if (line.includes("CREATE_GAME") || line.includes("ChoiceType=MULLIGAN") || line.includes("SendChoices")) {
      console.log(`  [WRITE] ${line.slice(0, 96)}`);
    }
    await new Promise((r) => setTimeout(r, 60));
  }

  console.log("[REPLAY STREAM] 回放写入完成。");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--stream")) {
    const variant = args.includes("first") ? "first" : "coin";
    await runStream(variant);
    return;
  }
  await runTests();
}

main().catch((err) => {
  console.error("[REPLAY FAIL]", err && err.stack ? err.stack : err);
  process.exit(1);
});
